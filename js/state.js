/**
 * CRDT-style Last-Write-Wins (LWW) state store for Family Budget.
 * Every transaction, bill, and debt item is keyed by UUID with an `updatedAt`
 * timestamp and `deleted` tombstone so concurrent edits from two phones merge
 * cleanly without overwriting each other.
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

export function getCategoryMeta(type, categoryId) {
  const list = CATEGORIES[type] || CATEGORIES.expense;
  return (
    list.find((c) => c.id === categoryId) ||
    CATEGORIES.expense.find((c) => c.id === categoryId) ||
    CATEGORIES.income.find((c) => c.id === categoryId) || {
      id: categoryId || 'other',
      label: categoryId || 'Other',
      icon: type === 'income' ? '💰' : '📦',
    }
  );
}

export function createEmptyState() {
  return {
    version: 1,
    settings: {
      currency: 'XCG',
      partner1: 'Husband',
      partner2: 'Wife',
      updatedAt: 0,
    },
    transactions: {},
    bills: {},
    debts: {},
  };
}

export function makeId(prefix = 'id') {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function mergeRecordMap(localMap = {}, remoteMap = {}) {
  const merged = { ...localMap };
  const changedKeys = [];

  for (const [id, remoteItem] of Object.entries(remoteMap)) {
    if (!remoteItem || typeof remoteItem !== 'object') continue;
    const localItem = merged[id];
    const remoteTs = Number(remoteItem.updatedAt || 0);
    const localTs = Number(localItem?.updatedAt || 0);

    if (!localItem || remoteTs > localTs) {
      merged[id] = remoteItem;
      changedKeys.push(id);
    } else if (remoteTs === localTs && localItem) {
      // Deterministic tie-breaker so both phones converge identically
      if (JSON.stringify(remoteItem) > JSON.stringify(localItem)) {
        merged[id] = remoteItem;
        changedKeys.push(id);
      }
    }
  }

  return { merged, changedKeys };
}

/**
 * Merges a remote state snapshot into local state using LWW timestamps.
 * Returns `{ state, changed, remoteDiff }` so callers know if anything changed
 * and can announce live updates to the user.
 */
export function mergeStates(localState, remoteState) {
  const base = localState || createEmptyState();
  if (!remoteState || typeof remoteState !== 'object') {
    return { state: base, changed: false, remoteDiff: { transactions: [], bills: [], debts: [] } };
  }

  const txMerge = mergeRecordMap(base.transactions, remoteState.transactions);
  const billMerge = mergeRecordMap(base.bills, remoteState.bills);
  const debtMerge = mergeRecordMap(base.debts, remoteState.debts);

  const localSetTs = Number(base.settings?.updatedAt || 0);
  const remoteSetTs = Number(remoteState.settings?.updatedAt || 0);
  const settingsChanged = remoteState.settings && remoteSetTs > localSetTs;
  const settings = settingsChanged
    ? { ...base.settings, ...remoteState.settings }
    : { ...base.settings };

  const changed =
    settingsChanged ||
    txMerge.changedKeys.length > 0 ||
    billMerge.changedKeys.length > 0 ||
    debtMerge.changedKeys.length > 0;

  return {
    state: {
      version: 1,
      settings,
      transactions: txMerge.merged,
      bills: billMerge.merged,
      debts: debtMerge.merged,
    },
    changed,
    remoteDiff: {
      transactions: txMerge.changedKeys,
      bills: billMerge.changedKeys,
      debts: debtMerge.changedKeys,
    },
  };
}

export function formatMoney(amount, currency = 'XCG') {
  const num = Number(amount || 0);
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
