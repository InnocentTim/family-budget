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
    goals: {},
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
    goals: raw.goals && typeof raw.goals === 'object' ? raw.goals : {},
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

function mergeGoalRecord(localGoal, remoteGoal) {
  if (canonicalStringify(localGoal) === canonicalStringify(remoteGoal)) {
    return localGoal;
  }
  const omitKeys = ['entries', 'updatedAt'];
  const winner = pickLwwRecord(localGoal, remoteGoal, omitKeys);
  const localEntries = localGoal?.entries && typeof localGoal.entries === 'object' ? localGoal.entries : {};
  const remoteEntries = remoteGoal?.entries && typeof remoteGoal.entries === 'object' ? remoteGoal.entries : {};
  const entriesMerge = mergeRecordMap(localEntries, remoteEntries);
  const maxUpdatedAt = Math.max(safeNum(localGoal?.updatedAt), safeNum(remoteGoal?.updatedAt));
  return {
    ...winner,
    entries: entriesMerge.merged,
    updatedAt: maxUpdatedAt,
  };
}

/**
 * Merges a remote state snapshot into local state using LWW timestamps.
 * Seamlessly upgrades v1 states to v2, merges all record maps, and merges
 * `bill.paidMonths`, `debt.payments`, and `goal.entries` non-destructively.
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
    goals: [],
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
  const goalMerge = mergeRecordMap(base.goals, incoming.goals, mergeGoalRecord);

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
    ruleMerge.changedKeys.length > 0 ||
    goalMerge.changedKeys.length > 0;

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
      goals: goalMerge.merged,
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
      goals: goalMerge.changedKeys,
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

/**
 * Computes live progress for a personal or shared savings goal / budget pot.
 */
export function computeGoalProgress(goal) {
  if (!goal || goal.deleted) {
    return {
      targetAmount: 0,
      totalSaved: 0,
      totalSpent: 0,
      currentBalance: 0,
      remainingToTarget: 0,
      percent: 0,
      isReached: false,
      monthlySaveTarget: 0,
    };
  }
  const targetAmount = round2(Math.max(0, safeNum(goal.targetAmount)));
  const monthlySaveTarget = round2(Math.max(0, safeNum(goal.monthlySaveTarget)));
  let totalSaved = 0;
  let totalSpent = 0;

  for (const entry of Object.values(goal.entries || {})) {
    if (!entry || entry.deleted) continue;
    const amt = Math.max(0, safeNum(entry.amount));
    if (entry.type === 'spend') {
      totalSpent += amt;
    } else {
      totalSaved += amt;
    }
  }

  totalSaved = round2(totalSaved);
  totalSpent = round2(totalSpent);
  const currentBalance = round2(totalSaved - totalSpent);
  const remainingToTarget = targetAmount > 0 ? round2(Math.max(0, targetAmount - totalSaved)) : 0;
  const percent = targetAmount > 0 ? round2(Math.min(100, (totalSaved / targetAmount) * 100)) : 0;
  const isReached = targetAmount > 0 && totalSaved >= targetAmount;

  return {
    targetAmount,
    totalSaved,
    totalSpent,
    currentBalance,
    remainingToTarget,
    percent,
    isReached,
    monthlySaveTarget,
  };
}

/**
 * Computes income-proportional Fair Split advice, accurate per-partner paid
 * totals (including bills and debt payments), and leftover allocation
 * (Savings Pot + Street Money + Unallocated Cushion).
 */
export function computeFairSplitPlan(state, monthKey) {
  let partner1Income = 0;
  let partner2Income = 0;
  let jointIncome = 0;

  let partner1Paid = 0;
  let partner2Paid = 0;
  let jointPaid = 0;

  const billIdsWithTx = new Set();

  const personalBillIds = new Set();
  for (const bill of Object.values(state?.bills || {})) {
    if (bill && !bill.deleted && bill.isPersonal) {
      personalBillIds.add(bill.id);
    }
  }

  for (const [key, tx] of Object.entries(state?.transactions || {})) {
    if (!tx || tx.deleted) continue;
    if (getMonthKey(tx.date) !== monthKey) continue;
    const amt = safeNum(tx.amount);

    if (tx.type === 'income') {
      if (tx.who === 'partner1') partner1Income += amt;
      else if (tx.who === 'partner2') partner2Income += amt;
      else jointIncome += amt;
    } else if (tx.type === 'expense') {
      // Skip personal-goal-only withdrawals from shared household contribution tracking
      if (tx.personalGoalOnly) continue;

      let linkedBillId = tx.billId || null;
      const idStr = String(tx.id || key || '');
      if (!linkedBillId && idStr.startsWith('billtx_')) {
        const parts = idStr.split('_');
        if (parts.length >= 3) linkedBillId = parts.slice(1, -1).join('_');
      }
      if (linkedBillId) billIdsWithTx.add(linkedBillId);
      // Personal bills (e.g. child allowance) do not count as shared household contributions
      if (linkedBillId && personalBillIds.has(linkedBillId)) continue;

      if (tx.who === 'partner1') partner1Paid += amt;
      else if (tx.who === 'partner2') partner2Paid += amt;
      else jointPaid += amt;
    }
  }

  for (const inc of Object.values(state?.income || {})) {
    if (!inc || inc.deleted) continue;
    if (inc.month && inc.month !== monthKey) continue;
    const hasActual = inc.actual !== undefined && inc.actual !== null && inc.actual !== '';
    const amt = safeNum(hasActual ? inc.actual : inc.planned);
    if (inc.who === 'partner1') partner1Income += amt;
    else if (inc.who === 'partner2') partner2Income += amt;
    else jointIncome += amt;
  }

  // Separate shared bills from personal bills (e.g. child allowance)
  let plannedBills = 0;
  let partner1PersonalBills = 0;
  let partner2PersonalBills = 0;
  for (const bill of Object.values(state?.bills || {})) {
    if (!bill || bill.deleted) continue;
    const amt = Math.max(0, safeNum(bill.amount));
    if (bill.isPersonal) {
      if (bill.who === 'partner2') partner2PersonalBills += amt;
      else partner1PersonalBills += amt;
      continue;
    }
    plannedBills += amt;
    if (bill.paidMonths?.[monthKey] && !billIdsWithTx.has(bill.id)) {
      if (bill.who === 'partner1') partner1Paid += amt;
      else if (bill.who === 'partner2') partner2Paid += amt;
      else jointPaid += amt;
    }
  }

  // Shared progressive variable budget caps (e.g. Food/Groceries, Fuel)
  let sharedVariableCaps = 0;
  for (const budget of Object.values(state?.budgets || {})) {
    if (!budget || budget.deleted) continue;
    sharedVariableCaps += Math.max(0, safeNum(budget.monthlyLimit));
  }

  // Active debt monthly plans
  let sharedDebtPlans = 0;
  for (const debt of Object.values(state?.debts || {})) {
    if (!debt || debt.deleted) continue;
    const summary = computeDebtSummary(debt, state);
    if (!summary.isDebtFree) {
      sharedDebtPlans += Math.max(0, safeNum(debt.monthlyPlan));
    }
  }

  // Personal goals monthly targets & this-month contributions
  let partner1PersonalMonthly = 0;
  let partner2PersonalMonthly = 0;
  for (const goal of Object.values(state?.goals || {})) {
    if (!goal || goal.deleted) continue;
    const mTarget = Math.max(0, safeNum(goal.monthlySaveTarget));
    if (goal.owner === 'partner1') partner1PersonalMonthly += mTarget;
    else if (goal.owner === 'partner2') partner2PersonalMonthly += mTarget;
  }

  partner1Income = round2(partner1Income);
  partner2Income = round2(partner2Income);
  jointIncome = round2(jointIncome);
  const totalIncome = round2(partner1Income + partner2Income + jointIncome);

  const effP1Income = round2(partner1Income + jointIncome / 2);
  const effP2Income = round2(partner2Income + jointIncome / 2);
  const hasIncome = totalIncome > 0;

  const partner1SharePct = hasIncome ? round2((effP1Income / totalIncome) * 100) : 50;
  const partner2SharePct = round2(100 - partner1SharePct);

  plannedBills = round2(plannedBills);
  sharedVariableCaps = round2(sharedVariableCaps);
  sharedDebtPlans = round2(sharedDebtPlans);
  const totalSharedCosts = round2(plannedBills + sharedVariableCaps + sharedDebtPlans);

  const partner1FairShare = round2(totalSharedCosts * (partner1SharePct / 100));
  const partner2FairShare = round2(totalSharedCosts - partner1FairShare);

  partner1Paid = round2(partner1Paid);
  partner2Paid = round2(partner2Paid);
  jointPaid = round2(jointPaid);

  const partner1Remaining = round2(partner1FairShare - partner1Paid);
  const partner2Remaining = round2(partner2FairShare - partner2Paid);

  partner1PersonalBills = round2(partner1PersonalBills);
  partner2PersonalBills = round2(partner2PersonalBills);

  const partner1PersonalLeftover = round2(
    effP1Income - partner1FairShare - partner1PersonalMonthly - partner1PersonalBills
  );
  const partner2PersonalLeftover = round2(
    effP2Income - partner2FairShare - partner2PersonalMonthly - partner2PersonalBills
  );

  const householdLeftover = round2(totalIncome - totalSharedCosts);
  const rawSavings = round2(Math.max(0, safeNum(state?.settings?.savingsPotMonthly)));
  const rawStreet = round2(Math.max(0, safeNum(state?.settings?.streetMoneyMonthly)));
  const explicitMode = state?.settings?.leftoverMode;
  const leftoverMode =
    explicitMode === 'ratio_2_1' || explicitMode === 'fixed_street' || explicitMode === 'fixed'
      ? explicitMode
      : rawSavings > 0 || rawStreet > 0
        ? 'fixed'
        : 'ratio_2_1';

  let savingsPotMonthly = rawSavings;
  let streetMoneyMonthly = rawStreet;
  let unallocatedLeftover = 0;

  if (leftoverMode === 'ratio_2_1') {
    const pos = Math.max(0, householdLeftover);
    savingsPotMonthly = round2((pos * 2) / 3);
    streetMoneyMonthly = round2(pos - savingsPotMonthly);
    unallocatedLeftover = householdLeftover < 0 ? householdLeftover : 0;
  } else if (leftoverMode === 'fixed_street') {
    const pos = Math.max(0, householdLeftover);
    streetMoneyMonthly = round2(Math.min(pos, rawStreet));
    savingsPotMonthly = round2(Math.max(0, pos - streetMoneyMonthly));
    unallocatedLeftover = householdLeftover < 0 ? householdLeftover : 0;
  } else {
    unallocatedLeftover = round2(householdLeftover - savingsPotMonthly - streetMoneyMonthly);
  }

  return {
    hasIncome,
    partner1Income,
    partner2Income,
    jointIncome,
    totalIncome,
    plannedBills,
    sharedVariableCaps,
    sharedDebtPlans,
    totalSharedCosts,
    partner1SharePct,
    partner2SharePct,
    partner1FairShare,
    partner2FairShare,
    partner1Paid,
    partner2Paid,
    jointPaid,
    partner1Remaining,
    partner2Remaining,
    partner1PersonalBills,
    partner2PersonalBills,
    partner1PersonalMonthly: round2(partner1PersonalMonthly),
    partner2PersonalMonthly: round2(partner2PersonalMonthly),
    partner1PersonalLeftover,
    partner2PersonalLeftover,
    householdLeftover,
    leftoverMode,
    savingsPotMonthly,
    streetMoneyMonthly,
    unallocatedLeftover,
  };
}

/**
 * Recommends a fair bill/budget assignment ("Who Should Pay What") so each
 * partner's assigned obligations match their income-proportional fair share
 * as closely as possible, plus concrete right-now catch-up advice for the
 * current month.
 */
export function computeBillReallocationAdvice(state, monthKey) {
  const plan = computeFairSplitPlan(state, monthKey);
  const items = [];

  for (const bill of Object.values(state?.bills || {})) {
    if (!bill || bill.deleted || bill.isPersonal) continue;
    const amt = round2(Math.max(0, safeNum(bill.amount)));
    if (amt <= 0) continue;
    const status = computeBillStatus(state, bill.id, monthKey);
    items.push({
      id: bill.id,
      kind: 'bill',
      name: bill.name || 'Bill',
      amount: amt,
      remainingUnpaid: round2(Math.max(0, status.remaining)),
      currentWho: bill.who || 'joint',
    });
  }

  for (const budget of Object.values(state?.budgets || {})) {
    if (!budget || budget.deleted) continue;
    const amt = round2(Math.max(0, safeNum(budget.monthlyLimit)));
    if (amt <= 0) continue;
    const prog = computeBudgetProgress(state, budget.id, monthKey);
    items.push({
      id: budget.id,
      kind: 'budget',
      name: budget.name || 'Budget',
      amount: amt,
      remainingUnpaid: round2(Math.max(0, prog.remaining)),
      currentWho: 'joint',
    });
  }

  const activeDebts = Object.values(state?.debts || {}).filter((d) => {
    if (!d || d.deleted) return false;
    return !computeDebtSummary(d, state).isDebtFree && safeNum(d.monthlyPlan) > 0;
  });

  const debtTxThisMonth = Object.values(state?.transactions || {}).filter(
    (tx) => tx && !tx.deleted && tx.type === 'expense' && tx.category === 'debt' && getMonthKey(tx.date) === monthKey
  );

  for (const debt of activeDebts) {
    const amt = round2(Math.max(0, safeNum(debt.monthlyPlan)));
    let paidThisMonth = 0;

    // 1. Check structured debt.payments for this month
    for (const p of Object.values(debt.payments || {})) {
      if (!p || p.deleted) continue;
      if (getMonthKey(p.date) === monthKey) {
        paidThisMonth += safeNum(p.amount);
      }
    }

    // 2. Fallback to debt-category transactions in this month if no structured payments matched
    if (paidThisMonth === 0 && debtTxThisMonth.length > 0) {
      const debtNameLower = String(debt.name || '').toLowerCase();
      for (const tx of debtTxThisMonth) {
        const matchesThisDebt =
          tx.debtId === debt.id ||
          (debtNameLower && String(tx.note || '').toLowerCase().includes(debtNameLower)) ||
          activeDebts.length === 1;
        if (matchesThisDebt) {
          paidThisMonth += safeNum(tx.amount);
        }
      }
    }

    items.push({
      id: debt.id,
      kind: 'debt',
      name: debt.name || 'Debt',
      amount: amt,
      remainingUnpaid: round2(Math.max(0, amt - paidThisMonth)),
      currentWho: 'joint',
    });
  }

  // Sort largest first for clean subset search / display
  items.sort((a, b) => b.amount - a.amount);

  const splitPins =
    state?.settings?.splitPins && typeof state.settings.splitPins === 'object'
      ? state.settings.splitPins
      : {};

  const recommendedP1 = [];
  const recommendedP2 = [];
  const flexibleItems = [];
  let baseP1 = 0;
  let baseP2 = 0;

  for (const item of items) {
    const pin = splitPins[item.id];
    if (pin === 'partner1') {
      recommendedP1.push({ ...item, pinned: true });
      baseP1 += item.amount;
    } else if (pin === 'partner2') {
      recommendedP2.push({ ...item, pinned: true });
      baseP2 += item.amount;
    } else {
      flexibleItems.push(item);
    }
  }

  const targetP1 = plan.partner1FairShare;
  const remainingTargetP1 = targetP1 - baseP1;
  let bestMask = 0;

  if (flexibleItems.length > 0 && flexibleItems.length <= 18) {
    let bestDiff = Infinity;
    const n = flexibleItems.length;
    const totalCombos = 1 << n;
    for (let mask = 0; mask < totalCombos; mask++) {
      let sum = 0;
      for (let i = 0; i < n; i++) {
        if (mask & (1 << i)) sum += flexibleItems[i].amount;
      }
      const diff = Math.abs(sum - remainingTargetP1);
      if (diff < bestDiff - 0.005) {
        bestDiff = diff;
        bestMask = mask;
      }
    }
  } else {
    // Greedy fallback for >18 flexible items
    let sumP1 = 0;
    for (let i = 0; i < flexibleItems.length; i++) {
      if (
        Math.abs(sumP1 + flexibleItems[i].amount - remainingTargetP1) <=
        Math.abs(sumP1 - remainingTargetP1)
      ) {
        sumP1 += flexibleItems[i].amount;
        bestMask |= 1 << i;
      }
    }
  }

  let p1AssignedTotal = baseP1;
  let p2AssignedTotal = baseP2;

  for (let i = 0; i < flexibleItems.length; i++) {
    if (flexibleItems.length <= 30 && (bestMask & (1 << i))) {
      recommendedP1.push({ ...flexibleItems[i], pinned: false });
      p1AssignedTotal += flexibleItems[i].amount;
    } else {
      recommendedP2.push({ ...flexibleItems[i], pinned: false });
      p2AssignedTotal += flexibleItems[i].amount;
    }
  }

  recommendedP1.sort((a, b) => b.amount - a.amount);
  recommendedP2.sort((a, b) => b.amount - a.amount);

  p1AssignedTotal = round2(p1AssignedTotal);
  p2AssignedTotal = round2(p2AssignedTotal);

  // Small monthly balancing transfer needed after assigning whole items
  const assignedDiff = round2(p1AssignedTotal - targetP1);
  let monthlyBalanceTransfer = null;
  if (Math.abs(assignedDiff) >= 1) {
    monthlyBalanceTransfer =
      assignedDiff > 0
        ? { from: 'partner2', to: 'partner1', amount: round2(assignedDiff) }
        : { from: 'partner1', to: 'partner2', amount: round2(Math.abs(assignedDiff)) };
  }

  // Right-now catch-up advice for this month
  const unpaidItems = items
    .filter((it) => it.remainingUnpaid > 0.01)
    .sort((a, b) => b.remainingUnpaid - a.remainingUnpaid);

  let catchUpPartner = null;
  let aheadPartner = null;
  let catchUpAmount = 0;
  let reimburseAmount = 0;

  if (plan.partner2Remaining > 0.5 && plan.partner1Remaining <= plan.partner2Remaining) {
    catchUpPartner = 'partner2';
    catchUpAmount = plan.partner2Remaining;
    if (plan.partner1Remaining < -0.5) {
      aheadPartner = 'partner1';
      reimburseAmount = round2(Math.abs(plan.partner1Remaining));
    }
  } else if (plan.partner1Remaining > 0.5 && plan.partner2Remaining < plan.partner1Remaining) {
    catchUpPartner = 'partner1';
    catchUpAmount = plan.partner1Remaining;
    if (plan.partner2Remaining < -0.5) {
      aheadPartner = 'partner2';
      reimburseAmount = round2(Math.abs(plan.partner2Remaining));
    }
  }

  // Pick specific unpaid items for catchUpPartner to cover next (never suggest items locked to the other partner)
  const suggestedNextToPay = [];
  let coveredSoFar = 0;
  if (catchUpPartner && catchUpAmount > 0) {
    const eligibleUnpaid = unpaidItems.filter((item) => {
      const pin = splitPins[item.id];
      return !pin || pin === catchUpPartner;
    });
    for (const item of eligibleUnpaid) {
      if (coveredSoFar >= catchUpAmount - 0.5) break;
      suggestedNextToPay.push({
        id: item.id,
        kind: item.kind,
        name: item.name,
        amount: item.remainingUnpaid,
        lockedToCatchUp: splitPins[item.id] === catchUpPartner,
      });
      coveredSoFar = round2(coveredSoFar + item.remainingUnpaid);
    }
  }

  return {
    plan,
    recommendedP1,
    recommendedP2,
    p1AssignedTotal,
    p2AssignedTotal,
    monthlyBalanceTransfer,
    catchUpPartner,
    aheadPartner,
    catchUpAmount,
    reimburseAmount,
    suggestedNextToPay,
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
