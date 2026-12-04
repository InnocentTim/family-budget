# Family Budget — Live Shared Tracker

A mobile-first, installable web app (PWA) for two phones to track a shared household budget in real time.

**Live App:** https://innocenttim.github.io/family-budget/

## How to Use Together on Two Phones

1. Open the live link on your phone: https://innocenttim.github.io/family-budget/
2. Tap **Share Link** (or go to the **Sync** tab and tap **Share Live Link with Wife**) and send it to your wife via WhatsApp / SMS.
3. When she opens that link on her phone, both phones join the same end-to-end encrypted Family Room.
4. Set **Who is on THIS phone?** on each phone (tap the top-right name pill or set custom names in **Sync**).
5. Optional: Tap **Add to Home Screen** in Safari (iOS) or Chrome (Android) so it works like a native app.

## Features

- **Real-Time Live Sync:** Every **+ Add** or **− Subtract** appears live on both phones in under a second, with live toast alerts showing what your partner added or spent.
- **End-to-End Encrypted:** All synced data is encrypted on-device with **AES-256-GCM** using your private Family Room Code before leaving the phone.
- **Offline-First & Conflict-Free:** Works offline in stores and automatically merges edits from both phones when back online.
- **Monthly Bills Checklist:** Track recurring bills (Rent, Electricity, Water, Daycare, etc.) and mark them paid together.
- **Debt Payoff Tracker:** Track loan or credit card paydown progress alongside monthly expenses.
- **Optional Private Cloud:** Supports connecting your own Firebase Realtime Database URL in **Sync** settings, plus JSON backup export/import.

## Running Tests

```bash
node tests/sync.test.mjs
```
