"""Tier 3 — Cross-Feature Combinations & Two-Phone Live Sync E2E Tests (T3-01..T3-06).

Verifies multi-feature integration:
- T3-01: Receipt scan -> smart suggestion -> Food progressive budget + KPIs + Receipt DB + txId link
- T3-02: Utility receipts (Pagatinu 120 + 180) -> Elektrisidat bill partial/full pay + Calendar timeline
- T3-03: 2-Phone concurrent edits (Phone A Husband + Phone B Wife) -> live CRDT merge via mock RTDB
- T3-04: Deleting linked receipts recalculates Food progressive budget & Bill status
- T3-05: Merchant-learning rule (Toko Korsou) auto-suggests Food/Groceries on 2nd receipt
- T3-06: 2-Phone split-channel thumbnail sync (zero base64 in state, encrypted thumb on /img/, rendered on Phone B)
"""

from __future__ import annotations

import hashlib
import re
from datetime import date

from playwright.sync_api import Browser, expect

from tests.e2e.helpers.browser import (
    PhoneSession,
    assert_no_runtime_errors,
    connect_phone_to_rtdb,
    create_phone,
    fetch_json,
    inspect_indexeddb_media,
    open_tab,
    parse_money,
    read_app_state,
)
from tests.e2e.helpers.selectors import by_testid
from tests.e2e.helpers.ui_actions import (
    add_bill,
    add_quick_expense,
    assert_bill_fully_paid,
    assert_timeline_bill_paid,
    find_food_budget_card,
    paste_and_parse_receipt,
    save_receipt_from_sheet,
    upload_receipt_image,
)


def _derive_topic_hash(room_code: str) -> str:
    """Replicate crypto.js deriveTopicHash (first 16 bytes hex of SHA-256) for RTDB inspection."""
    normalized = re.sub(r"[^A-Z0-9-]", "", room_code.strip().upper())
    digest = hashlib.sha256(f"family-budget-e2ee-v1:topic:{normalized}".encode("utf-8")).digest()
    return digest[:16].hex()


def _ym() -> str:
    """Return current YYYY-MM string so tests never drift across calendar months."""
    return date.today().strftime("%Y-%m")


def test_t3_01_receipt_to_budget_kpis_receipt_db_and_state_link(phone_a: PhoneSession) -> None:
    """T3-01: Mangusa receipt (115.40) updates Food progressive budget, KPIs, Receipt DB, and txId<->receiptId link."""
    page = phone_a.page
    raw = (
        "MANGUSA SUPERMARKET\n"
        f"{_ym()}-04\n"
        "Kipfilet 45.40\n"
        "Groente 30.00\n"
        "Rijst 40.00\n"
        "TOTAAL XCG 115.40\n"
    )
    paste_and_parse_receipt(page, raw)
    save_receipt_from_sheet(page)

    # 1) Food progressive card updated to 115.40 spent / 584.60 left
    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 115.40) < 0.01
    assert abs(parse_money(by_testid(food, "budget-remaining").first.inner_text()) - 584.60) < 0.01

    # 2) Home Variable Spend reflects 115.40
    assert abs(parse_money(by_testid(page, "total-variable-spend").first.inner_text()) - 115.40) < 0.01

    # 3) Receipts tab lists Mangusa 115.40 and is searchable by item ("Rijst")
    open_tab(page, "receipts")
    by_testid(page, "receipts-search").first.fill("Rijst")
    expect(by_testid(page, "receipt-card")).to_have_count(1)
    expect(by_testid(page, "receipt-card").first).to_contain_text("115.40")

    # 4) localStorage state links receipt.txId <-> tx.receiptId
    state = read_app_state(page, phone_a.room_code)
    assert state is not None
    receipts = [r for r in state.get("receipts", {}).values() if not r.get("deleted")]
    assert len(receipts) == 1
    rcpt = receipts[0]
    tx_id = rcpt.get("txId")
    assert tx_id and tx_id in state.get("transactions", {}), f"Missing linked txId on receipt: {rcpt}"
    assert state["transactions"][tx_id].get("receiptId") == rcpt["id"]

    assert_no_runtime_errors(phone_a)


def test_t3_02_pagatinu_receipts_partial_and_full_bill_link(phone_a: PhoneSession) -> None:
    """T3-02: Two Pagatinu receipts (120 + 180) pay Elektrisidat (300) and flip Calendar EOM from Pending to Paid."""
    page = phone_a.page
    add_bill(page, "Elektrisidat", 300.00, due_day="EOM")

    # 1st Pagatinu receipt: 120.00 (partial)
    ym = _ym()
    paste_and_parse_receipt(page, f"PAGATINU / AQUALECTRA\n{ym}-05\nTOTAL XCG 120.00")
    save_receipt_from_sheet(page, bill_name="Elektrisidat", bill_action="partial")

    open_tab(page, "bills")
    elec_card = by_testid(page, "bill-card").filter(has_text="Elektrisidat").first
    expect(elec_card).to_contain_text("120.00")
    expect(elec_card).to_contain_text("180.00")

    # 2nd Pagatinu receipt: 180.00 -> total 300.00 paid, remaining 0.00 / Paid state
    paste_and_parse_receipt(page, f"PAGATINU / AQUALECTRA\n{ym}-12\nTOTAL XCG 180.00")
    save_receipt_from_sheet(page, bill_name="Elektrisidat", bill_action="partial")

    open_tab(page, "bills")
    elec_card = by_testid(page, "bill-card").filter(has_text="Elektrisidat").first
    assert_bill_fully_paid(elec_card, "300.00", prior_remaining="180.00")

    by_testid(page, "bills-view-timeline").first.click()
    timeline = by_testid(page, "bills-timeline").first
    assert_timeline_bill_paid(timeline, "Elektrisidat")
    assert_no_runtime_errors(phone_a)


def test_t3_03_two_phone_concurrent_crdt_merge(
    browser: Browser,
    base_url: str,
    rtdb_url: str,
    room_code: str,
) -> None:
    """T3-03: Phone A (Husband, 80.00) and Phone B (Wife, 95.00) converge via live CRDT merge to 175.00 spent."""
    phone_a = create_phone(browser, base_url, room_code, name="phone_a", role="partner1", rtdb_url=rtdb_url)
    phone_b = create_phone(browser, base_url, room_code, name="phone_b", role="partner2", rtdb_url=rtdb_url)
    try:
        # Both phones log grocery purchases into the same room
        add_quick_expense(phone_a.page, 80.00, category="groceries", note="Mangusa Phone A")
        add_quick_expense(phone_b.page, 95.00, category="groceries", note="Centrum Phone B")

        # Both phones must converge to 175.00 spent / 525.00 remaining without clobbering either entry
        for phone in (phone_a, phone_b):
            food = find_food_budget_card(phone.page)
            expect(by_testid(food, "budget-spent").first).to_contain_text("175.00", timeout=10000)
            expect(by_testid(food, "budget-remaining").first).to_contain_text("525.00", timeout=10000)
            assert_no_runtime_errors(phone)
    finally:
        phone_a.close()
        phone_b.close()


def test_t3_04_deleting_linked_receipts_recalculates_budget_and_bill(phone_a: PhoneSession) -> None:
    """T3-04: Deleting a Food receipt restores Food budget; deleting a Pagatinu receipt restores Bill remaining."""
    page = phone_a.page
    add_bill(page, "Elektrisidat Del", 200.00, due_day="EOM")

    # Save linked Food receipt (100.00)
    ym = _ym()
    paste_and_parse_receipt(page, f"MANGUSA\n{ym}-04\nTOTAAL XCG 100.00")
    save_receipt_from_sheet(page, merchant="Mangusa Delete Test", amount=100.00, category="groceries")

    # Save linked Pagatinu receipt (120.00)
    paste_and_parse_receipt(page, f"PAGATINU\n{ym}-05\nTOTAL XCG 120.00")
    save_receipt_from_sheet(
        page,
        merchant="Pagatinu Delete Test",
        amount=120.00,
        category="utilities",
        bill_name="Elektrisidat Del",
        bill_action="partial",
    )

    # Confirm initial totals
    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 100.00) < 0.01

    # Delete both receipts via Receipts DB detail modal
    open_tab(page, "receipts")
    for merchant in ("Mangusa Delete Test", "Pagatinu Delete Test"):
        card = by_testid(page, "receipt-card").filter(has_text=merchant).first
        expect(card).to_be_visible()
        card.click()
        modal = by_testid(page, "receipt-detail-modal").first
        expect(modal).to_be_visible()
        by_testid(modal, "btn-delete-receipt").first.click()
        confirm = page.locator('button:has-text("Confirm"), button:has-text("Delete Receipt")').first
        if confirm.count() > 0 and confirm.is_visible():
            confirm.click()
        expect(modal).to_be_hidden()

    # Food budget spent must return to 0.00
    food = find_food_budget_card(page)
    assert abs(parse_money(by_testid(food, "budget-spent").first.inner_text()) - 0.00) < 0.01

    # Elektrisidat Del bill remaining must return to 200.00
    open_tab(page, "bills")
    elec_card = by_testid(page, "bill-card").filter(has_text="Elektrisidat Del").first
    expect(elec_card).to_contain_text("200.00")
    assert_no_runtime_errors(phone_a)


def test_t3_05_merchant_learning_rule_auto_suggests_on_repeat_visit(phone_a: PhoneSession) -> None:
    """T3-05: Overriding unknown store 'Toko Korsou' to Food/Groceries teaches merchantRules for the 2nd receipt."""
    page = phone_a.page

    # 1st receipt from unknown merchant: override to groceries + Food budget
    ym = _ym()
    paste_and_parse_receipt(page, f"TOKO KORSOU\n{ym}-04\nSnacks 35.00\nTOTAAL XCG 35.00")
    save_receipt_from_sheet(page, merchant="Toko Korsou", amount=35.00, category="groceries")

    # 2nd receipt from same merchant: suggester must auto-recommend Food/Groceries without manual override
    paste_and_parse_receipt(page, f"TOKO KORSOU\n{ym}-06\nSnacks 22.00\nTOTAAL XCG 22.00")
    cat_val = by_testid(page, "receipt-category").first.input_value().lower()
    assert "grocer" in cat_val or "food" in cat_val, f"Expected learned Food/Groceries category, got {cat_val!r}"
    assert_no_runtime_errors(phone_a)


def test_t3_06_two_phone_split_channel_thumbnail_sync(
    browser: Browser,
    base_url: str,
    rtdb_url: str,
    room_code: str,
    receipt_images: dict[str, str],
) -> None:
    """T3-06: Phone A uploads receipt photo; RTDB state has zero base64 images, /img/ has encrypted thumb, Phone B renders it."""
    phone_a = create_phone(browser, base_url, room_code, name="phone_a", role="partner1", rtdb_url=rtdb_url)
    phone_b = create_phone(browser, base_url, room_code, name="phone_b", role="partner2", rtdb_url=rtdb_url)
    try:
        upload_receipt_image(phone_a.page, receipt_images["normal_jpg"])
        save_receipt_from_sheet(phone_a.page, merchant="Mangusa Split Sync", amount=64.50, category="groceries")

        # Phone B receives receipt metadata in Receipts DB without reloading
        open_tab(phone_b.page, "receipts")
        card_b = by_testid(phone_b.page, "receipt-card").filter(has_text="Mangusa Split Sync").first
        expect(card_b).to_be_visible(timeout=10000)

        # Open detail modal on Phone B -> lazy-fetches & decrypts thumbnail into Phone B's IndexedDB
        card_b.click()
        modal_b = by_testid(phone_b.page, "receipt-detail-modal").first
        expect(modal_b).to_be_visible()
        img_b = by_testid(modal_b, "receipt-detail-img").first
        expect(img_b).to_be_visible(timeout=10000)

        # Inspect mock RTDB server: state channel must contain ZERO base64 image data, /img/ must hold encrypted thumb
        topic_hash = _derive_topic_hash(room_code)
        state_inspect = fetch_json(f"{rtdb_url}/__inspect/state/{topic_hash}")
        assert state_inspect["exists"] is True
        assert "data:image/" not in str(state_inspect["state"]), "Image data leaked into RTDB state payload!"

        imgs_inspect = fetch_json(f"{rtdb_url}/__inspect/imgs/{topic_hash}")
        assert len(imgs_inspect["receiptIds"]) >= 1, f"Expected encrypted thumbnail on /img/ channel: {imgs_inspect}"

        # Phone B IndexedDB should now cache the decrypted thumbnail locally
        media_b = inspect_indexeddb_media(phone_b.page)
        assert len(media_b.get("receipt_thumb", [])) >= 1, f"Phone B did not cache thumb in IDB: {media_b}"

        assert_no_runtime_errors(phone_a)
        assert_no_runtime_errors(phone_b)
    finally:
        phone_a.close()
        phone_b.close()
