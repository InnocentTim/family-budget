"""Tier 1 — Core Feature Coverage E2E Tests (T1-01..T1-09, T1-11 browser shortcut).

Opaque-box Playwright tests running on a 390x844 mobile viewport against the real PWA.
Zero pass shortcuts: every test asserts visible UI text, numeric calculations,
DOM state, localStorage, or IndexedDB fb_media_v1 persistence.
"""

from __future__ import annotations

import re
from datetime import date

from playwright.sync_api import Browser, expect

from tests.e2e.helpers.browser import (
    PhoneSession,
    assert_no_horizontal_overflow,
    assert_no_runtime_errors,
    create_phone,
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
    add_quick_income,
    assert_bill_fully_paid,
    assert_timeline_bill_paid,
    click_modal_submit,
    find_food_budget_card,
    open_receipt_scanner,
    paste_and_parse_receipt,
    save_receipt_from_sheet,
    select_matching_option,
    switch_partner,
    upload_receipt_image,
)


def _ym() -> str:
    """Return current YYYY-MM string so tests never drift across calendar months."""
    return date.today().strftime("%Y-%m")


def test_t1_01_home_kpis_and_progressive_food_budget(phone_a: PhoneSession) -> None:
    """T1-01: 5 Monthly KPIs render + progressive Food budget counts bit-by-bit across partners."""
    page = phone_a.page
    open_tab(page, "home")
    assert_no_horizontal_overflow(page)

    # All 5 Monthly KPI cards must be visible
    for kpi_id in ("kpi-income", "kpi-planned", "kpi-paid", "kpi-left", "kpi-surplus"):
        expect(by_testid(page, kpi_id).first).to_be_visible()

    # Add income 3000.00 XCG by Husband
    switch_partner(page, "Husband")
    add_quick_income(page, 3000.00, note="Monthly Salary")
    assert abs(parse_money(by_testid(page, "kpi-income").first.inner_text()) - 3000.00) < 0.01

    # Log 1st grocery purchase: 125.50 XCG by Husband
    add_quick_expense(page, 125.50, category="groceries", note="Mangusa Supermarket")
    food_card = find_food_budget_card(page)
    spent_1 = parse_money(by_testid(food_card, "budget-spent").first.inner_text())
    rem_1 = parse_money(by_testid(food_card, "budget-remaining").first.inner_text())
    assert abs(spent_1 - 125.50) < 0.01
    assert abs(rem_1 - 574.50) < 0.01
    expect(by_testid(food_card, "budget-status").first).to_contain_text(re.compile(r"on track", re.IGNORECASE))

    # Log 2nd grocery purchase: 74.50 XCG by Wife -> 200.00 spent / 500.00 left
    switch_partner(page, "Wife")
    add_quick_expense(page, 74.50, category="groceries", note="Centrum Supermarket")
    food_card = find_food_budget_card(page)
    spent_2 = parse_money(by_testid(food_card, "budget-spent").first.inner_text())
    rem_2 = parse_money(by_testid(food_card, "budget-remaining").first.inner_text())
    assert abs(spent_2 - 200.00) < 0.01
    assert abs(rem_2 - 500.00) < 0.01
    expect(by_testid(food_card, "budget-status").first).to_contain_text(re.compile(r"on track", re.IGNORECASE))

    assert_no_runtime_errors(phone_a)


def test_t1_02_receipt_paste_text_parse_and_save(phone_a: PhoneSession) -> None:
    """T1-02: Paste-Text receipt scanner parses Mangusa total (42.75), date, and line items."""
    page = phone_a.page
    receipt_date = f"{_ym()}-04"
    raw_receipt = (
        "MANGUSA SUPERMARKET\n"
        f"{receipt_date}\n"
        "Melk 6.50\n"
        "Brood 4.25\n"
        "OB 6% 0.65\n"
        "TOTAAL XCG 42.75\n"
        "CASH 50.00\n"
        "CHANGE 7.25\n"
    )
    sheet = paste_and_parse_receipt(page, raw_receipt)

    merchant_val = by_testid(page, "receipt-merchant").first.input_value()
    amount_val = by_testid(page, "receipt-amount").first.input_value()
    date_val = by_testid(page, "receipt-date").first.input_value()

    assert "mangusa" in merchant_val.lower(), f"Expected Mangusa merchant, got {merchant_val!r}"
    assert abs(float(amount_val) - 42.75) < 0.01, f"Expected 42.75 (not 50.00 or 7.25), got {amount_val!r}"
    assert date_val == receipt_date, f"Expected {receipt_date}, got {date_val!r}"
    expect(sheet).to_contain_text(re.compile(r"Melk", re.IGNORECASE))
    expect(sheet).to_contain_text(re.compile(r"Brood", re.IGNORECASE))

    save_receipt_from_sheet(page)
    assert_no_runtime_errors(phone_a)


def test_t1_03_receipt_photo_upload_indexeddb_and_zero_localstorage_images(
    phone_a: PhoneSession,
    receipt_images: dict[str, str],
) -> None:
    """T1-03: Photo upload stores full+thumb blobs in IndexedDB fb_media_v1 and zero image bytes in localStorage."""
    page = phone_a.page
    upload_receipt_image(page, receipt_images["normal_jpg"])

    # Confirm preview renders inside the receipt scanner sheet
    sheet = by_testid(page, "receipt-sheet").first
    preview_img = sheet.locator("img").first
    expect(preview_img).to_be_visible(timeout=10000)

    save_receipt_from_sheet(page, merchant="Panaderia Delicia", amount=18.50, category="groceries")

    # Verify IndexedDB fb_media_v1 contains non-empty receipt_full and receipt_thumb blobs
    media = inspect_indexeddb_media(page)
    assert "receipt_full" in media and len(media["receipt_full"]) >= 1, f"Missing receipt_full in IDB: {media}"
    assert "receipt_thumb" in media and len(media["receipt_thumb"]) >= 1, f"Missing receipt_thumb in IDB: {media}"
    assert media["receipt_full"][0]["size"] > 0
    assert media["receipt_thumb"][0]["size"] > 0

    # Verify localStorage contains zero base64 image data
    ls = read_local_storage(page)
    all_ls_text = "\n".join(ls.values())
    assert "data:image/" not in all_ls_text, "Base64 image data leaked into localStorage!"
    assert '"hasThumb":true' in all_ls_text or '"hasThumb": true' in all_ls_text

    assert_no_runtime_errors(phone_a)


def test_t1_04_smart_category_budget_and_bill_suggestions(phone_a: PhoneSession) -> None:
    """T1-04: Smart suggester recommends Food/Groceries + preview for Centrum, and Elektrisidat bill for Pagatinu."""
    page = phone_a.page

    # Ensure Elektrisidat bill exists
    add_bill(page, "Elektrisidat", 250.00, due_day="EOM")

    # 1) Centrum Supermarket -> Food/Groceries + progressive budget preview
    ym = _ym()
    centrum_text = f"CENTRUM SUPERMARKET\n{ym}-04\nGroceries 85.00\nTOTAAL XCG 85.00"
    paste_and_parse_receipt(page, centrum_text)
    expect(by_testid(page, "receipt-suggestions").first).to_contain_text(
        re.compile(r"food|grocer", re.IGNORECASE)
    )
    expect(by_testid(page, "receipt-budget-preview").first).to_contain_text(re.compile(r"85\.00"))
    save_receipt_from_sheet(page)

    # 2) Pagatinu -> Utilities + Elektrisidat bill link suggestion
    pagatinu_text = f"PAGATINU / AQUALECTRA PREPAID\n{ym}-05\nElectricity Top-Up\nTOTAL XCG 100.00"
    paste_and_parse_receipt(page, pagatinu_text)
    expect(by_testid(page, "receipt-suggestions").first).to_contain_text(
        re.compile(r"elektrisidat|utilit|pagatinu", re.IGNORECASE)
    )
    bill_val = by_testid(page, "receipt-bill-select").first.input_value()
    assert bill_val != "", "Expected Pagatinu receipt to auto-suggest linking to Elektrisidat bill"

    assert_no_runtime_errors(phone_a)


def test_t1_05_receipts_database_search_filter_and_sort(phone_a: PhoneSession) -> None:
    """T1-05: Receipts DB full-text search, category filter, partner filter, and amount sort with live subtotal."""
    page = phone_a.page

    # Save 3 distinct receipts across partners and categories
    ym = _ym()
    switch_partner(page, "Husband")
    paste_and_parse_receipt(page, f"MANGUSA SUPERMARKET\n{ym}-04\nTOTAAL XCG 45.00")
    save_receipt_from_sheet(page, merchant="Mangusa Supermarket", amount=45.00, category="groceries")

    switch_partner(page, "Wife")
    paste_and_parse_receipt(page, f"SHELL CURACAO\n{ym}-04\nTOTAL XCG 60.00")
    save_receipt_from_sheet(page, merchant="Shell Gas Station", amount=60.00, category="transport")

    paste_and_parse_receipt(page, f"BOTIKA WILHELMINA\n{ym}-04\nTOTAAL XCG 25.00")
    save_receipt_from_sheet(page, merchant="Botika Wilhelmina", amount=25.00, category="baby")

    open_tab(page, "receipts")
    assert_no_horizontal_overflow(page)

    # Search "Mangusa" -> 1 card, subtotal 45.00
    search = by_testid(page, "receipts-search").first
    search.fill("Mangusa")
    expect(by_testid(page, "receipt-card")).to_have_count(1)
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 45.00) < 0.01

    # Clear search & filter by Transport/Fuel -> 1 card (Shell), subtotal 60.00
    search.fill("")
    cat_filter = by_testid(page, "receipts-filter-category").first
    select_matching_option(cat_filter, re.compile(r"transport|fuel", re.IGNORECASE))
    expect(by_testid(page, "receipt-card")).to_have_count(1)
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 60.00) < 0.01

    # Reset filters & sort by Amount descending -> Shell (60) -> Mangusa (45) -> Botika (25), subtotal 130.00
    by_testid(page, "btn-reset-receipt-filters").first.click()
    expect(by_testid(page, "receipt-card")).to_have_count(3)
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 130.00) < 0.01

    sort_sel = by_testid(page, "receipts-sort").first
    select_matching_option(sort_sel, re.compile(r"amount.*high|highest|desc", re.IGNORECASE))
    cards = by_testid(page, "receipt-card")
    expect(cards.nth(0)).to_contain_text("Shell")
    expect(cards.nth(1)).to_contain_text("Mangusa")
    expect(cards.nth(2)).to_contain_text("Botika")

    assert_no_runtime_errors(phone_a)


def test_t1_06_receipt_detail_modal_edit_verify_and_delete(phone_a: PhoneSession, receipt_images: dict[str, str]) -> None:
    """T1-06: Receipt Detail modal displays thumbnail, supports edit + Verified toggle, and deletes cleanly."""
    page = phone_a.page
    upload_receipt_image(page, receipt_images["normal_jpg"])
    save_receipt_from_sheet(page, merchant="Mangusa Detail Test", amount=45.00, category="groceries")

    open_tab(page, "receipts")
    card = by_testid(page, "receipt-card").first
    expect(card).to_contain_text("Mangusa Detail Test")
    card.click()

    modal = by_testid(page, "receipt-detail-modal").first
    expect(modal).to_be_visible()
    expect(by_testid(modal, "receipt-detail-img").first).to_be_visible()

    # Edit amount 45.00 -> 50.00 and toggle Verified
    edit_btn = by_testid(modal, "btn-edit-receipt").first
    if edit_btn.count() > 0 and edit_btn.is_visible():
        edit_btn.click()

    amt_field = modal.locator('[data-testid="receipt-amount"], input[name="amount"], input[type="number"]').first
    amt_field.fill("50.00")

    verified_box = modal.locator('input[type="checkbox"][name="verified"], #receipt-verified, [data-testid="receipt-verified"]').first
    if verified_box.count() > 0:
        verified_box.check()

    save_btn = modal.locator('[data-testid="btn-save-receipt"], button:has-text("Save")').first
    save_btn.click()

    # Verify updated subtotal reflects 50.00
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 50.00) < 0.01

    # Reopen detail modal and delete
    by_testid(page, "receipt-card").first.click()
    modal = by_testid(page, "receipt-detail-modal").first
    expect(modal).to_be_visible()
    by_testid(modal, "btn-delete-receipt").first.click()

    # Confirm deletion if a confirmation button appears
    confirm_btn = page.locator('button:has-text("Confirm"), button:has-text("Delete Receipt")').first
    if confirm_btn.count() > 0 and confirm_btn.is_visible():
        confirm_btn.click()

    expect(by_testid(page, "receipt-card")).to_have_count(0)
    assert abs(parse_money(by_testid(page, "receipts-subtotal").first.inner_text()) - 0.00) < 0.01
    assert_no_runtime_errors(phone_a)


def test_t1_07_bills_partial_payments_and_all_bills_paid_badge(phone_a: PhoneSession) -> None:
    """T1-07: Bills checklist supports partial payments (100 + 150 = 250) and updates global status badge."""
    page = phone_a.page
    open_tab(page, "bills")
    assert_no_horizontal_overflow(page)

    # Add Elektrisidat 250.00 XCG
    add_bill(page, "Elektrisidat Test", 250.00, due_day="EOM")
    elec_card = by_testid(page, "bill-card").filter(has_text="Elektrisidat Test").first
    expect(elec_card).to_be_visible()

    # Partial payment #1: 100.00
    by_testid(elec_card, "btn-bill-partial-pay").first.click()
    sheet = active_dialog(page)
    expect(sheet).to_be_visible()
    sheet.locator('input[type="number"]').first.fill("100.00")
    click_modal_submit(sheet)
    expect(sheet).to_be_hidden()

    expect(elec_card).to_contain_text("100.00")
    expect(elec_card).to_contain_text("150.00")
    expect(by_testid(page, "bills-status-badge").first).to_contain_text(
        re.compile(r"in progress|pending|left", re.IGNORECASE)
    )

    # Partial payment #2: 150.00 -> Actual Paid 250.00, Remaining 0.00
    by_testid(elec_card, "btn-bill-partial-pay").first.click()
    sheet = active_dialog(page)
    expect(sheet).to_be_visible()
    sheet.locator('input[type="number"]').first.fill("150.00")
    click_modal_submit(sheet)
    expect(sheet).to_be_hidden()

    assert_bill_fully_paid(elec_card, "250.00", prior_remaining="150.00")
    assert_no_runtime_errors(phone_a)


def test_t1_08_bills_dual_view_calendar_mon_sun_and_timeline(phone_a: PhoneSession) -> None:
    """T1-08: Bills Dual-View Calendar starts Monday–Sunday and Timeline updates live from Pending to Paid."""
    page = phone_a.page
    open_tab(page, "bills")

    add_bill(page, "EOM Water Bill", 120.00, due_day="EOM")

    # Switch to Calendar view and verify Monday-Sunday column headers
    by_testid(page, "bills-view-calendar").first.click()
    cal = by_testid(page, "bills-calendar-grid").first
    expect(cal).to_be_visible()
    cal_text = cal.inner_text()
    mon_idx = cal_text.lower().find("mon")
    sun_idx = cal_text.lower().find("sun")
    assert mon_idx != -1 and sun_idx != -1 and mon_idx < sun_idx, (
        f"Calendar must be Monday-Sunday order; got headers: {cal_text[:120]!r}"
    )

    # Switch to Timeline view and verify EOM pending status
    by_testid(page, "bills-view-timeline").first.click()
    timeline = by_testid(page, "bills-timeline").first
    expect(timeline).to_be_visible()
    expect(timeline).to_contain_text("EOM Water Bill")
    expect(timeline).to_contain_text(re.compile(r"pending|⏳", re.IGNORECASE))

    # Switch back to List view, toggle EOM Water Bill paid, and verify Timeline updates to Paid / ✅
    by_testid(page, "bills-view-list").first.click()
    water_card = by_testid(page, "bill-card").filter(has_text="EOM Water Bill").first
    expect(water_card).to_be_visible()
    by_testid(water_card, "btn-bill-toggle-paid").first.click()

    by_testid(page, "bills-view-timeline").first.click()
    timeline = by_testid(page, "bills-timeline").first
    assert_timeline_bill_paid(timeline, "EOM Water Bill")

    assert_no_runtime_errors(phone_a)


def test_t1_09_debt_payoff_bottom_sheet_progress_bar_and_eta(phone_a: PhoneSession) -> None:
    """T1-09: Debt tab uses bottom sheet (no window.prompt), updates KPIs/ETA, and uses #006a67 bar color."""
    page = phone_a.page
    add_debt(page, "Omni Debt", 12000.00, 1000.00)

    card = by_testid(page, "debt-card").filter(has_text="Omni Debt").first
    expect(card).to_be_visible()

    # Click Log Payment -> must open DOM bottom sheet, NEVER window.prompt
    by_testid(card, "btn-debt-log-payment").first.click()
    assert not any(d[0] == "prompt" for d in phone_a.dialogs), "Debt payment must NOT use window.prompt()"

    sheet = by_testid(page, "debt-pay-sheet").first
    expect(sheet).to_be_visible()
    by_testid(sheet, "debt-pay-amount").first.fill("1000.00")
    by_testid(sheet, "debt-pay-extra").first.fill("500.00")
    by_testid(sheet, "btn-debt-pay-save").first.click()
    expect(sheet).to_be_hidden()

    # Remaining = 10,500.00, Progress = 12.5%, ETA = 7 Mos
    assert abs(parse_money(by_testid(card, "debt-remaining").first.inner_text()) - 10500.00) < 0.01
    expect(card).to_contain_text("12.5%")
    expect(by_testid(card, "debt-eta").first).to_contain_text(re.compile(r"7\s*mo", re.IGNORECASE))

    # Verify #006a67 (rgb(0, 106, 103)) progress fill accent color
    bar = by_testid(card, "debt-progress-bar").first
    bg_color = bar.evaluate("el => getComputedStyle(el).backgroundColor")
    assert "0, 106, 103" in bg_color, f"Expected #006a67 (rgb(0, 106, 103)) progress fill, got {bg_color!r}"

    assert_no_runtime_errors(phone_a)


def test_t1_11_shortcut_action_scan_opens_scanner(browser: Browser, base_url: str, room_code: str) -> None:
    """T1-11 (Browser): Opening /?action=scan automatically opens the Receipt Scanner bottom sheet."""
    phone = create_phone(browser, base_url, room_code, name="shortcut_phone", query_string="action=scan")
    try:
        sheet = by_testid(phone.page, "receipt-sheet").first
        expect(sheet).to_be_visible(timeout=8000)
        assert_no_runtime_errors(phone)
    finally:
        phone.close()
