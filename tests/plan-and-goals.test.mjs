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
