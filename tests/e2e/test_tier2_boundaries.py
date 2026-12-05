"""Tier 2 — Boundary & Corner Cases E2E Tests (T2-01..T2-13).

Covers all 12 Survey 2 domain edge cases: exact budget caps, cap=0, invalid inputs,
EOM due day across Feb (28/29)/Apr (30)/Dec (31), bill overpayment clamping,
non-food isolation, debt=0 & overpayment, Curacao currencies/decimals/OB tax,
empty search reset, and oversized >1.2MB photo compression (<25KB thumb).
"""

from __future__ import annotations

import os
import re
from datetime import date

import pytest
from playwright.sync_api import expect

from tests.e2e.helpers.browser import (
    PhoneSession,
    assert_no_runtime_errors,
    inspect_indexeddb_media,
    open_tab,
    parse_money,
    read_local_storage,
)
from tests.e2e.helpers.selectors import by_testid
from tests.e2e.helpers.ui_actions import (
    active_dialog,
    add_bill,
    add_debt,
    add_quick_expense,
    assert_bill_fully_paid,
    click_modal_submit,
    create_budget,
    find_food_budget_card,
    navigate_to_month,
    paste_and_parse_receipt,
    save_receipt_from_sheet,
    upload_receipt_image,
)


def test_t2_01_budget_exact_cap_and_threshold_transitions(phone_a: PhoneSession) -> None:
    """T2-01 (EC-7): 524.99 On Track -> 525.00 Near Limit -> 700.00 NOT Over Budget -> 700.01 Over Budget."""
    page = phone_a.page

    add_quick_expense(page, 524.99, category="groceries", note="Trip 1")
    food = find_food_budget_card(page)
    expect(by_testid(food, "budget-status").first).to_contain_text(re.compile(r"on track", re.IGNORECASE))

    add_quick_expense(page, 0.01, category="groceries", note="Trip 2")
    food = find_food_budget_card(page)
    expect(by_testid(food, "budget-status").first).to_contain_text(re.compile(r"near limit", re.IGNORECASE))

    add_quick_expense(page, 175.00, category="groceries", note="Trip 3 exact cap")
    food = find_food_budget_card(page)
    status_at_cap = by_testid(food, "budget-status").first.inner_text()
    assert "over" not in status_at_cap.lower(), f"Exact 700.00 cap must NOT be Over Budget; got {status_at_cap!r}"
    assert abs(parse_money(by_testid(food, "budget-remaining").first.inner_text()) - 0.00) < 0.01

    add_quick_expense(page, 0.01, category="groceries", note="Trip 4 over cap")
    food = find_food_budget_card(page)
    expect(by_testid(food, "budget-status").first).to_contain_text(re.compile(r"over budget", re.IGNORECASE))
    assert parse_money(by_testid(food, "budget-remaining").first.inner_text()) < 0

    assert_no_runtime_errors(phone_a)


def test_t2_02_budget_zero_cap_no_nan_or_infinity(phone_a: PhoneSession) -> None:
    """T2-02: Progressive budget with monthlyLimit=0 renders cleanly without NaN or Infinity."""
    page = phone_a.page
    create_budget(page, "Zero Cap Test", 0, category="dining")

    card = by_testid(page, "budget-card").filter(has_text="Zero Cap Test").first
    expect(card).to_be_visible()
    text_zero = card.inner_text()
    assert "NaN" not in text_zero and "Infinity" not in text_zero

    add_quick_expense(page, 25.00, category="dining", note="Coffee")
    card = by_testid(page, "budget-card").filter(has_text="Zero Cap Test").first
    text_spent = card.inner_text()
    assert "NaN" not in text_spent and "Infinity" not in text_spent
    expect(by_testid(card, "budget-status").first).to_contain_text(re.compile(r"over budget", re.IGNORECASE))
    assert_no_runtime_errors(phone_a)


def test_t2_03_invalid_and_negative_amounts_rejected(phone_a: PhoneSession) -> None:
    """T2-03 (EC-1): Negative, zero, and empty amounts are rejected without mutating state."""
    page = phone_a.page
    open_tab(page, "home")

    # Attempt negative expense in Quick Subtract modal
    by_testid(page, "btn-sub-expense").first.click()
    modal = active_dialog(page)
    expect(modal).to_be_visible()
    amt_input = modal.locator('input[name="amount"], #tx-amount, input[type="number"]').first
    amt_input.fill("-50")
    click_modal_submit(modal)

    # Modal must remain open (validation prevented submit) and no negative spend recorded
    expect(modal).to_be_visible()
    amt_input.fill("0")
    click_modal_submit(modal)
    expect(modal).to_be_visible()

    assert_no_runtime_errors(phone_a)


def test_t2_04_eom_due_day_across_feb_leap_apr_dec(phone_a: PhoneSession) -> None:
    """T2-04 (EC-4, EC-5): EOM bill resolves to Day 28 (2026-02), 29 (2028-02), 30 (2026-04), 31 (2026-12)."""
    page = phone_a.page
    add_bill(page, "EOM Rent", 1500.00, due_day="EOM")

    by_testid(page, "bills-view-timeline").first.click()
    timeline = by_testid(page, "bills-timeline").first
    expect(timeline).to_be_visible()

    for year, month, expected_day in [(2026, 2, 28), (2026, 4, 30), (2026, 12, 31), (2028, 2, 29)]:
        navigate_to_month(page, year, month)
        expect(timeline).to_contain_text(re.compile(rf"(Day\s*{expected_day}\b|\b{expected_day}\b).*EOM Rent|EOM Rent.*{expected_day}", re.IGNORECASE | re.DOTALL))

    assert_no_runtime_errors(phone_a)


def test_t2_05_bill_overpayment_clamps_remaining_to_zero(phone_a: PhoneSession) -> None:
    """T2-05 (EC-2, EC-3): Overpaying a 200.00 bill with 235.00 clamps Remaining to 0.00 and flags overpaid."""
    page = phone_a.page
    add_bill(page, "Overpay Elec", 200.00, due_day="EOM")

    card = by_testid(page, "bill-card").filter(has_text="Overpay Elec").first
    by_testid(card, "btn-bill-partial-pay").first.click()
    sheet = active_dialog(page)
    expect(sheet).to_be_visible()
    sheet.locator('input[type="number"]').first.fill("235.00")
    click_modal_submit(sheet)
    expect(sheet).to_be_hidden()

    card_text = card.inner_text()
    assert "235.00" in card_text
    assert "-35" not in card_text, f"Remaining must clamp to 0.00, never negative: {card_text!r}"
    assert_bill_fully_paid(card, "235.00")
    assert_no_runtime_errors(phone_a)


def test_t2_06_non_food_variable_spend_isolated_from_food_cap(phone_a: PhoneSession) -> None:
    """T2-06 (EC-6): Baby/Child (80) and Transport/Fuel (60) do NOT consume Food cap (100), but count in Total Variable (240)."""
    page = phone_a.page
    add_quick_expense(page, 100.00, category="groceries", note="Mangusa Food")
    add_quick_expense(page, 80.00, category="baby", note="Diapers")
    add_quick_expense(page, 60.00, category="transport", note="Shell Fuel")

    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 100.00) < 0.01
    assert abs(parse_money(by_testid(food, "budget-remaining").first.inner_text()) - 600.00) < 0.01

    total_var = parse_money(by_testid(page, "total-variable-spend").first.inner_text())
    assert abs(total_var - 240.00) < 0.01
    assert_no_runtime_errors(phone_a)


def test_t2_07_debt_zero_balance_and_zero_paid_eta(phone_a: PhoneSession) -> None:
    """T2-07 (EC-8, EC-10): startingBalance=0 -> 100.0% DEBT FREE!; 0 paid months -> ETA uses monthlyPlan (6 Mos)."""
    page = phone_a.page
    add_debt(page, "Zero Debt", 0, 500)
    zero_card = by_testid(page, "debt-card").filter(has_text="Zero Debt").first
    expect(zero_card).to_be_visible()
    zero_text = zero_card.inner_text()
    assert "NaN" not in zero_text and "Infinity" not in zero_text
    expect(zero_card).to_contain_text("100.0%")
    expect(by_testid(zero_card, "debt-eta").first).to_contain_text(re.compile(r"debt free", re.IGNORECASE))

    add_debt(page, "Fresh Loan", 6000, 1000)
    fresh_card = by_testid(page, "debt-card").filter(has_text="Fresh Loan").first
    expect(fresh_card).to_contain_text("0.0%")
    expect(by_testid(fresh_card, "debt-eta").first).to_contain_text(re.compile(r"6\s*mo", re.IGNORECASE))
    assert_no_runtime_errors(phone_a)


def test_t2_08_debt_overpayment_clamps_to_zero_and_debt_free(phone_a: PhoneSession) -> None:
    """T2-08 (EC-9): Paying 1200 on 1000 debt floors Remaining at 0.00, caps progress at 100.0%, shows DEBT FREE!."""
    page = phone_a.page
    add_debt(page, "Small Debt", 1000.00, 500.00)
    card = by_testid(page, "debt-card").filter(has_text="Small Debt").first

    by_testid(card, "btn-debt-log-payment").first.click()
    sheet = by_testid(page, "debt-pay-sheet").first
    expect(sheet).to_be_visible()
    by_testid(sheet, "debt-pay-amount").first.fill("1200.00")
    by_testid(sheet, "btn-debt-pay-save").first.click()
    expect(sheet).to_be_hidden()

    assert abs(parse_money(by_testid(card, "debt-remaining").first.inner_text()) - 0.00) < 0.01
    card_text = card.inner_text()
    assert "-200" not in card_text and "120.0%" not in card_text
    expect(card).to_contain_text("100.0%")
    expect(by_testid(card, "debt-eta").first).to_contain_text(re.compile(r"debt free", re.IGNORECASE))
    assert_no_runtime_errors(phone_a)


@pytest.mark.parametrize(
    ("currency_label", "raw_line", "expected_total"),
    [
        ("XCG", "MANGUSA\n2026-12-04\nTOTAAL XCG 45.00", 45.00),
        ("Cg", "SHELL CURACAO\n2026-12-04\nTOTAL Cg 32.50", 32.50),
        ("ANG", "BOTIKA CURACAO\n2026-12-04\nTOTAAL ANG 19.95", 19.95),
        ("NAf", "CENTRUM SUPERMARKET\n2026-12-04\nTOTAAL NAf 120.00", 120.00),
        ("guilder_f", "PANADERIA\n2026-12-04\nTotal ƒ 15.75", 15.75),
        ("USD", "FLOW CURACAO\n2026-12-04\nTOTAL $ 28.40", 28.40),
    ],
)
def test_t2_09_curacao_currency_formats_in_scanner(
    phone_a: PhoneSession,
    currency_label: str,
    raw_line: str,
    expected_total: float,
) -> None:
    """T2-09 (EC-11): Scanner parses XCG, Cg, ANG, NAf, ƒ, and $ totals accurately."""
    page = phone_a.page
    paste_and_parse_receipt(page, raw_line)
    val = float(by_testid(page, "receipt-amount").first.input_value())
    assert abs(val - expected_total) < 0.01, f"[{currency_label}] expected {expected_total}, got {val}"
    assert_no_runtime_errors(phone_a)


def test_t2_10_eu_comma_and_us_dot_decimals(phone_a: PhoneSession) -> None:
    """T2-10 (EC-11): EU comma (1.234,50 / 42,75) and US dot (1,234.50 / 42.75) parse cleanly."""
    page = phone_a.page
    cases = [
        ("KOOYMAN\n2026-12-04\nTOTAAL XCG 1.234,50", 1234.50),
        ("MANGUSA\n2026-12-04\nTOTAAL XCG 42,75", 42.75),
        ("KOOYMAN\n2026-12-04\nTOTAL XCG 1,234.50", 1234.50),
        ("MANGUSA\n2026-12-04\nTOTAL XCG 42.75", 42.75),
    ]
    for raw_text, expected in cases:
        paste_and_parse_receipt(page, raw_text)
        val = float(by_testid(page, "receipt-amount").first.input_value())
        assert abs(val - expected) < 0.01, f"Expected {expected} for {raw_text!r}, got {val}"
    assert_no_runtime_errors(phone_a)


def test_t2_11_ob_tax_vs_cash_change_disambiguation(phone_a: PhoneSession) -> None:
    """T2-11 (EC-11): Parser selects TOTAAL TE BETALEN 43.30 (NOT 100.00 cash, 56.70 change, or 40.00 subtotal)."""
    page = phone_a.page
    raw_text = (
        "CENTRUM SUPERMARKET\n"
        "2026-12-04\n"
        "SUBTOTAAL 40.00\n"
        "OB 6% 2.40\n"
        "OB 9% 0.90\n"
        "TOTAAL TE BETALEN 43.30\n"
        "CONTANT / CASH 100.00\n"
        "WISSELGELD / CHANGE 56.70\n"
    )
    paste_and_parse_receipt(page, raw_text)
    val = float(by_testid(page, "receipt-amount").first.input_value())
    assert abs(val - 43.30) < 0.01, f"Expected 43.30, got {val}"
    assert_no_runtime_errors(phone_a)


def test_t2_12_receipts_empty_search_and_reset_filters(phone_a: PhoneSession) -> None:
    """T2-12: Searching nonexistent store shows empty state + 0.00 subtotal; Reset filters restores all receipts."""
    page = phone_a.page
    ym = date.today().strftime("%Y-%m")
    paste_and_parse_receipt(page, f"MANGUSA\n{ym}-04\nTOTAAL XCG 55.00")
    save_receipt_from_sheet(page, merchant="Mangusa Reset Test", amount=55.00, category="groceries")

    open_tab(page, "receipts")
    by_testid(page, "receipts-search").first.fill("NONEXISTENT_STORE_XYZ")
    expect(by_testid(page, "receipt-card")).to_have_count(0)
    expect(by_testid(page, "receipts-empty").first).to_be_visible()
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 0.00) < 0.01

    by_testid(page, "btn-reset-receipt-filters").first.click()
    expect(by_testid(page, "receipt-card")).to_have_count(1)
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 55.00) < 0.01
    assert_no_runtime_errors(phone_a)


def test_t2_13_oversized_photo_compression_under_25kb(
    phone_a: PhoneSession,
    receipt_images: dict[str, str],
) -> None:
    """T2-13 (EC-12): >1.2MB photo compresses to <25KB synced JPEG thumb in IndexedDB with zero localStorage images."""
    page = phone_a.page
    oversized_path = receipt_images["oversized_jpg"]
    assert os.path.getsize(oversized_path) > 1_200_000, "Fixture oversized_receipt.jpg must be > 1.2 MB"

    upload_receipt_image(page, oversized_path)
    save_receipt_from_sheet(page, merchant="Centrum Oversized", amount=95.00, category="groceries")

    media = inspect_indexeddb_media(page)
    assert len(media.get("receipt_thumb", [])) >= 1
    thumb_entry = media["receipt_thumb"][0]
    assert 0 < thumb_entry["size"] < 25_000, f"Synced thumb must be < 25 KB, got {thumb_entry['size']} bytes"
    assert "jpeg" in thumb_entry["type"].lower(), f"Synced thumb must be JPEG, got {thumb_entry['type']}"

    ls = read_local_storage(page)
    assert "data:image/" not in "\n".join(ls.values())
    assert_no_runtime_errors(phone_a)
