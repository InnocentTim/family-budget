import {
  generateRoomCode,
  normalizeRoomCode,
  deriveTopicHash,
  encryptPayload,
  decryptPayload,
} from './crypto.js';
import { MqttSyncClient } from './mqtt.js';
import { FirebaseRtdbSync } from './firebase-sync.js';
import {
  CATEGORIES,
  getCategoryMeta,
  createEmptyState,
  makeId,
  mergeStates,
  formatMoney,
  getMonthKey,
  getTodayISO,
} from './state.js';

const STORAGE_META_KEY = 'fb_meta_v1';
const DEVICE_ID = (() => {
  const existing = localStorage.getItem('fb_device_id');
  if (existing) return existing;
  const created = makeId('dev');
  localStorage.setItem('fb_device_id', created);
  return created;
})();

// --- App Runtime State ---
let roomCode = '';
let topicHash = '';
let thisPhoneRole = 'partner1'; // 'partner1' | 'partner2'
let firebaseUrl = '';
let state = createEmptyState();
let currentMonth = getMonthKey(new Date());
let activeFilter = 'all';
let activeTxType = 'expense';
let activeTxCategory = 'groceries';
let receivedRemoteOnce = false;
let initialPublishTimer = null;

// --- Sync Clients ---
const mqttClient = new MqttSyncClient({
  onStatus: (status) => {
    if (!firebaseUrl) updateSyncBadge(status);
    if (status === 'live') {
      // If no retained state arrives shortly and we have local data, publish it
      clearTimeout(initialPublishTimer);
      initialPublishTimer = setTimeout(() => {
        if (!receivedRemoteOnce && hasAnyData(state)) {
          broadcastState();
        }
      }, 1500);
    }
  },
  onMessage: (payload) => handleIncomingEncrypted(payload),
});

const firebaseClient = new FirebaseRtdbSync({
  onStatus: (status) => {
    if (firebaseUrl) updateSyncBadge(status);
  },
  onMessage: (payload) => handleIncomingEncrypted(payload),
});

// --- Storage Helpers ---
function stateStorageKey(code) {
  return `fb_state_${code}`;
}

function loadMeta() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_META_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveMeta() {
  localStorage.setItem(
    STORAGE_META_KEY,
    JSON.stringify({ roomCode, thisPhoneRole, firebaseUrl })
  );
}

function loadRoomState(code) {
  try {
    const raw = localStorage.getItem(stateStorageKey(code));
    if (!raw) return createEmptyState();
    const parsed = JSON.parse(raw);
    return mergeStates(createEmptyState(), parsed).state;
  } catch {
    return createEmptyState();
  }
}

function saveLocalState() {
  if (!roomCode) return;
  localStorage.setItem(stateStorageKey(roomCode), JSON.stringify(state));
}

function hasAnyData(s) {
  return (
    Object.keys(s.transactions || {}).length > 0 ||
    Object.keys(s.bills || {}).length > 0 ||
    Object.keys(s.debts || {}).length > 0 ||
    Number(s.settings?.updatedAt || 0) > 0
  );
}

// --- URL & Room Resolution ---
function extractRoomFromInput(raw) {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  const hashMatch = trimmed.match(/[#?&]room=([A-Za-z0-9-]+)/i);
  if (hashMatch) return normalizeRoomCode(hashMatch[1]);
  return normalizeRoomCode(trimmed);
}

function resolveInitialRoom() {
  const fromUrl =
    extractRoomFromInput(window.location.hash) ||
    extractRoomFromInput(window.location.search);
  const meta = loadMeta();
  if (meta.thisPhoneRole === 'partner1' || meta.thisPhoneRole === 'partner2') {
    thisPhoneRole = meta.thisPhoneRole;
  }
  if (typeof meta.firebaseUrl === 'string') {
    firebaseUrl = meta.firebaseUrl;
  }
  if (fromUrl && fromUrl.length >= 6) {
    return fromUrl;
  }
  if (meta.roomCode && meta.roomCode.length >= 6) {
    return normalizeRoomCode(meta.roomCode);
  }
  return generateRoomCode();
}

function getShareUrl() {
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#room=${encodeURIComponent(roomCode)}`;
}

async function connectRoom(newRoomCode, { announce = false } = {}) {
  roomCode = normalizeRoomCode(newRoomCode);
  receivedRemoteOnce = false;
  saveMeta();

  // Keep #room= in URL so bookmarking / Add to Home Screen preserves the shared room
  try {
    const targetHash = `#room=${encodeURIComponent(roomCode)}`;
    if (window.location.hash !== targetHash) {
      history.replaceState(null, '', targetHash);
    }
  } catch {
    // ignore history errors in sandboxed contexts
  }

  state = loadRoomState(roomCode);
  renderAll();

  try {
    topicHash = await deriveTopicHash(roomCode);
  } catch (err) {
    console.error('Crypto unavailable:', err);
    updateSyncBadge('offline');
    showToast('HTTPS required for encrypted live sync.');
    return;
  }

  const mqttTopic = `familybudget/v1/${topicHash}/state`;
  mqttClient.disconnect();
  firebaseClient.disconnect();

  if (firebaseUrl) {
    firebaseClient.connect(firebaseUrl, topicHash);
  } else {
    mqttClient.connect(mqttTopic);
  }

  if (announce) {
    showToast(`Joined room ${roomCode}`, true);
  }
}

// --- Live Sync Broadcast & Receive ---
let publishDebounce = null;

function scheduleBroadcast() {
  saveLocalState();
  clearTimeout(publishDebounce);
  publishDebounce = setTimeout(() => {
    broadcastState();
  }, 80);
}

async function broadcastState() {
  if (!roomCode) return;
  try {
    const envelope = {
      senderId: DEVICE_ID,
      sentAt: Date.now(),
      state,
    };
    const encrypted = await encryptPayload(roomCode, envelope);
    if (firebaseUrl) {
      await firebaseClient.publish(encrypted);
    } else {
      mqttClient.publish(encrypted, { retain: true });
    }
  } catch (err) {
    console.error('Broadcast failed:', err);
  }
}

async function handleIncomingEncrypted(encryptedStr) {
  if (!encryptedStr || typeof encryptedStr !== 'string') return;
  try {
    const envelope = await decryptPayload(roomCode, encryptedStr);
    if (!envelope || !envelope.state) return;
    receivedRemoteOnce = true;

    // Ignore our own echoed messages
    if (envelope.senderId === DEVICE_ID) return;

    const prevState = state;
    const { state: merged, changed, remoteDiff } = mergeStates(state, envelope.state);

    // Check if our local state had newer items that the remote didn't know about
    const reverseCheck = mergeStates(envelope.state, state);

    if (changed) {
      state = merged;
      saveLocalState();
      renderAll();
      announceRemoteChanges(prevState, state, remoteDiff);
    }

    if (reverseCheck.changed) {
      // Heal the remote with our merged state so both phones converge 100%
      setTimeout(() => broadcastState(), 250);
    }
  } catch {
    // Ignore messages encrypted with a different key or malformed payloads
  }
}

function announceRemoteChanges(prevState, nextState, diff) {
  const cur = nextState.settings.currency;
  if (diff.transactions.length === 1) {
    const id = diff.transactions[0];
    const tx = nextState.transactions[id];
    const existed = prevState.transactions[id];
    if (tx && !tx.deleted && !existed) {
      const who = getWhoLabel(tx.who);
      const verb = tx.type === 'income' ? 'added' : 'subtracted';
      const note = tx.note || getCategoryMeta(tx.type, tx.category).label;
      showToast(`${who} ${verb} ${formatMoney(tx.amount, cur)} • ${note}`, true);
      return;
    }
    if (tx && tx.deleted && existed && !existed.deleted) {
      showToast('Partner removed an entry — synced live', true);
      return;
    }
  }
  if (diff.transactions.length > 0 || diff.bills.length > 0 || diff.debts.length > 0) {
    showToast('Synced live update from partner', true);
  }
}

// --- Helpers ---
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getWhoLabel(whoKey) {
  if (whoKey === 'partner1') return state.settings.partner1 || 'Husband';
  if (whoKey === 'partner2') return state.settings.partner2 || 'Wife';
  return 'Joint';
}

function formatMonthLabel(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function shiftMonth(monthKey, delta) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return getMonthKey(d);
}

function formatDateGroup(isoDate) {
  const today = getTodayISO();
  if (isoDate === today) return 'Today';
  const d = new Date(`${isoDate}T12:00:00`);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (isoDate === getTodayISOFromDate(yesterday)) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function getTodayISOFromDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function showToast(message, isLive = false) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast${isLive ? ' live-update' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    el.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 3200);
}

function updateSyncBadge(status) {
  const dot = document.getElementById('sync-dot');
  const label = document.getElementById('sync-label');
  dot.className = `sync-dot ${status}`;
  if (status === 'live') {
    label.textContent = 'Live';
  } else if (status === 'offline') {
    label.textContent = 'Offline';
  } else {
    label.textContent = 'Syncing';
  }
}

// --- Rendering ---
function renderAll() {
  renderHeaderAndLabels();
  renderHome();
  renderBills();
  renderDebts();
  renderSettings();
}

function renderHeaderAndLabels() {
  const p1 = state.settings.partner1 || 'Husband';
  const p2 = state.settings.partner2 || 'Wife';
  document.getElementById('active-user-label').textContent = getWhoLabel(thisPhoneRole);
  document.getElementById('room-subtitle').textContent = `Room ${roomCode}`;
  document.getElementById('month-label').textContent = formatMonthLabel(currentMonth);
  document.getElementById('bills-month-name').textContent = formatMonthLabel(currentMonth);
  document.getElementById('filter-p1').textContent = p1;
  document.getElementById('filter-p2').textContent = p2;
  document.getElementById('tx-currency-prefix').textContent = state.settings.currency || 'XCG';

  // Populate Who selects
  const whoOptions = `
    <option value="partner1">${escapeHtml(p1)}</option>
    <option value="partner2">${escapeHtml(p2)}</option>
    <option value="joint">Joint</option>
  `;
  const txWho = document.getElementById('tx-who');
  const billWho = document.getElementById('bill-who');
  const prevTxWho = txWho.value || thisPhoneRole;
  const prevBillWho = billWho.value || 'joint';
  txWho.innerHTML = whoOptions;
  billWho.innerHTML = whoOptions;
  txWho.value = prevTxWho;
  billWho.value = prevBillWho;
}

function getMonthTransactions() {
  return Object.values(state.transactions)
    .filter((tx) => tx && !tx.deleted && getMonthKey(tx.date) === currentMonth)
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
}

function renderHome() {
  const cur = state.settings.currency || 'XCG';
  const allMonthTx = getMonthTransactions();

  let totalIn = 0;
  let totalOut = 0;
  for (const tx of allMonthTx) {
    const amt = Number(tx.amount || 0);
    if (tx.type === 'income') totalIn += amt;
    else totalOut += amt;
  }
  const balance = totalIn - totalOut;

  const balEl = document.getElementById('hero-balance');
  balEl.textContent = formatMoney(balance, cur);
  balEl.classList.toggle('negative', balance < 0);
  document.getElementById('stat-income').textContent = `+${formatMoney(totalIn, cur)}`;
  document.getElementById('stat-expense').textContent = `-${formatMoney(totalOut, cur)}`;

  // Filter activity list
  const filtered = allMonthTx.filter((tx) => {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'income' || activeFilter === 'expense') return tx.type === activeFilter;
    return tx.who === activeFilter;
  });

  document.getElementById('tx-count-label').textContent =
    `${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'}`;

  const container = document.getElementById('tx-list-container');
  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">💸</div>
        <h3>No activity for ${escapeHtml(formatMonthLabel(currentMonth))}</h3>
        <p>Tap <strong>+ Add</strong> or <strong>− Subtract</strong> above — it updates live on both phones.</p>
      </div>
    `;
    return;
  }

  // Group by date
  const groups = new Map();
  for (const tx of filtered) {
    const key = tx.date || getTodayISO();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tx);
  }

  let html = '<div class="card-list">';
  for (const [dateStr, items] of groups.entries()) {
    html += `<div class="date-divider">${escapeHtml(formatDateGroup(dateStr))}</div>`;
    for (const tx of items) {
      const cat = getCategoryMeta(tx.type, tx.category);
      const sign = tx.type === 'income' ? '+' : '−';
      const title = tx.note ? tx.note : cat.label;
      html += `
        <div class="tx-item" data-tx-id="${escapeHtml(tx.id)}">
          <div class="tx-icon ${tx.type}">${cat.icon}</div>
          <div class="tx-info">
            <div class="tx-title">${escapeHtml(title)}</div>
            <div class="tx-meta">
              <span class="who-tag">${escapeHtml(getWhoLabel(tx.who))}</span>
              <span>${escapeHtml(cat.label)}</span>
            </div>
          </div>
          <div class="tx-amount ${tx.type} tabular">${sign}${escapeHtml(formatMoney(tx.amount, cur))}</div>
        </div>
      `;
    }
  }
  html += '</div>';
  container.innerHTML = html;

  container.querySelectorAll('.tx-item').forEach((row) => {
    row.addEventListener('click', () => {
      const tx = state.transactions[row.dataset.txId];
      if (tx) openTxSheet(tx.type, tx);
    });
  });
}

function renderBills() {
  const cur = state.settings.currency || 'XCG';
  const bills = Object.values(state.bills)
    .filter((b) => b && !b.deleted)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  let planned = 0;
  let paidTotal = 0;
  for (const b of bills) {
    const amt = Number(b.amount || 0);
    planned += amt;
    if (b.paidMonths && b.paidMonths[currentMonth]) {
      paidTotal += amt;
    }
  }
  const left = Math.max(0, planned - paidTotal);

  document.getElementById('bills-planned').textContent = formatMoney(planned, cur);
  document.getElementById('bills-paid').textContent = formatMoney(paidTotal, cur);
  document.getElementById('bills-left').textContent = formatMoney(left, cur);

  const container = document.getElementById('bills-list-container');
  if (bills.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🧾</div>
        <h3>No recurring bills yet</h3>
        <p>Add Rent, Electricity, Water, or Daycare so you can check them off together each month.</p>
      </div>
    `;
    return;
  }

  let html = '<div class="card-list">';
  for (const bill of bills) {
    const isPaid = Boolean(bill.paidMonths && bill.paidMonths[currentMonth]);
    html += `
      <div class="bill-row${isPaid ? ' paid' : ''}">
        <button class="bill-check${isPaid ? ' paid' : ''}" data-toggle-bill="${escapeHtml(bill.id)}" type="button" aria-label="Toggle paid">
          ✓
        </button>
        <div class="tx-info" data-edit-bill="${escapeHtml(bill.id)}" style="cursor: pointer;">
          <div class="tx-title">${escapeHtml(bill.name)}</div>
          <div class="tx-meta">
            <span class="who-tag">${escapeHtml(getWhoLabel(bill.who))}</span>
            ${bill.dueDay ? `<span>Due ${escapeHtml(bill.dueDay)}</span>` : ''}
          </div>
        </div>
        <div class="tx-amount expense tabular">${escapeHtml(formatMoney(bill.amount, cur))}</div>
      </div>
    `;
  }
  html += '</div>';
  container.innerHTML = html;

  container.querySelectorAll('[data-toggle-bill]').forEach((btn) => {
    btn.addEventListener('click', () => toggleBillPaid(btn.dataset.toggleBill));
  });
  container.querySelectorAll('[data-edit-bill]').forEach((el) => {
    el.addEventListener('click', () => {
      const bill = state.bills[el.dataset.editBill];
      if (bill) openBillSheet(bill);
    });
  });
}

function toggleBillPaid(billId) {
  const bill = state.bills[billId];
  if (!bill) return;
  const now = Date.now();
  const paidMonths = { ...(bill.paidMonths || {}) };
  const wasPaid = Boolean(paidMonths[currentMonth]);
  const linkedTxId = `billtx_${bill.id}_${currentMonth}`;

  if (wasPaid) {
    delete paidMonths[currentMonth];
    if (state.transactions[linkedTxId]) {
      state.transactions[linkedTxId] = {
        ...state.transactions[linkedTxId],
        deleted: true,
        updatedAt: now,
      };
    }
  } else {
    paidMonths[currentMonth] = true;
    const today = getTodayISO();
    const txDate = getMonthKey(today) === currentMonth ? today : `${currentMonth}-01`;
    state.transactions[linkedTxId] = {
      id: linkedTxId,
      type: 'expense',
      amount: Number(bill.amount),
      category: 'bills',
      note: `${bill.name} (Bill)`,
      who: bill.who || thisPhoneRole,
      date: txDate,
      createdAt: now,
      updatedAt: now,
      deleted: false,
    };
  }

  state.bills[billId] = {
    ...bill,
    paidMonths,
    updatedAt: now,
  };

  renderAll();
  scheduleBroadcast();
  showToast(wasPaid ? `Marked "${bill.name}" unpaid` : `Paid "${bill.name}" & subtracted from balance`);
}

function renderDebts() {
  const cur = state.settings.currency || 'XCG';
  const debts = Object.values(state.debts)
    .filter((d) => d && !d.deleted)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const container = document.getElementById('debt-list-container');
  if (debts.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📉</div>
        <h3>No debt goals tracked</h3>
        <p>Add a loan or credit card balance to track every payment together until it hits zero.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = debts
    .map((debt) => {
      const start = Number(debt.startingBalance || 0);
      const paid = Number(debt.paidAmount || 0);
      const remaining = Math.max(0, start - paid);
      const pct = start > 0 ? Math.min(100, Math.round((paid / start) * 100)) : 0;
      const monthly = Number(debt.monthlyPlan || 0);
      const estMonths = monthly > 0 && remaining > 0 ? Math.ceil(remaining / monthly) : null;

      return `
        <div class="debt-card">
          <div class="debt-head">
            <div>
              <h3 class="debt-name">${escapeHtml(debt.name)}</h3>
              <div class="debt-sub">
                Paid ${escapeHtml(formatMoney(paid, cur))} of ${escapeHtml(formatMoney(start, cur))}
                ${estMonths ? ` • ~${estMonths} mos left` : ''}
              </div>
            </div>
            <div class="tx-amount expense tabular">${escapeHtml(formatMoney(remaining, cur))}</div>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width: ${pct}%;"></div>
          </div>
          <div class="debt-sub" style="display:flex; justify-content:space-between;">
            <span>${pct}% paid off</span>
            ${monthly > 0 ? `<span>Plan: ${escapeHtml(formatMoney(monthly, cur))}/mo</span>` : ''}
          </div>
          <div class="debt-actions">
            <button class="btn btn-primary btn-sm" style="flex:1;" data-pay-debt="${escapeHtml(debt.id)}" type="button">
              + Log Payment
            </button>
            <button class="btn btn-sm" data-edit-debt="${escapeHtml(debt.id)}" type="button">Edit</button>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-pay-debt]').forEach((btn) => {
    btn.addEventListener('click', () => logDebtPayment(btn.dataset.payDebt));
  });
  container.querySelectorAll('[data-edit-debt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = state.debts[btn.dataset.editDebt];
      if (d) openDebtSheet(d);
    });
  });
}

function logDebtPayment(debtId) {
  const debt = state.debts[debtId];
  if (!debt) return;
  const suggested = debt.monthlyPlan > 0 ? String(debt.monthlyPlan) : '';
  const raw = window.prompt(
    `Enter payment amount (${state.settings.currency}) for ${debt.name}:`,
    suggested
  );
  if (raw === null) return;
  const amount = parseFloat(raw);
  if (!Number.isFinite(amount) || amount <= 0) {
    showToast('Please enter a valid payment amount.');
    return;
  }
  const now = Date.now();
  state.debts[debtId] = {
    ...debt,
    paidAmount: Number(debt.paidAmount || 0) + amount,
    updatedAt: now,
  };

  // Also record as a budget expense so balance reflects the payment
  const txId = makeId('tx');
  state.transactions[txId] = {
    id: txId,
    type: 'expense',
    amount,
    category: 'debt',
    note: `${debt.name} payment`,
    who: thisPhoneRole,
    date: getTodayISO(),
    createdAt: now,
    updatedAt: now,
    deleted: false,
  };

  renderAll();
  scheduleBroadcast();
  showToast(`Logged ${formatMoney(amount, state.settings.currency)} toward ${debt.name}`, true);
}

function renderSettings() {
  document.getElementById('settings-room-code').textContent = roomCode;
  document.getElementById('input-partner1').value = state.settings.partner1 || 'Husband';
  document.getElementById('input-partner2').value = state.settings.partner2 || 'Wife';

  const phoneSelect = document.getElementById('select-this-phone');
  phoneSelect.options[0].textContent = state.settings.partner1 || 'Husband';
  phoneSelect.options[1].textContent = state.settings.partner2 || 'Wife';
  phoneSelect.value = thisPhoneRole;

  document.getElementById('select-currency').value = state.settings.currency || 'XCG';
  document.getElementById('input-firebase-url').value = firebaseUrl || '';
}

// --- Sheets ---
function openSheet(backdropId) {
  const el = document.getElementById(backdropId);
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
}

function closeSheet(backdropId) {
  const el = document.getElementById(backdropId);
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
}

function renderCategoryChips() {
  const list = CATEGORIES[activeTxType] || CATEGORIES.expense;
  if (!list.some((c) => c.id === activeTxCategory)) {
    activeTxCategory = list[0].id;
  }
  const wrap = document.getElementById('tx-category-chips');
  wrap.innerHTML = list
    .map(
      (c) => `
      <button type="button" class="cat-chip${c.id === activeTxCategory ? ' active' : ''}" data-cat="${c.id}">
        ${c.icon} ${escapeHtml(c.label)}
      </button>
    `
    )
    .join('');

  wrap.querySelectorAll('.cat-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTxCategory = btn.dataset.cat;
      renderCategoryChips();
    });
  });
}

function setTxSheetType(type) {
  activeTxType = type;
  const titleEl = document.getElementById('tx-sheet-title');
  const editing = Boolean(document.getElementById('tx-id').value);
  titleEl.textContent = editing
    ? 'Edit Entry'
    : type === 'income'
      ? 'Add Money (+)'
      : 'Subtract Expense (−)';

  document.querySelectorAll('#tx-type-toggle .seg-btn').forEach((btn) => {
    const isTarget = btn.dataset.type === type;
    btn.className = `seg-btn${isTarget ? ` active ${type === 'income' ? 'in' : 'out'}` : ''}`;
  });
  renderCategoryChips();
}

function openTxSheet(defaultType = 'expense', existingTx = null) {
  document.getElementById('tx-id').value = existingTx ? existingTx.id : '';
  document.getElementById('tx-amount').value = existingTx ? existingTx.amount : '';
  document.getElementById('tx-note').value = existingTx ? existingTx.note || '' : '';
  document.getElementById('tx-who').value = existingTx ? existingTx.who || thisPhoneRole : thisPhoneRole;
  document.getElementById('tx-date').value = existingTx ? existingTx.date || getTodayISO() : getTodayISO();
  document.getElementById('tx-delete-btn').style.display = existingTx ? 'inline-flex' : 'none';

  activeTxCategory = existingTx
    ? existingTx.category
    : defaultType === 'income'
      ? 'salary'
      : 'groceries';
  setTxSheetType(existingTx ? existingTx.type : defaultType);
  openSheet('tx-sheet-backdrop');

  if (!existingTx) {
    setTimeout(() => document.getElementById('tx-amount').focus(), 200);
  }
}

function openBillSheet(existingBill = null) {
  document.getElementById('bill-sheet-title').textContent = existingBill ? 'Edit Bill' : 'Add Monthly Bill';
  document.getElementById('bill-id').value = existingBill ? existingBill.id : '';
  document.getElementById('bill-name').value = existingBill ? existingBill.name : '';
  document.getElementById('bill-amount').value = existingBill ? existingBill.amount : '';
  document.getElementById('bill-due').value = existingBill ? existingBill.dueDay || '' : '';
  document.getElementById('bill-who').value = existingBill ? existingBill.who || 'joint' : 'joint';
  document.getElementById('bill-delete-btn').style.display = existingBill ? 'inline-flex' : 'none';
  openSheet('bill-sheet-backdrop');
}

function openDebtSheet(existingDebt = null) {
  document.getElementById('debt-sheet-title').textContent = existingDebt ? 'Edit Debt' : 'Add Debt Goal';
  document.getElementById('debt-id').value = existingDebt ? existingDebt.id : '';
  document.getElementById('debt-name').value = existingDebt ? existingDebt.name : '';
  document.getElementById('debt-total').value = existingDebt ? existingDebt.startingBalance : '';
  document.getElementById('debt-monthly').value = existingDebt ? existingDebt.monthlyPlan || '' : '';
  document.getElementById('debt-delete-btn').style.display = existingDebt ? 'inline-flex' : 'none';
  openSheet('debt-sheet-backdrop');
}

// --- Sharing ---
async function shareInviteLink() {
  const url = getShareUrl();
  const text = `Join our live Family Budget! Open this link on your phone so our additions and expenses sync live:`;

  if (navigator.share) {
    try {
      await navigator.share({ title: 'Family Budget — Live Link', text, url });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  try {
    await navigator.clipboard.writeText(url);
    showToast('Live invite link copied! Send it to your wife.', true);
  } catch {
    window.prompt('Copy and send this live link to your wife:', url);
  }
}

// --- Event Listeners ---
function wireEvents() {
  // Bottom navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Top bar pills
  document.getElementById('sync-status-btn').addEventListener('click', () => switchTab('settings'));
  document.getElementById('user-switch-btn').addEventListener('click', () => {
    thisPhoneRole = thisPhoneRole === 'partner1' ? 'partner2' : 'partner1';
    saveMeta();
    renderAll();
    showToast(`This phone is now set to ${getWhoLabel(thisPhoneRole)}`);
  });

  // Month switcher
  document.getElementById('prev-month-btn').addEventListener('click', () => {
    currentMonth = shiftMonth(currentMonth, -1);
    renderAll();
  });
  document.getElementById('next-month-btn').addEventListener('click', () => {
    currentMonth = shiftMonth(currentMonth, 1);
    renderAll();
  });

  // Quick Share + Add / Subtract buttons
  document.getElementById('share-quick-btn').addEventListener('click', shareInviteLink);
  document.getElementById('btn-share-link').addEventListener('click', shareInviteLink);
  document.getElementById('btn-add-income').addEventListener('click', () => openTxSheet('income'));
  document.getElementById('btn-sub-expense').addEventListener('click', () => openTxSheet('expense'));

  // Activity filter chips
  document.querySelectorAll('#activity-filters .filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      activeFilter = chip.dataset.filter;
      document.querySelectorAll('#activity-filters .filter-chip').forEach((c) => {
        c.classList.toggle('active', c === chip);
      });
      renderHome();
    });
  });

  // TX Sheet
  document.querySelectorAll('#tx-type-toggle .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTxSheetType(btn.dataset.type));
  });
  document.getElementById('tx-sheet-close').addEventListener('click', () => closeSheet('tx-sheet-backdrop'));
  document.getElementById('tx-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'tx-sheet-backdrop') closeSheet('tx-sheet-backdrop');
  });

  document.getElementById('tx-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('tx-id').value || makeId('tx');
    const amount = parseFloat(document.getElementById('tx-amount').value);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('Enter an amount greater than 0.');
      return;
    }
    const existing = state.transactions[id];
    const now = Date.now();
    const dateVal = document.getElementById('tx-date').value || getTodayISO();

    state.transactions[id] = {
      id,
      type: activeTxType,
      amount: Math.round(amount * 100) / 100,
      category: activeTxCategory,
      note: document.getElementById('tx-note').value.trim(),
      who: document.getElementById('tx-who').value || thisPhoneRole,
      date: dateVal,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      deleted: false,
    };

    currentMonth = getMonthKey(dateVal);
    closeSheet('tx-sheet-backdrop');
    renderAll();
    scheduleBroadcast();
  });

  document.getElementById('tx-delete-btn').addEventListener('click', () => {
    const id = document.getElementById('tx-id').value;
    if (!id || !state.transactions[id]) return;
    state.transactions[id] = {
      ...state.transactions[id],
      deleted: true,
      updatedAt: Date.now(),
    };
    closeSheet('tx-sheet-backdrop');
    renderAll();
    scheduleBroadcast();
    showToast('Entry deleted & synced');
  });

  // Bill Sheet
  document.getElementById('btn-new-bill').addEventListener('click', () => openBillSheet());
  document.getElementById('bill-sheet-close').addEventListener('click', () => closeSheet('bill-sheet-backdrop'));
  document.getElementById('bill-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'bill-sheet-backdrop') closeSheet('bill-sheet-backdrop');
  });

  document.getElementById('bill-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('bill-id').value || makeId('bill');
    const existing = state.bills[id];
    const amount = parseFloat(document.getElementById('bill-amount').value);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const now = Date.now();

    state.bills[id] = {
      id,
      name: document.getElementById('bill-name').value.trim(),
      amount: Math.round(amount * 100) / 100,
      dueDay: document.getElementById('bill-due').value.trim(),
      who: document.getElementById('bill-who').value || 'joint',
      paidMonths: existing?.paidMonths || {},
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      deleted: false,
    };

    closeSheet('bill-sheet-backdrop');
    renderAll();
    scheduleBroadcast();
  });

  document.getElementById('bill-delete-btn').addEventListener('click', () => {
    const id = document.getElementById('bill-id').value;
    if (!id || !state.bills[id]) return;
    state.bills[id] = { ...state.bills[id], deleted: true, updatedAt: Date.now() };
    closeSheet('bill-sheet-backdrop');
    renderAll();
    scheduleBroadcast();
  });

  // Debt Sheet
  document.getElementById('btn-new-debt').addEventListener('click', () => openDebtSheet());
  document.getElementById('debt-sheet-close').addEventListener('click', () => closeSheet('debt-sheet-backdrop'));
  document.getElementById('debt-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'debt-sheet-backdrop') closeSheet('debt-sheet-backdrop');
  });

  document.getElementById('debt-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('debt-id').value || makeId('debt');
    const existing = state.debts[id];
    const startingBalance = parseFloat(document.getElementById('debt-total').value);
    const monthlyPlan = parseFloat(document.getElementById('debt-monthly').value) || 0;
    if (!Number.isFinite(startingBalance) || startingBalance <= 0) return;
    const now = Date.now();

    state.debts[id] = {
      id,
      name: document.getElementById('debt-name').value.trim(),
      startingBalance: Math.round(startingBalance * 100) / 100,
      monthlyPlan: Math.round(monthlyPlan * 100) / 100,
      paidAmount: existing?.paidAmount || 0,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      deleted: false,
    };

    closeSheet('debt-sheet-backdrop');
    renderAll();
    scheduleBroadcast();
  });

  document.getElementById('debt-delete-btn').addEventListener('click', () => {
    const id = document.getElementById('debt-id').value;
    if (!id || !state.debts[id]) return;
    state.debts[id] = { ...state.debts[id], deleted: true, updatedAt: Date.now() };
    closeSheet('debt-sheet-backdrop');
    renderAll();
    scheduleBroadcast();
  });

  // Settings actions
  document.getElementById('btn-copy-code').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(roomCode);
      showToast('Room code copied!');
    } catch {
      window.prompt('Room code:', roomCode);
    }
  });

  document.getElementById('btn-join-room').addEventListener('click', () => {
    const input = document.getElementById('join-room-input');
    const parsed = extractRoomFromInput(input.value);
    if (!parsed || parsed.length < 6) {
      showToast('Enter a valid room code or invite link.');
      return;
    }
    input.value = '';
    connectRoom(parsed, { announce: true });
  });

  document.getElementById('btn-save-profile').addEventListener('click', () => {
    const p1 = document.getElementById('input-partner1').value.trim() || 'Husband';
    const p2 = document.getElementById('input-partner2').value.trim() || 'Wife';
    const cur = document.getElementById('select-currency').value || 'XCG';
    thisPhoneRole = document.getElementById('select-this-phone').value;
    saveMeta();

    state.settings = {
      currency: cur,
      partner1: p1,
      partner2: p2,
      updatedAt: Date.now(),
    };
    renderAll();
    scheduleBroadcast();
    showToast('Profile saved & synced to both phones', true);
  });

  document.getElementById('btn-save-firebase').addEventListener('click', () => {
    firebaseUrl = document.getElementById('input-firebase-url').value.trim();
    saveMeta();
    connectRoom(roomCode);
    showToast(firebaseUrl ? 'Connected to Firebase RTDB' : 'Switched to built-in live sync');
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ roomCode, state }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `family-budget-${roomCode}-${getTodayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = parsed.state || parsed;
      const { state: merged } = mergeStates(state, incoming);
      state = merged;
      renderAll();
      scheduleBroadcast();
      showToast('Backup imported & synced live!', true);
    } catch {
      showToast('Could not read backup file.');
    }
    e.target.value = '';
  });

  // Mobile network & wake-from-sleep instant reconnect
  window.addEventListener('online', () => mqttClient.reconnectNow());
  window.addEventListener('offline', () => updateSyncBadge('offline'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      mqttClient.reconnectNow();
    }
  });
  window.addEventListener('hashchange', () => {
    const nextRoom = extractRoomFromInput(window.location.hash);
    if (nextRoom && nextRoom.length >= 6 && nextRoom !== roomCode) {
      connectRoom(nextRoom, { announce: true });
    }
  });
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-item').forEach((n) => {
    n.classList.toggle('active', n.dataset.tab === tabName);
  });
}

// --- Boot ---
wireEvents();
connectRoom(resolveInitialRoom());

if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
