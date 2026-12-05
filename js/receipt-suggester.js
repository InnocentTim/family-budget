/**
 * Pure JavaScript, zero-DOM 3-tier receipt classification, progressive budget
 * preview, and recurring bill matching engine.
 *
 * Intentionally decoupled from js/state.js (imports ONLY from ./receipt-parser.js).
 */

import { CURACAO_MERCHANTS, normalizeMerchantKey } from './receipt-parser.js';

const CATEGORY_ALIASES = {
  groceries: 'groceries',
  food: 'groceries',
  food_variable: 'groceries',
  supermarket: 'groceries',
  bills: 'bills',
  utilities: 'bills',
  utility: 'bills',
  internet: 'bills',
  insurance: 'bills',
  telecom: 'bills',
  subscriptions: 'bills',
  housing: 'housing',
  rent: 'housing',
  mortgage: 'housing',
  kids: 'kids',
  baby: 'kids',
  child: 'kids',
  children: 'kids',
  childcare: 'kids',
  fuel: 'fuel',
  transport: 'fuel',
  gas: 'fuel',
  auto: 'fuel',
  household: 'household',
  health: 'health',
  pharmacy: 'health',
  medical: 'health',
  doctor: 'health',
  dining: 'dining',
  restaurant: 'dining',
  takeout: 'dining',
  debt: 'debt',
  loan: 'debt',
  credit: 'debt',
  other: 'other',
};

const KEYWORD_LEXICON = {
  groceries: [
    'milk', 'melk', 'lechi', 'bread', 'brood', 'pan', 'chicken', 'kip', 'galina',
    'eggs', 'eieren', 'webu', 'rice', 'rijst', 'aros', 'cheese', 'kaas', 'keshi',
    'fruit', 'groente', 'berdura', 'meat', 'vlees', 'karni', 'water', 'awa',
    'juice', 'butter', 'boter', 'pasta', 'oil', 'azeta', 'sugar', 'suiker', 'suku',
    'coffee', 'koffie', 'kofi', 'yogurt', 'tuna', 'beans', 'bonchi',
    'supermarket', 'supermarkt', 'bakery', 'bakkerij', 'panaderia',
  ],
  kids: [
    'pampers', 'huggies', 'diaper', 'luier', 'wipes', 'luierdoekjes',
    'formula', 'enfamil', 'similac', 'nutrilon', 'baby', 'toddler',
    'kids', 'kinder', 'toys', 'speelgoed', 'bottle', 'pacifier', 'speen',
  ],
  fuel: [
    'gasoline', 'benzine', 'gasolin', 'diesel', 'unleaded', 'super95', 'super 95',
    'fuel', 'tankstation', 'pomp', 'car wash', 'tire', 'banden',
  ],
  health: [
    'botika', 'farmacia', 'apotheek', 'pharmacy', 'medicine', 'medicijn', 'remedi',
    'paracetamol', 'ibuprofen', 'panadol', 'vitamin', 'vitamine', 'bandage',
    'pleister', 'doctor', 'dokter', 'clinic', 'dental', 'tandarts', 'prescription',
  ],
  household: [
    'hardware', 'paint', 'verf', 'bulb', 'lamp', 'detergent', 'wasmiddel',
    'bleach', 'chloor', 'broom', 'bezem', 'mop', 'towel', 'handdoek',
    'toilet paper', 'wc papier', 'tissue', 'trash bag', 'vuilniszak',
    'battery', 'batterij', 'tool', 'gereedschap', 'cleaning', 'schoonmaak',
  ],
  bills: [
    'aqualectra', 'pagatinu', 'flow', 'digicel', 'selikor', 'ennia', 'fatum', 'nagico',
    'electricity', 'elektriciteit', 'koriente', 'internet', 'wifi', 'prepaid', 'postpaid',
    'insurance', 'verzekering', 'seguro', 'garbage', 'afval', 'utility', 'utilities', 'rekening',
  ],
  housing: [
    'rent', 'huur', 'mortgage', 'hypotheek', 'maintenance', 'onderhoud',
  ],
  dining: [
    'restaurant', 'cafe', 'pizza', 'burger', 'fries', 'patat', 'sushi', 'combo',
    'meal', 'lunch', 'dinner', 'breakfast', 'ontbijt', 'pastechi', 'batido',
    'smoothie', 'snack', 'ice cream',
  ],
  debt: [
    'omni', 'loan', 'lening', 'installment', 'afbetaling', 'payoff', 'debt', 'schuld',
  ],
};

const GENERIC_NAME_TOKENS = new Set([
  'the', 'and', 'for', 'bill', 'bills', 'payment', 'monthly', 'curacao',
  'market', 'store', 'shop', 'supermarket', 'supermarkt', 'center',
  'service', 'services', 'inc', 'ltd', 'group',
]);

const BILL_COMPATIBLE_CATS = new Set(['bills', 'housing', 'debt']);

function hasOwn(obj, key) {
  return Boolean(obj) && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function normalizeCategoryId(cat) {
  if (typeof cat !== 'string' || !cat.trim()) return 'other';
  const key = cat.trim().toLowerCase();
  return hasOwn(CATEGORY_ALIASES, key) ? CATEGORY_ALIASES[key] : key;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchesKeyword(lowerText, keyword) {
  if (!lowerText || !keyword) return false;
  const re = new RegExp(`\\b${escapeRegExp(keyword)}\\b`, 'i');
  return re.test(lowerText);
}

function resolveMonthKey(monthKey, parsedReceipt) {
  if (typeof monthKey === 'string' && /^\d{4}-\d{2}/.test(monthKey)) {
    return monthKey.slice(0, 7);
  }
  if (typeof parsedReceipt?.date === 'string' && /^\d{4}-\d{2}/.test(parsedReceipt.date)) {
    return parsedReceipt.date.slice(0, 7);
  }
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function findDictionaryMerchant(merchantName, merchantKey) {
  for (const entry of CURACAO_MERCHANTS) {
    if (merchantKey && (merchantKey === entry.key || merchantKey.startsWith(entry.key))) {
      return entry;
    }
    if (merchantName && entry.pattern.test(merchantName)) {
      return entry;
    }
  }
  return null;
}

/**
 * Learns/updates a synced merchant classification rule in state.merchantRules.
 *
 * @param {object} state
 * @param {{ merchantKey?: string, merchantName?: string, category?: string, budgetId?: string|null, billId?: string|null, now?: number }} params
 * @returns {object|null}
 */
export function learnMerchantRule(
  state,
  { merchantKey, merchantName, category, budgetId = null, billId = null, now } = {}
) {
  const key = normalizeMerchantKey(merchantKey || merchantName || '');
  if (!key) return null;

  const rule = {
    id: key,
    merchantKey: key,
    merchantName: (merchantName && String(merchantName).trim()) || key,
    category: normalizeCategoryId(category || 'other'),
    budgetId: budgetId || null,
    billId: billId || null,
    updatedAt: Number.isFinite(Number(now)) ? Number(now) : Date.now(),
    deleted: false,
  };

  if (state && typeof state === 'object') {
    if (!state.merchantRules || typeof state.merchantRules !== 'object') {
      state.merchantRules = {};
    }
    state.merchantRules[key] = rule;
  }

  return rule;
}

function computeBudgetMatchAndPreview(state, winner, resolvedMonthKey, receiptAmount) {
  const budgetsMap = state?.budgets && typeof state.budgets === 'object' ? state.budgets : {};
  const activeBudgets = Object.values(budgetsMap).filter((b) => b && !b.deleted);
  if (activeBudgets.length === 0) {
    return { budget: null, budgetId: null, budgetPreview: null };
  }

  let matchedBudget = null;
  if (
    winner.budgetId &&
    hasOwn(budgetsMap, winner.budgetId) &&
    budgetsMap[winner.budgetId] &&
    !budgetsMap[winner.budgetId].deleted
  ) {
    matchedBudget = budgetsMap[winner.budgetId];
  } else {
    const targetCat = normalizeCategoryId(winner.category);
    matchedBudget =
      activeBudgets.find((b) => normalizeCategoryId(b.category) === targetCat) || null;
  }

  if (!matchedBudget) {
    return { budget: null, budgetId: null, budgetPreview: null };
  }

  const txMap = state?.transactions && typeof state.transactions === 'object' ? state.transactions : {};
  const budgetCat = normalizeCategoryId(matchedBudget.category);
  let currentSpent = 0;

  for (const tx of Object.values(txMap)) {
    if (!tx || tx.deleted) continue;
    if ((tx.type || 'expense') !== 'expense') continue;
    if (typeof tx.date !== 'string' || tx.date.slice(0, 7) !== resolvedMonthKey) continue;
    const matchesBudget =
      tx.budgetId === matchedBudget.id ||
      (!tx.budgetId && normalizeCategoryId(tx.category) === budgetCat);
    if (matchesBudget) {
      const txAmt = Number(tx.amount);
      if (Number.isFinite(txAmt)) {
        currentSpent += txAmt;
      }
    }
  }

  currentSpent = round2(currentSpent);
  const rawLimit = Number(matchedBudget.monthlyLimit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? round2(rawLimit) : 0;
  const afterSpent = round2(currentSpent + receiptAmount);
  const afterRemaining = round2(limit - afterSpent);

  // Use integer-cent math to avoid IEEE-754 underflow at the exact 75% boundary
  // (e.g. 0.15 / 0.20 * 100 === 74.99999999999999 in IEEE-754 floating point).
  const limitCents = Math.round(limit * 100);
  const afterSpentCents = Math.round(afterSpent * 100);

  let afterStatus = 'on_track';
  if (afterRemaining < 0) {
    afterStatus = 'over_budget';
  } else if (limitCents > 0 ? afterSpentCents * 4 >= limitCents * 3 : afterSpentCents > 0) {
    afterStatus = 'near_limit';
  }

  return {
    budget: matchedBudget,
    budgetId: matchedBudget.id,
    budgetPreview: {
      name: matchedBudget.name,
      limit,
      currentSpent,
      afterSpent,
      afterRemaining,
      afterStatus,
    },
  };
}

function computeBillMonthStatus(bill, state, resolvedMonthKey) {
  const rawPlanned = Number(bill.amount);
  const planned = Number.isFinite(rawPlanned) && rawPlanned > 0 ? round2(rawPlanned) : 0;
  const txMap = state?.transactions && typeof state.transactions === 'object' ? state.transactions : {};
  let linkedTxSum = 0;

  for (const tx of Object.values(txMap)) {
    if (!tx || tx.deleted) continue;
    if ((tx.type || 'expense') !== 'expense') continue;
    if (typeof tx.date !== 'string' || tx.date.slice(0, 7) !== resolvedMonthKey) continue;
    if (tx.billId === bill.id) {
      const txAmt = Number(tx.amount);
      if (Number.isFinite(txAmt)) {
        linkedTxSum += txAmt;
      }
    }
  }

  const paidFlag = hasOwn(bill.paidMonths, resolvedMonthKey) ? bill.paidMonths[resolvedMonthKey] : undefined;
  const explicitPaid =
    paidFlag === true ? planned : typeof paidFlag === 'number' && Number.isFinite(paidFlag) ? paidFlag : 0;
  const actualPaid = round2(Math.max(linkedTxSum, explicitPaid));
  const remaining = Math.max(0, round2(planned - actualPaid));
  const isPaid = planned > 0 ? remaining <= 0.005 : Boolean(paidFlag);

  return { planned, actualPaid, remaining, isPaid };
}

function tokenizeName(str) {
  if (typeof str !== 'string') return [];
  return str
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !GENERIC_NAME_TOKENS.has(t));
}

function billNameMatchesMerchant(billName, merchantKey, merchantName) {
  if (!billName || (!merchantKey && !merchantName)) return false;
  const billKey = normalizeMerchantKey(billName);
  if (!billKey) return false;

  if (merchantKey && billKey === merchantKey) {
    return true;
  }

  const billTokens = tokenizeName(billName);
  const merchantTokens = tokenizeName(merchantName || '');

  // Exact whole-word token matches (handles e.g. `Flow` <-> `Flow Internet`, `Pagatinu` <-> `Aqualectra / Pagatinu`)
  for (const bt of billTokens) {
    if (merchantKey && bt === merchantKey) return true;
    for (const mt of merchantTokens) {
      if (bt === mt) return true;
    }
  }
  for (const mt of merchantTokens) {
    if (mt === billKey) return true;
  }

  // Compound / prefix substring matches ONLY for meaningful tokens of length >= 5
  // (prevents short false positives like `'car'` matching `'carrefour'`)
  if (merchantKey && merchantKey.length >= 5 && billKey.length >= 5) {
    if (billKey.includes(merchantKey) || merchantKey.includes(billKey)) {
      return true;
    }
  }
  for (const bt of billTokens) {
    if (bt.length < 5) continue;
    if (merchantKey && merchantKey.length >= 5 && merchantKey.includes(bt)) return true;
    for (const mt of merchantTokens) {
      if (mt.length < 5) continue;
      if (mt.startsWith(bt) || bt.startsWith(mt)) return true;
    }
  }

  return false;
}

function isBillCategoryCompatible(winnerCat, billCategory) {
  if (!winnerCat || winnerCat === 'other') return true;
  const billCat = normalizeCategoryId(billCategory);
  if (billCat === 'other' || billCat === winnerCat) return true;
  return BILL_COMPATIBLE_CATS.has(winnerCat) && BILL_COMPATIBLE_CATS.has(billCat);
}

function matchRecurringBill(state, winner, matchedBudget, merchantKey, merchantName, resolvedMonthKey, receiptAmount) {
  const billsMap = state?.bills && typeof state.bills === 'object' ? state.bills : {};
  const activeBills = Object.values(billsMap).filter((b) => b && !b.deleted);
  if (activeBills.length === 0) {
    return { billId: null, billAction: 'none' };
  }

  const statusMap = new Map();
  for (const bill of activeBills) {
    statusMap.set(bill.id, computeBillMonthStatus(bill, state, resolvedMonthKey));
  }

  let matchedBill = null;

  // Priority 1: Explicit billId from Tier 1 rule/history (if non-deleted).
  // If the merchant's explicitly linked bill is ALREADY paid this month, stop here
  // instead of falling through to Priority 4 and hijacking an unrelated unpaid bill.
  if (winner.billId && hasOwn(billsMap, winner.billId) && billsMap[winner.billId] && !billsMap[winner.billId].deleted) {
    const st = statusMap.get(winner.billId);
    if (st && st.isPaid) {
      return { billId: null, billAction: 'none' };
    }
    if (st && !st.isPaid) {
      matchedBill = billsMap[winner.billId];
    }
  }

  // Priority 2: Matched budget's linkedBillId (if non-deleted & unpaid)
  if (
    !matchedBill &&
    matchedBudget?.linkedBillId &&
    hasOwn(billsMap, matchedBudget.linkedBillId) &&
    billsMap[matchedBudget.linkedBillId] &&
    !billsMap[matchedBudget.linkedBillId].deleted
  ) {
    const st = statusMap.get(matchedBudget.linkedBillId);
    if (st && !st.isPaid) {
      matchedBill = billsMap[matchedBudget.linkedBillId];
    }
  }

  const winnerCat = normalizeCategoryId(winner.category);

  // Priority 3: Bill whose name matches merchantKey / merchant tokens (with category compatibility guard).
  // If a merchant-matched bill is ALREADY paid for monthKey (and no other unpaid bill matches by name),
  // return 'none' immediately so Priority 4 cannot hijack an unrelated unpaid bill.
  if (!matchedBill) {
    let matchedPaidBill = false;
    for (const bill of activeBills) {
      if (!isBillCategoryCompatible(winnerCat, bill.category)) continue;
      if (!billNameMatchesMerchant(bill.name, merchantKey, merchantName)) continue;
      const st = statusMap.get(bill.id);
      if (st && !st.isPaid) {
        matchedBill = bill;
        break;
      }
      if (st && st.isPaid) {
        matchedPaidBill = true;
      }
    }
    if (!matchedBill && matchedPaidBill) {
      return { billId: null, billAction: 'none' };
    }
  }

  // Priority 4: Same category (`bills`, `housing`, `debt`) AND receiptAmount within ±10% of remaining
  if (!matchedBill && receiptAmount > 0 && (winnerCat === 'bills' || winnerCat === 'housing' || winnerCat === 'debt')) {
    for (const bill of activeBills) {
      const st = statusMap.get(bill.id);
      if (!st || st.isPaid || st.remaining <= 0) continue;
      if (normalizeCategoryId(bill.category) !== winnerCat) continue;
      const diffRatio = Math.abs(receiptAmount - st.remaining) / st.remaining;
      if (diffRatio <= 0.1) {
        matchedBill = bill;
        break;
      }
    }
  }

  if (!matchedBill) {
    return { billId: null, billAction: 'none' };
  }

  const st = statusMap.get(matchedBill.id);
  let billAction = 'partial';
  if (st.remaining > 0 && receiptAmount >= st.remaining - 0.01) {
    billAction = 'full';
  }

  return { billId: matchedBill.id, billAction };
}

/**
 * Classifies a parsed receipt using 3-tier ranking:
 *   Tier 1: Learned merchantRules + recent receipt history
 *   Tier 2: Curaçao merchant dictionary + EN/NL/PAP line-item keywords
 *   Tier 3: Progressive budget preview + unpaid/partial recurring bill matching
 *
 * @param {object} parsedReceipt
 * @param {object} state
 * @param {string} [monthKey]
 * @returns {{
 *   category: string,
 *   budgetId: string | null,
 *   billId: string | null,
 *   billAction: 'none' | 'partial' | 'full',
 *   confidence: number,
 *   reason: string,
 *   budgetPreview: { name: string, limit: number, currentSpent: number, afterSpent: number, afterRemaining: number, afterStatus: 'on_track' | 'near_limit' | 'over_budget' } | null,
 *   candidates: Array<{ category: string, budgetId: string | null, billId: string | null, confidence: number, source: string, reason: string }>
 * }}
 */
export function suggestReceiptClassification(parsedReceipt, state, monthKey) {
  const receipt = parsedReceipt && typeof parsedReceipt === 'object' ? parsedReceipt : {};
  const safeState = state && typeof state === 'object' ? state : {};
  const merchantName = String(receipt.merchant || '').trim();
  const merchantKey = normalizeMerchantKey(receipt.merchantKey || merchantName);
  const items = Array.isArray(receipt.items) ? receipt.items : [];
  const rawTotal = Number(receipt.total);
  const receiptAmount = Number.isFinite(rawTotal) && rawTotal > 0 ? round2(rawTotal) : 0;
  const resolvedMonthKey = resolveMonthKey(monthKey, receipt);

  const candidates = [];

  // ---- Tier 1A: Exact learned merchantRules[merchantKey] ----
  const rulesMap = safeState.merchantRules && typeof safeState.merchantRules === 'object' ? safeState.merchantRules : {};
  const learnedRule = merchantKey && hasOwn(rulesMap, merchantKey) ? rulesMap[merchantKey] : null;
  if (learnedRule && !learnedRule.deleted) {
    candidates.push({
      category: normalizeCategoryId(learnedRule.category),
      budgetId: learnedRule.budgetId || null,
      billId: learnedRule.billId || null,
      confidence: 0.96,
      source: 'merchant_rule',
      reason: `Learned rule for ${learnedRule.merchantName || merchantName || merchantKey}`,
    });
  }

  // ---- Tier 1B: Recent non-deleted receipt history for merchantKey ----
  const receiptsMap = safeState.receipts && typeof safeState.receipts === 'object' ? safeState.receipts : {};
  if (merchantKey) {
    const historyBuckets = new Map();
    const matchingReceipts = Object.values(receiptsMap)
      .filter((r) => r && !r.deleted && normalizeMerchantKey(r.merchantKey || r.merchant || '') === merchantKey)
      .sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));

    matchingReceipts.forEach((r, idx) => {
      const cat = normalizeCategoryId(r.category);
      const bId = r.budgetId || null;
      const blId = r.billId || null;
      const bucketKey = `${cat}|${bId || ''}|${blId || ''}`;
      const weight = 1 / (idx + 1);
      const prev = historyBuckets.get(bucketKey) || { category: cat, budgetId: bId, billId: blId, score: 0, count: 0 };
      prev.score += weight;
      prev.count += 1;
      historyBuckets.set(bucketKey, prev);
    });

    if (historyBuckets.size > 0) {
      const bestHistory = [...historyBuckets.values()].sort((a, b) => b.score - a.score)[0];
      candidates.push({
        category: bestHistory.category,
        budgetId: bestHistory.budgetId,
        billId: bestHistory.billId,
        confidence: 0.92,
        source: 'receipt_history',
        reason: `Based on ${bestHistory.count} previous receipt${bestHistory.count > 1 ? 's' : ''} from ${merchantName || merchantKey}`,
      });
    }
  }

  // ---- Tier 2: Curaçao merchant dictionary + EN/NL/PAP line-item keywords ----
  const scores = new Map();
  const matchedKeywords = new Map();

  const dictEntry = findDictionaryMerchant(merchantName, merchantKey);
  if (dictEntry) {
    const cat = normalizeCategoryId(dictEntry.defaultCategory);
    scores.set(cat, (scores.get(cat) || 0) + 3.0);
  }

  const lowerMerchant = merchantName.toLowerCase();
  for (const [cat, keywords] of Object.entries(KEYWORD_LEXICON)) {
    for (const kw of keywords) {
      if (lowerMerchant && textMatchesKeyword(lowerMerchant, kw)) {
        scores.set(cat, (scores.get(cat) || 0) + 2.0);
        if (!matchedKeywords.has(cat)) matchedKeywords.set(cat, new Set());
        matchedKeywords.get(cat).add(kw);
      }
    }
  }

  for (const item of items) {
    const itemName = String(item?.name || '').toLowerCase();
    if (!itemName) continue;
    for (const [cat, keywords] of Object.entries(KEYWORD_LEXICON)) {
      for (const kw of keywords) {
        if (textMatchesKeyword(itemName, kw)) {
          scores.set(cat, (scores.get(cat) || 0) + 1.0);
          if (!matchedKeywords.has(cat)) matchedKeywords.set(cat, new Set());
          matchedKeywords.get(cat).add(kw);
          break; // Count at most once per item per category
        }
      }
    }
  }

  const rankedTier2 = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  for (const [cat, score] of rankedTier2) {
    const kws = matchedKeywords.get(cat) ? [...matchedKeywords.get(cat)].slice(0, 3) : [];
    const dictAgrees = dictEntry && normalizeCategoryId(dictEntry.defaultCategory) === cat;
    let conf;
    let reason;
    if (dictAgrees && kws.length > 0) {
      conf = 0.86;
      reason = `Recognized ${dictEntry.canonical} + items (${kws.join(', ')})`;
    } else if (dictAgrees) {
      conf = 0.82;
      reason = `Recognized Curaçao merchant: ${dictEntry.canonical}`;
    } else {
      conf = round2(Math.min(0.84, 0.72 + Math.min(score, 4) * 0.03));
      reason = kws.length > 0 ? `Matched keywords: ${kws.join(', ')}` : `Matched category: ${cat}`;
    }

    candidates.push({
      category: cat,
      budgetId: null,
      billId: null,
      confidence: conf,
      source: dictAgrees ? 'curacao_dictionary' : 'keyword_classifier',
      reason,
    });
  }

  // Fallback candidate if nothing matched
  if (candidates.length === 0) {
    candidates.push({
      category: 'other',
      budgetId: null,
      billId: null,
      confidence: 0.4,
      source: 'fallback',
      reason: 'Unrecognized merchant and items',
    });
  }

  // Deduplicate candidates by category keeping highest confidence
  const deduped = [];
  const seenCats = new Set();
  for (const c of candidates.sort((a, b) => b.confidence - a.confidence)) {
    if (seenCats.has(c.category)) continue;
    seenCats.add(c.category);
    deduped.push(c);
  }

  const winner = deduped[0];

  // ---- Tier 3A: Progressive budget matching & preview ----
  const { budget: matchedBudget, budgetId, budgetPreview } = computeBudgetMatchAndPreview(
    safeState,
    winner,
    resolvedMonthKey,
    receiptAmount
  );

  // ---- Tier 3B: Recurring bill matching (full / partial / none) ----
  const { billId, billAction } = matchRecurringBill(
    safeState,
    winner,
    matchedBudget,
    merchantKey,
    merchantName,
    resolvedMonthKey,
    receiptAmount
  );

  return {
    category: winner.category,
    budgetId,
    billId,
    billAction,
    confidence: winner.confidence,
    reason: winner.reason,
    budgetPreview,
    candidates: deduped,
  };
}
