# Family Budget — Live Shared Tracker (v2 PWA)

A mobile-first, installable Progressive Web App (PWA) built for couples to track progressive grocery & variable budgets, scan and search receipts, manage monthly bills on a calendar/timeline, pay down debt, and sync live across two phones with end-to-end encryption.

**Live App:** https://innocenttim.github.io/family-budget/

## Quick Start for Two Phones

1. Open the live app on Phone 1: https://innocenttim.github.io/family-budget/
2. Tap **Share** (or open the **Sync** tab and tap **Share Live Link with Partner**) and send the invite link via WhatsApp or SMS.
3. Open that link on Phone 2 — both phones automatically join the same end-to-end encrypted Family Room.
4. Tap the top-right partner pill (or customize names & currency in **Sync**) to set **Who is on THIS phone?**.
5. Install via **Add to Home Screen** (iOS Safari or Android Chrome). Long-press the app icon to jump straight into **Scan Receipt** (`./?action=scan`).

## Key Features

- **5 Monthly KPIs & Quick-Open Home Dashboard:** See Net Monthly Surplus, Total Income, Planned Bills, Paid So Far, and Left to Pay at a glance, with a 1-tap **Scan Receipt** button plus **Add Income** and **Subtract**.
- **Progressive Food & Variable Budgets:** Track groceries and variable spending bit by bit throughout the month with live spent/remaining counters, progress bars, and `On Track` / `Near Limit` / `Over Budget` status pills.
- **Receipt Scanner, OCR & Smart Suggestions:** Capture a photo with the phone camera or paste receipt text. Preprocesses images on-device, runs non-blocking local OCR (Tesseract.js, plus optional device-local BYOK OpenAI/Gemini Vision key), parses Curaçao/XCG receipts (`XCG`, `Cg`, `ANG`, `NAf`, `ƒ`, `$`, OB/BTW tax), learns merchant rules across both phones, and previews progressive budget impact before saving.
- **Searchable Receipt Database:** Search by store, line item, category, or notes; filter by month, category, linked bill, partner, or verified status; sort by date or amount; inspect zoomable receipt images stored in IndexedDB (`fb_media_v1`).
- **Monthly Bills & Dual-View Calendar:** Switch between a Checklist view (with 1-tap paid toggle and Partial Payments), a Monday–Sunday visual Calendar grid, and a Day 1–31 chronological Timeline with `EOM` handling and optional Curaçao bill templates.
- **Debt Payoff Tracker:** Track starting balance, total paid, remaining balance, planned + extra principal payments, and payoff ETA (`DEBT FREE! 🎉`).
- **End-to-End Encrypted Split-Channel Sync & Offline-First SW v2:** State is gzip-compressed and encrypted with AES-256-GCM (`v2:`) before leaving the device. Receipt thumbnails are encrypted separately (`b1:`) and synced over a split channel (built-in MQTT WebSocket or optional private Firebase RTDB) without bloating state JSON or `localStorage`. Service Worker v2 caches the full app shell and modules for reliable offline use.

## Verification & Tests

```bash
node --check js/*.js sw.js
node tests/sync.test.mjs
node --test tests/state-v2.test.mjs tests/receipt-engine.test.mjs
node tests/e2e/run.mjs --all
```
