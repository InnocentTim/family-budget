import {
  generateRoomCode,
  normalizeRoomCode,
  deriveTopicHash,
  encryptPayload,
  decryptPayload,
  encryptBytes,
  decryptBytes,
} from './crypto.js';
import { MqttSyncClient, buildRoomTopics } from './mqtt.js';
import { FirebaseRtdbSync } from './firebase-sync.js';
import { saveReceiptMedia, getReceiptThumb, hasReceiptThumb } from './media-db.js';
import {
  CATEGORIES,
  getCategoryMeta,
  createEmptyState,
  makeId,
  mergeStates,
  computeMonthlySummary,
  computeFairSplitPlan,
  formatMoney,
  getMonthKey,
  getTodayISO,
} from './state.js';
import {
  initBudgetsUI,
  renderProgressiveBudgets,
  renderBillsTab,
  renderDebtTab,
} from './ui-budgets.js';
import {
  initReceiptsUI,
  openReceiptScanner,
  renderReceiptsTab,
  invalidateThumbCache,
} from './ui-receipts.js';
import {
  renderFairSplitPlan,
  renderGoalsSection,
  wirePlanEvents,
} from './ui-plan.js';

const STORAGE_META_KEY = 'fb_meta_v1';
const STORAGE_BYOK_KEY = 'fb_byok_v1';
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
let mqttTopics = null;
let thisPhoneRole = 'partner1'; // 'partner1' | 'partner2'
let firebaseUrl = '';
let state = createEmptyState();
let currentMonth = getMonthKey(new Date());
let activeFilter = 'all';
let activeTxType = 'expense';
let activeTxCategory = 'groceries';
let receivedRemoteOnce = false;
let initialPublishTimer = null;
let publishDebounce = null;

// --- Sync Clients ---
const mqttClient = new MqttSyncClient({
  topicAware: true,
  onStatus: (status) => {
    if (!firebaseUrl) updateSyncBadge(status);
    if (status === 'live') {
      clearTimeout(initialPublishTimer);
      initialPublishTimer = setTimeout(() => {
        if (!receivedRemoteOnce && hasAnyData(state)) {
          broadcastState();
        }
      }, 1200);
    }
  },
  onTopicMessage: (topic, payloadStr) => handleIncomingMqttTopic(topic, payloadStr),
});

const firebaseClient = new FirebaseRtdbSync({
  onStatus: (status) => {
    if (firebaseUrl) updateSyncBadge(status);
  },
  onMessage: (payloadStr) => handleIncomingStateEncrypted(payloadStr),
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

function loadByokConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_BYOK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
      return {
        provider: parsed.provider === 'gemini' ? 'gemini' : 'openai',
        apiKey: parsed.apiKey.trim(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveByokConfig(cfg) {
  if (!cfg || !cfg.apiKey) {
    localStorage.removeItem(STORAGE_BYOK_KEY);
  } else {
    localStorage.setItem(STORAGE_BYOK_KEY, JSON.stringify(cfg));
  }
}

function ensureDefaultFoodBudget(s) {
  if (!s.budgets || Object.keys(s.budgets).length === 0) {
    s.budgets = {
      budget_food_default: {
        id: 'budget_food_default',
        name: 'Food & Groceries',
        category: 'groceries',
        monthlyLimit: 700,
        icon: '🛒',
        createdAt: 1,
        updatedAt: 1,
        deleted: false,
      },
    };
  }
  return s;
}

function loadRoomState(code) {
  try {
    const raw = localStorage.getItem(stateStorageKey(code));
    if (!raw) return ensureDefaultFoodBudget(createEmptyState());
    const parsed = JSON.parse(raw);
    const merged = mergeStates(createEmptyState(), parsed).state;
    return ensureDefaultFoodBudget(merged);
  } catch {
    return ensureDefaultFoodBudget(createEmptyState());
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
    Object.keys(s.budgets || {}).length > 0 ||
    Object.keys(s.receipts || {}).length > 0 ||
    Object.keys(s.income || {}).length > 0 ||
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

  try {
    const targetHash = `#room=${encodeURIComponent(roomCode)}`;
    const nextUrl = `${window.location.pathname}${window.location.search}${targetHash}`;
    if (window.location.hash !== targetHash) {
      history.replaceState(null, '', nextUrl);
    }
  } catch {
    // ignore history errors in sandboxed contexts
  }

  state = loadRoomState(roomCode);
  saveLocalState();
  renderAll();

  try {
    topicHash = await deriveTopicHash(roomCode);
  } catch (err) {
    console.error('Crypto unavailable:', err);
    updateSyncBadge('offline');
    showToast('HTTPS required for encrypted live sync.');
    return;
  }

  mqttTopics = buildRoomTopics(topicHash);
  mqttClient.disconnect();
  firebaseClient.disconnect();

  if (firebaseUrl) {
    firebaseClient.connect(firebaseUrl, topicHash);
  } else {
    mqttClient.connect(mqttTopics.all);
  }

  if (announce) {
    showToast(`Joined room ${roomCode}`, true);
  }
}

// --- Split-Channel Live Sync Broadcast & Receive ---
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
    } else if (mqttTopics) {
      mqttClient.publishTopic(mqttTopics.state, encrypted, { retain: true });
    }
  } catch (err) {
    console.error('Broadcast failed:', err);
  }
}

async function syncReceiptThumb(receiptId, thumbBlob) {
  if (!roomCode || !receiptId || !thumbBlob) return;
  try {
    const bytes = new Uint8Array(await thumbBlob.arrayBuffer());
    const encrypted = await encryptBytes(roomCode, bytes);
    if (firebaseUrl) {
      await firebaseClient.putThumb(receiptId, encrypted);
    } else if (mqttTopics) {
      mqttClient.publishTopic(mqttTopics.imgPrefix + receiptId, encrypted, { retain: true });
    }
  } catch (err) {
    console.error('Thumbnail sync failed:', err);
  }
}

async function fetchRemoteThumb(receiptId) {
  if (!roomCode || !receiptId) return null;
  try {
    if (firebaseUrl) {
      const encrypted = await firebaseClient.getThumb(receiptId);
      if (encrypted && typeof encrypted === 'string') {
        const bytes = await decryptBytes(roomCode, encrypted);
        const thumbBlob = new Blob([bytes], { type: 'image/jpeg' });
        await saveReceiptMedia(receiptId, { thumbBlob });
        return thumbBlob;
      }
    } else if (mqttTopics) {
      const reqPayload = await encryptPayload(roomCode, {
        senderId: DEVICE_ID,
        type: 'need_thumb',
        receiptId,
      });
      mqttClient.publishTopic(mqttTopics.req, reqPayload, { retain: false });
    }
  } catch {
    // ignore remote thumb fetch errors when offline
  }
  return null;
}

async function handleIncomingMqttTopic(topic, payloadStr) {
  if (!mqttTopics || !payloadStr) return;
  if (topic === mqttTopics.state) {
    await handleIncomingStateEncrypted(payloadStr);
    return;
  }
  if (topic.startsWith(mqttTopics.imgPrefix)) {
    const receiptId = topic.slice(mqttTopics.imgPrefix.length);
    await handleIncomingThumbEncrypted(receiptId, payloadStr);
    return;
  }
  if (topic === mqttTopics.req) {
    await handleIncomingReqEncrypted(payloadStr);
  }
}

async function handleIncomingThumbEncrypted(receiptId, encryptedStr) {
  if (!receiptId || !encryptedStr) return;
  try {
    const bytes = await decryptBytes(roomCode, encryptedStr);
    const thumbBlob = new Blob([bytes], { type: 'image/jpeg' });
    await saveReceiptMedia(receiptId, { thumbBlob });
    invalidateThumbCache(receiptId);
    renderReceiptsTab(uiCtx);
  } catch {
    // ignore undecryptable thumbnails
  }
}

async function handleIncomingReqEncrypted(encryptedStr) {
  try {
    const req = await decryptPayload(roomCode, encryptedStr);
    if (!req || req.senderId === DEVICE_ID) return;
    if (req.type === 'need_thumb' && req.receiptId) {
      const localThumb = await getReceiptThumb(req.receiptId);
      if (localThumb) {
        await syncReceiptThumb(req.receiptId, localThumb);
      }
    }
  } catch {
    // ignore invalid requests
  }
}

async function handleIncomingStateEncrypted(encryptedStr) {
  if (!encryptedStr || typeof encryptedStr !== 'string') return;
  try {
    const envelope = await decryptPayload(roomCode, encryptedStr);
    if (!envelope || !envelope.state) return;
    receivedRemoteOnce = true;

    if (envelope.senderId === DEVICE_ID) return;

    const prevState = state;
    const { state: merged, changed, remoteDiff } = mergeStates(state, envelope.state);
    const reverseCheck = mergeStates(envelope.state, state);

    if (changed) {
      state = merged;
      saveLocalState();
      renderAll();
      announceRemoteChanges(prevState, state, remoteDiff);
      prefetchMissingThumbs(remoteDiff.receipts || []);
    }

    if (reverseCheck.changed) {
      setTimeout(() => broadcastState(), 250);
    }
  } catch {
    // Ignore messages encrypted with a different key or malformed payloads
  }
}

async function prefetchMissingThumbs(receiptIds) {
  for (const rid of receiptIds) {
    const r = state.receipts?.[rid];
    if (!r || r.deleted || !r.hasThumb) continue;
    const hasLocal = await hasReceiptThumb(rid);
    if (!hasLocal) {
      const blob = await fetchRemoteThumb(rid);
      if (blob) {
        invalidateThumbCache(rid);
        renderReceiptsTab(uiCtx);
      }
    }
  }
}

function announceRemoteChanges(prevState, nextState, diff) {
  const cur = nextState.settings?.currency || 'XCG';
  if ((diff.receipts || []).length === 1) {
    const rid = diff.receipts[0];
    const rcpt = nextState.receipts?.[rid];
    const existed = prevState.receipts?.[rid];
    if (rcpt && !rcpt.deleted && !existed) {
      const who = getWhoLabel(rcpt.who);
      showToast(`${who} scanned ${rcpt.merchant} (${formatMoney(rcpt.amount, cur)})`, true);
      return;
    }
  }
  if ((diff.transactions || []).length === 1) {
    const id = diff.transactions[0];
    const tx = nextState.transactions?.[id];
    const existed = prevState.transactions?.[id];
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
  const totalChanges =
    (diff.transactions || []).length +
    (diff.bills || []).length +
    (diff.debts || []).length +
    (diff.budgets || []).length +
    (diff.receipts || []).length;
  if (totalChanges > 0) {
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
  if (whoKey === 'partner1') return state.settings?.partner1 || 'Husband';
  if (whoKey === 'partner2') return state.settings?.partner2 || 'Wife';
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

function getTodayISOFromDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

function showToast(message, isLive = false) {
  const container = document.getElementById('toast-container');
  if (!container) return;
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
  if (dot) dot.className = `sync-dot ${status}`;
  if (label) {
    if (status === 'live') label.textContent = 'Live';
    else if (status === 'offline') label.textContent = 'Offline';
    else label.textContent = 'Syncing';
  }
}

function openSheet(backdropId) {
  const el = document.getElementById(backdropId);
  if (!el) return;
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
}

function closeSheet(backdropId) {
  const el = document.getElementById(backdropId);
  if (!el) return;
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
}

function mutateState(mutatorFn, toastMsg = '') {
  mutatorFn(state);
  scheduleBroadcast();
  renderAll();
  if (toastMsg) showToast(toastMsg);
}

// --- Shared UI Context (Zero Circular Imports) ---
const uiCtx = {
  getState: () => state,
  getCurrentMonth: () => currentMonth,
  getActiveRole: () => thisPhoneRole,
  getThisPhoneRole: () => thisPhoneRole,
  getByokConfig: () => loadByokConfig(),
  mutateState,
  scheduleBroadcast,
  syncReceiptThumb,
  fetchRemoteThumb,
  showToast,
  openSheet,
  closeSheet,
  openTxSheet: (type, txId, opts) => openTxSheet(type, txId, opts),
  openReceiptScanner: (opts) => openReceiptScanner(uiCtx, opts),
  renderAll: () => renderAll(),
};

// --- Rendering ---
function renderAll() {
  renderHeaderAndLabels();
  renderHome();
  renderFairSplitPlan(uiCtx);
  renderProgressiveBudgets(uiCtx);
  renderGoalsSection(uiCtx);
  renderReceiptsTab(uiCtx);
  renderBillsTab(uiCtx);
  renderDebtTab(uiCtx);
  renderSettings();
}

function renderHeaderAndLabels() {
  const p1 = state.settings?.partner1 || 'Husband';
  const p2 = state.settings?.partner2 || 'Wife';
  document.getElementById('active-user-label').textContent = getWhoLabel(thisPhoneRole);
  document.getElementById('room-subtitle').textContent = `Room ${roomCode}`;
  document.getElementById('month-label').textContent = formatMonthLabel(currentMonth);
  document.getElementById('bills-month-name').textContent = formatMonthLabel(currentMonth);
  document.getElementById('filter-p1').textContent = p1;
  document.getElementById('filter-p2').textContent = p2;
  document.getElementById('tx-currency-prefix').textContent = state.settings?.currency || 'XCG';

  const whoOptions = `
    <option value="partner1">${escapeHtml(p1)}</option>
    <option value="partner2">${escapeHtml(p2)}</option>
    <option value="joint">Joint</option>
  `;
  const txWho = document.getElementById('tx-who');
  const billWho = document.getElementById('bill-who');
  if (txWho) {
    const prev = txWho.value || thisPhoneRole;
    txWho.innerHTML = whoOptions;
    txWho.value = prev;
  }
  if (billWho) {
    const prev = billWho.value || 'joint';
    billWho.innerHTML = whoOptions;
    billWho.value = prev;
  }
}

function getMonthTransactions() {
  return Object.values(state.transactions || {})
    .filter((tx) => tx && !tx.deleted && getMonthKey(tx.date) === currentMonth)
    .sort((a, b) => {
      if (a.date !== b.date) return String(b.date).localeCompare(String(a.date));
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
}

function renderHome() {
  const cur = state.settings?.currency || 'XCG';
  const summary = computeMonthlySummary(state, currentMonth);

  const surplusEl = document.getElementById('kpi-surplus');
  if (surplusEl) {
    surplusEl.textContent = formatMoney(summary.netSurplus, cur);
    surplusEl.classList.toggle('negative', summary.netSurplus < 0);
  }
  const incEl = document.getElementById('kpi-income');
  if (incEl) incEl.textContent = formatMoney(summary.totalIncome, cur);
  const planEl = document.getElementById('kpi-planned');
  if (planEl) planEl.textContent = formatMoney(summary.plannedBills, cur);
  const paidEl = document.getElementById('kpi-paid');
  if (paidEl) paidEl.textContent = formatMoney(summary.paidBillsSoFar, cur);
  const leftEl = document.getElementById('kpi-left');
  if (leftEl) leftEl.textContent = formatMoney(summary.leftToPay, cur);

  const splitEl = document.getElementById('hero-partner-split');
  if (splitEl) {
    const plan = computeFairSplitPlan(state, currentMonth);
    if (plan.hasIncome) {
      const p1 = state.settings?.partner1 || 'Husband';
      const p2 = state.settings?.partner2 || 'Wife';
      splitEl.innerHTML = `<span class="tabular">${escapeHtml(p1)} ${plan.partner1SharePct.toFixed(0)}% / ${escapeHtml(p2)} ${plan.partner2SharePct.toFixed(0)}%</span>`;
    } else {
      splitEl.innerHTML = '';
    }
  }

  const allMonthTx = getMonthTransactions();
  const filtered = allMonthTx.filter((tx) => {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'income' || activeFilter === 'expense') return tx.type === activeFilter;
    return tx.who === activeFilter;
  });

  const countEl = document.getElementById('tx-count-label');
  if (countEl) countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'}`;

  const container = document.getElementById('tx-list-container');
  if (!container) return;

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">💸</div>
        <strong>No entries for ${escapeHtml(formatMonthLabel(currentMonth))}</strong>
        <span>Tap Scan Receipt, Add Income, or Subtract to log live.</span>
      </div>
    `;
    return;
  }

  const groups = new Map();
  for (const tx of filtered) {
    const key = tx.date || getTodayISO();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tx);
  }

  let html = '';
  for (const [isoDate, items] of groups.entries()) {
    html += `<div class="date-group-label">${escapeHtml(formatDateGroup(isoDate))}</div>`;
    html += '<div class="card-list">';
    for (const tx of items) {
      const cat = getCategoryMeta(tx.type, tx.category);
      const sign = tx.type === 'income' ? '+' : '−';
      const title = tx.note || cat.label;
      const meta = `${cat.label} • ${getWhoLabel(tx.who)}${tx.receiptId ? ' • 🧾' : ''}`;
      html += `
        <div class="tx-item" data-tx-id="${escapeHtml(tx.id)}">
          <div class="tx-icon">${escapeHtml(cat.icon)}</div>
          <div class="tx-body">
            <div class="tx-title">${escapeHtml(title)}</div>
            <div class="tx-meta">${escapeHtml(meta)}</div>
          </div>
          <div class="tx-amount ${tx.type} tabular">${sign}${escapeHtml(formatMoney(tx.amount, cur))}</div>
        </div>
      `;
    }
    html += '</div>';
  }

  container.innerHTML = html;
  container.querySelectorAll('.tx-item').forEach((row) => {
    row.addEventListener('click', () => openTxSheet(null, row.dataset.txId));
  });
}

function renderSettings() {
  const codeEl = document.getElementById('settings-room-code');
  if (codeEl) codeEl.textContent = roomCode;

  const p1 = state.settings?.partner1 || 'Husband';
  const p2 = state.settings?.partner2 || 'Wife';
  const inP1 = document.getElementById('input-partner1');
  const inP2 = document.getElementById('input-partner2');
  const selPhone = document.getElementById('select-this-phone');
  const selCur = document.getElementById('select-currency');
  const inFb = document.getElementById('input-firebase-url');

  if (inP1 && document.activeElement !== inP1) inP1.value = p1;
  if (inP2 && document.activeElement !== inP2) inP2.value = p2;
  if (selPhone) {
    selPhone.options[0].text = `${p1} (Partner 1)`;
    selPhone.options[1].text = `${p2} (Partner 2)`;
    selPhone.value = thisPhoneRole;
  }
  if (selCur) selCur.value = state.settings?.currency || 'XCG';
  if (inFb && document.activeElement !== inFb) inFb.value = firebaseUrl;

  const byok = loadByokConfig();
  const selByok = document.getElementById('select-byok-provider');
  const inByok = document.getElementById('input-byok-key');
  if (byok && selByok && document.activeElement !== selByok) selByok.value = byok.provider;
  if (byok && inByok && document.activeElement !== inByok) inByok.value = byok.apiKey;
}

// --- Transaction Bottom Sheet ---
function renderTxCategoryControls() {
  const list = CATEGORIES[activeTxType] || CATEGORIES.expense;
  if (!list.some((c) => c.id === activeTxCategory)) {
    activeTxCategory = list[0].id;
  }

  const sel = document.getElementById('tx-category');
  if (sel) {
    sel.innerHTML = list
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.icon)} ${escapeHtml(c.label)}</option>`)
      .join('');
    sel.value = activeTxCategory;
  }

  const chips = document.getElementById('tx-category-chips');
  if (chips) {
    chips.innerHTML = list
      .map(
        (c) => `
          <button type="button" class="cat-chip${c.id === activeTxCategory ? ' active' : ''}" data-cat="${escapeHtml(c.id)}">
            ${escapeHtml(c.icon)} ${escapeHtml(c.label)}
          </button>
        `
      )
      .join('');
    chips.querySelectorAll('.cat-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTxCategory = btn.dataset.cat;
        if (sel) sel.value = activeTxCategory;
        chips.querySelectorAll('.cat-chip').forEach((b) => b.classList.toggle('active', b.dataset.cat === activeTxCategory));
      });
    });
  }

  const budgetField = document.getElementById('tx-budget-field');
  if (budgetField) budgetField.style.display = activeTxType === 'expense' ? 'block' : 'none';
}

function setTxType(type) {
  activeTxType = type === 'income' ? 'income' : 'expense';
  document.querySelectorAll('#tx-type-toggle .seg-btn').forEach((btn) => {
    const isMatch = btn.dataset.type === activeTxType;
    btn.classList.toggle('active', isMatch);
    btn.classList.toggle('out', isMatch && activeTxType === 'expense');
  });
  const titleEl = document.getElementById('tx-sheet-title');
  const idVal = document.getElementById('tx-id')?.value;
  if (titleEl && !idVal) {
    titleEl.textContent = activeTxType === 'income' ? 'Add Income' : 'Subtract Expense';
  }
  renderTxCategoryControls();
}

function openTxSheet(type = 'expense', txId = null, opts = {}) {
  const existing = txId ? state.transactions?.[txId] : null;
  document.getElementById('tx-id').value = existing ? existing.id : '';

  setTxType(existing ? existing.type : type || 'expense');
  activeTxCategory = existing
    ? existing.category
    : opts.category || (activeTxType === 'income' ? 'salary' : 'groceries');
  renderTxCategoryControls();

  const budgetSel = document.getElementById('tx-budget-select');
  if (budgetSel) {
    const budgets = Object.values(state.budgets || {}).filter((b) => b && !b.deleted);
    budgetSel.innerHTML =
      '<option value="">Auto-match by category</option>' +
      budgets.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
    budgetSel.value = existing?.budgetId || opts.budgetId || '';
  }

  document.getElementById('tx-amount').value = existing ? existing.amount : '';
  document.getElementById('tx-note').value = existing ? existing.note || '' : '';
  document.getElementById('tx-who').value = existing ? existing.who || thisPhoneRole : thisPhoneRole;
  document.getElementById('tx-date').value = existing ? existing.date || getTodayISO() : getTodayISO();
  document.getElementById('tx-sheet-title').textContent = existing
    ? 'Edit Entry'
    : activeTxType === 'income'
      ? 'Add Income'
      : 'Subtract Expense';
  document.getElementById('tx-delete-btn').style.display = existing ? 'inline-flex' : 'none';

  openSheet('tx-sheet-backdrop');
}

// --- Sharing Helpers (Zero window.prompt) ---
async function copyTextSafely(text, successMsg) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
      return;
    }
  } catch {
    // fallback below
  }
  showToast(`Room code: ${roomCode}`);
}

async function shareInviteLink() {
  const url = getShareUrl();
  if (navigator.share) {
    try {
      await navigator.share({
        title: 'Family Budget — Live Shared Room',
        text: `Join our live Family Budget room (${roomCode}):`,
        url,
      });
      return;
    } catch {
      // user cancelled or share unavailable
    }
  }
  await copyTextSafely(url, 'Invite link copied — send to your partner!');
}

// --- Navigation ---
function switchTab(tabName) {
  document.querySelectorAll('.sheet-backdrop.open').forEach((b) => closeSheet(b.id));
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
}

// --- Global Event Wiring ---
function wireEvents() {
  // Bottom navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Top bar controls
  document.getElementById('user-switch-btn')?.addEventListener('click', () => {
    thisPhoneRole = thisPhoneRole === 'partner1' ? 'partner2' : 'partner1';
    saveMeta();
    renderAll();
    showToast(`Switched to ${getWhoLabel(thisPhoneRole)}`);
  });

  document.getElementById('sync-status-btn')?.addEventListener('click', () => switchTab('settings'));
  document.getElementById('share-quick-btn')?.addEventListener('click', shareInviteLink);

  // Month switcher
  document.getElementById('prev-month-btn')?.addEventListener('click', () => {
    currentMonth = shiftMonth(currentMonth, -1);
    renderAll();
  });
  document.getElementById('next-month-btn')?.addEventListener('click', () => {
    currentMonth = shiftMonth(currentMonth, 1);
    renderAll();
  });

  // Quick Add / Subtract
  document.getElementById('btn-add-income')?.addEventListener('click', () => openTxSheet('income'));
  document.getElementById('btn-sub-expense')?.addEventListener('click', () => openTxSheet('expense'));
  document.getElementById('tx-sheet-close')?.addEventListener('click', () => closeSheet('tx-sheet-backdrop'));

  document.querySelectorAll('#tx-type-toggle .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTxType(btn.dataset.type));
  });

  document.getElementById('tx-category')?.addEventListener('change', (e) => {
    activeTxCategory = e.target.value;
    document.querySelectorAll('#tx-category-chips .cat-chip').forEach((b) => {
      b.classList.toggle('active', b.dataset.cat === activeTxCategory);
    });
  });

  document.getElementById('tx-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('tx-id').value || makeId('tx');
    const amountRaw = document.getElementById('tx-amount').value;
    const amount = Number(amountRaw);
    const category = document.getElementById('tx-category').value || activeTxCategory;
    const budgetId = activeTxType === 'expense' ? (document.getElementById('tx-budget-select').value || null) : null;
    const note = document.getElementById('tx-note').value.trim();
    const who = document.getElementById('tx-who').value || thisPhoneRole;
    const date = document.getElementById('tx-date').value || getTodayISO();

    if (amountRaw === '' || !Number.isFinite(amount) || amount <= 0) {
      showToast('Amount must be greater than 0');
      return;
    }

    const now = Date.now();
    mutateState((s) => {
      const existing = s.transactions?.[id];
      s.transactions[id] = {
        ...(existing || {}),
        id,
        type: activeTxType,
        amount: Math.round(amount * 100) / 100,
        category,
        budgetId: budgetId || existing?.budgetId || null,
        note,
        who,
        date,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        deleted: false,
      };
    }, activeTxType === 'income' ? 'Income added' : 'Expense logged');

    closeSheet('tx-sheet-backdrop');
  });

  document.getElementById('tx-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('tx-id').value;
    if (!id) return;
    mutateState((s) => {
      if (s.transactions?.[id]) {
        s.transactions[id] = { ...s.transactions[id], deleted: true, updatedAt: Date.now() };
      }
    }, 'Entry deleted');
    closeSheet('tx-sheet-backdrop');
  });

  // Activity filters
  document.querySelectorAll('#activity-filters .filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      activeFilter = chip.dataset.filter || 'all';
      document.querySelectorAll('#activity-filters .filter-chip').forEach((c) => {
        c.classList.toggle('active', c.dataset.filter === activeFilter);
      });
      renderHome();
    });
  });

  // Settings tab actions
  document.getElementById('btn-copy-code')?.addEventListener('click', () => {
    copyTextSafely(roomCode, `Copied room code: ${roomCode}`);
  });
  document.getElementById('btn-share-link')?.addEventListener('click', shareInviteLink);

  document.getElementById('btn-join-room')?.addEventListener('click', () => {
    const input = document.getElementById('join-room-input');
    const code = extractRoomFromInput(input?.value || '');
    if (!code || code.length < 6) {
      showToast('Enter a valid room code or invite link');
      return;
    }
    if (input) input.value = '';
    connectRoom(code, { announce: true });
  });

  document.getElementById('btn-save-profile')?.addEventListener('click', () => {
    const p1 = (document.getElementById('input-partner1')?.value || '').trim() || 'Husband';
    const p2 = (document.getElementById('input-partner2')?.value || '').trim() || 'Wife';
    const role = document.getElementById('select-this-phone')?.value;
    const currency = document.getElementById('select-currency')?.value || 'XCG';

    if (role === 'partner1' || role === 'partner2') {
      thisPhoneRole = role;
      saveMeta();
    }

    mutateState((s) => {
      s.settings = {
        ...(s.settings || {}),
        partner1: p1,
        partner2: p2,
        currency,
        updatedAt: Date.now(),
      };
    }, 'Profile saved & synced');
  });

  document.getElementById('btn-save-byok')?.addEventListener('click', () => {
    const provider = document.getElementById('select-byok-provider')?.value || 'openai';
    const apiKey = (document.getElementById('input-byok-key')?.value || '').trim();
    if (!apiKey) {
      showToast('Enter an API key or tap Clear Key');
      return;
    }
    saveByokConfig({ provider, apiKey });
    showToast('Vision API key saved locally on this device');
  });

  document.getElementById('btn-clear-byok')?.addEventListener('click', () => {
    saveByokConfig(null);
    const inByok = document.getElementById('input-byok-key');
    if (inByok) inByok.value = '';
    showToast('Local Vision API key cleared');
  });

  document.getElementById('btn-save-firebase')?.addEventListener('click', () => {
    const raw = (document.getElementById('input-firebase-url')?.value || '').trim();
    firebaseUrl = raw;
    saveMeta();
    connectRoom(roomCode, { announce: false });
    showToast(firebaseUrl ? 'Connected to Firebase RTDB sync' : 'Switched to built-in live sync', true);
  });

  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `family-budget-${roomCode}-${getTodayISO()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Backup JSON exported');
  });

  document.getElementById('input-import-json')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const { state: merged } = mergeStates(state, parsed);
      state = merged;
      scheduleBroadcast();
      renderAll();
      showToast('Backup imported & merged', true);
    } catch {
      showToast('Invalid JSON backup file');
    }
    e.target.value = '';
  });

  // Backdrop click & Escape closes open sheets
  document.querySelectorAll('.sheet-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        closeSheet(backdrop.id);
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.sheet-backdrop.open').forEach((b) => closeSheet(b.id));
    }
  });

  // Network & visibility lifecycle
  window.addEventListener('online', () => {
    if (!firebaseUrl) mqttClient.reconnectNow();
    broadcastState();
  });
  window.addEventListener('offline', () => updateSyncBadge('offline'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !firebaseUrl) {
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

// --- Boot ---
async function boot() {
  wireEvents();
  initBudgetsUI(uiCtx);
  initReceiptsUI(uiCtx);
  wirePlanEvents(uiCtx);

  const initialRoom = resolveInitialRoom();
  await connectRoom(initialRoom, { announce: false });

  // Handle PWA ?action=scan shortcut
  const params = new URLSearchParams(window.location.search);
  if (params.get('action') === 'scan') {
    openReceiptScanner(uiCtx, { mode: 'photo' });
  }

  // Register Service Worker v2
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
