import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CURACAO_MERCHANTS,
  normalizeMerchantKey,
  parseAmountToken,
  parseReceiptText,
} from '../js/receipt-parser.js';
import {
  learnMerchantRule,
  suggestReceiptClassification,
} from '../js/receipt-suggester.js';
import { prepareReceiptImage } from '../js/image-prep.js';
import { runReceiptOcr, terminateOcrWorker } from '../js/ocr.js';

describe('normalizeMerchantKey', () => {
  it('strips accents, punctuation, and whitespace into lowercase alphanumeric keys', () => {
    assert.equal(normalizeMerchantKey('Centrum Supermarkt'), 'centrumsupermarkt');
    assert.equal(normalizeMerchantKey('  Van den Tweel  '), 'vandentweel');
    assert.equal(normalizeMerchantKey("McDonald's"), 'mcdonalds');
    assert.equal(normalizeMerchantKey('Cost-U-Less'), 'costuless');
    assert.equal(normalizeMerchantKey('Botika Saliña'), 'botikasalina');
  });

  it('returns empty string for empty or non-string inputs', () => {
    assert.equal(normalizeMerchantKey(''), '');
    assert.equal(normalizeMerchantKey('   '), '');
    assert.equal(normalizeMerchantKey(null), '');
    assert.equal(normalizeMerchantKey(undefined), '');
    assert.equal(normalizeMerchantKey(12345), '');
  });
});

describe('parseAmountToken', () => {
  it('parses Curaçao and international currency tokens with EU and US decimals', () => {
    assert.equal(parseAmountToken('XCG 45.50'), 45.5);
    assert.equal(parseAmountToken('Cg 12,75'), 12.75);
    assert.equal(parseAmountToken('ANG 1.234,56'), 1234.56);
    assert.equal(parseAmountToken('NAf 89.90'), 89.9);
    assert.equal(parseAmountToken('NAF 15,00'), 15);
    assert.equal(parseAmountToken('ƒ 25,50'), 25.5);
    assert.equal(parseAmountToken('fl. 19.95'), 19.95);
    assert.equal(parseAmountToken('USD 42.00'), 42);
    assert.equal(parseAmountToken('US$ 18.50'), 18.5);
    assert.equal(parseAmountToken('$1,250.75'), 1250.75);
  });

  it('handles Dutch/Curaçao dash-cents and trailing POS tax flags', () => {
    assert.equal(parseAmountToken('NAf. 45,-'), 45);
    assert.equal(parseAmountToken('XCG 120,--'), 120);
    assert.equal(parseAmountToken('ƒ 25,-'), 25);
    assert.equal(parseAmountToken('12,50 A'), 12.5);
    assert.equal(parseAmountToken('14.95 *'), 14.95);
  });

  it('repairs scoped OCR digit typos inside monetary tokens', () => {
    assert.equal(parseAmountToken('XCG 4O.5O'), 40.5);
    assert.equal(parseAmountToken('NAf l2,50'), 12.5);
    assert.equal(parseAmountToken('Cg S9.95'), 59.95);
    assert.equal(parseAmountToken('I23.45'), 123.45);
    assert.equal(parseAmountToken('XCG l2O.SO'), 120.5);
  });

  it('handles leading and trailing minus signs only when allowNegative is true', () => {
    assert.equal(parseAmountToken('-12.50'), null);
    assert.equal(parseAmountToken('2,50-'), null);
    assert.equal(parseAmountToken('-12.50', { allowNegative: true }), -12.5);
    assert.equal(parseAmountToken('2,50-', { allowNegative: true }), -2.5);
  });

  it('rejects non-monetary tokens (dates, times, phones, barcodes, percentages, words)', () => {
    assert.equal(parseAmountToken('14-03-2026'), null);
    assert.equal(parseAmountToken('2026-12-04'), null);
    assert.equal(parseAmountToken('14:35'), null);
    assert.equal(parseAmountToken('+5999-555-1234'), null);
    assert.equal(parseAmountToken('555-1234'), null);
    assert.equal(parseAmountToken('8712345678901'), null);
    assert.equal(parseAmountToken('6%'), null);
    assert.equal(parseAmountToken('9%'), null);
    assert.equal(parseAmountToken('OIL'), null);
    assert.equal(parseAmountToken('SOLO'), null);
    assert.equal(parseAmountToken('192.168.1.1'), null);
    assert.equal(parseAmountToken('1.2.3'), null);
    assert.equal(parseAmountToken(''), null);
    assert.equal(parseAmountToken(null), null);
  });
});

describe('parseReceiptText — Curaçao receipt corpus', () => {
  it('parses Centrum Supermarkt receipt with EU decimals, OB 6%, inline math, and change/cash traps', () => {
    const raw = `
      CENTRUM SUPERMARKT MAHAII
      Kaya Flamboyan 12, Willemstad
      CRIB 102345678  TEL +5999 461-1234
      14-03-2026  16:42
      --------------------------------
      Melk 1L 2 x 5,95 = 11,90 A
      2x Brood Wit         8,50 A
      Kipfilet 1kg        14,95 *
      Kaas Jong           12,10 B
      --------------------------------
      SUBTOTAAL           44,76
      OB 6%                2,69
      TOTAAL              47,45
      CONTANT             50,00
      WISSELGELD           2,55
      TOTAAL ARTIKELEN: 5
      DANK U WEL
    `;

    const parsed = parseReceiptText(raw, { fallbackDate: '2026-12-01' });
    assert.equal(parsed.merchant, 'Centrum Supermarkt');
    assert.equal(parsed.merchantKey, 'centrum');
    assert.equal(parsed.date, '2026-03-14');
    assert.equal(parsed.currency, 'XCG');
    assert.equal(parsed.subtotal, 44.76);
    assert.equal(parsed.tax, 2.69);
    assert.equal(parsed.total, 47.45);
    assert.equal(parsed.signals.merchantSource, 'dictionary');
    assert.equal(parsed.signals.totalSource, 'keyword');
    assert.equal(parsed.signals.dateSource, 'parsed');
    assert.equal(parsed.items.length, 4);
    assert.deepEqual(parsed.items[0], { name: 'Melk 1L', qty: 2, amount: 11.9 });
    assert.deepEqual(parsed.items[1], { name: 'Brood Wit', qty: 2, amount: 8.5 });
    assert.deepEqual(parsed.items[2], { name: 'Kipfilet 1kg', qty: 1, amount: 14.95 });
    assert.deepEqual(parsed.items[3], { name: 'Kaas Jong', qty: 1, amount: 12.1 });
    assert.ok(parsed.confidence >= 0.8);
  });

  it('parses Mangusa Hypermarket with NAf, summed OB 6%+9%, discount/kambio traps, and Dutch month name', () => {
    const raw = `
      MANGUSA HYPERMARKET
      14 mrt 2026
      Aros 2kg            NAf 9,50
      Koffie              NAf 14,00
      Wasmiddel           NAf 22,50
      KORTING                 2,50-
      SUB-TOTAAL          NAf 40,25
      OB 6%               NAf 1,41
      OB 9%               NAf 1,84
      TOTAAL TE BETALEN   NAf 43,50
      KONTANT             NAf 50,00
      KAMBIO              NAf 6,50
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Mangusa');
    assert.equal(parsed.merchantKey, 'mangusa');
    assert.equal(parsed.date, '2026-03-14');
    assert.equal(parsed.currency, 'XCG');
    assert.equal(parsed.subtotal, 40.25);
    assert.equal(parsed.tax, 3.25);
    assert.equal(parsed.total, 43.5);
    assert.equal(parsed.signals.taxLinesFound, 2);
  });

  it('parses Aqualectra / Pagatinu prepaid electricity receipt', () => {
    const raw = `
      AQUALECTRA PAGATINU
      Date: 2026-12-04
      Prepaid Electricity Token
      Amount Due: XCG 75.00
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Aqualectra');
    assert.equal(parsed.date, '2026-12-04');
    assert.equal(parsed.currency, 'XCG');
    assert.equal(parsed.total, 75);
  });

  it('parses Botika Saliña with ƒ symbol and PIN fallback ignoring masked card digits', () => {
    const raw = `
      Botika Saliña
      05/12/2026
      Paracetamol 500mg     ƒ 12,50
      Vitamine C            ƒ 18,00
      PIN VISA **** 4321    ƒ 30,50
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Botika Saliña');
    assert.equal(parsed.merchantKey, 'botikasalina');
    assert.equal(parsed.date, '2026-12-05');
    assert.equal(parsed.currency, 'XCG');
    assert.equal(parsed.total, 30.5);
    assert.equal(parsed.signals.totalSource, 'payment');
    assert.equal(parsed.items.length, 2);
  });

  it('parses Kooyman hardware receipt with TOTAAL INCL. OB 9% and ignores CRIB/KVK metadata', () => {
    const raw = `
      KOOYMAN MEGASTORE
      KVK 98765  BON #004521
      02-12-2026
      Verf Wit 5L          Cg 89,00
      LED Lamp             Cg 21,00
      OB 9%                Cg  9,08
      TOTAAL INCL. OB 9%   Cg 110,00
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Kooyman');
    assert.equal(parsed.merchantKey, 'kooyman');
    assert.equal(parsed.currency, 'XCG');
    assert.equal(parsed.tax, 9.08);
    assert.equal(parsed.total, 110);
  });

  it('parses Shell fuel receipt with MAESTRO fallback', () => {
    const raw = `
      SHELL RIO CANARIO
      2026-12-03
      SUPER 95 UNLEADED   NAf 65.00
      MAESTRO             NAf 65.00
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Shell');
    assert.equal(parsed.merchantKey, 'shell');
    assert.equal(parsed.total, 65);
    assert.equal(parsed.signals.totalSource, 'payment');
  });

  it('parses Panaderia receipt via bottom-40% fallback when no total/payment keyword exists', () => {
    const raw = `
      Panaderia Del Pueblo
      03-12-2026
      Brood                Cg 5,50
      3 Pastechi           Cg 9,00
      Cg 14,50
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Panaderia Del Pueblo');
    assert.equal(parsed.merchantKey, 'panaderiadelpueblo');
    assert.equal(parsed.total, 14.5);
    assert.equal(parsed.signals.totalSource, 'fallback');
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[1].qty, 3);
  });

  it('parses Flow Curaçao telecom receipt and preserves XCG over USD EQUIV line', () => {
    const raw = `
      FLOW CURACAO
      2026-12-01
      Fiber Internet Monthly   XCG 129.00
      TOTAL                    XCG 129.00
      USD EQUIV: $ 72.47
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Flow');
    assert.equal(parsed.currency, 'XCG');
    assert.equal(parsed.total, 129);
  });

  it('parses USD receipt and MM/DD/YYYY date when day > 12', () => {
    const raw = `
      ONLINE STORE USA
      12/18/2026
      USB-C Cable         $ 19.99
      Power Adapter       $ 30.00
      GRAND TOTAL       USD 49.99
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'ONLINE STORE USA');
    assert.equal(parsed.currency, 'USD');
    assert.equal(parsed.date, '2026-12-18');
    assert.equal(parsed.total, 49.99);
  });

  it('parses noisy OCR receipt with mangled digits and wrapped total on next line', () => {
    const raw = `
      VREUGDENHIL SUPERMARKET
      04-12-2026
      Groceries           XCG l2O.SO
      TOTAAL
      XCG l2O.SO
    `;

    const parsed = parseReceiptText(raw);
    assert.equal(parsed.merchant, 'Vreugdenhil Supermarket');
    assert.equal(parsed.total, 120.5);
    assert.equal(parsed.signals.totalSource, 'keyword');
  });

  it('handles empty, whitespace, and gibberish inputs safely', () => {
    const empty = parseReceiptText('', { fallbackDate: '2026-12-04' });
    assert.equal(empty.total, null);
    assert.deepEqual(empty.items, []);
    assert.equal(empty.confidence, 0);
    assert.equal(empty.date, '2026-12-04');

    const gibberish = parseReceiptText('###\n***\n---', { fallbackDate: '2026-12-04' });
    assert.equal(gibberish.total, null);
    assert.equal(gibberish.merchant, '');
    assert.equal(gibberish.confidence, 0);
    assert.equal(gibberish.date, '2026-12-04');
  });

  it('exports a non-empty CURACAO_MERCHANTS dictionary', () => {
    assert.ok(Array.isArray(CURACAO_MERCHANTS) && CURACAO_MERCHANTS.length >= 25);
  });
});

describe('suggestReceiptClassification & learnMerchantRule', () => {
  const baseState = () => ({
    version: 2,
    settings: { currency: 'XCG', partner1: 'Husband', partner2: 'Wife', updatedAt: 1 },
    budgets: {
      bud_food: {
        id: 'bud_food',
        name: 'Food & Variable',
        category: 'groceries',
        monthlyLimit: 700,
        icon: '🛒',
        deleted: false,
      },
    },
    bills: {
      bill_elec: {
        id: 'bill_elec',
        name: 'Aqualectra / Pagatinu',
        category: 'bills',
        amount: 250,
        dueDay: 15,
        paidMonths: {},
        deleted: false,
      },
      bill_flow: {
        id: 'bill_flow',
        name: 'Flow Internet',
        category: 'bills',
        amount: 129,
        dueDay: 10,
        paidMonths: {},
        deleted: false,
      },
      bill_paid: {
        id: 'bill_paid',
        name: 'Selikor Garbage',
        category: 'bills',
        amount: 45,
        dueDay: 5,
        paidMonths: { '2026-12': true },
        deleted: false,
      },
      bill_deleted: {
        id: 'bill_deleted',
        name: 'Digicel Old',
        category: 'bills',
        amount: 80,
        dueDay: 20,
        paidMonths: {},
        deleted: true,
      },
    },
    transactions: {},
    receipts: {},
    merchantRules: {},
  });

  it('classifies Curaçao merchants and EN/NL/PAP line items via Tier 2', () => {
    const state = baseState();

    assert.equal(
      suggestReceiptClassification({ merchant: 'Centrum Supermarkt', merchantKey: 'centrum', total: 50, items: [] }, state, '2026-12').category,
      'groceries'
    );
    assert.equal(
      suggestReceiptClassification({ merchant: 'Botika Saliña', merchantKey: 'botikasalina', total: 30, items: [{ name: 'Paracetamol', qty: 1, amount: 12 }] }, state, '2026-12').category,
      'health'
    );
    assert.equal(
      suggestReceiptClassification({ merchant: 'Shell', merchantKey: 'shell', total: 65, items: [{ name: 'Super 95', qty: 1, amount: 65 }] }, state, '2026-12').category,
      'fuel'
    );
    assert.equal(
      suggestReceiptClassification({ merchant: 'Kooyman', merchantKey: 'kooyman', total: 110, items: [] }, state, '2026-12').category,
      'household'
    );
    assert.equal(
      suggestReceiptClassification({ merchant: 'Truki Pan', merchantKey: 'trukipan', total: 22, items: [] }, state, '2026-12').category,
      'dining'
    );
    assert.equal(
      suggestReceiptClassification({ merchant: 'Omni', merchantKey: 'omni', total: 200, items: [] }, state, '2026-12').category,
      'debt'
    );

    const unknownKids = suggestReceiptClassification(
      {
        merchant: 'Local Mini Mart',
        merchantKey: 'localminimart',
        total: 85,
        items: [
          { name: 'Pampers Size 3', qty: 1, amount: 45 },
          { name: 'Enfamil Formula', qty: 1, amount: 40 },
        ],
      },
      state,
      '2026-12'
    );
    assert.equal(unknownKids.category, 'kids');
    assert.ok(unknownKids.confidence >= 0.72);
  });

  it('learns and applies Tier 1 merchantRules overrides and ignores deleted rules', () => {
    const state = baseState();
    state.budgets.bud_kids = {
      id: 'bud_kids',
      name: 'Baby & Kids',
      category: 'kids',
      monthlyLimit: 300,
      deleted: false,
    };

    const rule = learnMerchantRule(state, {
      merchantKey: 'mangusa',
      merchantName: 'Mangusa',
      category: 'kids',
      budgetId: 'bud_kids',
      now: 1700000000000,
    });
    assert.equal(rule.id, 'mangusa');
    assert.equal(state.merchantRules.mangusa.category, 'kids');

    const suggested = suggestReceiptClassification(
      { merchant: 'Mangusa', merchantKey: 'mangusa', total: 60, items: [] },
      state,
      '2026-12'
    );
    assert.equal(suggested.category, 'kids');
    assert.equal(suggested.budgetId, 'bud_kids');
    assert.ok(suggested.confidence >= 0.95);

    // Deleted rule must be ignored and fall back to Curaçao dictionary (groceries)
    state.merchantRules.mangusa.deleted = true;
    const afterDelete = suggestReceiptClassification(
      { merchant: 'Mangusa', merchantKey: 'mangusa', total: 60, items: [] },
      state,
      '2026-12'
    );
    assert.equal(afterDelete.category, 'groceries');
  });

  it('uses non-deleted receipt history when no explicit merchantRule exists', () => {
    const state = baseState();
    state.receipts.rec_1 = {
      id: 'rec_1',
      merchant: 'Corner Shop',
      merchantKey: 'cornershop',
      category: 'household',
      updatedAt: 2000,
      deleted: false,
    };
    state.receipts.rec_deleted = {
      id: 'rec_deleted',
      merchant: 'Corner Shop',
      merchantKey: 'cornershop',
      category: 'dining',
      updatedAt: 9000,
      deleted: true,
    };

    const res = suggestReceiptClassification(
      { merchant: 'Corner Shop', merchantKey: 'cornershop', total: 25, items: [] },
      state,
      '2026-12'
    );
    assert.equal(res.category, 'household');
    assert.equal(res.confidence, 0.92);
  });

  it('computes progressive budget preview transitions (on_track -> near_limit -> over_budget) and ignores deleted/other-month txs', () => {
    const state = baseState();
    state.transactions = {
      tx_other_month: {
        id: 'tx_other_month',
        type: 'expense',
        amount: 500,
        category: 'groceries',
        budgetId: 'bud_food',
        date: '2026-11-28',
        deleted: false,
      },
      tx_deleted: {
        id: 'tx_deleted',
        type: 'expense',
        amount: 400,
        category: 'groceries',
        budgetId: 'bud_food',
        date: '2026-12-01',
        deleted: true,
      },
    };

    // 0 + 200 = 200 / 700 -> on_track
    const s1 = suggestReceiptClassification(
      { merchant: 'Centrum Supermarkt', merchantKey: 'centrum', total: 200, date: '2026-12-04', items: [] },
      state,
      '2026-12'
    );
    assert.deepEqual(s1.budgetPreview, {
      name: 'Food & Variable',
      limit: 700,
      currentSpent: 0,
      afterSpent: 200,
      afterRemaining: 500,
      afterStatus: 'on_track',
    });

    // 450 + 150 = 600 / 700 (85.7%) -> near_limit
    state.transactions.tx_dec_1 = {
      id: 'tx_dec_1',
      type: 'expense',
      amount: 450,
      category: 'groceries',
      budgetId: 'bud_food',
      date: '2026-12-02',
      deleted: false,
    };
    const s2 = suggestReceiptClassification(
      { merchant: 'Centrum Supermarkt', merchantKey: 'centrum', total: 150, date: '2026-12-04', items: [] },
      state,
      '2026-12'
    );
    assert.equal(s2.budgetPreview.currentSpent, 450);
    assert.equal(s2.budgetPreview.afterSpent, 600);
    assert.equal(s2.budgetPreview.afterRemaining, 100);
    assert.equal(s2.budgetPreview.afterStatus, 'near_limit');

    // 620 + 110 = 730 / 700 -> over_budget (-30)
    state.transactions.tx_dec_2 = {
      id: 'tx_dec_2',
      type: 'expense',
      amount: 170,
      category: 'groceries',
      date: '2026-12-03',
      deleted: false,
    };
    const s3 = suggestReceiptClassification(
      { merchant: 'Centrum Supermarkt', merchantKey: 'centrum', total: 110, date: '2026-12-04', items: [] },
      state,
      '2026-12'
    );
    assert.equal(s3.budgetPreview.currentSpent, 620);
    assert.equal(s3.budgetPreview.afterSpent, 730);
    assert.equal(s3.budgetPreview.afterRemaining, -30);
    assert.equal(s3.budgetPreview.afterStatus, 'over_budget');
  });

  it('matches unpaid and partial recurring bills accurately (partial vs full vs none)', () => {
    const state = baseState();

    // 1. Pagatinu 75 XCG against unpaid 250 XCG Aqualectra/Pagatinu bill -> partial
    const p1 = suggestReceiptClassification(
      { merchant: 'Pagatinu', merchantKey: 'pagatinu', total: 75, date: '2026-12-04', items: [] },
      state,
      '2026-12'
    );
    assert.equal(p1.billId, 'bill_elec');
    assert.equal(p1.billAction, 'partial');

    // 2. After 75 XCG linked tx is recorded, remaining is 175 -> 175 XCG receipt is full
    state.transactions.tx_pag_1 = {
      id: 'tx_pag_1',
      type: 'expense',
      amount: 75,
      category: 'bills',
      billId: 'bill_elec',
      date: '2026-12-04',
      deleted: false,
    };
    const p2 = suggestReceiptClassification(
      { merchant: 'Pagatinu', merchantKey: 'pagatinu', total: 175, date: '2026-12-10', items: [] },
      state,
      '2026-12'
    );
    assert.equal(p2.billId, 'bill_elec');
    assert.equal(p2.billAction, 'full');

    // 3. Flow 129 XCG against 129 XCG Flow bill -> full
    const flow = suggestReceiptClassification(
      { merchant: 'Flow', merchantKey: 'flow', total: 129, date: '2026-12-04', items: [] },
      state,
      '2026-12'
    );
    assert.equal(flow.billId, 'bill_flow');
    assert.equal(flow.billAction, 'full');

    // 4. Already-paid Selikor bill -> none
    const paid = suggestReceiptClassification(
      { merchant: 'Selikor', merchantKey: 'selikor', total: 45, date: '2026-12-04', items: [] },
      state,
      '2026-12'
    );
    assert.equal(paid.billId, null);
    assert.equal(paid.billAction, 'none');

    // 5. Deleted Digicel bill -> none
    const del = suggestReceiptClassification(
      { merchant: 'Digicel', merchantKey: 'digicel', total: 80, date: '2026-12-04', items: [] },
      state,
      '2026-12'
    );
    assert.equal(del.billId, null);
    assert.equal(del.billAction, 'none');
  });

  it('handles null/undefined state and missing total gracefully', () => {
    const res = suggestReceiptClassification({ merchant: '', total: null, items: [] }, null, '2026-12');
    assert.equal(res.category, 'other');
    assert.equal(res.budgetId, null);
    assert.equal(res.billId, null);
    assert.equal(res.billAction, 'none');
    assert.equal(res.budgetPreview, null);
    assert.ok(Array.isArray(res.candidates) && res.candidates.length >= 1);
  });
});

describe('image-prep.js & ocr.js module guards', () => {
  it('validates invalid inputs cleanly without browser DOM', async () => {
    await assert.rejects(() => prepareReceiptImage(null), TypeError);
    await assert.rejects(() => prepareReceiptImage({ size: 0, slice() {} }), /empty/i);
    await assert.rejects(() => runReceiptOcr(null), TypeError);
    await assert.rejects(
      () => runReceiptOcr({ arrayBuffer: async () => new Uint8Array([1, 2]).buffer, type: 'image/jpeg' }, { byokConfig: { provider: 'invalid', apiKey: 'test-key' } }),
      /Unsupported Vision API provider/i
    );
    await terminateOcrWorker();
  });
});

describe('Regression tests — Challenger 1 defects & alias polish', () => {
  it('Defect 1: USD EQUIV / EQUIVALENT on Curaçao receipt without explicit XCG keeps currency XCG', () => {
    const r1 = parseReceiptText(
      'CENTRUM SUPERMARKT\n15 okt 2026\nMelk 1L 5,95\nTOTAAL 52,85\nUSD EQUIV 29.69'
    );
    assert.equal(r1.currency, 'XCG');
    assert.equal(r1.total, 52.85);
    assert.equal(r1.date, '2026-10-15');

    const r2 = parseReceiptText(
      'MANGUSA\n10-05-2026\nOB 6% 1,80\nTOTAAL 31,80\nEQUIVALENT USD $ 17.86'
    );
    assert.equal(r2.currency, 'XCG');
    assert.equal(r2.total, 31.8);
    assert.equal(r2.tax, 1.8);
  });

  it('Defect 2: TOTAL TAX / TOTAAL OB / TOTAAL BTW does not overwrite grand total and avoids double-counting tax', () => {
    const r1 = parseReceiptText(
      'COST-U-LESS\n03-04-2026\nSUBTOTAL 45.00\nTOTAL 48.30\nTOTAL TAX 3.30'
    );
    assert.equal(r1.total, 48.3);
    assert.equal(r1.tax, 3.3);
    assert.equal(r1.subtotal, 45);

    const r2 = parseReceiptText(
      'CENTRUM SUPERMARKT\n14-03-2026\nTOTAAL 26,95\nTOTAAL OB 1,95'
    );
    assert.equal(r2.total, 26.95);
    assert.equal(r2.tax, 1.95);

    const r3 = parseReceiptText(
      'MANGUSA\n14-03-2026\nOB 6% 1,00\nOB 9% 0,95\nTOTAAL OB 1,95\nTOTAAL 26,95'
    );
    assert.equal(r3.total, 26.95);
    assert.equal(r3.tax, 1.95);

    const r4 = parseReceiptText(
      'KOOYMAN\n14-03-2026\nTOTAAL BTW 2,40\nTOTAAL INCL. OB 52,85'
    );
    assert.equal(r4.total, 52.85);
    assert.equal(r4.tax, 2.4);
  });

  it('Defect 3: lines ending in trailing-minus or leading-minus discounts are skipped, not parsed leftward', () => {
    // Exact Challenger 1 reproduction: ACTIE 1.50 2,50- must NOT emit { name: 'ACTIE', amount: 1.5 }
    const repro = parseReceiptText(
      'CENTRUM SUPERMARKT\n18-09-2026\nKipfilet 15,00\nACTIE 1.50 2,50-\nTOTAAL 12,50'
    );
    assert.equal(repro.total, 12.5);
    assert.equal(repro.items.some((it) => /actie/i.test(it.name)), false);

    // Multi-item receipt with trailing-minus, leading-minus, and detached-minus discount lines
    const r1 = parseReceiptText(
      'CENTRUM SUPERMARKT\n18-09-2026\nKipfilet 15,00\nBrood Wit 5,00\nACTIE 1.50 2,50-\nPROMO 1.25 -1.25\nVOORDEEL 2.00 - 0.50\nTOTAAL 15,75'
    );
    assert.equal(r1.total, 15.75);
    assert.equal(r1.items.length, 2);
    assert.deepEqual(r1.items[0], { name: 'Kipfilet', qty: 1, amount: 15 });
    assert.deepEqual(r1.items[1], { name: 'Brood Wit', qty: 1, amount: 5 });
  });

  it('Defect 4: already-paid merchant bill does NOT fall through to Priority 4 and hijack an unrelated unpaid bill', () => {
    const state = {
      bills: {
        b_flow: {
          id: 'b_flow',
          name: 'Flow Internet',
          category: 'bills',
          amount: 150,
          paidMonths: { '2026-03': true },
          deleted: false,
        },
        b_aqua: {
          id: 'b_aqua',
          name: 'Aqualectra',
          category: 'bills',
          amount: 250,
          paidMonths: {},
          deleted: false,
        },
      },
      transactions: {
        t1: {
          id: 't1',
          type: 'expense',
          amount: 100,
          category: 'bills',
          billId: 'b_aqua',
          date: '2026-03-02',
          deleted: false,
        },
      },
      budgets: {},
      merchantRules: {},
      receipts: {},
    };

    // Priority 3 match on already-paid Flow bill must return none (not hijack b_aqua)
    const s1 = suggestReceiptClassification(
      { merchant: 'Flow', total: 150, date: '2026-03-15' },
      state,
      '2026-03'
    );
    assert.equal(s1.billId, null);
    assert.equal(s1.billAction, 'none');

    // Priority 1 explicit merchant rule pointing to already-paid Flow bill must also return none
    state.merchantRules.flow = {
      id: 'flow',
      merchantKey: 'flow',
      merchantName: 'Flow',
      category: 'bills',
      billId: 'b_flow',
      deleted: false,
    };
    const s2 = suggestReceiptClassification(
      { merchant: 'Flow', merchantKey: 'flow', total: 150, date: '2026-03-15' },
      state,
      '2026-03'
    );
    assert.equal(s2.billId, null);
    assert.equal(s2.billAction, 'none');
  });

  it('Defect 5: billNameMatchesMerchant does not false-positive short tokens like car -> carrefour', () => {
    const state = {
      bills: {
        bill_car: {
          id: 'bill_car',
          name: 'Car Insurance',
          category: 'bills',
          amount: 180,
          paidMonths: {},
          deleted: false,
        },
      },
      transactions: {},
      budgets: {},
      merchantRules: {},
      receipts: {},
    };

    const s = suggestReceiptClassification(
      { merchant: 'Carrefour Market', merchantKey: 'carrefour', total: 65, date: '2026-03-15' },
      state,
      '2026-03'
    );
    assert.equal(s.category, 'groceries');
    assert.equal(s.billId, null);
    assert.equal(s.billAction, 'none');
  });

  it('Defect 6: Object.prototype keys (constructor, toString, valueOf, __proto__) never match rules/budgets/bills', () => {
    const emptyState = {
      merchantRules: {},
      budgets: {},
      bills: {},
      transactions: {},
      receipts: {},
    };

    for (const key of ['constructor', 'toString', 'valueOf', '__proto__']) {
      const s = suggestReceiptClassification(
        { merchant: `${key} Hardware`, merchantKey: key, total: 40, date: '2026-03-15' },
        emptyState,
        '2026-03'
      );
      assert.equal(s.category, 'household');
      assert.equal(s.candidates[0].source, 'keyword_classifier');
      assert.notEqual(s.candidates[0].source, 'merchant_rule');
    }
  });

  it('Defect 7: exact 75% budget boundary pairs evaluate to near_limit without IEEE-754 underflow', () => {
    const pairs = [
      [0.20, 0.15],
      [0.40, 0.30],
      [0.56, 0.42],
      [100.0, 75.0],
    ];
    for (const [limit, spent] of pairs) {
      const state = {
        budgets: {
          b1: { id: 'b1', name: 'Groceries', category: 'groceries', monthlyLimit: limit, deleted: false },
        },
        transactions: {},
        bills: {},
        merchantRules: {},
        receipts: {},
      };
      const s = suggestReceiptClassification(
        { merchant: 'Centrum', total: spent, date: '2026-03-10' },
        state,
        '2026-03'
      );
      assert.equal(s.budgetPreview.afterStatus, 'near_limit', `Expected near_limit for ${spent}/${limit}`);
    }
  });

  it('Defect 8: non-finite parsedReceipt.total (Infinity, -Infinity, NaN) falls back cleanly to 0', () => {
    const state = {
      budgets: {
        b1: { id: 'b1', name: 'Food', category: 'groceries', monthlyLimit: 500, deleted: false },
      },
      transactions: {},
      bills: {},
      merchantRules: {},
      receipts: {},
    };

    for (const badTotal of [Infinity, -Infinity, Number.NaN]) {
      const s = suggestReceiptClassification(
        { merchant: 'Centrum', total: badTotal, date: '2026-03-10' },
        state,
        '2026-03'
      );
      assert.equal(s.budgetPreview.afterSpent, 0);
      assert.equal(s.budgetPreview.afterRemaining, 500);
      assert.equal(s.budgetPreview.afterStatus, 'on_track');
    }
  });

  it('Alias polish: telecom, subscriptions map to bills and childcare maps to kids', () => {
    const state = {
      budgets: {
        b_kids: { id: 'b_kids', name: 'Childcare & Kids', category: 'childcare', monthlyLimit: 400, deleted: false },
      },
      bills: {
        b_tel: { id: 'b_tel', name: 'Fiber Package', category: 'telecom', amount: 120, paidMonths: {}, deleted: false },
        b_sub: { id: 'b_sub', name: 'Streaming Plan', category: 'subscriptions', amount: 30, paidMonths: {}, deleted: false },
      },
      transactions: {},
      merchantRules: {},
      receipts: {},
    };

    const sKids = suggestReceiptClassification(
      { merchant: 'Baby World', total: 100, date: '2026-03-10' },
      state,
      '2026-03'
    );
    assert.equal(sKids.category, 'kids');
    assert.equal(sKids.budgetId, 'b_kids');

    const sTel = suggestReceiptClassification(
      { merchant: 'Flow', total: 120, date: '2026-03-10' },
      state,
      '2026-03'
    );
    assert.equal(sTel.category, 'bills');
    assert.equal(sTel.billId, 'b_tel');
    assert.equal(sTel.billAction, 'full');

    const sSub = suggestReceiptClassification(
      { merchant: 'Digicel', total: 30, date: '2026-03-10' },
      state,
      '2026-03'
    );
    assert.equal(sSub.category, 'bills');
    assert.equal(sSub.billId, 'b_sub');
    assert.equal(sSub.billAction, 'full');
  });
});

describe('Regression tests — Challenger 3 defects (B.T.W. boundaries & negative currency)', () => {
  it('Defect 1: TOTAAL B.T.W. sets tax without overwriting total, standalone B.T.W. sets tax, and TOTAAL INCL. B.T.W. stays grand total', () => {
    const r1 = parseReceiptText(
      'KOOPMAN STORE\n14-05-2026\nVerf 50,00\nTOTAAL 54,50\nTOTAAL B.T.W. 4,50'
    );
    assert.equal(r1.total, 54.5);
    assert.equal(r1.tax, 4.5);

    const r2 = parseReceiptText(
      'KOOPMAN STORE\n14-05-2026\nVerf 50,00\nB.T.W. 4,50\nTOTAAL 54,50'
    );
    assert.equal(r2.total, 54.5);
    assert.equal(r2.tax, 4.5);

    const r3 = parseReceiptText(
      'KOOPMAN STORE\n14-05-2026\nVerf 50,00\nB.T.W. 4,50\nTOTAAL INCL. B.T.W. 54,50'
    );
    assert.equal(r3.total, 54.5);
    assert.equal(r3.tax, 4.5);
  });

  it('Defect 2: parseAmountToken handles leading/trailing minus before and after currency prefixes', () => {
    assert.equal(parseAmountToken('-$5.00', { allowNegative: true }), -5);
    assert.equal(parseAmountToken('-XCG 1,50', { allowNegative: true }), -1.5);
    assert.equal(parseAmountToken('- XCG 1,50', { allowNegative: true }), -1.5);
    assert.equal(parseAmountToken('-NAf 2,50', { allowNegative: true }), -2.5);
    assert.equal(parseAmountToken('XCG -1,50', { allowNegative: true }), -1.5);
    assert.equal(parseAmountToken('$ -5.00', { allowNegative: true }), -5);
    assert.equal(parseAmountToken('XCG 1,50-', { allowNegative: true }), -1.5);

    // Rejected when allowNegative is false or omitted
    assert.equal(parseAmountToken('-$5.00'), null);
    assert.equal(parseAmountToken('-XCG 1,50'), null);
    assert.equal(parseAmountToken('- XCG 1,50', { allowNegative: false }), null);
    assert.equal(parseAmountToken('-NAf 2,50', { allowNegative: false }), null);
    assert.equal(parseAmountToken('XCG -1,50'), null);
    assert.equal(parseAmountToken('XCG 1,50-'), null);

    // Double minus is always rejected
    assert.equal(parseAmountToken('--5.00', { allowNegative: true }), null);
    assert.equal(parseAmountToken('-XCG -1,50', { allowNegative: true }), null);
    assert.equal(parseAmountToken('-1,50-', { allowNegative: true }), null);
  });

  it('Defect 2: negative-currency discount lines (PROMO -XCG, DISCOUNT -$, KORTING -NAf) are not emitted as positive items', () => {
    const r = parseReceiptText(
      'CENTRUM\n10-05-2026\nMelk 5,00\nBrood 5,00\nPROMO 1.00 -XCG 1,50\nACTIE 2.00 - XCG 0,50\nVOORDEEL -$5.00\nDISCOUNT -$5.00\nKORTING -NAf 2,50\nTOTAAL 8,50'
    );
    assert.equal(r.total, 8.5);
    assert.deepEqual(r.items, [
      { name: 'Melk', qty: 1, amount: 5 },
      { name: 'Brood', qty: 1, amount: 5 },
    ]);
  });
});

describe('Regression tests — Challenger 5 defects (label-value dash separator & VAT/OB registration metadata)', () => {
  it('Defect 1: detached dash before currency acts as label-to-value separator for SUBTOTAL/OB/TOTAAL while keeping attached negative skip and discount item skip', () => {
    const r1 = parseReceiptText(
      'CENTRUM\n14-05-2026\nMelk 45,00\nSUBTOTAL - XCG 45,00\nOB 6% - XCG 2,70\nTOTAAL - XCG 47,70'
    );
    assert.equal(r1.total, 47.7);
    assert.equal(r1.subtotal, 45);
    assert.equal(r1.tax, 2.7);
    assert.equal(r1.signals.totalSource, 'keyword');

    const rUsd = parseReceiptText(
      'SHOP USA\n14-05-2026\nItem 25.00\nTOTAL - $ 25.00'
    );
    assert.equal(rUsd.total, 25);
    assert.equal(rUsd.signals.totalSource, 'keyword');

    // Attached negative currency is still skipped when allowNegative is false
    const r2 = parseReceiptText(
      'CENTRUM\n14-05-2026\nMelk 50,00\nTOTAAL 50,00 -XCG 5,00'
    );
    assert.equal(r2.total, 50);

    // Detached negative currency is still recognized and skipped in line items (allowNegative: true)
    const r3 = parseReceiptText(
      'CENTRUM\n14-05-2026\nMelk 5,00\nBrood 5,00\nACTIE 2.00 - XCG 0,50\nTOTAAL 9,50'
    );
    assert.equal(r3.total, 9.5);
    assert.deepEqual(r3.items, [
      { name: 'Melk', qty: 1, amount: 5 },
      { name: 'Brood', qty: 1, amount: 5 },
    ]);
  });

  it('Defect 2: B.T.W.-NUMMER / B.T.W. NR / O.B.-NR / TAX ID / VAT NO metadata lines do not pollute tax', () => {
    const rWithTax = parseReceiptText(
      'KOOPMAN STORE\nB.T.W.-NUMMER 123456\n14-05-2026\nVerf 50,00\nB.T.W. 4,50\nTOTAAL 54,50'
    );
    assert.equal(rWithTax.total, 54.5);
    assert.equal(rWithTax.tax, 4.5);

    for (const metaLine of [
      'B.T.W.-NUMMER 123456',
      'B.T.W. NR 123456',
      'B.T.W.-NR: 123456',
      'BTW-NUMMER 123456',
      'O.B.-NR 987654',
      'O.B. NUMMER 987654',
      'TAX ID 123456',
      'VAT NO 123456',
    ]) {
      const rNoTax = parseReceiptText(
        `KOOPMAN STORE\n${metaLine}\n14-05-2026\nVerf 54,50\nTOTAAL 54,50`
      );
      assert.equal(rNoTax.total, 54.5, `Unexpected total for metadata line: ${metaLine}`);
      assert.equal(rNoTax.tax, null, `Metadata line polluted tax: ${metaLine}`);
    }
  });
});

