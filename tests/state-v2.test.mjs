import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CATEGORIES,
  BILL_CATEGORIES,
  VARIABLE_CATEGORIES,
  CURACAO_BILL_TEMPLATES,
  getCategoryMeta,
  createEmptyState,
  makeId,
  mergeStates,
  mergeRecordMap,
  computeBudgetProgress,
  computeBillStatus,
  computeMonthlySummary,
  computeDebtSummary,
  resolveDueDay,
  formatMoney,
  getMonthKey,
  getTodayISO,
} from '../js/state.js';

import {
  saveReceiptMedia,
  getReceiptThumb,
  getReceiptFull,
  hasReceiptThumb,
  deleteReceiptMedia,
  blobToBase64,
  base64ToBlob,
} from '../js/media-db.js';

import {
  generateRoomCode,
  encryptPayload,
  decryptPayload,
  encryptBytes,
  decryptBytes,
} from '../js/crypto.js';

import {
  buildRoomTopics,
  buildSubscribePacket,
  buildPublishPacket,
  parsePackets,
  MqttSyncClient,
} from '../js/mqtt.js';

import { FirebaseRtdbSync } from '../js/firebase-sync.js';

// ============================================================================
// 1. State v2 Schema, Exports & Privacy Hygiene
// ============================================================================

test('createEmptyState returns v2 schema with all 7 maps and default settings', () => {
  const s = createEmptyState();
  assert.equal(s.version, 2);
  assert.deepEqual(s.settings, {
    currency: 'XCG',
    partner1: 'Husband',
    partner2: 'Wife',
    updatedAt: 0,
  });
  for (const key of ['income', 'transactions', 'bills', 'debts', 'budgets', 'receipts', 'merchantRules']) {
    assert.deepEqual(s[key], {}, `Expected empty map for ${key}`);
  }
  assert.ok(Array.isArray(CATEGORIES.expense) && CATEGORIES.expense.length >= 10);
  assert.ok(Array.isArray(BILL_CATEGORIES) && BILL_CATEGORIES.length >= 8);
  assert.ok(Array.isArray(VARIABLE_CATEGORIES) && VARIABLE_CATEGORIES.length >= 6);
  assert.equal(typeof getCategoryMeta, 'function');
  assert.equal(typeof makeId, 'function');
  assert.equal(typeof mergeRecordMap, 'function');
  assert.equal(typeof formatMoney, 'function');
  assert.equal(typeof getMonthKey, 'function');
  assert.equal(typeof getTodayISO, 'function');
});

test('CURACAO_BILL_TEMPLATES contains anonymized defaults with zero amounts', () => {
  assert.ok(Array.isArray(CURACAO_BILL_TEMPLATES) && CURACAO_BILL_TEMPLATES.length >= 6);
  for (const tpl of CURACAO_BILL_TEMPLATES) {
    assert.equal(tpl.amount, 0, `Template "${tpl.name}" must have amount 0`);
    assert.ok(tpl.name && tpl.category && tpl.dueDay !== undefined);
  }
});

// ============================================================================
// 2. v1 -> v2 Migration & CRDT Commutativity / Idempotence
// ============================================================================

test('mergeStates seamlessly upgrades v1 state to v2 and is commutative & idempotent', () => {
  const v1State = {
    version: 1,
    settings: { currency: 'XCG', partner1: 'Partner A', partner2: 'Partner B', updatedAt: 100 },
    transactions: {
      tx_old: {
        id: 'tx_old',
        type: 'expense',
        amount: 45,
        category: 'groceries',
        date: '2026-12-01',
        who: 'partner1',
        updatedAt: 1000,
        deleted: false,
      },
    },
    bills: {},
    debts: {},
  };

  const v2State = createEmptyState();
  v2State.budgets.bud_food = {
    id: 'bud_food',
    name: 'Food & Groceries',
    category: 'groceries',
    monthlyLimit: 700,
    icon: '🛒',
    createdAt: 1100,
    updatedAt: 1100,
    deleted: false,
  };
  v2State.receipts.rcpt_1 = {
    id: 'rcpt_1',
    merchant: 'Centrum Supermarket',
    merchantKey: 'centrumsupermarket',
    date: '2026-12-02',
    amount: 85.25,
    currency: 'XCG',
    items: [],
    category: 'groceries',
    updatedAt: 1200,
    deleted: false,
  };

  const m1 = mergeStates(v1State, v2State);
  const m2 = mergeStates(v2State, v1State);

  assert.equal(m1.state.version, 2);
  assert.equal(m2.state.version, 2);
  assert.deepEqual(m1.state, m2.state, 'v1 <-> v2 merge must be commutative');
  assert.equal(m1.state.transactions.tx_old.amount, 45);
  assert.equal(m1.state.budgets.bud_food.monthlyLimit, 700);
  assert.equal(m1.state.receipts.rcpt_1.merchant, 'Centrum Supermarket');
  assert.equal(m1.state.settings.partner1, 'Partner A');

  // Idempotence
  const m3 = mergeStates(m1.state, m1.state);
  assert.equal(m3.changed, false);
  assert.deepEqual(m3.state, m1.state);
});

// ============================================================================
// 3. Concurrent bill.paidMonths Non-Destructive Merge & Explicit Uncheck
// ============================================================================

test('mergeStates merges concurrent bill.paidMonths across sibling months without clobbering', () => {
  const baseBill = {
    id: 'bill_power',
    name: 'Aqualectra',
    category: 'utilities',
    amount: 250,
    dueDay: 15,
    who: 'joint',
    paidMonths: {},
    createdAt: 1000,
    updatedAt: 1000,
    deleted: false,
  };

  const phoneA = createEmptyState();
  phoneA.bills.bill_power = {
    ...structuredClone(baseBill),
    paidMonths: { '2026-12': true },
    updatedAt: 2000,
  };

  const phoneB = createEmptyState();
  phoneB.bills.bill_power = {
    ...structuredClone(baseBill),
    paidMonths: { '2026-11': true },
    updatedAt: 2100,
  };

  const ab = mergeStates(phoneA, phoneB);
  const ba = mergeStates(phoneB, phoneA);

  assert.deepEqual(ab.state, ba.state, 'Concurrent bill.paidMonths merge must be commutative');
  assert.equal(ab.state.bills.bill_power.paidMonths['2026-11'], true);
  assert.equal(ab.state.bills.bill_power.paidMonths['2026-12'], true);
  assert.equal(typeof ab.state.bills.bill_power.paidMonths['2026-12'], 'boolean');

  // Explicit uncheck on 2026-12 with newer timestamp overrides older true while keeping 2026-11
  const phoneAUncheck = structuredClone(ab.state);
  phoneAUncheck.bills.bill_power = {
    ...phoneAUncheck.bills.bill_power,
    paidMonths: { ...phoneAUncheck.bills.bill_power.paidMonths, '2026-12': false },
    paidMonthsUpdatedAt: { '2026-11': 2100, '2026-12': 3000 },
    updatedAt: 3000,
  };

  const afterUncheckAB = mergeStates(ab.state, phoneAUncheck);
  const afterUncheckBA = mergeStates(phoneAUncheck, ab.state);
  assert.deepEqual(afterUncheckAB.state, afterUncheckBA.state);
  assert.equal(afterUncheckAB.state.bills.bill_power.paidMonths['2026-12'], false);
  assert.equal(afterUncheckAB.state.bills.bill_power.paidMonths['2026-11'], true);
});

// ============================================================================
// 4. Concurrent debt.payments Merge & Legacy paidAmount Compatibility
// ============================================================================

test('mergeStates merges concurrent debt.payments cleanly and preserves legacy paidAmount', () => {
  const baseDebt = {
    id: 'debt_omni',
    name: 'Household Loan',
    startingBalance: 5000,
    monthlyPlan: 500,
    paidAmount: 0,
    payments: {},
    createdAt: 1000,
    updatedAt: 1000,
    deleted: false,
  };

  const phoneA = createEmptyState();
  phoneA.debts.debt_omni = {
    ...structuredClone(baseDebt),
    payments: {
      pay_1: { id: 'pay_1', amount: 300, date: '2026-12-01', updatedAt: 2000, deleted: false },
    },
    paidAmount: 300,
    updatedAt: 2000,
  };

  const phoneB = createEmptyState();
  phoneB.debts.debt_omni = {
    ...structuredClone(baseDebt),
    payments: {
      pay_2: { id: 'pay_2', amount: 200, date: '2026-12-02', updatedAt: 2100, deleted: false },
    },
    paidAmount: 200,
    updatedAt: 2100,
  };

  const ab = mergeStates(phoneA, phoneB);
  const ba = mergeStates(phoneB, phoneA);
  assert.deepEqual(ab.state, ba.state, 'Concurrent debt.payments merge must be commutative');
  assert.equal(ab.state.debts.debt_omni.paidAmount, 500);
  assert.equal(computeDebtSummary('debt_omni', ab.state).totalPaid, 500);

  // Tombstoning pay_2 updates totalPaid to 300
  const phoneBDel = structuredClone(ba.state);
  phoneBDel.debts.debt_omni.payments.pay_2 = {
    ...phoneBDel.debts.debt_omni.payments.pay_2,
    deleted: true,
    updatedAt: 5000,
  };
  phoneBDel.debts.debt_omni.updatedAt = 5000;

  const afterDel = mergeStates(ab.state, phoneBDel);
  assert.equal(afterDel.state.debts.debt_omni.paidAmount, 300);
  assert.equal(computeDebtSummary('debt_omni', afterDel.state).totalPaid, 300);

  // Legacy debt without payments map
  const legacyDebt = {
    id: 'debt_legacy',
    name: 'Legacy Debt',
    startingBalance: 2000,
    monthlyPlan: 400,
    paidAmount: 1200,
    updatedAt: 1000,
    deleted: false,
  };
  const legacySummary = computeDebtSummary(legacyDebt);
  assert.equal(legacySummary.totalPaid, 1200);
  assert.equal(legacySummary.remaining, 800);
  assert.equal(legacySummary.estMonths, 2);
});

// ============================================================================
// 5. Derived computeBudgetProgress
// ============================================================================

test('computeBudgetProgress tracks progressive bit-by-bit spending and status thresholds', () => {
  const state = createEmptyState();
  state.budgets.bud_groceries = {
    id: 'bud_groceries',
    name: 'Food & Groceries',
    category: 'groceries',
    monthlyLimit: 700,
    icon: '🛒',
    createdAt: 1000,
    updatedAt: 1000,
    deleted: false,
  };

  // Start: 0 spent -> on_track
  let prog = computeBudgetProgress(state, 'bud_groceries', '2026-12');
  assert.equal(prog.spent, 0);
  assert.equal(prog.remaining, 700);
  assert.equal(prog.percent, 0);
  assert.equal(prog.status, 'on_track');

  // Progressive trips: 150 + 200 = 350 (50% -> on_track)
  state.transactions.tx1 = { id: 'tx1', type: 'expense', amount: 150, category: 'groceries', budgetId: 'bud_groceries', date: '2026-12-01', updatedAt: 1, deleted: false };
  state.transactions.tx2 = { id: 'tx2', type: 'expense', amount: 200, category: 'groceries', date: '2026-12-03', updatedAt: 2, deleted: false }; // fallback by category
  state.transactions.tx_deleted = { id: 'tx_deleted', type: 'expense', amount: 999, category: 'groceries', budgetId: 'bud_groceries', date: '2026-12-04', updatedAt: 3, deleted: true };
  state.transactions.tx_other_month = { id: 'tx_other_month', type: 'expense', amount: 500, category: 'groceries', budgetId: 'bud_groceries', date: '2026-11-28', updatedAt: 4, deleted: false };

  prog = computeBudgetProgress(state, 'bud_groceries', '2026-12');
  assert.equal(prog.spent, 350);
  assert.equal(prog.remaining, 350);
  assert.equal(prog.percent, 50);
  assert.equal(prog.status, 'on_track');
  assert.equal(prog.txCount, 2);

  // Add 175 -> 525 (exact 75% -> near_limit)
  state.transactions.tx3 = { id: 'tx3', type: 'expense', amount: 175, category: 'groceries', budgetId: 'bud_groceries', date: '2026-12-06', updatedAt: 5, deleted: false };
  prog = computeBudgetProgress(state, 'bud_groceries', '2026-12');
  assert.equal(prog.spent, 525);
  assert.equal(prog.remaining, 175);
  assert.equal(prog.percent, 75);
  assert.equal(prog.status, 'near_limit');
  assert.equal(prog.txCount, 3);

  // Exact 100% (700, remaining 0 -> near_limit)
  state.transactions.tx4 = { id: 'tx4', type: 'expense', amount: 175, category: 'groceries', budgetId: 'bud_groceries', date: '2026-12-10', updatedAt: 6, deleted: false };
  prog = computeBudgetProgress(state, 'bud_groceries', '2026-12');
  assert.equal(prog.spent, 700);
  assert.equal(prog.remaining, 0);
  assert.equal(prog.percent, 100);
  assert.equal(prog.status, 'near_limit');

  // Over budget (700.01 -> over_budget)
  state.transactions.tx5 = { id: 'tx5', type: 'expense', amount: 0.01, category: 'groceries', budgetId: 'bud_groceries', date: '2026-12-11', updatedAt: 7, deleted: false };
  prog = computeBudgetProgress(state, 'bud_groceries', '2026-12');
  assert.equal(prog.spent, 700.01);
  assert.equal(prog.remaining, -0.01);
  assert.equal(prog.status, 'over_budget');

  // Zero limit edge cases
  state.budgets.bud_zero = { id: 'bud_zero', name: 'Zero Cap', category: 'dining', monthlyLimit: 0, createdAt: 1, updatedAt: 1, deleted: false };
  assert.equal(computeBudgetProgress(state, 'bud_zero', '2026-12').status, 'on_track');
  state.transactions.tx_zero = { id: 'tx_zero', type: 'expense', amount: 10, category: 'dining', budgetId: 'bud_zero', date: '2026-12-12', updatedAt: 8, deleted: false };
  assert.equal(computeBudgetProgress(state, 'bud_zero', '2026-12').status, 'over_budget');
});

// ============================================================================
// 6. Derived computeBillStatus
// ============================================================================

test('computeBillStatus handles partial payments, billId, legacy billtx_, overpayment clamping, and paidMonths', () => {
  const state = createEmptyState();
  state.bills.b1 = {
    id: 'b1',
    name: 'Aqualectra Power',
    category: 'utilities',
    amount: 300,
    dueDay: 15,
    paidMonths: {},
    updatedAt: 1000,
    deleted: false,
  };

  // Unpaid
  let st = computeBillStatus(state, 'b1', '2026-12');
  assert.equal(st.planned, 300);
  assert.equal(st.actualPaid, 0);
  assert.equal(st.remaining, 300);
  assert.equal(st.isPaid, false);
  assert.equal(st.isOverpaid, false);

  // Partial payment via billId
  state.transactions.tx_p1 = { id: 'tx_p1', type: 'expense', amount: 120, billId: 'b1', date: '2026-12-05', updatedAt: 1, deleted: false };
  st = computeBillStatus(state, 'b1', '2026-12');
  assert.equal(st.actualPaid, 120);
  assert.equal(st.remaining, 180);
  assert.equal(st.percent, 40);
  assert.equal(st.isPaid, false);
  assert.equal(st.linkedTxCount, 1);

  // Second partial payment + overpayment clamping (120 + 230 = 350 > 300)
  state.transactions.tx_p2 = { id: 'tx_p2', type: 'expense', amount: 230, billId: 'b1', date: '2026-12-12', updatedAt: 2, deleted: false };
  st = computeBillStatus(state, 'b1', '2026-12');
  assert.equal(st.actualPaid, 350);
  assert.equal(st.remaining, 0);
  assert.equal(st.isPaid, true);
  assert.equal(st.isOverpaid, true);
  assert.equal(st.linkedTxCount, 2);

  // Legacy billtx_ without billId, and no double-counting when billId is also present
  state.bills.b2 = { id: 'b2', name: 'Water', category: 'utilities', amount: 100, dueDay: 15, paidMonths: {}, updatedAt: 1000, deleted: false };
  state.transactions['billtx_b2_2026-12'] = {
    id: 'billtx_b2_2026-12',
    type: 'expense',
    amount: 100,
    billId: 'b2',
    date: '2026-12-15',
    updatedAt: 3,
    deleted: false,
  };
  st = computeBillStatus(state, 'b2', '2026-12');
  assert.equal(st.actualPaid, 100);
  assert.equal(st.linkedTxCount, 1);
  assert.equal(st.isPaid, true);

  // Explicit paidMonths without transactions
  state.bills.b3 = { id: 'b3', name: 'Internet', category: 'telecom', amount: 150, dueDay: 25, paidMonths: { '2026-12': true }, updatedAt: 1000, deleted: false };
  st = computeBillStatus(state, 'b3', '2026-12');
  assert.equal(st.actualPaid, 150);
  assert.equal(st.remaining, 0);
  assert.equal(st.isPaid, true);
  assert.equal(st.linkedTxCount, 0);
});

// ============================================================================
// 7. Derived computeMonthlySummary
// ============================================================================

test('computeMonthlySummary calculates all 5 KPIs, partnerTotals, and allBillsPaid', () => {
  const state = createEmptyState();
  state.income.inc_1 = { id: 'inc_1', source: 'Salary', planned: 3000, actual: 3200, month: '2026-12', updatedAt: 1, deleted: false };
  state.transactions.tx_in = { id: 'tx_in', type: 'income', amount: 300, category: 'side', date: '2026-12-03', who: 'partner2', updatedAt: 2, deleted: false };

  state.bills.b_rent = { id: 'b_rent', name: 'Rent', category: 'housing', amount: 1500, dueDay: 1, paidMonths: { '2026-12': true }, updatedAt: 3, deleted: false };
  state.bills.b_power = { id: 'b_power', name: 'Power', category: 'utilities', amount: 300, dueDay: 15, paidMonths: {}, updatedAt: 4, deleted: false };
  state.transactions.tx_power_part = { id: 'tx_power_part', type: 'expense', amount: 100, billId: 'b_power', date: '2026-12-05', who: 'partner1', updatedAt: 5, deleted: false };

  state.transactions.tx_groc1 = { id: 'tx_groc1', type: 'expense', amount: 250, category: 'groceries', date: '2026-12-06', who: 'partner1', updatedAt: 6, deleted: false };
  state.transactions.tx_groc2 = { id: 'tx_groc2', type: 'expense', amount: 150, category: 'groceries', date: '2026-12-07', who: 'partner2', updatedAt: 7, deleted: false };
  state.transactions.tx_joint = { id: 'tx_joint', type: 'expense', amount: 100, category: 'household', date: '2026-12-08', who: 'joint', updatedAt: 8, deleted: false };

  const summary = computeMonthlySummary(state, '2026-12');
  assert.equal(summary.totalIncome, 3500);
  assert.equal(summary.plannedBills, 1800);
  assert.equal(summary.paidBillsSoFar, 1600);
  assert.equal(summary.leftToPay, 200);
  assert.equal(summary.totalVariableSpend, 500);
  assert.equal(summary.netSurplus, 1200); // 3500 - 1800 - 500
  assert.deepEqual(summary.partnerTotals, { partner1: 350, partner2: 150, joint: 100 });
  assert.equal(summary.allBillsPaid, false);

  // Pay remaining power bill -> allBillsPaid true
  state.transactions.tx_power_rest = { id: 'tx_power_rest', type: 'expense', amount: 200, billId: 'b_power', date: '2026-12-15', who: 'joint', updatedAt: 9, deleted: false };
  const summaryPaid = computeMonthlySummary(state, '2026-12');
  assert.equal(summaryPaid.allBillsPaid, true);
  assert.equal(summaryPaid.leftToPay, 0);
});

// ============================================================================
// 8. Derived computeDebtSummary
// ============================================================================

test('computeDebtSummary handles 0 balance, 0 monthly plan, DEBT FREE! 🎉, and overpayment clamping', () => {
  const zero = computeDebtSummary({ id: 'd0', startingBalance: 0, monthlyPlan: 100, paidAmount: 0 });
  assert.equal(zero.isDebtFree, false);
  assert.equal(zero.percent, 0);
  assert.equal(zero.estMonths, null);

  const noPlan = computeDebtSummary({ id: 'd1', startingBalance: 1000, monthlyPlan: 0, paidAmount: 200 });
  assert.equal(noPlan.remaining, 800);
  assert.equal(noPlan.estMonths, null);
  assert.equal(noPlan.etaLabel, '—');

  const free = computeDebtSummary({ id: 'd2', startingBalance: 1000, monthlyPlan: 250, paidAmount: 1000 });
  assert.equal(free.remaining, 0);
  assert.equal(free.percent, 100);
  assert.equal(free.isDebtFree, true);
  assert.equal(free.estMonths, 0);
  assert.equal(free.etaLabel, 'DEBT FREE! 🎉');

  const over = computeDebtSummary({ id: 'd3', startingBalance: 1000, monthlyPlan: 250, paidAmount: 1250 });
  assert.equal(over.remaining, 0);
  assert.equal(over.percent, 100);
  assert.equal(over.isDebtFree, true);
  assert.equal(over.etaLabel, 'DEBT FREE! 🎉');
});

// ============================================================================
// 9. resolveDueDay
// ============================================================================

test('resolveDueDay resolves EOM across leap/non-leap years and clamps out-of-range days', () => {
  assert.equal(resolveDueDay('EOM', 2026, 2), 28);
  assert.equal(resolveDueDay('EOM', 2028, 2), 29);
  assert.equal(resolveDueDay('end of month', 2026, 4), 30);
  assert.equal(resolveDueDay('EOM', 2026, 12), 31);
  assert.equal(resolveDueDay(31, 2026, 2), 28);
  assert.equal(resolveDueDay(31, 2028, 2), 29);
  assert.equal(resolveDueDay(0, 2026, 5), 1);
  assert.equal(resolveDueDay(-4, 2026, 5), 1);
  assert.equal(resolveDueDay('15th', 2026, 5), 15);
});

// ============================================================================
// 10. media-db.js Base64/Blob Helpers & Node Fallback
// ============================================================================

test('media-db blobToBase64/base64ToBlob round-trips binary data and degrades gracefully without IndexedDB', async () => {
  const sampleBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff]);
  const blob = new Blob([sampleBytes], { type: 'image/jpeg' });

  const b64 = await blobToBase64(blob);
  assert.ok(b64.length > 0);

  const restored = base64ToBlob(b64, 'image/jpeg');
  assert.equal(restored.type, 'image/jpeg');
  const restoredBytes = new Uint8Array(await restored.arrayBuffer());
  assert.deepEqual(restoredBytes, sampleBytes);

  // Supports data: URI prefix
  const fromDataUri = base64ToBlob(`data:image/jpeg;base64,${b64}`, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await fromDataUri.arrayBuffer()), sampleBytes);

  // Graceful Node fallback (indexedDB is undefined)
  const saved = await saveReceiptMedia('rcpt_test_1', { thumbBlob: blob });
  assert.deepEqual(saved, { receiptId: 'rcpt_test_1', thumbBytes: sampleBytes.length });
  assert.equal(await getReceiptThumb('rcpt_test_1'), null);
  assert.equal(await getReceiptFull('rcpt_test_1'), null);
  assert.equal(await hasReceiptThumb('rcpt_test_1'), false);
  await deleteReceiptMedia('rcpt_test_1');
});

// ============================================================================
// 11. crypto.js v2 Gzip, v1 Compat, Fallback & Binary Thumb Encryption
// ============================================================================

test('crypto v2 gzip compression reduces payload size and preserves v1 fallback & wrong-key rejection', async () => {
  const room = generateRoomCode();
  const state = createEmptyState();
  for (let i = 0; i < 25; i++) {
    state.transactions[`tx_${i}`] = {
      id: `tx_${i}`,
      type: 'expense',
      amount: 42.5 + i,
      category: 'groceries',
      merchant: 'Centrum Supermarket Curaçao 🛒',
      note: 'Weekly household grocery run in XCG',
      who: i % 2 === 0 ? 'partner1' : 'partner2',
      date: '2026-12-04',
      updatedAt: 1000 + i,
      deleted: false,
    };
  }

  const encV2 = await encryptPayload(room, state);
  const encV1 = await encryptPayload(room, state, { compress: false });

  assert.ok(encV2.startsWith('v2:'), 'Default encryption should use v2: gzip on Node 22');
  assert.ok(encV1.startsWith('v1:'), 'compress: false should use v1:');
  assert.ok(encV2.length < encV1.length * 0.65, `Expected v2 (${encV2.length}) to be significantly smaller than v1 (${encV1.length})`);

  assert.deepEqual(await decryptPayload(room, encV2), state);
  assert.deepEqual(await decryptPayload(room, encV1), state);

  await assert.rejects(() => decryptPayload('FAM-WRONG-KEY1', encV2));
  await assert.rejects(() => decryptPayload('FAM-WRONG-KEY1', encV1));
  await assert.rejects(() => decryptPayload(room, 'v3:AAAA'));

  // Graceful fallback when CompressionStream is unavailable
  const origCS = globalThis.CompressionStream;
  try {
    globalThis.CompressionStream = undefined;
    const fallbackEnc = await encryptPayload(room, { hello: 'world' });
    assert.ok(fallbackEnc.startsWith('v1:'));
    assert.deepEqual(await decryptPayload(room, fallbackEnc), { hello: 'world' });
  } finally {
    globalThis.CompressionStream = origCS;
  }
});

test('crypto encryptBytes/decryptBytes round-trips binary JPEG thumbnails and rejects wrong keys/formats', async () => {
  const room = generateRoomCode();
  const jpegBytes = new Uint8Array(15 * 1024);
  jpegBytes[0] = 0xff;
  jpegBytes[1] = 0xd8;
  jpegBytes[2] = 0xff;
  jpegBytes[3] = 0xe0;
  for (let i = 4; i < jpegBytes.length; i++) {
    jpegBytes[i] = (i * 31) & 0xff;
  }

  const encrypted = await encryptBytes(room, jpegBytes);
  assert.ok(encrypted.startsWith('b1:'));

  const decrypted = await decryptBytes(room, encrypted);
  assert.ok(decrypted instanceof Uint8Array);
  assert.deepEqual(decrypted, jpegBytes);

  // Empty buffer & ArrayBuffer input
  const emptyEnc = await encryptBytes(room, new Uint8Array(0));
  assert.deepEqual(await decryptBytes(room, emptyEnc), new Uint8Array(0));

  const abEnc = await encryptBytes(room, new Uint8Array([1, 2, 3, 4]).buffer);
  assert.deepEqual(await decryptBytes(room, abEnc), new Uint8Array([1, 2, 3, 4]));

  // Wrong room code & cross-format rejection
  await assert.rejects(() => decryptBytes('FAM-WRONG-KEY2', encrypted));
  await assert.rejects(() => decryptPayload(room, encrypted));
  const payloadEnc = await encryptPayload(room, { a: 1 });
  await assert.rejects(() => decryptBytes(room, payloadEnc));
});

// ============================================================================
// 12. mqtt.js Split-Channel Multi-Topic Packets & Routing
// ============================================================================

test('mqtt buildRoomTopics and multi-topic buildSubscribePacket encode all 3 channels', () => {
  const topics = buildRoomTopics('abc123');
  assert.equal(topics.state, 'familybudget/v1/abc123/state');
  assert.equal(topics.imgPrefix, 'familybudget/v1/abc123/img/');
  assert.equal(topics.imgWildcard, 'familybudget/v1/abc123/img/+');
  assert.equal(topics.req, 'familybudget/v1/abc123/req');
  assert.deepEqual(topics.all, [topics.state, topics.imgWildcard, topics.req]);

  const pkt = buildSubscribePacket(7, topics.all);
  assert.equal(pkt[0], 0x82);
  const pktText = new TextDecoder().decode(pkt);
  assert.ok(pktText.includes(topics.state));
  assert.ok(pktText.includes(topics.imgWildcard));
  assert.ok(pktText.includes(topics.req));
});

test('MqttSyncClient supports split-channel routing, dynamic subscribeTopic, reconnect re-sub, queued publishTopic, and legacy single-topic mode', () => {
  const sockets = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url, protocol) {
      this.url = url;
      this.protocol = protocol;
      this.readyState = MockWebSocket.OPEN;
      this.sent = [];
      sockets.push(this);
    }
    send(data) {
      this.sent.push(new Uint8Array(data));
    }
    close() {
      this.readyState = MockWebSocket.CLOSED;
      if (this.onclose) this.onclose();
    }
    emitOpen() {
      if (this.onopen) this.onopen();
    }
    emitBytes(bytes) {
      if (this.onmessage) this.onmessage({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
    }
  }

  const origWS = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  try {
    const connack = new Uint8Array([0x20, 0x02, 0x00, 0x00]);
    const roomTopics = buildRoomTopics('hash99');

    // A. Multi-topic mode
    const multiReceived = [];
    const client = new MqttSyncClient({
      brokers: ['wss://mock.local/mqtt'],
      topics: roomTopics.all,
      onMessage: (topic, payload, meta) => multiReceived.push({ topic, payload, meta }),
    });

    // Queue 2 publishes on different topics while disconnected
    assert.equal(client.publishTopic(roomTopics.state, 'state_cipher', { retain: true }), false);
    assert.equal(client.publishTopic(`${roomTopics.imgPrefix}rcpt_1`, 'thumb_cipher', { retain: true }), false);

    client.connect();
    const ws1 = sockets.at(-1);
    ws1.emitOpen();
    ws1.emitBytes(connack);

    // Should have sent: CONNECT, SUBSCRIBE (3 topics), PUBLISH(state), PUBLISH(img/rcpt_1)
    assert.equal(ws1.sent.length, 4);
    assert.equal(ws1.sent[1][0], 0x82);
    const subText = new TextDecoder().decode(ws1.sent[1]);
    assert.ok(subText.includes(roomTopics.state));
    assert.ok(subText.includes(roomTopics.imgWildcard));
    assert.ok(subText.includes(roomTopics.req));

    const parsedPub1 = parsePackets(ws1.sent[2]).packets[0];
    const parsedPub2 = parsePackets(ws1.sent[3]).packets[0];
    assert.equal(parsedPub1.topic, roomTopics.state);
    assert.equal(parsedPub1.payload, 'state_cipher');
    assert.equal(parsedPub2.topic, `${roomTopics.imgPrefix}rcpt_1`);
    assert.equal(parsedPub2.payload, 'thumb_cipher');

    // Dynamic subscribeTopic while connected
    assert.equal(client.subscribeTopic('familybudget/v1/hash99/extra'), true);
    assert.equal(ws1.sent.length, 5);
    assert.equal(ws1.sent[4][0], 0x82);

    // Incoming PUBLISH routes (topic, payload, { retain })
    ws1.emitBytes(buildPublishPacket(`${roomTopics.imgPrefix}rcpt_2`, 'b1:thumb', { retain: true }));
    assert.equal(multiReceived.length, 1);
    assert.equal(multiReceived[0].topic, `${roomTopics.imgPrefix}rcpt_2`);
    assert.equal(multiReceived[0].payload, 'b1:thumb');
    assert.equal(multiReceived[0].meta.retain, true);

    // Simulate reconnect -> re-subscribes to ALL 4 topics (including dynamically added topic)
    ws1.close();
    client.reconnectNow();
    const ws2 = sockets.at(-1);
    assert.notEqual(ws2, ws1);
    ws2.emitOpen();
    ws2.emitBytes(connack);
    const resubText = new TextDecoder().decode(ws2.sent[1]);
    assert.ok(resubText.includes(roomTopics.state));
    assert.ok(resubText.includes(roomTopics.imgWildcard));
    assert.ok(resubText.includes(roomTopics.req));
    assert.ok(resubText.includes('familybudget/v1/hash99/extra'));
    client.disconnect();

    // B. Legacy single-topic mode (existing app.js contract)
    const legacyReceived = [];
    const legacyClient = new MqttSyncClient({
      brokers: ['wss://mock.local/mqtt'],
      onMessage: (payload, meta) => legacyReceived.push({ payload, meta }),
    });
    legacyClient.connect(roomTopics.state);
    const wsLegacy = sockets.at(-1);
    wsLegacy.emitOpen();
    wsLegacy.emitBytes(connack);
    wsLegacy.emitBytes(buildPublishPacket(roomTopics.state, 'v2:legacy_test', { retain: false }));
    assert.equal(legacyReceived.length, 1);
    assert.equal(legacyReceived[0].payload, 'v2:legacy_test');
    assert.equal(legacyReceived[0].meta.topic, roomTopics.state);
    legacyClient.disconnect();
  } finally {
    globalThis.WebSocket = origWS;
  }
});

// ============================================================================
// 13. firebase-sync.js PATCH State Safety & Lazy Thumbnail Sync
// ============================================================================

test('FirebaseRtdbSync uses PATCH for state, filters /img/ SSE events, and syncs thumbnails via putThumb/getThumb', async () => {
  const fetchCalls = [];
  let lastEs = null;

  class MockEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = {};
      lastEs = this;
    }
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    }
    emit(type, dataObj) {
      if (this.listeners[type]) {
        this.listeners[type]({ data: JSON.stringify(dataObj) });
      }
    }
    close() {
      this.closed = true;
    }
  }

  const origES = globalThis.EventSource;
  const origFetch = globalThis.fetch;
  globalThis.EventSource = MockEventSource;
  globalThis.fetch = async (url, init = {}) => {
    fetchCalls.push({ url, init });
    if (init.method === 'GET' && url.includes('rcpt_123')) {
      return { ok: true, json: async () => ({ payload: 'b1:thumb123', updatedAt: 1000 }) };
    }
    if (init.method === 'GET' && url.includes('rcpt_raw')) {
      return { ok: true, json: async () => 'b1:rawthumb' };
    }
    if (init.method === 'GET' && url.includes('rcpt_missing')) {
      return { ok: true, json: async () => null };
    }
    return { ok: true, json: async () => ({}) };
  };

  try {
    const receivedState = [];
    const fb = new FirebaseRtdbSync({
      onMessage: (payload) => receivedState.push(payload),
    });

    fb.connect('https://demo.firebaseio.com/', 'hash123');
    assert.equal(
      fb.getThumbUrl('rcpt_123'),
      'https://demo.firebaseio.com/family_budget/hash123/img/rcpt_123.json'
    );

    // State publish must use PATCH (not PUT) so /img/* is preserved
    const pubOk = await fb.publish('v2:statepayload');
    assert.equal(pubOk, true);
    assert.equal(fetchCalls[0].url, 'https://demo.firebaseio.com/family_budget/hash123.json');
    assert.equal(fetchCalls[0].init.method, 'PATCH');

    // putThumb uses PUT to /img/{receiptId}.json
    const thumbOk = await fb.putThumb('rcpt_123', 'b1:thumb123');
    assert.equal(thumbOk, true);
    assert.equal(fetchCalls[1].url, 'https://demo.firebaseio.com/family_budget/hash123/img/rcpt_123.json');
    assert.equal(fetchCalls[1].init.method, 'PUT');

    // getThumb reads object envelope, raw string, and missing null
    assert.equal(await fb.getThumb('rcpt_123'), 'b1:thumb123');
    assert.equal(await fb.getThumb('rcpt_raw'), 'b1:rawthumb');
    assert.equal(await fb.getThumb('rcpt_missing'), null);

    // SSE events for /img/ paths must NOT trigger state onMessage
    lastEs.emit('put', { path: '/img/rcpt_123', data: { payload: 'b1:thumb123' } });
    assert.equal(receivedState.length, 0);

    // SSE events for root state DO trigger state onMessage
    lastEs.emit('put', { path: '/', data: { payload: 'v2:incoming_state' } });
    assert.deepEqual(receivedState, ['v2:incoming_state']);

    fb.disconnect();
    assert.equal(fb.getThumbUrl('rcpt_123'), null);
  } finally {
    globalThis.EventSource = origES;
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// 14. M1 Iteration 2 Remediation Regression Tests (Challenger 1 & 2)
// ============================================================================

test('Regression #1: mergeDebtRecord preserves legacyPaidAmount when legacy/metadata update wins LWW', () => {
  const A = createEmptyState();
  A.debts.d1 = {
    id: 'd1',
    name: 'Loan Renamed',
    startingBalance: 5000,
    monthlyPlan: 600,
    paidAmount: 1000,
    updatedAt: 300,
  };

  const B = createEmptyState();
  B.debts.d1 = {
    id: 'd1',
    name: 'Loan',
    startingBalance: 5000,
    monthlyPlan: 500,
    legacyPaidAmount: 1000,
    paidAmount: 1200,
    payments: {
      p1: { id: 'p1', amount: 200, updatedAt: 200 },
    },
    updatedAt: 200,
  };

  const ab = mergeStates(A, B);
  const ba = mergeStates(B, A);

  assert.deepEqual(ab.state, ba.state, 'Debt merge with legacyPaidAmount must be commutative');
  assert.equal(ab.state.debts.d1.name, 'Loan Renamed');
  assert.equal(ab.state.debts.d1.legacyPaidAmount, 1000);
  assert.equal(ab.state.debts.d1.paidAmount, 1200);
  assert.equal(computeDebtSummary('d1', ab.state).totalPaid, 1200);

  // Idempotence
  const remerge = mergeStates(ab.state, ab.state);
  assert.equal(remerge.changed, false);
  assert.deepEqual(remerge.state, ab.state);
});

test('Regression #2: NaN/corrupt numeric values never poison derived math, debt merge, or formatMoney', () => {
  const state = createEmptyState();
  state.budgets.b_food = {
    id: 'b_food',
    name: 'Groceries',
    category: 'groceries',
    monthlyLimit: 1000,
    updatedAt: 1,
    deleted: false,
  };
  state.transactions.tx_good = {
    id: 'tx_good',
    type: 'expense',
    amount: 700,
    category: 'groceries',
    budgetId: 'b_food',
    who: 'partner1',
    date: '2026-04-05',
    updatedAt: 1,
    deleted: false,
  };
  state.transactions.tx_bad = {
    id: 'tx_bad',
    type: 'expense',
    amount: 'not-a-number',
    category: 'groceries',
    budgetId: 'b_food',
    who: 'partner1',
    date: '2026-04-06',
    updatedAt: 2,
    deleted: false,
  };

  const prog = computeBudgetProgress(state, 'b_food', '2026-04');
  assert.equal(prog.spent, 700);
  assert.equal(prog.remaining, 300);

  state.bills.rent = {
    id: 'rent',
    name: 'Rent',
    category: 'housing',
    amount: 1500,
    dueDay: 1,
    paidMonths: {},
    updatedAt: 1,
    deleted: false,
  };
  state.transactions.tx_bill_good = {
    id: 'tx_bill_good',
    type: 'expense',
    amount: 1250,
    billId: 'rent',
    who: 'joint',
    date: '2026-04-01',
    updatedAt: 1,
    deleted: false,
  };
  state.transactions.tx_bill_bad = {
    id: 'tx_bill_bad',
    type: 'expense',
    amount: 'oops',
    billId: 'rent',
    who: 'joint',
    date: '2026-04-02',
    updatedAt: 2,
    deleted: false,
  };

  const billSt = computeBillStatus(state, 'rent', '2026-04');
  assert.equal(billSt.actualPaid, 1250);
  assert.equal(billSt.remaining, 250);

  state.income.inc_good = { id: 'inc_good', planned: 4000, actual: 4000, month: '2026-04', updatedAt: 1, deleted: false };
  state.income.inc_bad = { id: 'inc_bad', planned: 500, actual: 'bad', month: '2026-04', updatedAt: 2, deleted: false };

  const summary = computeMonthlySummary(state, '2026-04');
  assert.equal(summary.totalIncome, 4000);
  assert.equal(summary.totalVariableSpend, 700);
  assert.equal(summary.partnerTotals.partner1, 700);

  const debtA = createEmptyState();
  debtA.debts.d1 = {
    id: 'd1',
    name: 'Loan',
    startingBalance: 2000,
    monthlyPlan: 400,
    payments: {
      p1: { id: 'p1', amount: 400, updatedAt: 10 },
    },
    updatedAt: 10,
  };
  const debtB = createEmptyState();
  debtB.debts.d1 = {
    id: 'd1',
    name: 'Loan',
    startingBalance: 2000,
    monthlyPlan: 400,
    payments: {
      p2: { id: 'p2', amount: 'corrupt', updatedAt: 20 },
    },
    updatedAt: 20,
  };
  const mergedDebt = mergeStates(debtA, debtB).state.debts.d1;
  assert.equal(mergedDebt.paidAmount, 400);
  assert.equal(computeDebtSummary(mergedDebt).totalPaid, 400);

  assert.equal(formatMoney('not-a-number', 'XCG'), 'XCG 0.00');
  assert.equal(formatMoney(NaN, 'XCG'), 'XCG 0.00');
  assert.equal(formatMoney(Infinity, 'XCG'), 'XCG 0.00');
});

test('Regression #3: settings merge is strictly commutative at updatedAt === 0 and with extra losing keys', () => {
  // Repro A: updatedAt === 0
  const a0 = createEmptyState();
  a0.settings = { currency: 'USD', partner1: 'Husband', partner2: 'Wife', updatedAt: 0 };
  const b0 = createEmptyState();
  b0.settings = { currency: 'XCG', partner1: 'Husband', partner2: 'Wife', updatedAt: 0 };

  const ab0 = mergeStates(a0, b0);
  const ba0 = mergeStates(b0, a0);
  assert.deepEqual(ab0.state.settings, ba0.state.settings);
  assert.equal(mergeStates(ab0.state, ab0.state).changed, false);

  // Repro B: extra key on losing side
  const a1 = createEmptyState();
  a1.settings = { currency: 'EUR', partner1: 'Husband', partner2: 'Wife', updatedAt: 500, customFlag: true };
  const b1 = createEmptyState();
  b1.settings = { currency: 'XCG', partner1: 'Husband', partner2: 'Wife', updatedAt: 500 };

  const ab1 = mergeStates(a1, b1);
  const ba1 = mergeStates(b1, a1);
  assert.deepEqual(ab1.state.settings, ba1.state.settings);
  assert.equal('customFlag' in ab1.state.settings, false);
  assert.equal(ab1.state.settings.currency, 'XCG');
  assert.equal(ab1.changed, true);
  assert.equal(ba1.changed, false);
  assert.equal(mergeStates(ab1.state, ab1.state).changed, false);
});

test('Regression #4: computeBillStatus does not double-count legacy billtx_ record missing .id', () => {
  const s = createEmptyState();
  s.bills.rent = {
    id: 'rent',
    name: 'Rent',
    category: 'housing',
    amount: 1000,
    dueDay: 1,
    paidMonths: {},
    updatedAt: 1,
    deleted: false,
  };
  s.transactions['billtx_rent_2026-04'] = {
    type: 'expense',
    amount: 1000,
    billId: 'rent',
    date: '2026-04-01',
    updatedAt: 1,
  };

  const st = computeBillStatus(s, 'rent', '2026-04');
  assert.equal(st.actualPaid, 1000);
  assert.equal(st.linkedTxCount, 1);
  assert.equal(st.remaining, 0);
  assert.equal(st.isPaid, true);
});

test('Regression #5, #6, #7: MQTT clears pendingPublishes on room switch, recovers from malformed remaining length, and clears connectTimeout on disconnect', () => {
  const sockets = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url, protocol) {
      this.url = url;
      this.protocol = protocol;
      this.readyState = MockWebSocket.OPEN;
      this.sent = [];
      this.closed = false;
      sockets.push(this);
    }
    send(data) {
      this.sent.push(new Uint8Array(data));
    }
    close() {
      this.closed = true;
      this.readyState = MockWebSocket.CLOSED;
      if (this.onclose) this.onclose();
    }
    emitOpen() {
      if (this.onopen) this.onopen();
    }
    emitBytes(bytes) {
      if (this.onmessage) {
        this.onmessage({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
      }
    }
  }

  const origWS = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  try {
    const connack = new Uint8Array([0x20, 0x02, 0x00, 0x00]);

    // #5: Cross-room pendingPublishes leak on room switch
    const client = new MqttSyncClient({ brokers: ['wss://mock.local/mqtt'] });
    client.connect(['familybudget/v1/ROOM_A/state']);
    client.publishTopic('familybudget/v1/ROOM_A/state', 'secret-A', { retain: true });
    assert.equal(client.pendingPublishes.size, 1);

    // Switch to ROOM_B -> must clear pending publishes from ROOM_A
    client.connect(['familybudget/v1/ROOM_B/state']);
    assert.equal(client.pendingPublishes.size, 0);
    const wsB = sockets.at(-1);
    wsB.emitOpen();
    wsB.emitBytes(connack);

    // Only CONNECT + SUBSCRIBE should have been sent, no leaked ROOM_A publish
    assert.equal(wsB.sent.length, 2);
    for (const frame of wsB.sent) {
      const decoded = new TextDecoder().decode(frame);
      assert.ok(!decoded.includes('ROOM_A'), 'Stale ROOM_A topic must never be published to ROOM_B');
      assert.ok(!decoded.includes('secret-A'), 'Stale ROOM_A payload must never be published to ROOM_B');
    }

    // Transient disconnect + automatic reconnect preserves queued publish for same room
    wsB.close();
    client.publishTopic('familybudget/v1/ROOM_B/state', 'fresh-B', { retain: true });
    client.reconnectNow();
    const wsB2 = sockets.at(-1);
    wsB2.emitOpen();
    wsB2.emitBytes(connack);
    assert.equal(wsB2.sent.length, 3);
    assert.equal(parsePackets(wsB2.sent[2]).packets[0].payload, 'fresh-B');

    // #6: Malformed MQTT remaining length must not throw or poison rxBuffer
    const malformed = new Uint8Array([0x30, 0x80, 0x80, 0x80, 0x80, 0x01]);
    assert.doesNotThrow(() => wsB2.emitBytes(malformed));
    assert.equal(client.rxBuffer.length, 0);
    assert.equal(wsB2.closed, true);

    // Clean recovery on next socket
    client.reconnectNow();
    const wsB3 = sockets.at(-1);
    wsB3.emitOpen();
    wsB3.emitBytes(connack);
    assert.equal(client.connected, true);

    // #7: connectTimeout cleared on disconnect() before CONNACK
    client.disconnect();
    client.connect(['familybudget/v1/ROOM_C/state']);
    assert.notEqual(client.connectTimeout, null);
    client.disconnect();
    assert.equal(client.connectTimeout, null);
    assert.equal(client.pendingPublishes.size, 0);
  } finally {
    globalThis.WebSocket = origWS;
  }
});

test('Regression #8: FirebaseRtdbSync.getThumbUrl encodes illegal RTDB key chars without path traversal or collisions', () => {
  const fb = new FirebaseRtdbSync();
  fb.baseUrl = 'https://demo.firebaseio.com';
  fb.topicHash = 'hash123';

  // Standard [A-Za-z0-9_-] IDs remain unchanged
  assert.equal(
    fb.getThumbUrl('rcpt_123-ABC'),
    'https://demo.firebaseio.com/family_budget/hash123/img/rcpt_123-ABC.json'
  );

  const trickyIds = ['rcpt.1', '..', 'a/b', 'a#b', 'a$b', 'a[0]', 'a b', 'a~2Eb', 'rcpt\x00x'];
  const urls = new Set();
  for (const id of trickyIds) {
    const url = fb.getThumbUrl(id);
    assert.ok(url, `Expected non-null URL for ${JSON.stringify(id)}`);
    assert.ok(!urls.has(url), `URL collision detected for ${JSON.stringify(id)}`);
    urls.add(url);

    const prefix = 'https://demo.firebaseio.com/family_budget/hash123/img/';
    assert.ok(url.startsWith(prefix) && url.endsWith('.json'));
    const keySegment = url.slice(prefix.length, -'.json'.length);
    assert.match(keySegment, /^[A-Za-z0-9_~-]+$/, `Unsafe RTDB key segment: ${keySegment}`);
    assert.ok(!keySegment.includes('..'));
    assert.equal(new URL(url).pathname, `/family_budget/hash123/img/${keySegment}.json`);
  }

  // Empty, whitespace, and non-string IDs return null
  assert.equal(fb.getThumbUrl(''), null);
  assert.equal(fb.getThumbUrl('   '), null);
  assert.equal(fb.getThumbUrl(null), null);
  assert.equal(fb.getThumbUrl(undefined), null);
});

test('Regression #9: media-db normalizes receiptId with trim() consistently across all public APIs', async () => {
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });

  // Empty / whitespace / non-string rejected or return null/false cleanly
  await assert.rejects(() => saveReceiptMedia('   ', { thumbBlob: blob }), TypeError);
  await assert.rejects(() => saveReceiptMedia(null, { thumbBlob: blob }), TypeError);
  assert.equal(await getReceiptThumb('   '), null);
  assert.equal(await getReceiptFull('   '), null);
  assert.equal(await hasReceiptThumb('   '), false);
  await deleteReceiptMedia('   ');

  // Verify trimmed key is returned by saveReceiptMedia
  const res = await saveReceiptMedia('  rcpt_trim_1  ', { thumbBlob: blob });
  assert.equal(res.receiptId, 'rcpt_trim_1');
  assert.equal(res.thumbBytes, 3);
});

// ============================================================================
// 15. M1 Wave 3 CRDT Associativity & Absorption Regression Tests
// ============================================================================

test('Regression #10: mergeBillRecord preserves 3-replica associativity and never resurrects unchecked bills', () => {
  const A = createEmptyState();
  A.bills.rent = {
    id: 'rent',
    name: 'Rent',
    amount: 1500,
    paidMonths: { '2026-04': true },
    updatedAt: 100,
  };

  const B = createEmptyState();
  B.bills.rent = {
    id: 'rent',
    name: 'Rent',
    amount: 1500,
    paidMonths: { '2026-03': true },
    updatedAt: 300,
  };

  const C = createEmptyState();
  C.bills.rent = {
    id: 'rent',
    name: 'Rent',
    amount: 1500,
    paidMonths: { '2026-04': false },
    paidMonthsUpdatedAt: { '2026-04': 200 },
    updatedAt: 200,
  };

  const ab_c = mergeStates(mergeStates(A, B).state, C).state;
  const a_bc = mergeStates(A, mergeStates(B, C).state).state;

  assert.deepEqual(ab_c, a_bc, '(A ⊔ B) ⊔ C must equal A ⊔ (B ⊔ C)');
  assert.equal(ab_c.bills.rent.paidMonths['2026-04'], false);
  assert.equal(ab_c.bills.rent.paidMonthsUpdatedAt['2026-04'], 200);
  assert.equal(ab_c.bills.rent.paidMonths['2026-03'], true);
  assert.equal(ab_c.bills.rent.paidMonthsUpdatedAt['2026-03'], 300);

  // Also verify non-sticky paidMonthsUpdatedAt across 3 replicas when a newer true overwrites an older month
  const D = createEmptyState();
  D.bills.rent = { id: 'rent', name: 'Rent', amount: 1500, paidMonths: { '2026-04': true }, updatedAt: 100 };
  const E = createEmptyState();
  E.bills.rent = { id: 'rent', name: 'Rent', amount: 1500, paidMonths: {}, updatedAt: 200 };
  const F = createEmptyState();
  F.bills.rent = { id: 'rent', name: 'Rent', amount: 1500, paidMonths: { '2026-04': true }, updatedAt: 300 };

  const de_f = mergeStates(mergeStates(D, E).state, F).state;
  const d_ef = mergeStates(D, mergeStates(E, F).state).state;
  assert.deepEqual(de_f, d_ef, 'Intermediate paidMonthsUpdatedAt must not break 3-replica associativity');
});

test('Regression #11: mergeDebtRecord and mergeBillRecord satisfy absorption (no infinite sync oscillation)', () => {
  // Repro A: mergeDebtRecord equal-updatedAt tie-break with legacyPaidAmount
  const debtA = createEmptyState();
  debtA.debts.d1 = {
    id: 'd1',
    name: 'Omni',
    startingBalance: 5000,
    monthlyPlan: 500,
    paidAmount: 500,
    legacyPaidAmount: 500,
    updatedAt: 200,
  };
  const debtB = createEmptyState();
  debtB.debts.d1 = {
    id: 'd1',
    name: 'Car',
    startingBalance: 5000,
    monthlyPlan: 500,
    paidAmount: 0,
    updatedAt: 200,
  };

  const debtAB = mergeStates(debtA, debtB);
  const debtBA = mergeStates(debtB, debtA);
  assert.deepEqual(debtAB.state, debtBA.state, 'Debt merge must be commutative');

  const debtAbsorbA = mergeStates(debtAB.state, debtA);
  const debtAbsorbB = mergeStates(debtAB.state, debtB);
  assert.equal(debtAbsorbA.changed, false, 'merge(merge(A, B), A) must absorb with changed: false');
  assert.equal(debtAbsorbB.changed, false, 'merge(merge(A, B), B) must absorb with changed: false');
  assert.deepEqual(debtAbsorbA.state, debtAB.state);
  assert.deepEqual(debtAbsorbB.state, debtAB.state);

  // Repro B: mergeBillRecord equal-updatedAt tie-break with differing paidMonths
  const billA = createEmptyState();
  billA.bills.b1 = {
    id: 'b1',
    name: 'Rent',
    amount: 1500,
    paidMonths: { '2026-04': true },
    who: 'partner1',
    updatedAt: 200,
  };
  const billB = createEmptyState();
  billB.bills.b1 = {
    id: 'b1',
    name: 'Rent',
    amount: 1500,
    paidMonths: { '2026-03': true },
    who: 'partner2',
    updatedAt: 200,
  };

  const billAB = mergeStates(billA, billB);
  const billBA = mergeStates(billB, billA);
  assert.deepEqual(billAB.state, billBA.state, 'Bill merge must be commutative');

  const billAbsorbA = mergeStates(billAB.state, billA);
  const billAbsorbB = mergeStates(billAB.state, billB);
  assert.equal(billAbsorbA.changed, false, 'merge(merge(A, B), A) must absorb with changed: false');
  assert.equal(billAbsorbB.changed, false, 'merge(merge(A, B), B) must absorb with changed: false');
  assert.deepEqual(billAbsorbA.state, billAB.state);
  assert.deepEqual(billAbsorbB.state, billAB.state);
});

test('Regression #12: Randomized 3-replica CRDT laws (commutativity, idempotence, absorption, associativity) for bills and debts', () => {
  // Deterministic PRNG (mulberry32)
  let seed = 0x51a7e202;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];

  const makeRandomBill = () => {
    const ts = pick([0, 100, 200, 200, 300]);
    const bill = {
      id: 'b_fuzz',
      name: pick(['Rent', 'Water', 'Power']),
      amount: pick([100, 250, 1500]),
      who: pick(['partner1', 'partner2', 'joint']),
      paidMonths: {},
      updatedAt: ts,
    };
    const pmTs = {};
    let includeTsMap = rand() < 0.4;
    for (const m of ['2026-02', '2026-03', '2026-04']) {
      const r = rand();
      if (r < 0.45) {
        bill.paidMonths[m] = true;
        pmTs[m] = pick([ts, 50, 150, 250]);
      } else if (r < 0.65) {
        bill.paidMonths[m] = false;
        pmTs[m] = pick([ts, 50, 150, 250]);
        includeTsMap = true;
      }
    }
    if (includeTsMap && Object.keys(pmTs).length > 0) {
      bill.paidMonthsUpdatedAt = pmTs;
    }
    return bill;
  };

  const makeRandomDebt = () => {
    const ts = pick([0, 100, 200, 200, 300]);
    const debt = {
      id: 'd_fuzz',
      name: pick(['Omni', 'Car', 'Loan']),
      startingBalance: pick([2000, 5000]),
      monthlyPlan: pick([250, 500]),
      paidAmount: pick([0, 100, 500, 1000]),
      updatedAt: ts,
    };
    if (rand() < 0.45) {
      debt.legacyPaidAmount = pick([0, 200, 500, -10]);
    }
    if (rand() < 0.6) {
      debt.payments = {};
      for (const pid of ['p1', 'p2']) {
        if (rand() < 0.5) {
          debt.payments[pid] = {
            id: pid,
            amount: pick([50, 150, 300]),
            deleted: rand() < 0.2,
            updatedAt: pick([100, 200, 300]),
          };
        }
      }
    }
    return debt;
  };

  for (let i = 0; i < 150; i++) {
    const A = createEmptyState();
    const B = createEmptyState();
    const C = createEmptyState();
    A.bills.b_fuzz = makeRandomBill();
    B.bills.b_fuzz = makeRandomBill();
    C.bills.b_fuzz = makeRandomBill();
    A.debts.d_fuzz = makeRandomDebt();
    B.debts.d_fuzz = makeRandomDebt();
    C.debts.d_fuzz = makeRandomDebt();

    // Idempotence
    const aa = mergeStates(A, structuredClone(A));
    assert.equal(aa.changed, false, `Iteration ${i}: idempotence changed must be false`);
    assert.deepEqual(aa.state, A, `Iteration ${i}: idempotence state mismatch`);

    // Commutativity
    const ab = mergeStates(A, B);
    const ba = mergeStates(B, A);
    assert.deepEqual(ab.state, ba.state, `Iteration ${i}: commutativity failed`);

    // Absorption
    const ab_a = mergeStates(ab.state, A);
    const ab_b = mergeStates(ab.state, B);
    assert.equal(ab_a.changed, false, `Iteration ${i}: absorption (A⊔B)⊔A had changed: true`);
    assert.equal(ab_b.changed, false, `Iteration ${i}: absorption (A⊔B)⊔B had changed: true`);
    assert.deepEqual(ab_a.state, ab.state, `Iteration ${i}: absorption (A⊔B)⊔A state diverged`);
    assert.deepEqual(ab_b.state, ab.state, `Iteration ${i}: absorption (A⊔B)⊔B state diverged`);

    // 3-Replica Associativity
    const ab_c = mergeStates(ab.state, C).state;
    const bc = mergeStates(B, C).state;
    const a_bc = mergeStates(A, bc).state;
    assert.deepEqual(ab_c, a_bc, `Iteration ${i}: 3-replica associativity (A⊔B)⊔C !== A⊔(B⊔C)`);
  }
});


