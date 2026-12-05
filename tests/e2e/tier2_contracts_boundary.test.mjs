import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.E2E_REPO_ROOT
  ? path.resolve(process.env.E2E_REPO_ROOT)
  : path.resolve(__dirname, '../..');

function repoModuleUrl(relPath) {
  return pathToFileURL(path.join(REPO_ROOT, relPath)).href;
}

test('T2-Contract-Budget: computeBudgetProgress exact boundaries (74.99%, 75%, exact 100%, >100%, cap=0)', async () => {
  const stateMod = await import(repoModuleUrl('js/state.js'));
  assert.equal(typeof stateMod.computeBudgetProgress, 'function', 'computeBudgetProgress must be exported');

  const makeState = (limit, amounts) => {
    const st = stateMod.createEmptyState();
    st.budgets.b_food = {
      id: 'b_food',
      name: 'Food & Groceries',
      category: 'groceries',
      monthlyLimit: limit,
      icon: '🛒',
      createdAt: 1000,
      updatedAt: 1000,
      deleted: false,
    };
    amounts.forEach((amt, idx) => {
      st.transactions[`tx_${idx}`] = {
        id: `tx_${idx}`,
        type: 'expense',
        amount: amt,
        category: 'groceries',
        budgetId: 'b_food',
        who: 'partner1',
        date: '2026-12-04',
        createdAt: 1000 + idx,
        updatedAt: 1000 + idx,
        deleted: false,
      };
    });
    return st;
  };

  // < 75% -> on_track
  const r1 = stateMod.computeBudgetProgress(makeState(700, [524.99]), 'b_food', '2026-12');
  assert.equal(r1.status, 'on_track');
  assert.ok(Math.abs(r1.remaining - 175.01) < 0.001);

  // 75.0% -> near_limit
  const r2 = stateMod.computeBudgetProgress(makeState(700, [525.0]), 'b_food', '2026-12');
  assert.equal(r2.status, 'near_limit');

  // Exact cap (spent === limit, remaining === 0) -> NOT over_budget
  const r3 = stateMod.computeBudgetProgress(makeState(700, [700.0]), 'b_food', '2026-12');
  assert.notEqual(r3.status, 'over_budget', 'Exact cap (remaining === 0) must NOT be over_budget');
  assert.equal(r3.remaining, 0);

  // Over cap (700.01) -> over_budget
  const r4 = stateMod.computeBudgetProgress(makeState(700, [700.01]), 'b_food', '2026-12');
  assert.equal(r4.status, 'over_budget');
  assert.ok(r4.remaining < 0);

  // cap === 0 with 0 spent and >0 spent (no NaN/Infinity)
  const rZero0 = stateMod.computeBudgetProgress(makeState(0, []), 'b_food', '2026-12');
  assert.ok(Number.isFinite(rZero0.percent), 'cap=0, spent=0 percent must be finite');
  assert.equal(rZero0.remaining, 0);

  const rZero25 = stateMod.computeBudgetProgress(makeState(0, [25]), 'b_food', '2026-12');
  assert.ok(Number.isFinite(rZero25.percent), 'cap=0, spent=25 percent must be finite');
  assert.equal(rZero25.status, 'over_budget');
  assert.equal(rZero25.remaining, -25);
});

test('T2-Contract-Bills: computeBillStatus partial, full, and overpayment clamping + resolveDueDay EOM', async () => {
  const stateMod = await import(repoModuleUrl('js/state.js'));
  assert.equal(typeof stateMod.computeBillStatus, 'function', 'computeBillStatus must be exported');
  assert.equal(typeof stateMod.resolveDueDay, 'function', 'resolveDueDay must be exported');

  const st = stateMod.createEmptyState();
  const bill = {
    id: 'bill_elec',
    name: 'Elektrisidat',
    category: 'utilities',
    amount: 200,
    dueDay: 'EOM',
    paidMonths: {},
    createdAt: 1000,
    updatedAt: 1000,
    deleted: false,
  };
  st.bills[bill.id] = bill;

  // Partial payment 100 / 200
  st.transactions.tx_p1 = {
    id: 'tx_p1',
    type: 'expense',
    amount: 100,
    category: 'utilities',
    billId: bill.id,
    who: 'partner1',
    date: '2026-12-05',
    createdAt: 1001,
    updatedAt: 1001,
    deleted: false,
  };
  const sPartial = stateMod.computeBillStatus(st, bill, '2026-12');
  assert.equal(sPartial.actualPaid, 100);
  assert.equal(sPartial.remaining, 100);
  assert.equal(sPartial.isPaid, false);

  // Overpayment: +135 => 235 / 200 -> remaining clamped to 0, isPaid true, isOverpaid true
  st.transactions.tx_p2 = {
    id: 'tx_p2',
    type: 'expense',
    amount: 135,
    category: 'utilities',
    billId: bill.id,
    who: 'partner2',
    date: '2026-12-10',
    createdAt: 1002,
    updatedAt: 1002,
    deleted: false,
  };
  const sOver = stateMod.computeBillStatus(st, bill, '2026-12');
  assert.equal(sOver.actualPaid, 235);
  assert.equal(sOver.remaining, 0, 'Overpaid bill remaining must clamp to 0');
  assert.equal(sOver.isPaid, true);
  assert.equal(sOver.isOverpaid, true);

  // resolveDueDay EOM across Feb non-leap, Feb leap, Apr, Dec
  assert.equal(stateMod.resolveDueDay('EOM', 2026, 2), 28);
  assert.equal(stateMod.resolveDueDay('EOM', 2028, 2), 29);
  assert.equal(stateMod.resolveDueDay('EOM', 2026, 4), 30);
  assert.equal(stateMod.resolveDueDay('EOM', 2026, 12), 31);
  assert.equal(stateMod.resolveDueDay(31, 2026, 2), 28);
});

test('T2-Contract-Debt: computeDebtSummary startingBalance=0, 0-paid ETA fallback, and overpayment clamp', async () => {
  const stateMod = await import(repoModuleUrl('js/state.js'));
  assert.equal(typeof stateMod.computeDebtSummary, 'function', 'computeDebtSummary must be exported');

  // startingBalance = 0 (unconfigured balance: no NaN/Infinity, not falsely marked debt-free)
  const zeroDebt = { id: 'd0', name: 'Zero', startingBalance: 0, monthlyPlan: 500, paidAmount: 0 };
  const sumZero = stateMod.computeDebtSummary(zeroDebt);
  assert.equal(sumZero.remaining, 0);
  assert.equal(sumZero.percent, 0);
  assert.equal(sumZero.isDebtFree, false);
  assert.ok(Number.isFinite(sumZero.percent));

  // 0 paid months -> ETA uses monthlyPlan (6000 / 1000 = 6)
  const freshDebt = { id: 'd1', name: 'Omni Debt', startingBalance: 6000, monthlyPlan: 1000, paidAmount: 0 };
  const sumFresh = stateMod.computeDebtSummary(freshDebt);
  assert.equal(sumFresh.remaining, 6000);
  assert.equal(sumFresh.percent, 0);
  assert.equal(sumFresh.estMonths, 6);
  assert.equal(sumFresh.isDebtFree, false);

  // Overpaid debt (1200 paid on 1000 balance) -> remaining 0, percent 100, isDebtFree true
  const overDebt = { id: 'd2', name: 'Omni Debt', startingBalance: 1000, monthlyPlan: 500, paidAmount: 1200 };
  const sumOver = stateMod.computeDebtSummary(overDebt);
  assert.equal(sumOver.remaining, 0);
  assert.equal(sumOver.percent, 100);
  assert.equal(sumOver.isDebtFree, true);
});

test('T2-Contract-Parser: js/receipt-parser.js parses Curacao corpus, currencies, EU/US decimals & OB tax vs change', async () => {
  const parserMod = await import(repoModuleUrl('js/receipt-parser.js'));
  assert.equal(typeof parserMod.parseReceiptText, 'function', 'parseReceiptText must be exported');
  assert.equal(typeof parserMod.parseAmountToken, 'function', 'parseAmountToken must be exported');

  // 1. Amount token formats: EU comma vs US dot + Curacao currencies
  const tokenCases = [
    ['XCG 45.00', 45.0],
    ['Cg 32.50', 32.5],
    ['ANG 19.95', 19.95],
    ['NAf 120.00', 120.0],
    ['ƒ 15.75', 15.75],
    ['$ 28.40', 28.4],
    ['1.234,50', 1234.5],
    ['42,75', 42.75],
    ['1,234.50', 1234.5],
    ['42.75', 42.75],
  ];
  for (const [token, expected] of tokenCases) {
    const parsed = parserMod.parseAmountToken(token);
    assert.ok(
      typeof parsed === 'number' && Math.abs(parsed - expected) < 0.005,
      `parseAmountToken(${JSON.stringify(token)}) expected ${expected}, got ${parsed}`
    );
  }

  // 2. Full Curacao synthetic receipt corpus
  const corpusRaw = await fs.readFile(path.join(__dirname, 'fixtures/curacao_receipts.json'), 'utf8');
  const corpus = JSON.parse(corpusRaw).receipts;

  for (const entry of corpus) {
    const res = parserMod.parseReceiptText(entry.rawText, { fallbackDate: '2026-12-04' });
    assert.ok(
      typeof res.total === 'number' && Math.abs(res.total - entry.expected.total) < 0.01,
      `[${entry.id}] expected total ${entry.expected.total}, got ${res.total}`
    );
    const expectedMerchants = [entry.expected.merchant, ...(entry.expected.merchantAliases || [])];
    const merchantMatched = expectedMerchants.some((m) =>
      String(res.merchant || '').toLowerCase().includes(m.toLowerCase())
    );
    assert.ok(
      merchantMatched,
      `[${entry.id}] expected merchant containing one of ${JSON.stringify(expectedMerchants)}, got ${res.merchant}`
    );
    if (entry.expected.date) {
      assert.equal(res.date, entry.expected.date, `[${entry.id}] date mismatch`);
    }
    if (entry.expected.subtotal !== undefined) {
      assert.ok(
        typeof res.subtotal === 'number' && Math.abs(res.subtotal - entry.expected.subtotal) < 0.01,
        `[${entry.id}] expected subtotal ${entry.expected.subtotal}, got ${res.subtotal}`
      );
    }
    if (entry.expected.minItems) {
      assert.ok(
        Array.isArray(res.items) && res.items.length >= entry.expected.minItems,
        `[${entry.id}] expected >= ${entry.expected.minItems} items, got ${res.items?.length}`
      );
    }
  }
});
