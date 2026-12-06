import {
  BILL_CATEGORIES,
  VARIABLE_CATEGORIES,
  CURACAO_BILL_TEMPLATES,
  makeId,
  resolveDueDay,
  computeBudgetProgress,
  computeBillStatus,
  computeMonthlySummary,
  computeDebtSummary,
  formatMoney,
  getMonthKey,
  getTodayISO,
} from './state.js';

let activeBillsView = 'list';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getDefaultDateForMonth(monthKey) {
  const today = getTodayISO();
  if (getMonthKey(today) === monthKey) return today;
  return `${monthKey}-01`;
}

function parseDueDayInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return 1;
  if (/^(eom|end\s*of\s*month)$/i.test(s)) return 'EOM';
  const match = s.match(/\d+/);
  if (!match) return 1;
  const n = Number.parseInt(match[0], 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(31, n);
}

function formatDueLabel(dueDay) {
  if (typeof dueDay === 'string' && /^(eom|end\s*of\s*month)$/i.test(dueDay.trim())) {
    return 'EOM';
  }
  const n = Number(dueDay);
  if (!Number.isFinite(n) || n < 1) return 'Day 1';
  return `Day ${Math.min(31, Math.round(n))}`;
}

function populateBudgetCategorySelect() {
  const sel = document.getElementById('budget-category');
  if (!sel || sel.options.length > 0) return;
  sel.innerHTML = VARIABLE_CATEGORIES.map(
    (c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.icon)} ${escapeHtml(c.label)}</option>`
  ).join('');
}

function populateBillCategorySelect() {
  const sel = document.getElementById('bill-category');
  if (!sel || sel.options.length > 0) return;
  sel.innerHTML = BILL_CATEGORIES.map(
    (c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.icon)} ${escapeHtml(c.label)}</option>`
  ).join('');
}

// --- Progressive Budgets UI ---

export function renderProgressiveBudgets(ctx) {
  const state = ctx.getState();
  const monthKey = ctx.getCurrentMonth();
  const cur = state.settings?.currency || 'XCG';
  const container = document.getElementById('progressive-budgets-container');
  const varSpendEl = document.getElementById('total-variable-spend');

  const summary = computeMonthlySummary(state, monthKey);
  if (varSpendEl) {
    varSpendEl.textContent = formatMoney(summary.totalVariableSpend, cur);
  }

  if (!container) return;

  const budgets = Object.values(state.budgets || {})
    .filter((b) => b && !b.deleted)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  if (budgets.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🛒</div>
        <strong>No progressive budgets yet</strong>
        <span>Track groceries, fuel, or variable spending bit by bit — both uploaded receipts and manual purchases count toward your cap.</span>
        <button id="btn-quick-groceries-700" class="btn btn-primary btn-sm" style="margin-top: 10px;" type="button">
          + Start Groceries Budget (${escapeHtml(cur)} 700)
        </button>
      </div>
    `;
    document.getElementById('btn-quick-groceries-700')?.addEventListener('click', () => {
      const now = Date.now();
      const id = makeId('bgt');
      ctx.mutateState((s) => {
        if (!s.budgets) s.budgets = {};
        s.budgets[id] = {
          id,
          name: 'Food & Groceries',
          category: 'groceries',
          icon: '🛒',
          monthlyLimit: 700,
          createdAt: now,
          updatedAt: now,
          deleted: false,
        };
      }, `Started Food & Groceries (${cur} 700/mo) budget!`);
    });
    return;
  }

  container.innerHTML = budgets
    .map((budget) => {
      const p = computeBudgetProgress(state, budget.id, monthKey);
      const isZeroCapWithSpend = p.limit === 0 && p.spent > 0;
      const statusKey = isZeroCapWithSpend ? 'over_budget' : p.status;
      const statusLabel =
        statusKey === 'over_budget'
          ? 'Over Budget'
          : statusKey === 'near_limit'
            ? 'Near Limit'
            : 'On Track';

      let safePercent = Number.isFinite(p.percent) ? p.percent : 0;
      if (p.limit === 0) {
        safePercent = p.spent > 0 ? 100 : 0;
      }
      const barWidth = Math.min(100, Math.max(0, safePercent));
      const pctText = `${safePercent.toFixed(1)}%`;
      const catMeta = VARIABLE_CATEGORIES.find((c) => c.id === budget.category);
      const icon = budget.icon || catMeta?.icon || '🛒';

      const remainingFormatted =
        p.remaining < 0
          ? `${cur} -${Math.abs(p.remaining).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : formatMoney(p.remaining, cur);

      return `
        <div class="budget-card" data-testid="budget-card" data-budget-id="${escapeHtml(budget.id)}">
          <div class="budget-card-top">
            <div class="budget-title-wrap">
              <span class="budget-icon" aria-hidden="true">${escapeHtml(icon)}</span>
              <div>
                <div class="budget-name">${escapeHtml(budget.name)}</div>
                <div class="brand-sub tabular">Limit: ${escapeHtml(formatMoney(p.limit, cur))}</div>
              </div>
            </div>
            <span class="budget-status ${statusKey}" data-testid="budget-status">${statusLabel}</span>
          </div>

          <div class="progress-track">
            <div class="budget-bar ${statusKey}" data-testid="budget-bar" style="width: ${barWidth}%;"></div>
          </div>

          <div class="budget-metrics-row tabular">
            <span>Spent: <strong class="budget-spent" data-testid="budget-spent">${escapeHtml(formatMoney(p.spent, cur))}</strong></span>
            <span class="budget-percent" data-testid="budget-percent">${pctText}</span>
            <span>Left: <strong class="budget-remaining${p.remaining < 0 ? ' over' : ''}" data-testid="budget-remaining">${escapeHtml(remainingFormatted)}</strong></span>
          </div>

          <div class="budget-quick-actions">
            <button class="btn btn-sm" type="button" data-budget-scan="${escapeHtml(budget.id)}">📷 Scan Receipt</button>
            <button class="btn btn-sm" type="button" data-budget-spend="${escapeHtml(budget.id)}" data-budget-cat="${escapeHtml(budget.category || 'groceries')}">− Manual Spend</button>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-budget-scan]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.openReceiptScanner?.({ mode: 'photo' });
    });
  });

  container.querySelectorAll('[data-budget-spend]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.openTxSheet?.('expense', null, {
        category: btn.dataset.budgetCat || 'groceries',
        budgetId: btn.dataset.budgetSpend,
      });
    });
  });

  container.querySelectorAll('.budget-card').forEach((card) => {
    card.addEventListener('click', () => {
      openBudgetSheet(ctx, card.dataset.budgetId);
    });
  });
}

function openBudgetSheet(ctx, budgetId = null) {
  populateBudgetCategorySelect();
  const state = ctx.getState();
  const existing = budgetId ? state.budgets?.[budgetId] : null;

  document.getElementById('budget-id').value = existing ? existing.id : '';
  document.getElementById('budget-name').value = existing ? existing.name : '';
  document.getElementById('budget-limit').value = existing ? existing.monthlyLimit : '';
  document.getElementById('budget-category').value = existing ? existing.category || 'groceries' : 'groceries';
  document.getElementById('budget-sheet-title').textContent = existing
    ? 'Edit Progressive Budget'
    : 'New Progressive Budget';
  document.getElementById('budget-delete-btn').style.display = existing ? 'inline-flex' : 'none';

  ctx.openSheet('budget-sheet-backdrop');
}

// --- Bills & Dual-View Calendar UI ---

export function renderBillsTab(ctx) {
  const state = ctx.getState();
  const monthKey = ctx.getCurrentMonth();
  const cur = state.settings?.currency || 'XCG';
  const summary = computeMonthlySummary(state, monthKey);

  const plannedEl = document.getElementById('bills-planned');
  const paidEl = document.getElementById('bills-paid');
  const leftEl = document.getElementById('bills-left');
  const badgeEl = document.getElementById('bills-status-badge');

  if (plannedEl) plannedEl.textContent = formatMoney(summary.plannedBills, cur);
  if (paidEl) paidEl.textContent = formatMoney(summary.paidBillsSoFar, cur);
  if (leftEl) leftEl.textContent = formatMoney(summary.leftToPay, cur);

  if (badgeEl) {
    if (summary.allBillsPaid) {
      badgeEl.textContent = '✅ All Bills Paid';
      badgeEl.className = 'status-pill paid';
    } else if (summary.paidBillsSoFar > 0) {
      badgeEl.textContent = '⏳ In Progress';
      badgeEl.className = 'status-pill pending';
    } else {
      badgeEl.textContent = '⏳ Pending';
      badgeEl.className = 'status-pill pending';
    }
  }

  const listEl = document.getElementById('bills-list-container');
  const calEl = document.getElementById('bills-calendar-grid');
  const tlEl = document.getElementById('bills-timeline');

  if (listEl) listEl.style.display = activeBillsView === 'list' ? 'block' : 'none';
  if (calEl) calEl.style.display = activeBillsView === 'calendar' ? 'block' : 'none';
  if (tlEl) tlEl.style.display = activeBillsView === 'timeline' ? 'block' : 'none';

  const bills = Object.values(state.bills || {}).filter((b) => b && !b.deleted);
  const [year, month] = monthKey.split('-').map(Number);

  const sortedBills = [...bills].sort((a, b) => {
    const da = resolveDueDay(a.dueDay, year, month);
    const db = resolveDueDay(b.dueDay, year, month);
    if (da !== db) return da - db;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });

  renderBillsList(ctx, listEl, sortedBills, monthKey, cur);
  renderBillsCalendar(calEl, sortedBills, year, month, monthKey, state);
  renderBillsTimeline(tlEl, sortedBills, year, month, monthKey, cur, state);
}

function renderBillsList(ctx, container, bills, monthKey, cur) {
  if (!container) return;
  const state = ctx.getState();

  if (bills.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📅</div>
        <strong>No monthly bills yet</strong>
        <span>Tap + New Bill or load Curaçao Templates to get started.</span>
      </div>
    `;
    return;
  }

  container.innerHTML = bills
    .map((bill) => {
      const st = computeBillStatus(state, bill, monthKey);
      const statusText = st.isOverpaid
        ? '✅ Overpaid'
        : st.isPaid
          ? '✅ Paid in full'
          : st.actualPaid > 0
            ? `⏳ Partial (${formatMoney(st.actualPaid, cur)} paid)`
            : '⏳ Pending';

      return `
        <div class="bill-card${st.isPaid ? ' paid' : ''}" data-testid="bill-card" data-bill-id="${escapeHtml(bill.id)}" data-paid="${st.isPaid ? 'true' : 'false'}">
          <div class="bill-card-head">
            <button
              type="button"
              class="bill-check${st.isPaid ? ' paid' : ''}"
              data-testid="btn-bill-toggle-paid"
              data-bill-id="${escapeHtml(bill.id)}"
              aria-pressed="${st.isPaid ? 'true' : 'false'}"
              aria-label="Toggle paid for ${escapeHtml(bill.name)}"
            >✓</button>
            <div class="bill-info" data-edit-bill="${escapeHtml(bill.id)}">
              <div class="bill-name">
                ${escapeHtml(bill.name)}
                ${bill.isPersonal ? `<span class="owner-pill ${bill.who === 'partner2' ? 'owner-p2' : 'owner-p1'}" style="margin-left: 6px; vertical-align: middle;">Personal</span>` : ''}
              </div>
              <div class="bill-sub">Due ${escapeHtml(formatDueLabel(bill.dueDay))} • ${statusText}</div>
            </div>
            <div class="bill-amounts tabular">
              <div class="bill-planned-val">${escapeHtml(formatMoney(st.planned, cur))}</div>
              <div class="bill-rem-val">Left: ${escapeHtml(formatMoney(st.remaining, cur))}</div>
            </div>
          </div>
          <div class="bill-card-footer">
            <span class="tabular">Paid: <strong>${escapeHtml(formatMoney(st.actualPaid, cur))}</strong></span>
            <button type="button" class="btn btn-sm btn-bill-partial-pay" data-testid="btn-bill-partial-pay" data-bill-id="${escapeHtml(bill.id)}">
              Partial Pay
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-testid="btn-bill-toggle-paid"]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBillPaid(ctx, btn.dataset.billId);
    });
  });

  container.querySelectorAll('[data-testid="btn-bill-partial-pay"]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openPartialPaySheet(ctx, btn.dataset.billId);
    });
  });

  container.querySelectorAll('[data-edit-bill]').forEach((el) => {
    el.addEventListener('click', () => {
      openBillSheet(ctx, el.dataset.editBill);
    });
  });
}

function renderBillsCalendar(container, bills, year, month, monthKey, state) {
  if (!container) return;

  const headers = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const firstDow = (new Date(year, month - 1, 1).getDay() + 6) % 7; // Mon=0..Sun=6
  const daysInMonth = new Date(year, month, 0).getDate();

  const billsByDay = new Map();
  for (const bill of bills) {
    const day = resolveDueDay(bill.dueDay, year, month);
    if (!billsByDay.has(day)) billsByDay.set(day, []);
    billsByDay.get(day).push(bill);
  }

  let cellsHtml = headers.map((d) => `<div class="cal-dow">${d}</div>`).join('');

  for (let i = 0; i < firstDow; i++) {
    cellsHtml += '<div class="cal-cell empty"></div>';
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dayBills = billsByDay.get(day) || [];
    const pills = dayBills
      .map((b) => {
        const st = computeBillStatus(state, b, monthKey);
        return `<div class="cal-bill-dot${st.isPaid ? ' paid' : ''}" title="${escapeHtml(b.name)}">${escapeHtml(b.name)}</div>`;
      })
      .join('');
    cellsHtml += `
      <div class="cal-cell" data-cal-day="${day}">
        <span class="cal-day-num tabular">${day}</span>
        ${pills}
      </div>
    `;
  }

  container.innerHTML = `<div class="cal-grid">${cellsHtml}</div>`;
}

function renderBillsTimeline(container, bills, year, month, monthKey, cur, state) {
  if (!container) return;

  if (bills.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📆</div>
        <strong>No bills scheduled</strong>
        <span>Add monthly bills to see your Day 1–31 timeline.</span>
      </div>
    `;
    return;
  }

  const rows = bills
    .map((bill) => {
      const day = resolveDueDay(bill.dueDay, year, month);
      const st = computeBillStatus(state, bill, monthKey);
      const badgeClass = st.isPaid ? 'paid' : 'pending';
      const badgeLabel = st.isPaid ? '✅ Paid' : '⏳ Pending';
      return `
        <li class="timeline-row" data-testid="timeline-row" data-bill-id="${escapeHtml(bill.id)}">
          <div class="timeline-day-badge tabular">Day ${day}</div>
          <div class="timeline-info">
            <div class="timeline-name">${escapeHtml(bill.name)}</div>
            <div class="timeline-amount tabular">${escapeHtml(formatMoney(st.planned, cur))} • Paid ${escapeHtml(formatMoney(st.actualPaid, cur))}</div>
          </div>
          <span class="status-pill ${badgeClass}">${badgeLabel}</span>
        </li>
      `;
    })
    .join('');

  container.innerHTML = `<ul class="timeline-list">${rows}</ul>`;
}

function toggleBillPaid(ctx, billId) {
  const monthKey = ctx.getCurrentMonth();
  ctx.mutateState((state) => {
    const bill = state.bills?.[billId];
    if (!bill || bill.deleted) return;
    const status = computeBillStatus(state, bill, monthKey);
    const now = Date.now();
    const nextPaid = !status.isPaid;

    bill.paidMonths = { ...(bill.paidMonths || {}), [monthKey]: nextPaid };
    bill.paidMonthsUpdatedAt = { ...(bill.paidMonthsUpdatedAt || {}), [monthKey]: now };
    bill.updatedAt = now;

    const legacyTxId = `billtx_${bill.id}_${monthKey}`;
    if (nextPaid) {
      if (status.linkedTxCount === 0 && Number(bill.amount || 0) > 0) {
        const existingTx = state.transactions[legacyTxId];
        state.transactions[legacyTxId] = {
          ...(existingTx || {}),
          id: legacyTxId,
          type: 'expense',
          amount: Number(bill.amount),
          category: 'bills',
          billId: bill.id,
          note: `Bill: ${bill.name}`,
          who: bill.who === 'partner1' || bill.who === 'partner2' ? bill.who : ctx.getActiveRole(),
          date: getDefaultDateForMonth(monthKey),
          createdAt: existingTx?.createdAt || now,
          updatedAt: now,
          deleted: false,
        };
      }
    } else if (state.transactions[legacyTxId]) {
      state.transactions[legacyTxId] = {
        ...state.transactions[legacyTxId],
        deleted: true,
        updatedAt: now,
      };
    }
  }, 'Bill status updated');
}

function openBillSheet(ctx, billId = null) {
  populateBillCategorySelect();
  const state = ctx.getState();
  const existing = billId ? state.bills?.[billId] : null;

  document.getElementById('bill-id').value = existing ? existing.id : '';
  document.getElementById('bill-name').value = existing ? existing.name : '';
  document.getElementById('bill-amount').value = existing ? existing.amount : '';
  document.getElementById('bill-due-day').value = existing ? String(existing.dueDay ?? '') : '';
  document.getElementById('bill-category').value = existing ? existing.category || 'utilities' : 'utilities';
  document.getElementById('bill-who').value = existing ? existing.who || 'joint' : 'joint';
  const personalEl = document.getElementById('bill-personal');
  if (personalEl) personalEl.checked = Boolean(existing?.isPersonal);
  document.getElementById('bill-sheet-title').textContent = existing ? 'Edit Monthly Bill' : 'Add Monthly Bill';
  document.getElementById('bill-delete-btn').style.display = existing ? 'inline-flex' : 'none';

  ctx.openSheet('bill-sheet-backdrop');
}

function openPartialPaySheet(ctx, billId) {
  const state = ctx.getState();
  const bill = state.bills?.[billId];
  if (!bill) return;
  const monthKey = ctx.getCurrentMonth();
  const cur = state.settings?.currency || 'XCG';
  const st = computeBillStatus(state, bill, monthKey);

  document.getElementById('bill-partial-id').value = bill.id;
  document.getElementById('bill-partial-subtitle').textContent = `${bill.name} — Planned ${formatMoney(st.planned, cur)}, Left ${formatMoney(st.remaining, cur)}`;
  document.getElementById('bill-partial-amount').value = st.remaining > 0 ? st.remaining.toFixed(2) : '';
  document.getElementById('bill-partial-date').value = getDefaultDateForMonth(monthKey);
  document.getElementById('bill-partial-note').value = '';

  ctx.openSheet('bill-partial-backdrop');
}

// --- Debt Payoff UI ---

export function renderDebtTab(ctx) {
  const state = ctx.getState();
  const cur = state.settings?.currency || 'XCG';
  const container = document.getElementById('debt-list-container');
  if (!container) return;

  const debts = Object.values(state.debts || {})
    .filter((d) => d && !d.deleted)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  if (debts.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🎯</div>
        <strong>No debt goals yet</strong>
        <span>Tap + Add Debt to track loan or credit card payoff progress together.</span>
      </div>
    `;
    return;
  }

  container.innerHTML = debts
    .map((debt) => {
      const s = computeDebtSummary(debt, state);
      const isDebtFree = s.isDebtFree || s.startingBalance === 0;
      const pct = s.startingBalance === 0 ? 100 : s.percent;
      let etaText = 'DEBT FREE! 🎉';
      if (!isDebtFree) {
        const activePayments = Object.values(debt.payments || {}).filter((p) => p && !p.deleted && Number(p.amount) > 0);
        const avgPayment =
          activePayments.length > 0
            ? activePayments.reduce((acc, p) => acc + Number(p.amount || 0), 0) / activePayments.length
            : 0;
        const effectivePace = Math.max(Number(debt.monthlyPlan || 0), avgPayment);
        const estMonths = effectivePace > 0 ? Math.ceil(s.remaining / effectivePace) : s.estMonths;
        if (estMonths !== null && estMonths > 0) {
          etaText = `${estMonths} ${estMonths === 1 ? 'Mo' : 'Mos'}`;
        } else {
          etaText = '—';
        }
      }

      return `
        <div class="debt-card" data-testid="debt-card" data-debt-id="${escapeHtml(debt.id)}">
          <div class="debt-head">
            <div data-edit-debt="${escapeHtml(debt.id)}" style="cursor: pointer; min-width: 0;">
              <div class="debt-name">${escapeHtml(debt.name)}</div>
              <div class="brand-sub tabular">${pct.toFixed(1)}% paid • Plan: ${escapeHtml(formatMoney(debt.monthlyPlan || 0, cur))}/mo</div>
            </div>
            <span class="debt-eta" data-testid="debt-eta">${escapeHtml(etaText)}</span>
          </div>

          <div class="progress-track">
            <div class="debt-progress-bar" data-testid="debt-progress-bar" style="width: ${Math.min(100, Math.max(0, pct))}%;"></div>
          </div>

          <div class="debt-stats tabular">
            <div>
              <div class="debt-stat-label">Starting</div>
              <div class="debt-stat-val">${escapeHtml(formatMoney(s.startingBalance, cur))}</div>
            </div>
            <div>
              <div class="debt-stat-label">Paid</div>
              <div class="debt-stat-val" style="color: var(--emerald);">${escapeHtml(formatMoney(s.totalPaid, cur))}</div>
            </div>
            <div>
              <div class="debt-stat-label">Remaining</div>
              <div class="debt-stat-val debt-remaining" data-testid="debt-remaining">${escapeHtml(formatMoney(s.remaining, cur))}</div>
            </div>
          </div>

          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-sm btn-debt-log-payment" data-testid="btn-debt-log-payment" data-debt-id="${escapeHtml(debt.id)}" style="flex: 1;">
              Log Payment
            </button>
            <button type="button" class="btn btn-sm" data-edit-debt="${escapeHtml(debt.id)}">Edit</button>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-testid="btn-debt-log-payment"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openDebtPaySheet(ctx, btn.dataset.debtId);
    });
  });

  container.querySelectorAll('[data-edit-debt]').forEach((el) => {
    el.addEventListener('click', () => {
      openDebtSheet(ctx, el.dataset.editDebt);
    });
  });
}

function openDebtSheet(ctx, debtId = null) {
  const state = ctx.getState();
  const existing = debtId ? state.debts?.[debtId] : null;

  document.getElementById('debt-id').value = existing ? existing.id : '';
  document.getElementById('debt-name').value = existing ? existing.name : '';
  document.getElementById('debt-starting-balance').value = existing
    ? (existing.startingBalance ?? existing.totalAmount ?? 0)
    : '';
  document.getElementById('debt-monthly-plan').value = existing ? (existing.monthlyPlan ?? 0) : '';
  document.getElementById('debt-sheet-title').textContent = existing ? 'Edit Debt Goal' : 'Add Debt Goal';
  document.getElementById('debt-delete-btn').style.display = existing ? 'inline-flex' : 'none';

  ctx.openSheet('debt-sheet-backdrop');
}

function openDebtPaySheet(ctx, debtId) {
  const state = ctx.getState();
  const debt = state.debts?.[debtId];
  if (!debt) return;
  const cur = state.settings?.currency || 'XCG';
  const s = computeDebtSummary(debt, state);

  document.getElementById('debt-pay-id').value = debt.id;
  document.getElementById('debt-pay-subtitle').textContent = `${debt.name} — Remaining: ${formatMoney(s.remaining, cur)}`;
  document.getElementById('debt-pay-amount').value = Number(debt.monthlyPlan || 0) > 0 ? Number(debt.monthlyPlan).toFixed(2) : '';
  document.getElementById('debt-pay-extra').value = '0';
  document.getElementById('debt-pay-note').value = '';

  ctx.openSheet('debt-pay-sheet-backdrop');
}

// --- Initialization & Event Wiring ---

export function initBudgetsUI(ctx) {
  populateBudgetCategorySelect();
  populateBillCategorySelect();

  // Budget triggers & form
  document.getElementById('btn-new-budget')?.addEventListener('click', () => openBudgetSheet(ctx, null));
  document.getElementById('budget-sheet-close')?.addEventListener('click', () => ctx.closeSheet('budget-sheet-backdrop'));

  document.getElementById('budget-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('budget-id').value || makeId('budget');
    const name = document.getElementById('budget-name').value.trim();
    const limitRaw = document.getElementById('budget-limit').value;
    const monthlyLimit = Number(limitRaw);
    const category = document.getElementById('budget-category').value || 'groceries';

    if (!name) {
      ctx.showToast('Please enter a budget name');
      return;
    }
    if (limitRaw === '' || !Number.isFinite(monthlyLimit) || monthlyLimit < 0) {
      ctx.showToast('Monthly limit must be 0 or greater');
      return;
    }

    const catMeta = VARIABLE_CATEGORIES.find((c) => c.id === category);
    const now = Date.now();
    ctx.mutateState((state) => {
      const existing = state.budgets?.[id];
      state.budgets[id] = {
        ...(existing || {}),
        id,
        name,
        category,
        monthlyLimit: Math.round(monthlyLimit * 100) / 100,
        icon: existing?.icon || catMeta?.icon || '🛒',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        deleted: false,
      };
    }, 'Budget saved');
    ctx.closeSheet('budget-sheet-backdrop');
  });

  document.getElementById('budget-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('budget-id').value;
    if (!id) return;
    ctx.mutateState((state) => {
      if (state.budgets?.[id]) {
        state.budgets[id] = { ...state.budgets[id], deleted: true, updatedAt: Date.now() };
      }
    }, 'Budget deleted');
    ctx.closeSheet('budget-sheet-backdrop');
  });

  // Bills view switcher
  document.querySelectorAll('[data-bills-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeBillsView = btn.dataset.billsView || 'list';
      document.querySelectorAll('[data-bills-view]').forEach((b) => {
        const active = b.dataset.billsView === activeBillsView;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderBillsTab(ctx);
    });
  });

  // Bills templates loader
  document.getElementById('btn-load-templates')?.addEventListener('click', () => {
    let addedCount = 0;
    const now = Date.now();
    ctx.mutateState((state) => {
      const existingNames = new Set(
        Object.values(state.bills || {})
          .filter((b) => b && !b.deleted)
          .map((b) => String(b.name || '').trim().toLowerCase())
      );
      CURACAO_BILL_TEMPLATES.forEach((tpl, idx) => {
        if (existingNames.has(tpl.name.toLowerCase())) return;
        const id = makeId('bill');
        state.bills[id] = {
          id,
          name: tpl.name,
          category: tpl.category,
          amount: tpl.amount || 0,
          dueDay: tpl.dueDay,
          who: tpl.who || 'joint',
          method: tpl.method || '',
          notes: tpl.notes || '',
          paidMonths: {},
          paidMonthsUpdatedAt: {},
          createdAt: now + idx,
          updatedAt: now + idx,
          deleted: false,
        };
        addedCount++;
      });
    }, addedCount > 0 ? `Added ${addedCount} Curaçao bill templates` : 'Templates already loaded');
  });

  // Bill modal & form
  document.getElementById('btn-new-bill')?.addEventListener('click', () => openBillSheet(ctx, null));
  document.getElementById('bill-sheet-close')?.addEventListener('click', () => ctx.closeSheet('bill-sheet-backdrop'));

  document.getElementById('bill-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('bill-id').value || makeId('bill');
    const name = document.getElementById('bill-name').value.trim();
    const amountRaw = document.getElementById('bill-amount').value;
    const amount = Number(amountRaw);
    const dueDay = parseDueDayInput(document.getElementById('bill-due-day').value);
    const category = document.getElementById('bill-category').value || 'utilities';
    const isPersonal = Boolean(document.getElementById('bill-personal')?.checked);
    let who = document.getElementById('bill-who').value || 'joint';
    if (isPersonal && who === 'joint') {
      who = ctx.getActiveRole();
    }

    if (!name) {
      ctx.showToast('Please enter a bill name');
      return;
    }
    if (amountRaw === '' || !Number.isFinite(amount) || amount <= 0) {
      ctx.showToast('Bill amount must be greater than 0');
      return;
    }

    const now = Date.now();
    ctx.mutateState((state) => {
      const existing = state.bills?.[id];
      state.bills[id] = {
        ...(existing || {}),
        id,
        name,
        amount: Math.round(amount * 100) / 100,
        dueDay,
        category,
        who,
        isPersonal,
        paidMonths: existing?.paidMonths || {},
        paidMonthsUpdatedAt: existing?.paidMonthsUpdatedAt || {},
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        deleted: false,
      };
    }, 'Bill saved');
    ctx.closeSheet('bill-sheet-backdrop');
  });

  document.getElementById('bill-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('bill-id').value;
    if (!id) return;
    ctx.mutateState((state) => {
      if (state.bills?.[id]) {
        state.bills[id] = { ...state.bills[id], deleted: true, updatedAt: Date.now() };
      }
    }, 'Bill deleted');
    ctx.closeSheet('bill-sheet-backdrop');
  });

  // Partial Bill Payment form
  document.getElementById('bill-partial-close')?.addEventListener('click', () => ctx.closeSheet('bill-partial-backdrop'));

  document.getElementById('bill-partial-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const billId = document.getElementById('bill-partial-id').value;
    const amountRaw = document.getElementById('bill-partial-amount').value;
    const amount = Number(amountRaw);
    const date = document.getElementById('bill-partial-date').value || getDefaultDateForMonth(ctx.getCurrentMonth());
    const note = document.getElementById('bill-partial-note').value.trim();

    if (!billId || amountRaw === '' || !Number.isFinite(amount) || amount <= 0) {
      ctx.showToast('Partial payment amount must be greater than 0');
      return;
    }

    const now = Date.now();
    ctx.mutateState((state) => {
      const bill = state.bills?.[billId];
      if (!bill) return;
      const txId = makeId('tx');
      state.transactions[txId] = {
        id: txId,
        type: 'expense',
        amount: Math.round(amount * 100) / 100,
        category: 'bills',
        billId: bill.id,
        note: note || `Partial payment: ${bill.name}`,
        who: ctx.getActiveRole(),
        date,
        createdAt: now,
        updatedAt: now,
        deleted: false,
      };
    }, 'Partial payment logged');
    ctx.closeSheet('bill-partial-backdrop');
  });

  // Debt modal & form
  document.getElementById('btn-new-debt')?.addEventListener('click', () => openDebtSheet(ctx, null));
  document.getElementById('debt-sheet-close')?.addEventListener('click', () => ctx.closeSheet('debt-sheet-backdrop'));

  document.getElementById('debt-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('debt-id').value || makeId('debt');
    const name = document.getElementById('debt-name').value.trim();
    const startRaw = document.getElementById('debt-starting-balance').value;
    const startingBalance = Number(startRaw);
    const planRaw = document.getElementById('debt-monthly-plan').value;
    const monthlyPlan = planRaw === '' ? 0 : Number(planRaw);

    if (!name) {
      ctx.showToast('Please enter a debt name');
      return;
    }
    if (startRaw === '' || !Number.isFinite(startingBalance) || startingBalance < 0) {
      ctx.showToast('Starting balance must be 0 or greater');
      return;
    }
    if (!Number.isFinite(monthlyPlan) || monthlyPlan < 0) {
      ctx.showToast('Monthly plan must be 0 or greater');
      return;
    }

    const now = Date.now();
    ctx.mutateState((state) => {
      const existing = state.debts?.[id];
      const bal = Math.round(startingBalance * 100) / 100;
      state.debts[id] = {
        ...(existing || {}),
        id,
        name,
        startingBalance: bal,
        totalAmount: bal,
        monthlyPlan: Math.round(monthlyPlan * 100) / 100,
        paidAmount: existing?.paidAmount ?? 0,
        payments: existing?.payments || {},
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        deleted: false,
      };
    }, 'Debt saved');
    ctx.closeSheet('debt-sheet-backdrop');
  });

  document.getElementById('debt-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('debt-id').value;
    if (!id) return;
    ctx.mutateState((state) => {
      if (state.debts?.[id]) {
        state.debts[id] = { ...state.debts[id], deleted: true, updatedAt: Date.now() };
      }
    }, 'Debt deleted');
    ctx.closeSheet('debt-sheet-backdrop');
  });

  // Debt Payment Sheet form (replaces window.prompt)
  document.getElementById('debt-pay-close')?.addEventListener('click', () => ctx.closeSheet('debt-pay-sheet-backdrop'));

  document.getElementById('debt-pay-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const debtId = document.getElementById('debt-pay-id').value;
    const plannedRaw = document.getElementById('debt-pay-amount').value;
    const extraRaw = document.getElementById('debt-pay-extra').value;
    const planned = plannedRaw === '' ? 0 : Number(plannedRaw);
    const extra = extraRaw === '' ? 0 : Number(extraRaw);
    const note = document.getElementById('debt-pay-note').value.trim();

    if (!debtId || !Number.isFinite(planned) || !Number.isFinite(extra) || planned < 0 || extra < 0) {
      ctx.showToast('Enter valid non-negative payment amounts');
      return;
    }
    const total = Math.round((planned + extra) * 100) / 100;
    if (total <= 0) {
      ctx.showToast('Total debt payment must be greater than 0');
      return;
    }

    const now = Date.now();
    ctx.mutateState((state) => {
      const debt = state.debts?.[debtId];
      if (!debt || debt.deleted) return;
      const payId = makeId('pay');
      const payments = { ...(debt.payments || {}) };
      payments[payId] = {
        id: payId,
        amount: total,
        planned: Math.round(planned * 100) / 100,
        extra: Math.round(extra * 100) / 100,
        date: getTodayISO(),
        note: note || 'Debt payment',
        who: ctx.getActiveRole(),
        createdAt: now,
        updatedAt: now,
        deleted: false,
      };
      const legacy = Number(debt.legacyPaidAmount || 0);
      const sumPayments = Object.values(payments)
        .filter((p) => p && !p.deleted)
        .reduce((acc, p) => acc + Number(p.amount || 0), 0);
      debt.payments = payments;
      debt.paidAmount = Math.round((legacy + sumPayments) * 100) / 100;
      debt.updatedAt = now;

      const txId = makeId('tx');
      state.transactions[txId] = {
        id: txId,
        type: 'expense',
        amount: total,
        category: 'debt',
        debtId: debt.id,
        note: note ? `${debt.name}: ${note}` : `Debt payment: ${debt.name}`,
        who: ctx.getActiveRole(),
        date: getTodayISO(),
        createdAt: now,
        updatedAt: now,
        deleted: false,
      };
    }, 'Debt payment logged');
    ctx.closeSheet('debt-pay-sheet-backdrop');
  });
}
