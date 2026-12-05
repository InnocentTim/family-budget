/**
 * CRDT-style Last-Write-Wins (LWW) state store (v2) for Family Budget.
 * Every record (income, transaction, bill, debt, budget, receipt, merchantRule)
 * is keyed by UUID/stable key with an `updatedAt` timestamp and `deleted`
 * tombstone so concurrent edits from two phones merge cleanly without
 * overwriting each other. Progressive budget and partial bill totals are
 * derived dynamically from transactions so concurrent updates never conflict.
 */

export const CATEGORIES = {
  expense: [
    { id: 'groceries', label: 'Groceries', icon: '🛒' },
    { id: 'bills', label: 'Bills & Utilities', icon: '⚡' },
    { id: 'housing', label: 'Rent / Housing', icon: '🏠' },
    { id: 'kids', label: 'Baby & Kids', icon: '🍼' },
    { id: 'fuel', label: 'Transport & Fuel', icon: '⛽' },
    { id: 'household', label: 'Household', icon: '🏡' },
    { id: 'health', label: 'Health & Pharmacy', icon: '💊' },
    { id: 'dining', label: 'Food & Dining', icon: '🍽️' },
    { id: 'debt', label: 'Debt Payment', icon: '📉' },
    { id: 'other', label: 'Other', icon: '📦' },
  ],
  income: [
    { id: 'salary', label: 'Salary', icon: '💰' },
    { id: 'side', label: 'Side Income', icon: '✨' },
    { id: 'refund', label: 'Refund / Cashback', icon: '↩️' },
    { id: 'gift', label: 'Gift / Transfer', icon: '🎁' },
    { id: 'other_in', label: 'Other Income', icon: '➕' },
  ],
};

export const BILL_CATEGORIES = [
  { id: 'housing', label: 'Rent / Housing', icon: '🏠' },
  { id: 'utilities', label: 'Utilities (Power & Water)', icon: '⚡' },
  { id: 'telecom', label: 'Internet & Mobile', icon: '📡' },
  { id: 'insurance', label: 'Insurance', icon: '🛡️' },
  { id: 'childcare', label: 'Childcare / School', icon: '🍼' },
  { id: 'debt', label: 'Loan / Debt Payment', icon: '📉' },
  { id: 'transport', label: 'Auto & Transport', icon: '🚗' },
  { id: 'subscriptions', label: 'Subscriptions', icon: '📱' },
  { id: 'variable_budget', label: 'Food & Variable Budget', icon: '🛒' },
  { id: 'other', label: 'Other Bill', icon: '🧾' },
];

export const VARIABLE_CATEGORIES = [
  { id: 'groceries', label: 'Groceries & Supermarket', icon: '🛒' },
  { id: 'dining', label: 'Food & Dining', icon: '🍽️' },
  { id: 'fuel', label: 'Transport & Fuel', icon: '⛽' },
  { id: 'household', label: 'Household & Supplies', icon: '🏡' },
  { id: 'kids', label: 'Baby & Kids', icon: '🍼' },
  { id: 'health', label: 'Health & Pharmacy', icon: '💊' },
  { id: 'other', label: 'Other Variable', icon: '📦' },
];

export const CURACAO_BILL_TEMPLATES = [
  { name: 'Rent / Mortgage', category: 'housing', dueDay: 1, who: 'joint', method: 'Bank Transfer', amount: 0, notes: '' },
  { name: 'Aqualectra (Electricity / Pagatinu)', category: 'utilities', dueDay: 15, who: 'joint', method: 'Pagatinu / Transfer', amount: 0, notes: '' },
  { name: 'Aqualectra (Water)', category: 'utilities', dueDay: 15, who: 'joint', method: 'Bank Transfer', amount: 0, notes: '' },
  { name: 'Flow / Digicel (Internet & Mobile)', category: 'telecom', dueDay: 25, who: 'joint', method: 'Online / Transfer', amount: 0, notes: '' },
  { name: 'Car / Health Insurance', category: 'insurance', dueDay: 1, who: 'joint', method: 'Auto-debit', amount: 0, notes: '' },
  { name: 'Daycare / School', category: 'childcare', dueDay: 1, who: 'joint', method: 'Bank Transfer', amount: 0, notes: '' },
  { name: 'Selikor (Waste Collection)', category: 'utilities', dueDay: 'EOM', who: 'joint', method: 'Bank Transfer', amount: 0, notes: '' },
  { name: 'Fuel & Transport', category: 'transport', dueDay: 'EOM', who: 'joint', method: 'Card / Cash', amount: 0, notes: '' },
];

export function getCategoryMeta(type, categoryId) {
  const list = CATEGORIES[type] || CATEGORIES.expense;
  return (
    list.find((c) => c.id === categoryId) ||
    CATEGORIES.expense.find((c) => c.id === categoryId) ||
    CATEGORIES.income.find((c) => c.id === categoryId) ||
    BILL_CATEGORIES.find((c) => c.id === categoryId) || {
      id: categoryId || 'other',
      label: categoryId || 'Other',
      icon: type === 'income' ? '💰' : '📦',
    }
  );
}

export function createEmptyState() {
  return {
    version: 2,
    settings: {
      currency: 'XCG',
      partner1: 'Husband',
      partner2: 'Wife',
      updatedAt: 0,
    },
    income: {},
    transactions: {},
    bills: {},
    debts: {},
    budgets: {},
    receipts: {},
    merchantRules: {},
  };
}

export function makeId(prefix = 'id') {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round2(n) {
  return Math.round(safeNum(n) * 100) / 100;
}

function canonicalize(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) {
      sorted[key] = canonicalize(value[key]);
    }
  }
  return sorted;
}

function canonicalStringify(value) {
  return JSON.stringify(canonicalize(value));
}

function normalizeState(raw) {
  const empty = createEmptyState();
  if (!raw || typeof raw !== 'object') {
    return empty;
  }
  return {
    version: 2,
    settings: {
      ...empty.settings,
      ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}),
    },
    income: raw.income && typeof raw.income === 'object' ? raw.income : {},
    transactions: raw.transactions && typeof raw.transactions === 'object' ? raw.transactions : {},
    bills: raw.bills && typeof raw.bills === 'object' ? raw.bills : {},
    debts: raw.debts && typeof raw.debts === 'object' ? raw.debts : {},
    budgets: raw.budgets && typeof raw.budgets === 'object' ? raw.budgets : {},
    receipts: raw.receipts && typeof raw.receipts === 'object' ? raw.receipts : {},
    merchantRules: raw.merchantRules && typeof raw.merchantRules === 'object' ? raw.merchantRules : {},
  };
}

function projectRecord(item, omitKeys) {
  if (!omitKeys || omitKeys.length === 0 || !item || typeof item !== 'object') {
    return item;
  }
  const copy = { ...item };
  for (const key of omitKeys) {
    delete copy[key];
  }
  return copy;
}

function pickLwwRecord(localItem, remoteItem, omitKeys = []) {
  const localTs = safeNum(localItem?.updatedAt);
  const remoteTs = safeNum(remoteItem?.updatedAt);
  if (remoteTs > localTs) return remoteItem;
  if (localTs > remoteTs) return localItem;
  const localProj = canonicalStringify(projectRecord(localItem, omitKeys));
  const remoteProj = canonicalStringify(projectRecord(remoteItem, omitKeys));
  return remoteProj > localProj ? remoteItem : localItem;
}

export function mergeRecordMap(localMap = {}, remoteMap = {}, itemMerger = null) {
  const merged = { ...(localMap || {}) };
  const changedKeys = [];

  for (const [id, remoteItem] of Object.entries(remoteMap || {})) {
    if (!remoteItem || typeof remoteItem !== 'object') continue;
    const localItem = merged[id];

    if (!localItem) {
      merged[id] = remoteItem;
      changedKeys.push(id);
      continue;
    }

    if (typeof itemMerger === 'function') {
      const nextItem = itemMerger(localItem, remoteItem);
      if (canonicalStringify(nextItem) !== canonicalStringify(localItem)) {
        merged[id] = nextItem;
        changedKeys.push(id);
      }
      continue;
    }

    const remoteTs = safeNum(remoteItem.updatedAt);
    const localTs = safeNum(localItem.updatedAt);

    if (remoteTs > localTs) {
      merged[id] = remoteItem;
      changedKeys.push(id);
    } else if (remoteTs === localTs) {
      if (canonicalStringify(remoteItem) > canonicalStringify(localItem)) {
        merged[id] = remoteItem;
        changedKeys.push(id);
      }
    }
  }

  return { merged, changedKeys };
}

function extractPaidMonthEntry(bill, monthKey) {
  const pm = bill?.paidMonths;
  if (!pm || typeof pm !== 'object' || !(monthKey in pm)) {
    return null;
  }
  const raw = pm[monthKey];
  const billTs = safeNum(bill?.updatedAt);
  if (raw && typeof raw === 'object') {
    return {
      val: Boolean(raw.paid),
      ts: safeNum(raw.updatedAt ?? bill?.paidMonthsUpdatedAt?.[monthKey] ?? billTs),
    };
  }
  return {
    val: Boolean(raw),
    ts: safeNum(bill?.paidMonthsUpdatedAt?.[monthKey] ?? billTs),
  };
}

function mergeBillRecord(localBill, remoteBill) {
  if (canonicalStringify(localBill) === canonicalStringify(remoteBill)) {
    return localBill;
  }

  const winner = pickLwwRecord(localBill, remoteBill, ['paidMonths', 'paidMonthsUpdatedAt', 'updatedAt']);
  const localPM = localBill?.paidMonths && typeof localBill.paidMonths === 'object' ? localBill.paidMonths : {};
  const remotePM = remoteBill?.paidMonths && typeof remoteBill.paidMonths === 'object' ? remoteBill.paidMonths : {};

  const allMonths = Array.from(new Set([...Object.keys(localPM), ...Object.keys(remotePM)])).sort();
  const mergedPaidMonths = {};
  const mergedPaidMonthsTs = {};
  let hasFalse = false;

  for (const m of allMonths) {
    const lEntry = extractPaidMonthEntry(localBill, m);
    const rEntry = extractPaidMonthEntry(remoteBill, m);

    let chosen;
    if (lEntry && rEntry) {
      if (rEntry.ts > lEntry.ts) {
        chosen = rEntry;
      } else if (lEntry.ts > rEntry.ts) {
        chosen = lEntry;
      } else {
        chosen = { val: Boolean(lEntry.val || rEntry.val), ts: lEntry.ts };
      }
    } else {
      chosen = lEntry || rEntry;
    }

    mergedPaidMonths[m] = chosen.val;
    mergedPaidMonthsTs[m] = chosen.ts;
    if (!chosen.val) hasFalse = true;
  }

  const maxUpdatedAt = Math.max(safeNum(localBill?.updatedAt), safeNum(remoteBill?.updatedAt));
  const hasDifferentMonthTs = allMonths.some((m) => mergedPaidMonthsTs[m] !== maxUpdatedAt);

  const nextBill = {
    ...winner,
    paidMonths: mergedPaidMonths,
    updatedAt: maxUpdatedAt,
  };

  if (allMonths.length > 0 && (hasFalse || hasDifferentMonthTs)) {
    nextBill.paidMonthsUpdatedAt = mergedPaidMonthsTs;
  } else {
    delete nextBill.paidMonthsUpdatedAt;
  }

  return nextBill;
}

function mergeDebtRecord(localDebt, remoteDebt) {
  if (canonicalStringify(localDebt) === canonicalStringify(remoteDebt)) {
    return localDebt;
  }

  const omitKeys = ['payments', 'paidAmount', 'legacyPaidAmount', 'updatedAt'];
  const winner = pickLwwRecord(localDebt, remoteDebt, omitKeys);
  const localPayments = localDebt?.payments && typeof localDebt.payments === 'object' ? localDebt.payments : {};
  const remotePayments = remoteDebt?.payments && typeof remoteDebt.payments === 'object' ? remoteDebt.payments : {};

  const paymentsMerge = mergeRecordMap(localPayments, remotePayments);
  const mergedPayments = paymentsMerge.merged;

  const legacyBase = round2(
    Math.max(0, safeNum(localDebt?.legacyPaidAmount), safeNum(remoteDebt?.legacyPaidAmount))
  );
  const maxUpdatedAt = Math.max(safeNum(localDebt?.updatedAt), safeNum(remoteDebt?.updatedAt));

  if (Object.keys(mergedPayments).length > 0) {
    const paymentsSum = Object.values(mergedPayments).reduce((sum, p) => {
      if (!p || p.deleted) return sum;
      return sum + safeNum(p.amount);
    }, 0);
    const mergedDebt = {
      ...winner,
      payments: mergedPayments,
      paidAmount: round2(legacyBase + paymentsSum),
      updatedAt: maxUpdatedAt,
    };
    if (legacyBase > 0) {
      mergedDebt.legacyPaidAmount = legacyBase;
    } else {
      delete mergedDebt.legacyPaidAmount;
    }
    return mergedDebt;
  }

  const nextDebt = {
    ...winner,
    updatedAt: maxUpdatedAt,
  };

  if (
    (localDebt?.payments && typeof localDebt.payments === 'object') ||
    (remoteDebt?.payments && typeof remoteDebt.payments === 'object')
  ) {
    nextDebt.payments = {};
  } else {
    delete nextDebt.payments;
  }

  if (legacyBase > 0) {
    nextDebt.legacyPaidAmount = legacyBase;
  } else {
    delete nextDebt.legacyPaidAmount;
  }

  const localTs = safeNum(localDebt?.updatedAt);
  const remoteTs = safeNum(remoteDebt?.updatedAt);
  if (
    localTs === remoteTs &&
    canonicalStringify(projectRecord(localDebt, omitKeys)) ===
      canonicalStringify(projectRecord(remoteDebt, omitKeys))
  ) {
    const lHas =
      Boolean(localDebt) &&
      Object.prototype.hasOwnProperty.call(localDebt, 'paidAmount') &&
      localDebt.paidAmount !== undefined;
    const rHas =
      Boolean(remoteDebt) &&
      Object.prototype.hasOwnProperty.call(remoteDebt, 'paidAmount') &&
      remoteDebt.paidAmount !== undefined;
    if (lHas && rHas) {
      const lNum = safeNum(localDebt.paidAmount);
      const rNum = safeNum(remoteDebt.paidAmount);
      if (rNum > lNum) {
        nextDebt.paidAmount = remoteDebt.paidAmount;
      } else if (lNum > rNum) {
        nextDebt.paidAmount = localDebt.paidAmount;
      } else {
        nextDebt.paidAmount =
          canonicalStringify(remoteDebt.paidAmount) > canonicalStringify(localDebt.paidAmount)
            ? remoteDebt.paidAmount
            : localDebt.paidAmount;
      }
    } else if (lHas) {
      nextDebt.paidAmount = localDebt.paidAmount;
    } else if (rHas) {
      nextDebt.paidAmount = remoteDebt.paidAmount;
    }
  }

  return nextDebt;
}

/**
 * Merges a remote state snapshot into local state using LWW timestamps.
 * Seamlessly upgrades v1 states to v2, merges all 7 record maps, and merges
 * `bill.paidMonths` and `debt.payments` non-destructively.
 * Returns `{ state, changed, remoteDiff }`.
 */
export function mergeStates(localState, remoteState) {
  const base = normalizeState(localState);
  const emptyDiff = {
    income: [],
    transactions: [],
    bills: [],
    debts: [],
    budgets: [],
    receipts: [],
    merchantRules: [],
  };

  if (!remoteState || typeof remoteState !== 'object') {
    return { state: base, changed: false, remoteDiff: emptyDiff };
  }

  const incoming = normalizeState(remoteState);

  const incomeMerge = mergeRecordMap(base.income, incoming.income);
  const txMerge = mergeRecordMap(base.transactions, incoming.transactions);
  const billMerge = mergeRecordMap(base.bills, incoming.bills, mergeBillRecord);
  const debtMerge = mergeRecordMap(base.debts, incoming.debts, mergeDebtRecord);
  const budgetMerge = mergeRecordMap(base.budgets, incoming.budgets);
  const receiptMerge = mergeRecordMap(base.receipts, incoming.receipts);
  const ruleMerge = mergeRecordMap(base.merchantRules, incoming.merchantRules);

  const winningSettings = pickLwwRecord(base.settings, incoming.settings);
  const settings = {
    ...createEmptyState().settings,
    ...winningSettings,
  };
  const settingsChanged = canonicalStringify(settings) !== canonicalStringify(base.settings);

  const changed =
    settingsChanged ||
    incomeMerge.changedKeys.length > 0 ||
    txMerge.changedKeys.length > 0 ||
    billMerge.changedKeys.length > 0 ||
    debtMerge.changedKeys.length > 0 ||
    budgetMerge.changedKeys.length > 0 ||
    receiptMerge.changedKeys.length > 0 ||
    ruleMerge.changedKeys.length > 0;

  return {
    state: {
      version: 2,
      settings,
      income: incomeMerge.merged,
      transactions: txMerge.merged,
      bills: billMerge.merged,
      debts: debtMerge.merged,
      budgets: budgetMerge.merged,
      receipts: receiptMerge.merged,
      merchantRules: ruleMerge.merged,
    },
    changed,
    remoteDiff: {
      income: incomeMerge.changedKeys,
      transactions: txMerge.changedKeys,
      bills: billMerge.changedKeys,
      debts: debtMerge.changedKeys,
      budgets: budgetMerge.changedKeys,
      receipts: receiptMerge.changedKeys,
      merchantRules: ruleMerge.changedKeys,
    },
  };
}

/**
 * Resolves a bill dueDay (`1..31` or `'EOM'`) for a given year and 1-indexed month.
 */
export function resolveDueDay(dueDay, year, month1Indexed) {
  const daysInMonth = new Date(Number(year), Number(month1Indexed), 0).getDate();
  if (typeof dueDay === 'string' && /^(eom|end\s*of\s*month)$/i.test(dueDay.trim())) {
    return daysInMonth;
  }
  const n = typeof dueDay === 'number' ? Math.trunc(dueDay) : parseInt(String(dueDay ?? ''), 10);
  if (!Number.isFinite(n)) {
    return 1;
  }
  return Math.max(1, Math.min(daysInMonth, n));
}

/**
 * Dynamically computes progressive budget progress for a budget bucket in `monthKey`.
 */
export function computeBudgetProgress(state, budgetId, monthKey) {
  const budget = state?.budgets?.[budgetId] || null;
  if (!budget || budget.deleted) {
    return {
      budget: null,
      limit: 0,
      spent: 0,
      remaining: 0,
      percent: 0,
      status: 'on_track',
      txCount: 0,
    };
  }

  const limit = round2(Math.max(0, safeNum(budget.monthlyLimit)));
  let spentSum = 0;
  let txCount = 0;

  for (const tx of Object.values(state?.transactions || {})) {
    if (!tx || tx.deleted || tx.type !== 'expense') continue;
    if (getMonthKey(tx.date) !== monthKey) continue;
    const matchesBudget =
      tx.budgetId === budget.id ||
      (!tx.budgetId && budget.category && tx.category === budget.category);
    if (!matchesBudget) continue;
    spentSum += safeNum(tx.amount);
    txCount++;
  }

  const spent = round2(spentSum);
  const remaining = round2(limit - spent);
  const rawPercent = limit > 0 ? (spent / limit) * 100 : (spent > 0 ? 100 : 0);
  const percent = round2(rawPercent);

  let status = 'on_track';
  if (remaining < 0) {
    status = 'over_budget';
  } else if (rawPercent >= 75) {
    status = 'near_limit';
  }

  return {
    budget,
    limit,
    spent,
    remaining,
    percent,
    status,
    txCount,
  };
}

/**
 * Dynamically computes partial/full payment status for a recurring bill in `monthKey`.
 * Combines explicit `paidMonths[monthKey]` with linked expense transactions
 * (`tx.billId === bill.id` or legacy `billtx_${bill.id}_${monthKey}`) without double-counting.
 */
export function computeBillStatus(state, bill, monthKey) {
  const billObj = typeof bill === 'string' ? state?.bills?.[bill] : bill;
  if (!billObj || billObj.deleted) {
    return {
      planned: 0,
      actualPaid: 0,
      remaining: 0,
      percent: 0,
      isPaid: false,
      isOverpaid: false,
      linkedTxCount: 0,
    };
  }

  const planned = round2(Math.max(0, safeNum(billObj.amount)));
  const transactions = state?.transactions || {};
  const seenIds = new Set();
  let txSum = 0;
  let linkedTxCount = 0;

  for (const [key, tx] of Object.entries(transactions)) {
    if (!tx || tx.deleted || tx.type !== 'expense') continue;
    if (getMonthKey(tx.date) !== monthKey) continue;
    if (tx.billId === billObj.id) {
      seenIds.add(key);
      if (tx.id !== undefined && tx.id !== null) {
        seenIds.add(tx.id);
      }
      txSum += safeNum(tx.amount);
      linkedTxCount++;
    }
  }

  const legacyId = `billtx_${billObj.id}_${monthKey}`;
  const legacyTx = transactions[legacyId];
  if (legacyTx && !legacyTx.deleted && legacyTx.type === 'expense' && !seenIds.has(legacyId)) {
    seenIds.add(legacyId);
    if (legacyTx.id !== undefined && legacyTx.id !== null) {
      seenIds.add(legacyTx.id);
    }
    txSum += safeNum(legacyTx.amount);
    linkedTxCount++;
  }

  const txPaid = round2(txSum);
  const explicitPaid = Boolean(billObj.paidMonths && billObj.paidMonths[monthKey]);
  const actualPaid = round2(explicitPaid ? Math.max(txPaid, planned) : txPaid);
  const remaining = round2(Math.max(0, planned - actualPaid));
  const isPaid = explicitPaid || (planned > 0 ? actualPaid >= planned : actualPaid > 0);
  const isOverpaid = planned > 0 && actualPaid > planned;
  const percent = planned > 0 ? round2((actualPaid / planned) * 100) : (isPaid ? 100 : 0);

  return {
    planned,
    actualPaid,
    remaining,
    percent,
    isPaid,
    isOverpaid,
    linkedTxCount,
  };
}

/**
 * Computes monthly KPIs, variable spending, and per-partner totals for `monthKey`.
 */
export function computeMonthlySummary(state, monthKey) {
  let txIncomeSum = 0;
  let incomeMapSum = 0;
  let variableSpendSum = 0;
  const partnerTotals = { partner1: 0, partner2: 0, joint: 0 };

  for (const [key, tx] of Object.entries(state?.transactions || {})) {
    if (!tx || tx.deleted) continue;
    if (getMonthKey(tx.date) !== monthKey) continue;
    const amt = safeNum(tx.amount);
    if (tx.type === 'income') {
      txIncomeSum += amt;
    } else if (tx.type === 'expense') {
      const isBillTx = Boolean(tx.billId) || String(tx.id || key || '').startsWith('billtx_');
      if (!isBillTx) {
        variableSpendSum += amt;
      }
      if (tx.who === 'partner1') {
        partnerTotals.partner1 += amt;
      } else if (tx.who === 'partner2') {
        partnerTotals.partner2 += amt;
      } else {
        partnerTotals.joint += amt;
      }
    }
  }

  for (const inc of Object.values(state?.income || {})) {
    if (!inc || inc.deleted) continue;
    if (inc.month && inc.month !== monthKey) continue;
    const hasActual = inc.actual !== undefined && inc.actual !== null && inc.actual !== '';
    incomeMapSum += safeNum(hasActual ? inc.actual : inc.planned);
  }

  const activeBills = Object.values(state?.bills || {}).filter((b) => b && !b.deleted);
  let plannedBillsSum = 0;
  let paidBillsSum = 0;
  let leftToPaySum = 0;
  let allBillsPaid = activeBills.length > 0;

  for (const bill of activeBills) {
    const status = computeBillStatus(state, bill, monthKey);
    plannedBillsSum += status.planned;
    paidBillsSum += status.actualPaid;
    leftToPaySum += status.remaining;
    if (!status.isPaid) {
      allBillsPaid = false;
    }
  }

  const totalIncome = round2(txIncomeSum + incomeMapSum);
  const plannedBills = round2(plannedBillsSum);
  const paidBillsSoFar = round2(paidBillsSum);
  const leftToPay = round2(leftToPaySum);
  const totalVariableSpend = round2(variableSpendSum);
  const netSurplus = round2(totalIncome - Math.max(plannedBills, paidBillsSoFar) - totalVariableSpend);

  partnerTotals.partner1 = round2(partnerTotals.partner1);
  partnerTotals.partner2 = round2(partnerTotals.partner2);
  partnerTotals.joint = round2(partnerTotals.joint);

  return {
    totalIncome,
    plannedBills,
    paidBillsSoFar,
    leftToPay,
    netSurplus,
    totalVariableSpend,
    partnerTotals,
    allBillsPaid,
  };
}

/**
 * Computes debt payoff progress, remaining balance, and dynamic ETA.
 */
export function computeDebtSummary(debt, state) {
  const debtObj = typeof debt === 'string' ? state?.debts?.[debt] : debt;
  if (!debtObj || debtObj.deleted) {
    return {
      startingBalance: 0,
      totalPaid: 0,
      remaining: 0,
      percent: 0,
      estMonths: null,
      isDebtFree: false,
      etaLabel: '—',
    };
  }

  const startingBalance = round2(Math.max(0, safeNum(debtObj.startingBalance)));
  let totalPaid = 0;

  if (debtObj.payments && typeof debtObj.payments === 'object' && Object.keys(debtObj.payments).length > 0) {
    const paymentsSum = Object.values(debtObj.payments).reduce((sum, p) => {
      if (!p || p.deleted) return sum;
      return sum + safeNum(p.amount);
    }, 0);
    totalPaid = round2(Math.max(0, safeNum(debtObj.legacyPaidAmount) + paymentsSum));
  } else {
    totalPaid = round2(Math.max(0, safeNum(debtObj.paidAmount)));
  }

  const remaining = round2(Math.max(0, startingBalance - totalPaid));
  const percent = startingBalance > 0 ? round2(Math.min(100, (totalPaid / startingBalance) * 100)) : 0;
  const isDebtFree = startingBalance > 0 && remaining === 0;
  const monthlyPlan = safeNum(debtObj.monthlyPlan);
  const estMonths = isDebtFree
    ? 0
    : (remaining > 0 && monthlyPlan > 0 ? Math.ceil(remaining / monthlyPlan) : null);
  const etaLabel = isDebtFree
    ? 'DEBT FREE! 🎉'
    : (estMonths !== null ? `${estMonths} mo${estMonths === 1 ? '' : 's'}` : '—');

  return {
    startingBalance,
    totalPaid,
    remaining,
    percent,
    estMonths,
    isDebtFree,
    etaLabel,
  };
}

export function formatMoney(amount, currency = 'XCG') {
  const num = safeNum(amount);
  const formatted = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${num < 0 ? '-' : ''}${currency} ${formatted}`;
}

export function getMonthKey(dateStrOrDate) {
  if (typeof dateStrOrDate === 'string' && /^\d{4}-\d{2}/.test(dateStrOrDate)) {
    return dateStrOrDate.slice(0, 7);
  }
  const d = dateStrOrDate instanceof Date ? dateStrOrDate : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getTodayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
