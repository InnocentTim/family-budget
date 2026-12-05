"""Tier 4 — Real-World Daily Couple Application Scenarios (T4-01..T4-04).

End-to-end couple workflows:
- T4-01: Week of Curacao grocery runs approaching, touching (700.00), and crossing (715.00) Food cap
- T4-02: Monthly payday + fixed bills + Pagatinu partial top-ups + Omni Debt payoff -> DEBT FREE!
- T4-03: Live 2-Phone daily routine (Husband logs Centrum receipt, Wife searches 'Rijst' live on Phone B)
- T4-04: Offline reload persistence across localStorage and IndexedDB fb_media_v1
"""

from __future__ import annotations

import re
from datetime import date

from playwright.sync_api import Browser, expect

from tests.e2e.helpers.browser import (
    PhoneSession,
    assert_no_runtime_errors,
    create_phone,
    inspect_indexeddb_media,
    open_tab,
    parse_money,
)
from tests.e2e.helpers.selectors import by_testid
from tests.e2e.helpers.ui_actions import (
    add_bill,
    add_debt,
    add_quick_expense,
    add_quick_income,
    assert_bill_fully_paid,
    assert_timeline_bill_paid,
    find_food_budget_card,
    paste_and_parse_receipt,
    save_receipt_from_sheet,
    switch_partner,
    upload_receipt_image,
)


def _ym() -> str:
    """Return current YYYY-MM string so tests never drift across calendar months."""
    return date.today().strftime("%Y-%m")


def test_t4_01_week_of_curacao_grocery_runs(phone_a: PhoneSession) -> None:
    """T4-01: 6 sequential trips stepping On Track -> Near Limit -> exact 700.00 -> Over Budget (715.00) with Shell control."""
    page = phone_a.page
    ym = _ym()

    # 1) Mangusa Supermarket 210.00 (Husband, via Paste Receipt) -> On Track
    switch_partner(page, "Husband")
    paste_and_parse_receipt(page, f"MANGUSA SUPERMARKET\n{ym}-01\nGroceries 210.00\nTOTAAL XCG 210.00")
    save_receipt_from_sheet(page, merchant="Mangusa Supermarket", amount=210.00, category="groceries")

    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 210.00) < 0.01
    expect(by_testid(food, "budget-status").first).to_contain_text(re.compile(r"on track", re.IGNORECASE))

    # 2) Panaderia 45.50 (Wife, via Quick Add) -> 255.50 Food
    switch_partner(page, "Wife")
    add_quick_expense(page, 45.50, category="groceries", note="Panaderia")

    # 3) Shell Gas Station 90.00 (Husband, Transport/Fuel — non-food control)
    switch_partner(page, "Husband")
    add_quick_expense(page, 90.00, category="transport", note="Shell Gas Station")

    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 255.50) < 0.01
    assert abs(parse_money(by_testid(page, "total-variable-spend").first.inner_text()) - 345.50) < 0.01

    # 4) Centrum Supermarket 280.00 (Wife, Paste Receipt) -> 535.50 (76.5%, Near Limit)
    switch_partner(page, "Wife")
    paste_and_parse_receipt(page, f"CENTRUM SUPERMARKET\n{ym}-03\nGroceries 280.00\nTOTAAL XCG 280.00")
    save_receipt_from_sheet(page, merchant="Centrum Supermarket", amount=280.00, category="groceries")

    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 535.50) < 0.01
    expect(by_testid(food, "budget-status").first).to_contain_text(re.compile(r"near limit", re.IGNORECASE))

    # 5) Mangusa Supermarket 164.50 -> exact 700.00 boundary (0.00 left, NOT Over Budget)
    paste_and_parse_receipt(page, f"MANGUSA SUPERMARKET\n{ym}-05\nGroceries 164.50\nTOTAAL XCG 164.50")
    save_receipt_from_sheet(page, merchant="Mangusa Supermarket", amount=164.50, category="groceries")

    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 700.00) < 0.01
    assert abs(parse_money(by_testid(food, "budget-remaining").first.inner_text()) - 0.00) < 0.01
    assert "over" not in by_testid(food, "budget-status").first.inner_text().lower()

    # 6) Local Bakery 15.00 -> 715.00 (-15.00 left, Over Budget)
    add_quick_expense(page, 15.00, category="groceries", note="Local Bakery")
    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 715.00) < 0.01
    assert parse_money(by_testid(food, "budget-remaining").first.inner_text()) < 0
    expect(by_testid(food, "budget-status").first).to_contain_text(re.compile(r"over budget", re.IGNORECASE))

    # Verify Receipt DB holds the 3 scanned receipts (210 + 280 + 164.50 = 654.50)
    open_tab(page, "receipts")
    expect(by_testid(page, "receipt-card")).to_have_count(3)
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 654.50) < 0.01

    assert_no_runtime_errors(phone_a)


def test_t4_02_monthly_payday_bills_pagatinu_and_omni_debt_payoff(phone_a: PhoneSession) -> None:
    """T4-02: Full monthly cycle: 6000 income, bills paid (incl. 2 Pagatinu receipts), Omni Debt -> DEBT FREE!."""
    page = phone_a.page

    # Record monthly household income: Husband 3200 + Wife 2800 = 6000.00 XCG
    switch_partner(page, "Husband")
    add_quick_income(page, 3200.00, note="Husband Salary")
    switch_partner(page, "Wife")
    add_quick_income(page, 2800.00, note="Wife Salary")
    assert abs(parse_money(by_testid(page, "kpi-income").first.inner_text()) - 6000.00) < 0.01

    # Add bills: Huur 1500, Elektrisidat 300, Awa 120, WiFi 150, Omni Debt 1000
    for name, amt in [
        ("Huur Scenario", 1500.00),
        ("Elektrisidat Scenario", 300.00),
        ("Awa Scenario", 120.00),
        ("WiFi Scenario", 150.00),
        ("Omni Bill Scenario", 1000.00),
    ]:
        add_bill(page, name, amt, due_day="EOM")

    # Pay Huur, Awa, WiFi, Omni Bill via 1-tap toggle
    open_tab(page, "bills")
    for name in ("Huur Scenario", "Awa Scenario", "WiFi Scenario", "Omni Bill Scenario"):
        card = by_testid(page, "bill-card").filter(has_text=name).first
        by_testid(card, "btn-bill-toggle-paid").first.click()

    # Pay Elektrisidat via two Pagatinu receipts (150 + 150)
    ym = _ym()
    for idx in (1, 2):
        paste_and_parse_receipt(page, f"PAGATINU / AQUALECTRA\n{ym}-0{idx}\nTOTAL XCG 150.00")
        save_receipt_from_sheet(
            page,
            merchant="Pagatinu",
            amount=150.00,
            category="utilities",
            bill_name="Elektrisidat Scenario",
            bill_action="partial",
        )

    # Verify Elektrisidat Scenario shows 300.00 paid & 0.00 remaining / Paid state, global badge, and Timeline EOM Paid
    open_tab(page, "bills")
    elec_card = by_testid(page, "bill-card").filter(has_text="Elektrisidat Scenario").first
    assert_bill_fully_paid(elec_card, "300.00", prior_remaining="150.00")

    # Verify bills-status-badge reflects all scenario bills paid (if any default bills remain unpaid, badge still updates;
    # check Paid / All Bills Paid when all visible bills are paid)
    unpaid_toggles = page.locator(
        '[data-testid="bill-card"] [data-testid="btn-bill-toggle-paid"]'
    )
    status_badge = by_testid(page, "bills-status-badge").first
    expect(status_badge).to_be_visible()
    if unpaid_toggles.count() == 5:
        expect(status_badge).to_contain_text(re.compile(r"all bills paid|✅", re.IGNORECASE))
    else:
        expect(status_badge).to_contain_text(re.compile(r"\bpaid\b|✅|in progress", re.IGNORECASE))

    by_testid(page, "bills-view-timeline").first.click()
    timeline = by_testid(page, "bills-timeline").first
    assert_timeline_bill_paid(timeline, "Elektrisidat Scenario")

    # Complete Omni Debt (Starting 2000, Plan 1000) with 1000 planned + 1000 extra via bottom sheet
    add_debt(page, "Omni Debt Scenario", 2000.00, 1000.00)
    debt_card = by_testid(page, "debt-card").filter(has_text="Omni Debt Scenario").first
    by_testid(debt_card, "btn-debt-log-payment").first.click()
    sheet = by_testid(page, "debt-pay-sheet").first
    expect(sheet).to_be_visible()
    by_testid(sheet, "debt-pay-amount").first.fill("1000.00")
    by_testid(sheet, "debt-pay-extra").first.fill("1000.00")
    by_testid(sheet, "btn-debt-pay-save").first.click()
    expect(sheet).to_be_hidden()

    assert abs(parse_money(by_testid(debt_card, "debt-remaining").first.inner_text()) - 0.00) < 0.01
    expect(debt_card).to_contain_text("100.0%")
    expect(by_testid(debt_card, "debt-eta").first).to_contain_text(re.compile(r"debt free", re.IGNORECASE))

    assert_no_runtime_errors(phone_a)


def test_t4_03_live_two_phone_husband_scan_wife_search(
    browser: Browser,
    base_url: str,
    rtdb_url: str,
    room_code: str,
) -> None:
    """T4-03: Husband scans Centrum receipt with items on Phone A; Wife searches 'Rijst' live on Phone B without reload."""
    phone_a = create_phone(browser, base_url, room_code, name="phone_a", role="partner1", rtdb_url=rtdb_url)
    phone_b = create_phone(browser, base_url, room_code, name="phone_b", role="partner2", rtdb_url=rtdb_url)
    try:
        raw_centrum = (
            "CENTRUM SUPERMARKET\n"
            f"{_ym()}-04\n"
            "Kip 25.00\n"
            "Rijst 18.25\n"
            "Groente 25.00\n"
            "TOTAAL XCG 68.25\n"
        )
        paste_and_parse_receipt(phone_a.page, raw_centrum)
        save_receipt_from_sheet(
            phone_a.page,
            merchant="Centrum Supermarket",
            amount=68.25,
            category="groceries",
            notes="Dinner ingredients",
        )

        # Without reloading Phone B, Wife switches to Receipts tab and searches "Rijst"
        open_tab(phone_b.page, "receipts")
        expect(by_testid(phone_b.page, "receipt-card")).to_have_count(1, timeout=10000)

        by_testid(phone_b.page, "receipts-search").first.fill("Rijst")
        expect(by_testid(phone_b.page, "receipt-card")).to_have_count(1)
        assert abs(parse_money(by_testid(phone_b.page, "receipts-subtotal").first.inner_text()) - 68.25) < 0.01

        # Open detail modal on Phone B
        by_testid(phone_b.page, "receipt-card").first.click()
        modal = by_testid(phone_b.page, "receipt-detail-modal").first
        expect(modal).to_be_visible()
        expect(modal).to_contain_text("Centrum Supermarket")
        expect(modal).to_contain_text("Dinner ingredients")

        # Verify Wife's Food progressive budget matches Husband's (68.25 spent)
        open_tab(phone_b.page, "home")
        food_b = find_food_budget_card(phone_b.page)
        assert abs(parse_money(by_testid(food_b, "budget-spent").first.inner_text()) - 68.25) < 0.01

        assert_no_runtime_errors(phone_a)
        assert_no_runtime_errors(phone_b)
    finally:
        phone_a.close()
        phone_b.close()


def test_t4_04_offline_reload_persistence_localstorage_and_indexeddb(
    phone_a: PhoneSession,
    receipt_images: dict[str, str],
) -> None:
    """T4-04: Income, progressive Food spend, photo receipt (IDB), bill, and debt survive offline reload."""
    page = phone_a.page

    add_quick_income(page, 3000.00, note="Salary")
    upload_receipt_image(page, receipt_images["normal_jpg"])
    save_receipt_from_sheet(page, merchant="Mangusa Offline Test", amount=92.00, category="groceries")
    add_bill(page, "Offline Awa", 110.00, due_day="EOM")
    add_debt(page, "Offline Debt", 5000.00, 500.00)

    # Ensure Service Worker is ready and actively controlling this client before going offline
    has_controller = page.evaluate(
        """async () => {
            if (!('serviceWorker' in navigator)) return false;
            await navigator.serviceWorker.ready;
            return Boolean(navigator.serviceWorker.controller);
        }"""
    )
    if not has_controller:
        page.reload(wait_until="domcontentloaded")
        has_controller = page.evaluate(
            """async () => {
                await navigator.serviceWorker.ready;
                return Boolean(navigator.serviceWorker.controller);
            }"""
        )
    assert has_controller, "Service Worker must claim and control the client before offline reload test"

    # Toggle Playwright context offline and reload strictly while offline (zero online fallback)
    phone_a.offline = True
    phone_a.context.set_offline(True)
    page.reload(wait_until="domcontentloaded")
    assert phone_a.offline is True
    assert page.evaluate("() => navigator.onLine") is False

    # Verify Home KPIs & Food progressive budget retained 92.00 spent / 608.00 left
    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 92.00) < 0.01
    assert abs(parse_money(by_testid(food, "budget-remaining").first.inner_text()) - 608.00) < 0.01

    # Verify Receipts DB retains Mangusa Offline Test + IndexedDB thumbnail
    open_tab(page, "receipts")
    card = by_testid(page, "receipt-card").filter(has_text="Mangusa Offline Test").first
    expect(card).to_be_visible()
    media = inspect_indexeddb_media(page)
    assert len(media.get("receipt_thumb", [])) >= 1, f"IndexedDB thumb did not survive reload: {media}"

    # Verify Bills & Debt survived reload
    open_tab(page, "bills")
    expect(by_testid(page, "bill-card").filter(has_text="Offline Awa").first).to_be_visible()
    open_tab(page, "debt")
    expect(by_testid(page, "debt-card").filter(has_text="Offline Debt").first).to_be_visible()

    assert_no_runtime_errors(phone_a)
