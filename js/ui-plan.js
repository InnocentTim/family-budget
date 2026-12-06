import {
  makeId,
  computeBillReallocationAdvice,
  computeGoalProgress,
  formatMoney,
  getTodayISO,
} from './state.js';

let activeGoalFilter = 'all';
let showReallocationDetails = false;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getPartnerNames(state) {
  return {
    p1: state.settings?.partner1 || 'Husband',
    p2: state.settings?.partner2 || 'Wife',
  };
}

function getOwnerBadge(state, owner) {
  const { p1, p2 } = getPartnerNames(state);
  if (owner === 'partner1') return { label: `Personal • ${p1}`, cls: 'owner-p1' };
  if (owner === 'partner2') return { label: `Personal • ${p2}`, cls: 'owner-p2' };
  return { label: 'Shared Pot', cls: 'owner-joint' };
}

function getLeftoverModeLabel(mode) {
  if (mode === 'ratio_2_1') return '2/3 Savings • 1/3 Street';
  if (mode === 'fixed_street') return 'Fixed Street → Rest Savings';
  return 'Custom Plan';
}

// --- Fair Split, Reallocation Advisor & Household Leftover Plan ---

export function renderFairSplitPlan(ctx) {
  const container = document.getElementById('fair-split-container');
  if (!container) return;

  const state = ctx.getState();
  const monthKey = ctx.getCurrentMonth();
  const cur = state.settings?.currency || 'XCG';
  const { p1, p2 } = getPartnerNames(state);
  const advice = computeBillReallocationAdvice(state, monthKey);
  const { plan } = advice;

  const p1Status =
    plan.partner1Remaining > 0.005
      ? `<span class="split-rem due">Left to pay: ${escapeHtml(formatMoney(plan.partner1Remaining, cur))}</span>`
      : plan.partner1Remaining < -0.005
        ? `<span class="split-rem ahead">Ahead by ${escapeHtml(formatMoney(Math.abs(plan.partner1Remaining), cur))}</span>`
        : `<span class="split-rem ahead">Even ✓</span>`;

  const p2Status =
    plan.partner2Remaining > 0.005
      ? `<span class="split-rem due">Left to pay: ${escapeHtml(formatMoney(plan.partner2Remaining, cur))}</span>`
      : plan.partner2Remaining < -0.005
        ? `<span class="split-rem ahead">Ahead by ${escapeHtml(formatMoney(Math.abs(plan.partner2Remaining), cur))}</span>`
        : `<span class="split-rem ahead">Even ✓</span>`;

  // Concrete right-now catch-up advice banner
  let adviceBannerHtml = '';
  if (plan.hasIncome && advice.catchUpPartner && advice.catchUpAmount >= 1) {
    const behindName = advice.catchUpPartner === 'partner1' ? p1 : p2;
    const aheadName = advice.aheadPartner === 'partner1' ? p1 : advice.aheadPartner === 'partner2' ? p2 : null;
    const lockedItems = advice.suggestedNextToPay.filter((it) => it.lockedToCatchUp);
    const otherItems = advice.suggestedNextToPay.filter((it) => !it.lockedToCatchUp);

    const fmtItem = (it) =>
      `<strong>${escapeHtml(it.name)}</strong> (${escapeHtml(formatMoney(it.amount, cur))} left)`;

    const parts = [];
    if (otherItems.length > 0) {
      parts.push(`<strong>${escapeHtml(behindName)}</strong> should cover ${otherItems.slice(0, 3).map(fmtItem).join(', ')}`);
    }
    if (lockedItems.length > 0) {
      const lockedText = lockedItems.slice(0, 3).map(fmtItem).join(', ');
      parts.push(
        parts.length > 0
          ? `plus finish locked ${lockedText}`
          : `<strong>${escapeHtml(behindName)}</strong> just needs to spend her locked ${lockedText}`
      );
    }
    if (aheadName && advice.reimburseAmount >= 1) {
      parts.push(
        parts.length > 0
          ? `and/or send <strong>${escapeHtml(formatMoney(advice.reimburseAmount, cur))}</strong> to <strong>${escapeHtml(aheadName)}</strong>`
          : `<strong>${escapeHtml(behindName)}</strong> can send <strong>${escapeHtml(formatMoney(advice.reimburseAmount, cur))}</strong> to <strong>${escapeHtml(aheadName)}</strong>`
      );
    }
    if (parts.length > 0) {
      adviceBannerHtml = `
        <div class="advice-box" data-testid="rebalance-advice">
          <div class="advice-title">💡 How to balance this month</div>
          <div class="advice-text">${parts.join(', ')} to hit your ${plan.partner1SharePct.toFixed(0)}% / ${plan.partner2SharePct.toFixed(0)}% fair split.</div>
        </div>
      `;
    }
  }

  // Collapsible Recommended Monthly Who-Pays-What Plan
  const hasSharedItems = advice.recommendedP1.length > 0 || advice.recommendedP2.length > 0;
  const hasPins = Object.keys(state.settings?.splitPins || {}).length > 0;
  let reallocationPanelHtml = '';
  if (hasSharedItems) {
    const renderReallocItem = (it, currentSide) => {
      const targetSide = currentSide === 'partner1' ? 'partner2' : 'partner1';
      return `
        <div class="realloc-item${it.pinned ? ' is-pinned' : ''}">
          <span class="realloc-item-name">${it.pinned ? '🔒 ' : ''}${escapeHtml(it.name)}</span>
          <span class="realloc-item-right">
            <strong class="tabular">${escapeHtml(formatMoney(it.amount, cur))}</strong>
            <button
              type="button"
              class="realloc-swap-btn"
              data-swap-id="${escapeHtml(it.id)}"
              data-swap-to="${targetSide}"
              title="Move & lock to ${escapeHtml(targetSide === 'partner1' ? p1 : p2)}"
            >⇄</button>
          </span>
        </div>
      `;
    };

    const p1List =
      advice.recommendedP1.length > 0
        ? advice.recommendedP1.map((it) => renderReallocItem(it, 'partner1')).join('')
        : '<div class="realloc-empty">None assigned</div>';

    const p2List =
      advice.recommendedP2.length > 0
        ? advice.recommendedP2.map((it) => renderReallocItem(it, 'partner2')).join('')
        : '<div class="realloc-empty">None assigned</div>';

    const transferNote = advice.monthlyBalanceTransfer
      ? `<div class="realloc-transfer">
           Monthly balance transfer: <strong>${escapeHtml(advice.monthlyBalanceTransfer.from === 'partner1' ? p1 : p2)}</strong> → <strong>${escapeHtml(advice.monthlyBalanceTransfer.to === 'partner1' ? p1 : p2)}</strong> (${escapeHtml(formatMoney(advice.monthlyBalanceTransfer.amount, cur))}/mo)
         </div>`
      : '<div class="realloc-transfer">Exact match — no monthly transfer needed! ✓</div>';

    reallocationPanelHtml = `
      <div class="realloc-wrap">
        <button id="btn-toggle-realloc" class="realloc-toggle" type="button">
          <span>⚖️ Suggested "Who Pays What" Plan</span>
          <span>${showReallocationDetails ? '▲' : '▼'}</span>
        </button>
        ${
          showReallocationDetails
            ? `
          <div class="realloc-body">
            <div class="realloc-hint">Tap <strong>⇄</strong> to move &amp; lock any item (like Omni Loan or Groceries) to the other partner. To exclude a personal bill (like child allowance), edit it in <strong>Bills → Personal bill</strong>.</div>
            <div class="realloc-grid" style="display:flex; flex-direction:column; gap:10px;">
              <div class="realloc-col">
                <div class="realloc-col-head">${escapeHtml(p1)} pays <span class="tabular">(${escapeHtml(formatMoney(advice.p1AssignedTotal, cur))})</span></div>
                ${p1List}
              </div>
              <div class="realloc-col">
                <div class="realloc-col-head">${escapeHtml(p2)} pays <span class="tabular">(${escapeHtml(formatMoney(advice.p2AssignedTotal, cur))})</span></div>
                ${p2List}
              </div>
            </div>
            ${transferNote}
            <div class="btn-row" style="margin-top: 8px;">
              <button id="btn-apply-realloc" class="btn btn-sm" style="flex: 1;" type="button">
                Apply Owners to Bills
              </button>
              ${
                hasPins
                  ? `<button id="btn-reset-pins" class="btn btn-sm" type="button">Reset Locks</button>`
                  : ''
              }
            </div>
          </div>
        `
            : ''
        }
      </div>
    `;
  }

  // Find first shared savings pot (e.g. "New rent house") for 1-tap monthly deposit
  const sharedGoals = Object.values(state.goals || {}).filter(
    (g) => g && !g.deleted && (g.owner === 'joint' || !g.owner)
  );
  const primarySavingsGoal = sharedGoals[0] || null;
  const leftoverCls = plan.householdLeftover < 0 ? 'out' : 'in';
  const unallocCls = plan.unallocatedLeftover < 0 ? 'out' : 'in';

  container.innerHTML = `
    <div class="plan-card" data-testid="fair-split-card">
      <div class="plan-card-head">
        <div>
          <div class="plan-kicker">Proportional to Income</div>
          <div class="plan-subtitle">
            Shared costs: <strong class="tabular">${escapeHtml(formatMoney(plan.totalSharedCosts, cur))}</strong>
            <span class="plan-breakdown-mini">
              (Bills ${escapeHtml(formatMoney(plan.plannedBills, cur))}${plan.sharedVariableCaps > 0 ? ` + Budgets ${escapeHtml(formatMoney(plan.sharedVariableCaps, cur))}` : ''}${plan.sharedDebtPlans > 0 ? ` + Debt ${escapeHtml(formatMoney(plan.sharedDebtPlans, cur))}` : ''})
            </span>
          </div>
        </div>
        <button id="btn-edit-leftover-plan" class="btn btn-sm" type="button">Plan Leftover</button>
      </div>

      ${
        !plan.hasIncome
          ? `<div class="plan-empty-banner">
              <span>Add both incomes so the app calculates each partner's fair share automatically.</span>
            </div>`
          : ''
      }

      <div class="split-grid">
        <div class="split-partner-box">
          <div class="split-partner-top">
            <span class="split-partner-name">${escapeHtml(p1)}</span>
            <span class="split-pct-badge tabular">${plan.partner1SharePct.toFixed(0)}%</span>
          </div>
          <div class="split-row">
            <span>Income</span>
            <strong class="tabular">${escapeHtml(formatMoney(plan.partner1Income, cur))}</strong>
          </div>
          <div class="split-row">
            <span>Fair Share</span>
            <strong class="tabular">${escapeHtml(formatMoney(plan.partner1FairShare, cur))}</strong>
          </div>
          <div class="split-row">
            <span>Paid So Far</span>
            <strong class="tabular">${escapeHtml(formatMoney(plan.partner1Paid, cur))}</strong>
          </div>
          <div class="split-status-row">${p1Status}</div>
          ${
            plan.partner1PersonalBills > 0
              ? `<div class="split-personal-left">Personal bills: <strong class="tabular">${escapeHtml(formatMoney(plan.partner1PersonalBills, cur))}</strong></div>`
              : ''
          }
          ${
            plan.hasIncome
              ? `<div class="split-personal-left">Personal leftover: <strong class="tabular">${escapeHtml(formatMoney(plan.partner1PersonalLeftover, cur))}</strong></div>`
              : ''
          }
        </div>

        <div class="split-partner-box">
          <div class="split-partner-top">
            <span class="split-partner-name">${escapeHtml(p2)}</span>
            <span class="split-pct-badge tabular">${plan.partner2SharePct.toFixed(0)}%</span>
          </div>
          <div class="split-row">
            <span>Income</span>
            <strong class="tabular">${escapeHtml(formatMoney(plan.partner2Income, cur))}</strong>
          </div>
          <div class="split-row">
            <span>Fair Share</span>
            <strong class="tabular">${escapeHtml(formatMoney(plan.partner2FairShare, cur))}</strong>
          </div>
          <div class="split-row">
            <span>Paid So Far</span>
            <strong class="tabular">${escapeHtml(formatMoney(plan.partner2Paid, cur))}</strong>
          </div>
          <div class="split-status-row">${p2Status}</div>
          ${
            plan.partner2PersonalBills > 0
              ? `<div class="split-personal-left">Personal bills: <strong class="tabular">${escapeHtml(formatMoney(plan.partner2PersonalBills, cur))}</strong></div>`
              : ''
          }
          ${
            plan.hasIncome
              ? `<div class="split-personal-left">Personal leftover: <strong class="tabular">${escapeHtml(formatMoney(plan.partner2PersonalLeftover, cur))}</strong></div>`
              : ''
          }
        </div>
      </div>

      ${adviceBannerHtml}
      ${reallocationPanelHtml}

      ${
        plan.jointPaid > 0
          ? `<div class="split-joint-note">Jointly paid this month: <strong class="tabular">${escapeHtml(formatMoney(plan.jointPaid, cur))}</strong></div>`
          : ''
      }

      <div class="leftover-header-row">
        <span class="leftover-rule-pill">${escapeHtml(getLeftoverModeLabel(plan.leftoverMode))}</span>
      </div>

      <div class="leftover-strip">
        <div class="leftover-cell">
          <span class="leftover-lbl">Household Leftover</span>
          <strong class="tabular ${leftoverCls}">${escapeHtml(formatMoney(plan.householdLeftover, cur))}</strong>
        </div>
        <div class="leftover-cell">
          <span class="leftover-lbl">🏦 Savings Pot</span>
          <strong class="tabular in">${escapeHtml(formatMoney(plan.savingsPotMonthly, cur))}</strong>
        </div>
        <div class="leftover-cell">
          <span class="leftover-lbl">🚶 Street Money</span>
          <strong class="tabular">${escapeHtml(formatMoney(plan.streetMoneyMonthly, cur))}</strong>
        </div>
        <div class="leftover-cell">
          <span class="leftover-lbl">Free Cushion</span>
          <strong class="tabular ${unallocCls}">${escapeHtml(formatMoney(plan.unallocatedLeftover, cur))}</strong>
        </div>
      </div>

      ${
        primarySavingsGoal && plan.savingsPotMonthly > 0
          ? `<button id="btn-deposit-leftover-goal" class="btn btn-primary btn-sm btn-block" style="margin-top: 10px;" type="button">
               🏦 Save ${escapeHtml(formatMoney(plan.savingsPotMonthly, cur))} into "${escapeHtml(primarySavingsGoal.name)}"
             </button>`
          : ''
      }
    </div>
  `;

  document.getElementById('btn-edit-leftover-plan')?.addEventListener('click', () => {
    openLeftoverPlanSheet(ctx);
  });

  document.getElementById('btn-toggle-realloc')?.addEventListener('click', () => {
    showReallocationDetails = !showReallocationDetails;
    renderFairSplitPlan(ctx);
  });

  container.querySelectorAll('[data-swap-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.swapId;
      const to = btn.dataset.swapTo;
      if (!id || (to !== 'partner1' && to !== 'partner2')) return;
      const nextPins = { ...(state.settings?.splitPins || {}), [id]: to };
      state.settings = {
        ...state.settings,
        splitPins: nextPins,
        updatedAt: Date.now(),
      };
      ctx.renderAll();
      ctx.scheduleBroadcast();
      ctx.showToast(`Locked to ${to === 'partner1' ? p1 : p2} & recalculated split`, true);
    });
  });

  document.getElementById('btn-reset-pins')?.addEventListener('click', () => {
    state.settings = {
      ...state.settings,
      splitPins: {},
      updatedAt: Date.now(),
    };
    ctx.renderAll();
    ctx.scheduleBroadcast();
    ctx.showToast('Cleared all locks — auto-balancing again');
  });

  document.getElementById('btn-apply-realloc')?.addEventListener('click', () => {
    const now = Date.now();
    let updated = 0;
    for (const item of advice.recommendedP1) {
      if (item.kind === 'bill' && state.bills?.[item.id]) {
        state.bills[item.id] = { ...state.bills[item.id], who: 'partner1', updatedAt: now };
        updated++;
      }
    }
    for (const item of advice.recommendedP2) {
      if (item.kind === 'bill' && state.bills?.[item.id]) {
        state.bills[item.id] = { ...state.bills[item.id], who: 'partner2', updatedAt: now };
        updated++;
      }
    }
    ctx.renderAll();
    ctx.scheduleBroadcast();
    ctx.showToast(
      updated > 0 ? `Updated ${updated} bill assignments for a fair split` : 'No recurring bills to update',
      true
    );
  });

  document.getElementById('btn-deposit-leftover-goal')?.addEventListener('click', () => {
    if (!primarySavingsGoal || plan.savingsPotMonthly <= 0) return;
    const now = Date.now();
    const entryId = makeId('ge');
    const entries = { ...(primarySavingsGoal.entries || {}) };
    entries[entryId] = {
      id: entryId,
      type: 'save',
      amount: plan.savingsPotMonthly,
      note: `Monthly savings (${monthKey})`,
      who: 'joint',
      date: getTodayISO(),
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };
    state.goals[primarySavingsGoal.id] = {
      ...primarySavingsGoal,
      entries,
      updatedAt: now,
    };
    ctx.renderAll();
    ctx.scheduleBroadcast();
    ctx.showToast(
      `Deposited ${formatMoney(plan.savingsPotMonthly, cur)} into "${primarySavingsGoal.name}"`,
      true
    );
  });
}

function updateLeftoverModeUI() {
  const mode = document.getElementById('leftover-mode-select')?.value || 'ratio_2_1';
  const streetField = document.getElementById('leftover-street-field');
  const savingsField = document.getElementById('leftover-savings-field');
  const hint = document.getElementById('leftover-mode-hint');

  if (mode === 'ratio_2_1') {
    if (streetField) streetField.style.display = 'none';
    if (savingsField) savingsField.style.display = 'none';
    if (hint) hint.textContent = 'Automatically puts 2/3 (66.7%) of your leftover into Savings and 1/3 (33.3%) into Street Money every month.';
  } else if (mode === 'fixed_street') {
    if (streetField) streetField.style.display = 'block';
    if (savingsField) savingsField.style.display = 'none';
    if (hint) hint.textContent = 'Sets a fixed monthly Street Money allowance (e.g., XCG 700), and sends 100% of the remaining leftover to Savings.';
  } else {
    if (streetField) streetField.style.display = 'block';
    if (savingsField) savingsField.style.display = 'block';
    if (hint) hint.textContent = 'Set custom monthly amounts for both Savings Pot and Street Money.';
  }
}

function openLeftoverPlanSheet(ctx) {
  const state = ctx.getState();
  const modeSel = document.getElementById('leftover-mode-select');
  const savIn = document.getElementById('leftover-savings-input');
  const strIn = document.getElementById('leftover-street-input');

  const currentMode =
    state.settings?.leftoverMode ||
    (Number(state.settings?.savingsPotMonthly || 0) > 0 || Number(state.settings?.streetMoneyMonthly || 0) > 0
      ? 'fixed'
      : 'ratio_2_1');

  if (modeSel) modeSel.value = currentMode;
  if (savIn) savIn.value = state.settings?.savingsPotMonthly || '';
  if (strIn) strIn.value = state.settings?.streetMoneyMonthly || '';
  updateLeftoverModeUI();
  ctx.openSheet('leftover-sheet-backdrop');
}

// --- Personal Budgets & Savings Goals / Pots ---

export function renderGoalsSection(ctx) {
  const container = document.getElementById('goals-container');
  if (!container) return;

  const state = ctx.getState();
  const cur = state.settings?.currency || 'XCG';
  const { p1, p2 } = getPartnerNames(state);

  const filterP1 = document.getElementById('goal-filter-p1');
  const filterP2 = document.getElementById('goal-filter-p2');
  if (filterP1) filterP1.textContent = p1;
  if (filterP2) filterP2.textContent = p2;

  const goalOwnerSel = document.getElementById('goal-owner');
  if (goalOwnerSel) {
    const prev = goalOwnerSel.value || 'joint';
    goalOwnerSel.innerHTML = `
      <option value="joint">Shared Household Pot</option>
      <option value="partner1">Personal — ${escapeHtml(p1)} only</option>
      <option value="partner2">Personal — ${escapeHtml(p2)} only</option>
    `;
    goalOwnerSel.value = prev;
  }

  const allGoals = Object.values(state.goals || {})
    .filter((g) => g && !g.deleted)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const goals = allGoals.filter((g) => {
    if (activeGoalFilter === 'all') return true;
    return (g.owner || 'joint') === activeGoalFilter;
  });

  if (goals.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🎯</div>
        <strong>No savings pots or personal budgets yet</strong>
        <span>Add a Shared Savings Pot, Street Money, or a Personal Goal (e.g., Party Gifts) to save toward it bit by bit.</span>
      </div>
    `;
    return;
  }

  container.innerHTML = goals
    .map((goal) => {
      const p = computeGoalProgress(goal);
      const badge = getOwnerBadge(state, goal.owner);
      const icon = goal.icon || '🎯';
      const barWidth = Math.min(100, Math.max(0, p.percent));

      return `
        <div class="goal-card" data-goal-id="${escapeHtml(goal.id)}">
          <div class="goal-head">
            <div class="goal-title-wrap">
              <span class="goal-icon">${escapeHtml(icon)}</span>
              <div>
                <div class="goal-name">${escapeHtml(goal.name)}</div>
                <div class="goal-meta-row">
                  <span class="owner-pill ${badge.cls}">${escapeHtml(badge.label)}</span>
                  ${goal.dueDate ? `<span class="goal-due">Target: ${escapeHtml(goal.dueDate)}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="goal-balance-col">
              <div class="goal-bal-label">In Pot</div>
              <div class="goal-bal-val tabular">${escapeHtml(formatMoney(p.currentBalance, cur))}</div>
            </div>
          </div>

          ${
            p.targetAmount > 0
              ? `
            <div class="progress-track">
              <div class="progress-fill${p.isReached ? ' reached' : ''}" style="width: ${barWidth}%;"></div>
            </div>
            <div class="goal-progress-foot">
              <span class="tabular">Saved ${escapeHtml(formatMoney(p.totalSaved, cur))} / ${escapeHtml(formatMoney(p.targetAmount, cur))} (${p.percent.toFixed(0)}%)</span>
              <span class="tabular">${p.isReached ? 'Goal Reached! 🎉' : `${escapeHtml(formatMoney(p.remainingToTarget, cur))} to go`}</span>
            </div>
          `
              : `
            <div class="goal-progress-foot">
              <span class="tabular">Added: ${escapeHtml(formatMoney(p.totalSaved, cur))}</span>
              <span class="tabular">Spent: ${escapeHtml(formatMoney(p.totalSpent, cur))}</span>
            </div>
          `
          }

          ${
            p.totalSpent > 0 && p.targetAmount > 0
              ? `<div class="goal-spent-note tabular">Spent from this pot: ${escapeHtml(formatMoney(p.totalSpent, cur))}</div>`
              : ''
          }

          <div class="goal-actions">
            <button class="btn btn-primary btn-sm" type="button" data-goal-save="${escapeHtml(goal.id)}">+ Save</button>
            <button class="btn btn-sm" type="button" data-goal-spend="${escapeHtml(goal.id)}">− Spend</button>
            <button class="btn btn-sm" type="button" data-goal-edit="${escapeHtml(goal.id)}">Edit</button>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-goal-save]').forEach((btn) => {
    btn.addEventListener('click', () => openGoalEntrySheet(ctx, btn.dataset.goalSave, 'save'));
  });
  container.querySelectorAll('[data-goal-spend]').forEach((btn) => {
    btn.addEventListener('click', () => openGoalEntrySheet(ctx, btn.dataset.goalSpend, 'spend'));
  });
  container.querySelectorAll('[data-goal-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = ctx.getState().goals?.[btn.dataset.goalEdit];
      if (g) openGoalSheet(ctx, g);
    });
  });
}

export function openGoalSheet(ctx, existingGoal = null) {
  const titleEl = document.getElementById('goal-sheet-title');
  if (titleEl) titleEl.textContent = existingGoal ? 'Edit Goal / Personal Budget' : 'New Savings Pot / Personal Budget';

  document.getElementById('goal-id').value = existingGoal ? existingGoal.id : '';
  document.getElementById('goal-name').value = existingGoal ? existingGoal.name || '' : '';
  document.getElementById('goal-icon').value = existingGoal ? existingGoal.icon || '🎯' : '🎁';
  document.getElementById('goal-owner').value = existingGoal ? existingGoal.owner || 'joint' : ctx.getThisPhoneRole();
  document.getElementById('goal-target').value = existingGoal && existingGoal.targetAmount > 0 ? existingGoal.targetAmount : '';
  document.getElementById('goal-monthly').value = existingGoal && existingGoal.monthlySaveTarget > 0 ? existingGoal.monthlySaveTarget : '';
  document.getElementById('goal-due').value = existingGoal ? existingGoal.dueDate || '' : '';
  document.getElementById('goal-delete-btn').style.display = existingGoal ? 'inline-flex' : 'none';

  ctx.openSheet('goal-sheet-backdrop');
}

function openGoalEntrySheet(ctx, goalId, mode = 'save') {
  const state = ctx.getState();
  const goal = state.goals?.[goalId];
  if (!goal) return;

  document.getElementById('goal-entry-goal-id').value = goalId;
  document.getElementById('goal-entry-type').value = mode;
  document.getElementById('goal-entry-title').textContent =
    mode === 'spend' ? `Spend from "${goal.name}"` : `Save toward "${goal.name}"`;
  document.getElementById('goal-entry-amount').value = mode === 'save' && goal.monthlySaveTarget > 0 ? goal.monthlySaveTarget : '';
  document.getElementById('goal-entry-note').value = '';
  document.getElementById('goal-entry-date').value = getTodayISO();
  document.getElementById('goal-entry-submit').textContent =
    mode === 'spend' ? 'Record Spend & Sync' : 'Add to Pot & Sync';

  ctx.openSheet('goal-entry-sheet-backdrop');
  setTimeout(() => document.getElementById('goal-entry-amount')?.focus(), 180);
}

export function wirePlanEvents(ctx) {
  // Goal filter chips
  document.querySelectorAll('#goal-filters .filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      activeGoalFilter = chip.dataset.goalFilter || 'all';
      document.querySelectorAll('#goal-filters .filter-chip').forEach((c) => {
        c.classList.toggle('active', c === chip);
      });
      renderGoalsSection(ctx);
    });
  });

  // New Goal button
  document.getElementById('btn-new-goal')?.addEventListener('click', () => openGoalSheet(ctx));
  document.getElementById('goal-sheet-close')?.addEventListener('click', () => ctx.closeSheet('goal-sheet-backdrop'));
  document.getElementById('goal-sheet-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'goal-sheet-backdrop') ctx.closeSheet('goal-sheet-backdrop');
  });

  // Save Goal form
  document.getElementById('goal-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const state = ctx.getState();
    const id = document.getElementById('goal-id').value || makeId('goal');
    const name = (document.getElementById('goal-name').value || '').trim();
    if (!name) return;

    const existing = state.goals?.[id];
    const targetAmount = Math.max(0, parseFloat(document.getElementById('goal-target').value) || 0);
    const monthlySaveTarget = Math.max(0, parseFloat(document.getElementById('goal-monthly').value) || 0);
    const now = Date.now();

    if (!state.goals) state.goals = {};
    state.goals[id] = {
      id,
      name,
      icon: document.getElementById('goal-icon').value || '🎯',
      owner: document.getElementById('goal-owner').value || 'joint',
      targetAmount: Math.round(targetAmount * 100) / 100,
      monthlySaveTarget: Math.round(monthlySaveTarget * 100) / 100,
      dueDate: document.getElementById('goal-due').value || '',
      entries: existing?.entries || {},
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      deleted: false,
    };

    ctx.closeSheet('goal-sheet-backdrop');
    ctx.renderAll();
    ctx.scheduleBroadcast();
    ctx.showToast(`Saved "${name}"`, true);
  });

  // Delete Goal
  document.getElementById('goal-delete-btn')?.addEventListener('click', () => {
    const state = ctx.getState();
    const id = document.getElementById('goal-id').value;
    if (!id || !state.goals?.[id]) return;
    state.goals[id] = { ...state.goals[id], deleted: true, updatedAt: Date.now() };
    ctx.closeSheet('goal-sheet-backdrop');
    ctx.renderAll();
    ctx.scheduleBroadcast();
    ctx.showToast('Goal deleted & synced');
  });

  // Goal Entry sheet
  document.getElementById('goal-entry-close')?.addEventListener('click', () => ctx.closeSheet('goal-entry-sheet-backdrop'));
  document.getElementById('goal-entry-sheet-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'goal-entry-sheet-backdrop') ctx.closeSheet('goal-entry-sheet-backdrop');
  });

  document.getElementById('goal-entry-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const state = ctx.getState();
    const goalId = document.getElementById('goal-entry-goal-id').value;
    const type = document.getElementById('goal-entry-type').value === 'spend' ? 'spend' : 'save';
    const amount = parseFloat(document.getElementById('goal-entry-amount').value);
    const goal = state.goals?.[goalId];
    if (!goal || !Number.isFinite(amount) || amount <= 0) {
      ctx.showToast('Enter an amount greater than 0.');
      return;
    }

    const now = Date.now();
    const entryId = makeId('ge');
    const rounded = Math.round(amount * 100) / 100;
    const note = (document.getElementById('goal-entry-note').value || '').trim();
    const date = document.getElementById('goal-entry-date').value || getTodayISO();

    const entries = { ...(goal.entries || {}) };
    entries[entryId] = {
      id: entryId,
      type,
      amount: rounded,
      note,
      who: ctx.getThisPhoneRole(),
      date,
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };

    state.goals[goalId] = {
      ...goal,
      entries,
      updatedAt: now,
    };

    ctx.closeSheet('goal-entry-sheet-backdrop');
    ctx.renderAll();
    ctx.scheduleBroadcast();
    const cur = state.settings?.currency || 'XCG';
    ctx.showToast(
      type === 'spend'
        ? `Spent ${formatMoney(rounded, cur)} from "${goal.name}"`
        : `Saved ${formatMoney(rounded, cur)} toward "${goal.name}"`,
      true
    );
  });

  // Leftover Plan sheet (2/3-1/3, Fixed Street + Rest Savings, Custom)
  document.getElementById('leftover-mode-select')?.addEventListener('change', updateLeftoverModeUI);
  document.getElementById('leftover-sheet-close')?.addEventListener('click', () => ctx.closeSheet('leftover-sheet-backdrop'));
  document.getElementById('leftover-sheet-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'leftover-sheet-backdrop') ctx.closeSheet('leftover-sheet-backdrop');
  });

  document.getElementById('leftover-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const state = ctx.getState();
    const leftoverMode = document.getElementById('leftover-mode-select')?.value || 'ratio_2_1';
    const savingsPotMonthly = Math.max(0, parseFloat(document.getElementById('leftover-savings-input').value) || 0);
    const streetMoneyMonthly = Math.max(0, parseFloat(document.getElementById('leftover-street-input').value) || 0);

    state.settings = {
      ...state.settings,
      leftoverMode,
      savingsPotMonthly: Math.round(savingsPotMonthly * 100) / 100,
      streetMoneyMonthly: Math.round(streetMoneyMonthly * 100) / 100,
      updatedAt: Date.now(),
    };

    ctx.closeSheet('leftover-sheet-backdrop');
    ctx.renderAll();
    ctx.scheduleBroadcast();
    ctx.showToast('Leftover plan saved & synced to both phones', true);
  });
}
