"""Opaque-box UI interaction helpers for Family Budget PWA E2E tests.

All helpers drive the rendered PWA strictly through user-visible controls
(clicks, fills, selects, file inputs, tab switches) using the TEST_INFRA.md § 4
Selector Contract. Zero direct state mutation shortcuts.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import date

from playwright.sync_api import Locator, Page, expect

from .browser import open_tab
from .selectors import by_testid


def active_dialog(page: Page) -> Locator:
    """Return the currently open/active modal or bottom-sheet dialog.

    Avoids bare `:visible` dialog selectors, which falsely match closed
    offscreen `.sheet-backdrop[aria-hidden="true"]` containers hidden via CSS
    transform/opacity rather than `display: none`.
    """
    return page.locator(
        '.sheet-backdrop.open [role="dialog"], '
        '.modal-backdrop.open [role="dialog"], '
        '.sheet-backdrop.open, '
        '.modal-backdrop.open, '
        '[role="dialog"][aria-hidden="false"]'
    ).first


def click_modal_submit(modal: Locator) -> None:
    """Click the primary submit button inside an open modal/sheet.

    Checks `button[type="submit"]` FIRST so DOM-order CSS unions can never
    click earlier non-submit buttons such as `+ Add Money` inside `#tx-sheet-backdrop`.
    """
    submit_btn = modal.locator('button[type="submit"]').first
    if submit_btn.count() > 0:
        submit_btn.click()
        return
    fallback_btn = modal.locator(
        'button:has-text("Save"), button:has-text("Create"), '
        'button:has-text("Confirm"), button:has-text("Pay")'
    ).first
    fallback_btn.click()


def assert_bill_fully_paid(
    bill_card: Locator,
    planned_amount: str,
    *,
    prior_remaining: str | None = None,
) -> None:
    """Assert a bill card is genuinely paid in full without false-positive regexes.

    - Verifies `planned_amount` is displayed.
    - Rejects `prior_remaining` if provided (e.g. '150.00' / '180.00' still left unpaid).
    - Uses `(?<!\\d)0\\.00\\b` (never bare `0\\.00` which matches inside '250.00'/'150.00'/'300.00').
    - Verifies explicit paid state via checked/aria-checked/paid class on toggle or card,
      OR explicit completion text (`✅`, `paid in full`, `status: paid`, `overpaid`) —
      NEVER bare `\\bpaid\\b` which falsely matches static `'Paid: 100.00'` labels.
    - Rejects any `'unpaid'`, `'pending'`, or `'⏳'` markers on the card.
    """
    expect(bill_card).to_be_visible()
    expect(bill_card).to_contain_text(planned_amount)
    card_text = bill_card.inner_text()

    if prior_remaining is not None:
        assert not re.search(rf"(?<!\d){re.escape(prior_remaining)}\b", card_text), (
            f"Bill card still shows prior unpaid remaining {prior_remaining!r}: {card_text!r}"
        )

    assert not re.search(r"\bunpaid\b|\bpending\b|⏳", card_text, re.IGNORECASE), (
        f"Bill card still shows unpaid/pending state: {card_text!r}"
    )

    has_zero_remaining = bool(re.search(r"(?<!\d)0\.00\b", card_text))
    has_explicit_paid_text = bool(
        re.search(
            r"✅|\bpaid\s+in\s+full\b|\bstatus\s*[:\-]?\s*paid\b|\boverpaid\b",
            card_text,
            re.IGNORECASE,
        )
    )

    toggle = by_testid(bill_card, "btn-bill-toggle-paid").first
    toggle_is_paid = toggle.count() > 0 and bool(
        toggle.evaluate(
            "e => Boolean(e.checked || e.getAttribute('aria-pressed') === 'true' || "
            "e.getAttribute('aria-checked') === 'true' || e.classList.contains('paid') || "
            "e.classList.contains('checked'))"
        )
    )
    card_has_paid_class = bool(
        bill_card.evaluate(
            "e => Boolean(e.classList.contains('paid') || e.classList.contains('is-paid') || "
            "e.dataset.paid === 'true' || e.dataset.status === 'paid')"
        )
    )

    assert (has_zero_remaining or has_explicit_paid_text) and (
        toggle_is_paid or card_has_paid_class or has_explicit_paid_text
    ), (
        f"Expected bill card to be fully paid (0.00 remaining + checked/paid state or ✅/Paid in full), "
        f"got: {card_text!r} (zero_rem={has_zero_remaining}, explicit_paid={has_explicit_paid_text}, "
        f"toggle_paid={toggle_is_paid}, card_paid_cls={card_has_paid_class})"
    )


def assert_timeline_bill_paid(timeline: Locator, bill_name: str) -> None:
    """Assert that the specific `bill_name` entry in the Bills Timeline shows Paid / ✅ (and NOT Unpaid/Pending).

    Scopes the assertion to the specific row/entry for `bill_name` so other already-paid
    bills in the same timeline cannot satisfy the assertion while `bill_name` is still Pending
    or missing a status badge.
    """
    expect(timeline).to_be_visible()
    expect(timeline).to_contain_text(bill_name)

    row_text = timeline.evaluate(
        r"""(root, name) => {
            const statusRe = /\bpaid\b|\bunpaid\b|\bpending\b|\bpartial\b|✅|⏳/i;
            const rowSelector = [
                'li',
                'tr',
                '[role="listitem"]',
                '[data-testid="bill-card"]',
                '[data-testid="timeline-row"]',
                '[data-testid="timeline-item"]',
                '.timeline-row',
                '.timeline-item',
                '.tl-row',
                '.bill-card',
            ].join(', ');
            const stripMetaRe = /\b(paid|unpaid|pending|partial|status|xcg|ang|usd|eur)\b|✅|⏳|\d+([.,]\d+)?/gi;

            const all = Array.from(root.querySelectorAll('*')).filter(
                el => (el.innerText || '').includes(name)
            );
            if (all.length > 0) {
                all.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
                let node = all[0];

                const rowEl = node.closest(rowSelector);
                if (rowEl && rowEl !== root && root.contains(rowEl)) {
                    return (rowEl.innerText || '').trim();
                }

                while (node && node !== root && !statusRe.test(node.innerText || '')) {
                    if (node.matches(rowSelector)) break;
                    const parent = node.parentElement;
                    if (!parent || parent === root) break;

                    const siblings = Array.from(parent.children).filter(el => el !== node);
                    const parentIsMultiRow = siblings.some(sib => {
                        if (sib.matches(rowSelector)) return true;
                        if (node.children.length > 0 && sib.children.length > 0) return true;
                        const sibText = (sib.innerText || '').trim();
                        if (statusRe.test(sibText)) {
                            const stripped = sibText.replace(stripMetaRe, '').replace(/[^a-zA-Z]+/g, '').trim();
                            if (stripped.length >= 2) return true;
                        }
                        return false;
                    });
                    if (parentIsMultiRow) break;
                    node = parent;
                }
                if (node && node !== root) {
                    return (node.innerText || '').trim();
                }
            }
            const lines = (root.innerText || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            const matched = lines.filter(line => line.includes(name));
            return matched.join(' | ');
        }""",
        bill_name,
    )

    assert bill_name in row_text, f"Could not isolate timeline row for {bill_name!r}; got: {row_text!r}"
    assert not re.search(r"\bunpaid\b|\bpending\b|⏳", row_text, re.IGNORECASE), (
        f"Timeline row for {bill_name!r} still shows Unpaid/Pending: {row_text!r}"
    )
    assert re.search(r"\bpaid\b|✅", row_text, re.IGNORECASE), (
        f"Timeline row for {bill_name!r} does not show Paid / ✅: {row_text!r}"
    )


def select_matching_option(
    select_loc: Locator,
    query: str | re.Pattern[str] | Sequence[str],
    required: bool = True,
) -> bool:
    """Select the first <option> whose value or label matches `query` (str, re.Pattern, or list of substrings)."""
    options = select_loc.locator("option").evaluate_all(
        "els => els.map(e => ({ value: e.value, label: (e.textContent || '').trim() }))"
    )

    def _matches(opt: dict[str, str], q: str | re.Pattern[str]) -> bool:
        if isinstance(q, re.Pattern):
            return bool(q.search(opt["label"]) or q.search(opt["value"]))
        ql = q.lower()
        return opt["value"].lower() == ql or ql in opt["label"].lower() or ql in opt["value"].lower()

    queries: list[str | re.Pattern[str]]
    if isinstance(query, (str, re.Pattern)):
        queries = [query]
    else:
        queries = list(query)

    for opt in options:
        if any(_matches(opt, q) for q in queries):
            select_loc.select_option(opt["value"])
            return True

    if required:
        raise AssertionError(f"No <option> matched {query!r}; available options: {options}")
    return False


def switch_partner(page: Page, target_label: str) -> None:
    """Toggle the top-bar partner switcher until active partner matches `target_label`."""
    label = by_testid(page, "active-partner-label").first
    btn = by_testid(page, "partner-switcher").first
    expect(btn).to_be_visible()
    for _ in range(4):
        current = (label.inner_text() or "").strip().lower()
        if target_label.lower() in current:
            return
        btn.click()
    current = (label.inner_text() or "").strip()
    assert target_label.lower() in current.lower(), f"Failed to switch partner to {target_label!r}, stuck on {current!r}"


def open_receipt_scanner(page: Page) -> Locator:
    """Tap the 1-tap Scan Receipt CTA on Home and return the open receipt sheet dialog."""
    open_tab(page, "home")
    by_testid(page, "btn-scan-receipt").first.click()
    sheet = by_testid(page, "receipt-sheet").first
    expect(sheet).to_be_visible()
    return sheet


def paste_and_parse_receipt(page: Page, raw_text: str) -> Locator:
    """Switch Receipt Scanner to Paste Text mode, fill raw text, and click Parse."""
    sheet = by_testid(page, "receipt-sheet").first
    if not sheet.is_visible():
        sheet = open_receipt_scanner(page)

    paste_tab = by_testid(page, "scan-mode-paste").first
    if paste_tab.count() > 0 and paste_tab.is_visible():
        paste_tab.click()

    paste_input = by_testid(page, "receipt-paste-input").first
    expect(paste_input).to_be_visible()
    paste_input.fill(raw_text)

    parse_btn = by_testid(page, "btn-parse-receipt-text").first
    expect(parse_btn).to_be_visible()
    parse_btn.click()
    return sheet


def upload_receipt_image(page: Page, image_path: str) -> Locator:
    """Upload a receipt image file into the Receipt Scanner file input."""
    sheet = by_testid(page, "receipt-sheet").first
    if not sheet.is_visible():
        sheet = open_receipt_scanner(page)

    photo_tab = by_testid(page, "scan-mode-photo").first
    if photo_tab.count() > 0 and photo_tab.is_visible():
        photo_tab.click()

    file_input = by_testid(page, "receipt-file-input").first
    file_input.set_input_files(image_path)
    return sheet


def save_receipt_from_sheet(
    page: Page,
    *,
    merchant: str | None = None,
    amount: str | float | None = None,
    category: str | None = None,
    notes: str | None = None,
    budget_name: str | None = None,
    bill_name: str | None = None,
    bill_action: str | None = None,
) -> None:
    """Optionally edit review fields in the open Receipt Scanner sheet and click Save."""
    if merchant is not None:
        by_testid(page, "receipt-merchant").first.fill(str(merchant))
    if amount is not None:
        by_testid(page, "receipt-amount").first.fill(str(amount))
    if category is not None:
        cat_sel = by_testid(page, "receipt-category").first
        if cat_sel.count() > 0:
            select_matching_option(cat_sel, category, required=False)
    if budget_name is not None:
        bud_sel = by_testid(page, "receipt-budget-select").first
        if bud_sel.count() > 0:
            select_matching_option(bud_sel, budget_name, required=False)
    if bill_name is not None:
        bill_sel = by_testid(page, "receipt-bill-select").first
        if bill_sel.count() > 0:
            select_matching_option(bill_sel, bill_name, required=False)
    if bill_action is not None:
        act_sel = by_testid(page, "receipt-bill-action").first
        if act_sel.count() > 0 and act_sel.is_visible():
            select_matching_option(act_sel, bill_action, required=False)
    if notes is not None:
        by_testid(page, "receipt-notes").first.fill(notes)

    by_testid(page, "btn-save-receipt").first.click()
    expect(by_testid(page, "receipt-sheet").first).to_be_hidden(timeout=10000)


def add_quick_income(page: Page, amount: float | str, note: str = "Salary") -> None:
    """Log an income transaction via the Home + Add CTA."""
    open_tab(page, "home")
    by_testid(page, "btn-add-income").first.click()
    modal = active_dialog(page)
    expect(modal).to_be_visible()

    amt_input = modal.locator('input[name="amount"], #tx-amount, input[type="number"]').first
    amt_input.fill(str(amount))
    note_input = modal.locator('input[name="note"], #tx-note, input[type="text"]').first
    if note_input.count() > 0 and note_input.is_visible():
        note_input.fill(note)

    click_modal_submit(modal)
    expect(modal).to_be_hidden(timeout=8000)


def add_quick_expense(
    page: Page,
    amount: float | str,
    *,
    category: str = "groceries",
    note: str = "",
) -> None:
    """Log an expense transaction via the Home - Subtract CTA."""
    open_tab(page, "home")
    by_testid(page, "btn-sub-expense").first.click()
    modal = active_dialog(page)
    expect(modal).to_be_visible()

    amt_input = modal.locator('input[name="amount"], #tx-amount, input[type="number"]').first
    amt_input.fill(str(amount))

    cat_sel = modal.locator('select[name="category"], #tx-category, select').first
    if cat_sel.count() > 0 and cat_sel.is_visible():
        select_matching_option(cat_sel, category, required=False)

    note_input = modal.locator('input[name="note"], #tx-note, input[type="text"]').first
    if note and note_input.count() > 0 and note_input.is_visible():
        note_input.fill(note)

    click_modal_submit(modal)
    expect(modal).to_be_hidden(timeout=8000)


def find_food_budget_card(page: Page) -> Locator:
    """Locate the Food / Groceries progressive budget card on the Home tab."""
    open_tab(page, "home")
    cards = by_testid(page, "budget-card")
    expect(cards.first).to_be_visible()
    food = cards.filter(has_text=re.compile(r"food|grocer", re.IGNORECASE)).first
    expect(food).to_be_visible()
    return food


def create_budget(page: Page, name: str, limit: float | str, category: str = "groceries") -> None:
    """Create a progressive budget via the Home tab New Budget CTA."""
    open_tab(page, "home")
    by_testid(page, "btn-new-budget").first.click()
    modal = active_dialog(page)
    expect(modal).to_be_visible()

    name_input = modal.locator('input[name="name"], #budget-name, input[type="text"]').first
    name_input.fill(name)
    limit_input = modal.locator('input[name="monthlyLimit"], input[name="limit"], #budget-limit, input[type="number"]').first
    limit_input.fill(str(limit))

    cat_sel = modal.locator('select[name="category"], #budget-category, select').first
    if cat_sel.count() > 0 and cat_sel.is_visible():
        select_matching_option(cat_sel, category, required=False)

    click_modal_submit(modal)
    expect(modal).to_be_hidden(timeout=8000)


def _parse_month_label(label_text: str) -> tuple[int, int]:
    """Parse month labels like 'December 2026', 'Dec 2026', or '2026-12' into (year, month)."""
    s = label_text.strip()
    m_iso = re.search(r"(\d{4})-(\d{2})", s)
    if m_iso:
        return int(m_iso.group(1)), int(m_iso.group(2))
    months = {
        "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
        "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
    }
    m_word = re.search(r"([A-Za-z]{3,})\s+(\d{4})", s)
    if m_word:
        mon = months.get(m_word.group(1)[:3].lower())
        if mon:
            return int(m_word.group(2)), mon
    today = date.today()
    return today.year, today.month


def navigate_to_month(page: Page, target_year: int, target_month: int) -> None:
    """Step the month switcher using Prev/Next buttons until the target (year, month) is active."""
    label = by_testid(page, "month-label").first
    expect(label).to_be_visible()
    prev_btn = by_testid(page, "prev-month-btn").first
    next_btn = by_testid(page, "next-month-btn").first

    for _ in range(48):
        cur_y, cur_m = _parse_month_label(label.inner_text())
        cur_idx = cur_y * 12 + cur_m
        tgt_idx = target_year * 12 + target_month
        if cur_idx == tgt_idx:
            return
        if cur_idx < tgt_idx:
            next_btn.click()
        else:
            prev_btn.click()

    cur_y, cur_m = _parse_month_label(label.inner_text())
    assert (cur_y, cur_m) == (target_year, target_month), (
        f"Could not navigate to {target_year}-{target_month:02d}; stopped at {cur_y}-{cur_m:02d}"
    )


def add_bill(page: Page, name: str, amount: float | str, due_day: str | int = "EOM") -> None:
    """Add a bill via the Bills tab New Bill CTA."""
    open_tab(page, "bills")
    by_testid(page, "btn-new-bill").first.click()
    modal = active_dialog(page)
    expect(modal).to_be_visible()

    modal.locator('input[name="name"], #bill-name, input[type="text"]').first.fill(name)
    modal.locator('input[name="amount"], #bill-amount, input[type="number"]').first.fill(str(amount))

    due_el = modal.locator('input[name="dueDay"], select[name="dueDay"], #bill-due, #bill-due-day').first
    if due_el.count() > 0 and due_el.is_visible():
        tag = due_el.evaluate("e => e.tagName.toLowerCase()")
        if tag == "select":
            select_matching_option(due_el, str(due_day), required=False)
        else:
            due_el.fill(str(due_day))

    click_modal_submit(modal)
    expect(modal).to_be_hidden(timeout=8000)


def add_debt(page: Page, name: str, starting_balance: float | str, monthly_plan: float | str) -> None:
    """Add a debt via the Debt tab New Debt CTA."""
    open_tab(page, "debt")
    by_testid(page, "btn-new-debt").first.click()
    modal = active_dialog(page)
    expect(modal).to_be_visible()

    modal.locator('input[name="name"], #debt-name, input[type="text"]').first.fill(name)
    num_inputs = modal.locator('input[type="number"]')
    bal_input = modal.locator('input[name="startingBalance"], #debt-starting-balance, #debt-balance').first
    plan_input = modal.locator('input[name="monthlyPlan"], #debt-monthly-plan, #debt-plan').first
    if bal_input.count() > 0:
        bal_input.fill(str(starting_balance))
    else:
        num_inputs.nth(0).fill(str(starting_balance))
    if plan_input.count() > 0:
        plan_input.fill(str(monthly_plan))
    else:
        num_inputs.nth(1).fill(str(monthly_plan))

    click_modal_submit(modal)
    expect(modal).to_be_hidden(timeout=8000)
