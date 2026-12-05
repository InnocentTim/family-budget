"""Resilient UI locator helpers implementing the TEST_INFRA.md § 4 Selector Contract.

Every lookup tries `[data-testid="<id>"]` first and falls back to semantic ARIA roles,
accessible labels, or documented element IDs/classes. Never fakes elements or passes
when the target control is absent.
"""

from __future__ import annotations

from playwright.sync_api import Locator, Page

# Canonical mapping from TEST_INFRA.md § 4: testid -> ordered fallback CSS selectors
SELECTOR_FALLBACKS: dict[str, list[str]] = {
    # Top Bar
    "partner-switcher": ["#user-switch-btn"],
    "active-partner-label": ["#active-user-label"],
    "sync-status-btn": ["#sync-status-btn"],
    "sync-status-label": ["#sync-label"],
    "toast-container": ["#toast-container"],
    # Bottom Nav (5 Tabs)
    "nav-home": ['button.nav-item[data-tab="home"]'],
    "nav-receipts": ['button.nav-item[data-tab="receipts"]'],
    "nav-bills": ['button.nav-item[data-tab="bills"]'],
    "nav-debt": ['button.nav-item[data-tab="debt"]'],
    "nav-sync": ['button.nav-item[data-tab="settings"]', 'button.nav-item[data-tab="sync"]'],
    # Home Tab
    "month-label": ["#month-label"],
    "prev-month-btn": ["#prev-month-btn"],
    "next-month-btn": ["#next-month-btn"],
    "kpi-income": ['[data-kpi="income"]', "#kpi-income"],
    "kpi-planned": ['[data-kpi="planned"]', "#kpi-planned"],
    "kpi-paid": ['[data-kpi="paid"]', "#kpi-paid"],
    "kpi-left": ['[data-kpi="left"]', "#kpi-left"],
    "kpi-surplus": ['[data-kpi="surplus"]', "#kpi-surplus"],
    "btn-scan-receipt": ["#btn-scan-receipt"],
    "btn-add-income": ["#btn-add-income"],
    "btn-sub-expense": ["#btn-sub-expense"],
    "progressive-budgets": ["#progressive-budgets-container", ".progressive-budgets"],
    "budget-card": [".budget-card"],
    "btn-new-budget": ["#btn-new-budget"],
    "budget-spent": [".budget-spent"],
    "budget-remaining": [".budget-remaining"],
    "budget-percent": [".budget-percent"],
    "budget-status": [".budget-status"],
    "budget-bar": [".budget-bar", ".budget-progress-bar"],
    "total-variable-spend": ["#total-variable-spend"],
    "tx-list": ["#tx-list-container"],
    "activity-filters": ["#activity-filters"],
    # Receipt Scanner Sheet
    "receipt-sheet": ['#receipt-sheet-backdrop.open [role="dialog"]', "#receipt-sheet"],
    "scan-mode-photo": ['button[role="tab"]:has-text("Photo")', "#scan-mode-photo"],
    "scan-mode-paste": ['button[role="tab"]:has-text("Paste")', "#scan-mode-paste"],
    "receipt-camera-input": ['input[type="file"][capture]', "#receipt-camera-input"],
    "receipt-file-input": ['input[type="file"][accept*="image"]', "#receipt-file-input"],
    "receipt-paste-input": ["#receipt-paste-input"],
    "btn-parse-receipt-text": ["#btn-parse-receipt-text"],
    "ocr-progress": ["#ocr-progress"],
    "receipt-merchant": ["#receipt-merchant"],
    "receipt-amount": ["#receipt-amount"],
    "receipt-date": ["#receipt-date"],
    "receipt-category": ["#receipt-category"],
    "receipt-budget-select": ["#receipt-budget-select"],
    "receipt-bill-select": ["#receipt-bill-select"],
    "receipt-bill-action": ["#receipt-bill-action"],
    "receipt-notes": ["#receipt-notes"],
    "receipt-suggestions": ["#receipt-suggestions"],
    "suggestion-chip": [".suggestion-chip"],
    "receipt-budget-preview": ["#receipt-budget-preview"],
    "btn-save-receipt": ["#btn-save-receipt"],
    # Receipts DB Tab
    "receipts-search": ["#receipts-search"],
    "receipts-filter-month": ["#receipts-filter-month"],
    "receipts-filter-category": ["#receipts-filter-category"],
    "receipts-filter-bill": ["#receipts-filter-bill"],
    "receipts-filter-partner": ["#receipts-filter-partner"],
    "receipts-filter-verified": ["#receipts-filter-verified"],
    "receipts-sort": ["#receipts-sort"],
    "btn-reset-receipt-filters": ["#btn-reset-receipt-filters"],
    "receipts-list": ["#receipts-list"],
    "receipt-card": [".receipt-card"],
    "receipts-subtotal": ["#receipts-subtotal"],
    "receipts-count": ["#receipts-count"],
    "receipts-empty": ["#receipts-empty", ".receipts-empty"],
    "receipt-detail-modal": ['#receipt-detail-backdrop.open [role="dialog"]', "#receipt-detail-modal"],
    "receipt-detail-img": ["#receipt-detail-img"],
    "btn-edit-receipt": ["#btn-edit-receipt"],
    "btn-delete-receipt": ["#btn-delete-receipt"],
    # Bills Tab
    "bills-planned": ["#bills-planned"],
    "bills-paid": ["#bills-paid"],
    "bills-left": ["#bills-left"],
    "bills-status-badge": ["#bills-status-badge", ".bills-status-badge"],
    "btn-new-bill": ["#btn-new-bill"],
    "bills-view-list": ['[data-bills-view="list"]', "#bills-view-list"],
    "bills-view-calendar": ['[data-bills-view="calendar"]', "#bills-view-calendar"],
    "bills-view-timeline": ['[data-bills-view="timeline"]', "#bills-view-timeline"],
    "bill-card": [".bill-card"],
    "btn-bill-partial-pay": [".btn-bill-partial-pay"],
    "btn-bill-toggle-paid": [".bill-check", ".btn-bill-toggle-paid"],
    "bills-calendar-grid": ["#bills-calendar-grid"],
    "bills-timeline": ["#bills-timeline"],
    # Debt Tab
    "btn-new-debt": ["#btn-new-debt"],
    "debt-card": [".debt-card"],
    "debt-progress-bar": [".debt-progress-bar"],
    "debt-remaining": [".debt-remaining"],
    "debt-eta": [".debt-eta"],
    "btn-debt-log-payment": [".btn-debt-log-payment", "#btn-debt-log-payment"],
    "debt-pay-sheet": ['#debt-pay-sheet-backdrop.open [role="dialog"]', "#debt-pay-sheet"],
    "debt-pay-amount": ["#debt-pay-amount"],
    "debt-pay-extra": ["#debt-pay-extra"],
    "btn-debt-pay-save": ["#btn-debt-pay-save"],
    # Sync & Settings Tab
    "settings-room-code": ["#settings-room-code"],
    "join-room-input": ["#join-room-input"],
    "btn-join-room": ["#btn-join-room"],
    "input-partner1": ["#input-partner1"],
    "input-partner2": ["#input-partner2"],
    "select-this-phone": ["#select-this-phone"],
    "select-currency": ["#select-currency"],
    "btn-save-profile": ["#btn-save-profile"],
    "input-firebase-url": ["#input-firebase-url"],
    "btn-save-firebase": ["#btn-save-firebase"],
    "btn-export-json": ["#btn-export-json"],
    "input-import-json": ["#input-import-json"],
}


def build_selector(testid: str, extra_fallbacks: list[str] | None = None) -> str:
    """Build a Playwright CSS selector union with [data-testid=...] first."""
    parts = [f'[data-testid="{testid}"]']
    for sel in SELECTOR_FALLBACKS.get(testid, []):
        if sel not in parts:
            parts.append(sel)
    if extra_fallbacks:
        for sel in extra_fallbacks:
            if sel not in parts:
                parts.append(sel)
    return ", ".join(parts)


def by_testid(
    root: Page | Locator,
    testid: str,
    *,
    extra_fallbacks: list[str] | None = None,
) -> Locator:
    """Return a Playwright Locator preferring [data-testid="..."] with semantic fallbacks."""
    return root.locator(build_selector(testid, extra_fallbacks=extra_fallbacks))
