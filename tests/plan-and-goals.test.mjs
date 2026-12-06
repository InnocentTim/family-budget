import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyState,
  mergeStates,
  computeFairSplitPlan,
  computeGoalProgress,
} from '../js/state.js';

test('computeFairSplitPlan calculates proportional shares, accurate paid totals, and leftover allocation', () => {
  const s = createEmptyState();
  s.settings.savingsPotMonthly = 400;
  s.settings.streetMoneyMonthly = 300;

  // Partner 1 earns 3000 (60%), Partner 2 earns 2000 (40%) -> Total 5000
  s.transactions.inc1 = {
    id: 'inc1',
    type: 'income',
    amount: 3000,
    category: 'salary',
    who: 'partner1',
    date: '2026-12-01',
    updatedAt: 100,
    deleted: false,
  };
  s.transactions.inc2 = {
    id: 'inc2',
    type: 'income',
    amount: 2000,
    category: 'salary',
    who: 'partner2',
    date: '2026-12-01',
    updatedAt: 100,
    deleted: false,
  };

  // Shared costs: Rent 1500 + Grocery Budget 700 + Debt Plan 1000 = 3200
  s.bills.rent = {
    id: 'rent',
    name: 'Rent',
    amount: 1500,
    who: 'partner1',
    paidMonths: { '2026-12': true },
    updatedAt: 100,
    deleted: false,
  };
  s.budgets.food = {
    id: 'food',
    name: 'Food & Groceries',
    category: 'groceries',
    monthlyLimit: 700,
    updatedAt: 100,
    deleted: false,
  };
  s.debts.omni = {
    id: 'omni',
    name: 'Omni Debt',
    startingBalance: 10000,
    monthlyPlan: 1000,
    paidAmount: 1015,
    updatedAt: 100,
    deleted: false,
  };

  // Partner 1 paid Rent (1500) + Omni Debt (1015) = 2515
  s.transactions.tx_rent = {
    id: 'billtx_rent_2026-12',
    type: 'expense',
    amount: 1500,
    category: 'bills',
    billId: 'rent',
    who: 'partner1',
    date: '2026-12-02',
    updatedAt: 200,
    deleted: false,
  };
  s.transactions.tx_debt = {
    id: 'tx_debt_1',
    type: 'expense',
    amount: 1015,
    category: 'debt',
    who: 'partner1',
    date: '2026-12-03',
    updatedAt: 200,
    deleted: false,
  };

  // Personal goal for Partner 2 (does NOT change Partner 1's fair share!)
  s.goals.g_party = {
    id: 'g_party',
    name: 'Party Gifts',
    owner: 'partner2',
    targetAmount: 500,
    monthlySaveTarget: 150,
    entries: {},
    updatedAt: 200,
    deleted: false,
  };

  const plan = computeFairSplitPlan(s, '2026-12');
  assert.equal(plan.totalIncome, 5000);
  assert.equal(plan.partner1SharePct, 60);
  assert.equal(plan.partner2SharePct, 40);
  assert.equal(plan.totalSharedCosts, 3200);
  assert.equal(plan.partner1FairShare, 1920);
  assert.equal(plan.partner2FairShare, 1280);
  assert.equal(plan.partner1Paid, 2515);
  assert.equal(plan.partner2Paid, 0);
  // Partner 1 is ahead by 595 (1920 - 2515 = -595)
  assert.equal(plan.partner1Remaining, -595);
  assert.equal(plan.partner2Remaining, 1280);
  // Personal leftover reflects Partner 2's 150/mo personal goal
  assert.equal(plan.partner1PersonalLeftover, 1080);
  assert.equal(plan.partner2PersonalLeftover, 570);
  // Household leftover = 5000 - 3200 = 1800 -> minus 400 savings - 300 street = 1100 cushion
  assert.equal(plan.householdLeftover, 1800);
  assert.equal(plan.unallocatedLeftover, 1100);
});

test('computeGoalProgress & mergeStates handle concurrent save/spend entries cleanly', () => {
  const phoneA = createEmptyState();
  const phoneB = createEmptyState();

  const baseGoal = {
    id: 'goal_gifts',
    name: 'Party Gifts',
    owner: 'partner2',
    targetAmount: 500,
    monthlySaveTarget: 100,
    entries: {},
    createdAt: 1000,
    updatedAt: 1000,
    deleted: false,
  };

  phoneA.goals.goal_gifts = {
    ...baseGoal,
    entries: {
      e1: { id: 'e1', type: 'save', amount: 200, date: '2026-12-01', updatedAt: 1100, deleted: false },
    },
    updatedAt: 1100,
  };

  phoneB.goals.goal_gifts = {
    ...baseGoal,
    entries: {
      e2: { id: 'e2', type: 'spend', amount: 75, date: '2026-12-04', updatedAt: 1200, deleted: false },
    },
    updatedAt: 1200,
  };

  const mergedA = mergeStates(phoneA, phoneB);
  const mergedB = mergeStates(phoneB, phoneA);
  assert.deepEqual(mergedA.state, mergedB.state);

  const progress = computeGoalProgress(mergedA.state.goals.goal_gifts);
  assert.equal(progress.totalSaved, 200);
  assert.equal(progress.totalSpent, 75);
  assert.equal(progress.currentBalance, 125);
  assert.equal(progress.remainingToTarget, 300);
  assert.equal(progress.percent, 40);
  assert.equal(progress.isReached, false);
});

import { computeBillReallocationAdvice } from '../js/state.js';

test('leftoverMode ratio_2_1 and fixed_street compute Savings Pot and Street Money accurately', () => {
  const s = createEmptyState();
  s.transactions.inc1 = { id: 'inc1', type: 'income', amount: 3200, who: 'partner1', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.transactions.inc2 = { id: 'inc2', type: 'income', amount: 2800, who: 'partner2', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.bills.rent = { id: 'rent', name: 'Rent', amount: 1500, who: 'partner1', updatedAt: 100, deleted: false };
  s.budgets.food = { id: 'food', name: 'Groceries', category: 'groceries', monthlyLimit: 700, updatedAt: 100, deleted: false };
  s.debts.omni = { id: 'omni', name: 'Omni', startingBalance: 10000, monthlyPlan: 1000, paidAmount: 0, updatedAt: 100, deleted: false };
  // Total income = 6000, Shared costs = 3200, Household Leftover = 2800

  // Default (no explicit mode, no fixed amounts) -> 2/3 savings, 1/3 street
  const planRatio = computeFairSplitPlan(s, '2026-12');
  assert.equal(planRatio.leftoverMode, 'ratio_2_1');
  assert.equal(planRatio.householdLeftover, 2800);
  assert.equal(planRatio.savingsPotMonthly, 1866.67);
  assert.equal(planRatio.streetMoneyMonthly, 933.33);
  assert.equal(planRatio.unallocatedLeftover, 0);

  // Fixed Street Money (700) -> Rest (2100) to Savings Pot
  s.settings.leftoverMode = 'fixed_street';
  s.settings.streetMoneyMonthly = 700;
  const planFixedStreet = computeFairSplitPlan(s, '2026-12');
  assert.equal(planFixedStreet.streetMoneyMonthly, 700);
  assert.equal(planFixedStreet.savingsPotMonthly, 2100);
  assert.equal(planFixedStreet.unallocatedLeftover, 0);
});

test('computeBillReallocationAdvice recommends balanced bill assignments and catch-up items', () => {
  const s = createEmptyState();
  s.transactions.inc1 = { id: 'inc1', type: 'income', amount: 3200, who: 'partner1', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.transactions.inc2 = { id: 'inc2', type: 'income', amount: 2800, who: 'partner2', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.bills.rent = { id: 'rent', name: 'Rent', amount: 1500, who: 'partner1', paidMonths: { '2026-12': true }, updatedAt: 100, deleted: false };
  s.bills.elec = { id: 'elec', name: 'Electricity', amount: 300, who: 'joint', updatedAt: 100, deleted: false };
  s.bills.daycare = { id: 'daycare', name: 'Daycare', amount: 450, who: 'partner2', updatedAt: 100, deleted: false };
  s.budgets.food = { id: 'food', name: 'Groceries', category: 'groceries', monthlyLimit: 700, updatedAt: 100, deleted: false };
  s.debts.omni = { id: 'omni', name: 'Omni', startingBalance: 10000, monthlyPlan: 1000, paidAmount: 1000, updatedAt: 100, deleted: false };

  // Partner 1 paid Rent (1500) + Omni (1000) = 2500 (ahead of fair share ~2106.54)
  s.transactions.tx1 = { id: 'billtx_rent_2026-12', type: 'expense', amount: 1500, billId: 'rent', who: 'partner1', date: '2026-12-02', updatedAt: 100, deleted: false };
  s.transactions.tx2 = { id: 'tx_omni', type: 'expense', amount: 1000, category: 'debt', who: 'partner1', date: '2026-12-03', updatedAt: 100, deleted: false };

  const advice = computeBillReallocationAdvice(s, '2026-12');
  assert.equal(advice.catchUpPartner, 'partner2');
  assert.equal(advice.aheadPartner, 'partner1');
  assert.ok(advice.reimburseAmount > 0, 'Should report reimbursement amount to ahead partner');
  assert.ok(advice.suggestedNextToPay.length > 0, 'Should suggest specific unpaid items to cover next');
  assert.ok(advice.recommendedP1.length > 0 && advice.recommendedP2.length > 0, 'Should partition shared items between both partners');
  assert.equal(
    Math.round((advice.p1AssignedTotal + advice.p2AssignedTotal) * 100) / 100,
    advice.plan.totalSharedCosts
  );
});

test('personal bills (isPersonal: true) are excluded from Fair Split and Who-Pays-What suggestions', () => {
  const s = createEmptyState();
  s.transactions.inc1 = { id: 'inc1', type: 'income', amount: 3000, who: 'partner1', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.transactions.inc2 = { id: 'inc2', type: 'income', amount: 3000, who: 'partner2', date: '2026-12-01', updatedAt: 100, deleted: false };

  // Shared Rent 2000 + Personal Child Allowance 500 (Partner 1 only)
  s.bills.rent = { id: 'rent', name: 'Rent', amount: 2000, who: 'joint', isPersonal: false, updatedAt: 100, deleted: false };
  s.bills.child = { id: 'child', name: 'Child Allowance', amount: 500, who: 'partner1', isPersonal: true, paidMonths: { '2026-12': true }, updatedAt: 100, deleted: false };
  s.transactions.tx_child = { id: 'billtx_child_2026-12', type: 'expense', amount: 500, billId: 'child', who: 'partner1', date: '2026-12-02', updatedAt: 100, deleted: false };

  const advice = computeBillReallocationAdvice(s, '2026-12');
  assert.equal(advice.plan.totalSharedCosts, 2000, 'Child allowance must NOT be in shared costs');
  assert.equal(advice.plan.partner1FairShare, 1000);
  assert.equal(advice.plan.partner2FairShare, 1000);
  assert.equal(advice.plan.partner1Paid, 0, 'Paying own personal bill must NOT count as shared contribution');
  assert.equal(advice.plan.partner1PersonalBills, 500);
  assert.equal(advice.plan.partner1PersonalLeftover, 1500, '3000 - 1000 fair share - 500 personal bill');
  assert.equal(advice.plan.partner2PersonalLeftover, 2000, 'Partner 2 unaffected by Partner 1 personal bill');

  const allSuggestedIds = [...advice.recommendedP1, ...advice.recommendedP2].map((i) => i.id);
  assert.ok(!allSuggestedIds.includes('child'), 'Personal bill must NEVER appear in Who-Pays-What reallocation');
});

test('splitPins locks Omni Loan to Partner 1 and Groceries to Partner 2 while optimizing remaining items', () => {
  const s = createEmptyState();
  s.transactions.inc1 = { id: 'inc1', type: 'income', amount: 3200, who: 'partner1', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.transactions.inc2 = { id: 'inc2', type: 'income', amount: 2800, who: 'partner2', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.bills.rent = { id: 'rent', name: 'Rent', amount: 1500, who: 'partner1', updatedAt: 100, deleted: false };
  s.bills.elec = { id: 'elec', name: 'Electricity', amount: 300, who: 'joint', updatedAt: 100, deleted: false };
  s.budgets.food = { id: 'food', name: 'Food & Groceries', category: 'groceries', monthlyLimit: 700, updatedAt: 100, deleted: false };
  s.debts.omni = { id: 'omni', name: 'Omni Loan', startingBalance: 10000, monthlyPlan: 1015, paidAmount: 0, updatedAt: 100, deleted: false };

  s.settings.splitPins = {
    omni: 'partner1',
    food: 'partner2',
  };

  const advice = computeBillReallocationAdvice(s, '2026-12');
  const p1Ids = advice.recommendedP1.map((i) => i.id);
  const p2Ids = advice.recommendedP2.map((i) => i.id);

  assert.ok(p1Ids.includes('omni'), 'Omni Loan stays locked to Partner 1');
  assert.ok(p2Ids.includes('food'), 'Food & Groceries stays locked to Partner 2');
  assert.equal(advice.recommendedP1.find((i) => i.id === 'omni').pinned, true);
  assert.equal(advice.recommendedP2.find((i) => i.id === 'food').pinned, true);
});

test('catch-up advice excludes already-paid debts this month and respects splitPins locks', () => {
  const s = createEmptyState();
  s.transactions.inc1 = { id: 'inc1', type: 'income', amount: 3200, who: 'partner1', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.transactions.inc2 = { id: 'inc2', type: 'income', amount: 2800, who: 'partner2', date: '2026-12-01', updatedAt: 100, deleted: false };
  s.bills.rent = { id: 'rent', name: 'Rent', amount: 1500, who: 'partner1', paidMonths: { '2026-12': true }, updatedAt: 100, deleted: false };
  s.bills.water = { id: 'water', name: 'Water', amount: 160, who: 'joint', updatedAt: 100, deleted: false };
  s.budgets.food = { id: 'food', name: 'Food & Groceries', category: 'groceries', monthlyLimit: 700, updatedAt: 100, deleted: false };
  s.debts.omni = { id: 'omni', name: 'Omni Loan', startingBalance: 10000, monthlyPlan: 700, paidAmount: 1015, updatedAt: 100, deleted: false };

  // Partner 1 paid Rent (1500) + Omni Loan (1015) this month
  s.transactions.tx_rent = { id: 'billtx_rent_2026-12', type: 'expense', amount: 1500, billId: 'rent', who: 'partner1', date: '2026-12-02', updatedAt: 100, deleted: false };
  s.transactions.tx_omni = { id: 'tx_omni', type: 'expense', amount: 1015, category: 'debt', note: 'Omni Loan payment', who: 'partner1', date: '2026-12-03', updatedAt: 100, deleted: false };

  s.settings.splitPins = { omni: 'partner1', food: 'partner2' };

  const advice = computeBillReallocationAdvice(s, '2026-12');
  const nextIds = advice.suggestedNextToPay.map((i) => i.id);
  assert.ok(!nextIds.includes('omni'), 'Already-paid Omni Loan must NOT be suggested again this month');
  assert.ok(nextIds.includes('water'), 'Unpaid Water bill should be suggested');
  const foodItem = advice.suggestedNextToPay.find((i) => i.id === 'food');
  assert.ok(foodItem && foodItem.lockedToCatchUp === true, 'Locked Food & Groceries should be tagged lockedToCatchUp');
});
