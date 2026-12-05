import {
  CATEGORIES,
  getCategoryMeta,
  makeId,
  computeBudgetProgress,
  formatMoney,
  getMonthKey,
  getTodayISO,
} from './state.js';
import {
  saveReceiptMedia,
  getReceiptThumb,
  getReceiptFull,
  deleteReceiptMedia,
} from './media-db.js';
import { prepareReceiptImage } from './image-prep.js';
import { runReceiptOcr } from './ocr.js';
import { parseReceiptText, normalizeMerchantKey } from './receipt-parser.js';
import { suggestReceiptClassification, learnMerchantRule } from './receipt-suggester.js';

let scanSessionCounter = 0;
let draftMedia = null; // { fullBlob, thumbBlob, thumbBytes }
let draftMediaPromise = null;
let draftItems = [];
let draftRawText = '';
let previewObjectUrl = null;
let detailObjectUrl = null;
let activeDetailReceiptId = null;

const thumbUrlCache = new Map(); // receiptId -> objectURL
const pendingThumbLoads = new Set();

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getWhoLabel(state, whoKey) {
  if (whoKey === 'partner1') return state.settings?.partner1 || 'Husband';
  if (whoKey === 'partner2') return state.settings?.partner2 || 'Wife';
  return 'Joint';
}

function revokePreviewUrl() {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
}

function revokeDetailUrl() {
  if (detailObjectUrl) {
    URL.revokeObjectURL(detailObjectUrl);
    detailObjectUrl = null;
  }
}

export function invalidateThumbCache(receiptId) {
  const url = thumbUrlCache.get(receiptId);
  if (url) {
    URL.revokeObjectURL(url);
    thumbUrlCache.delete(receiptId);
  }
}

function populateExpenseCategories(selectEl, selectedVal = 'groceries') {
  if (!selectEl) return;
  selectEl.innerHTML = CATEGORIES.expense
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.icon)} ${escapeHtml(c.label)}</option>`)
    .join('');
  if (selectedVal && [...selectEl.options].some((o) => o.value === selectedVal)) {
    selectEl.value = selectedVal;
  }
}

function populateScannerDropdowns(ctx) {
  const state = ctx.getState();
  const catSel = document.getElementById('receipt-category');
  const budgetSel = document.getElementById('receipt-budget-select');
  const billSel = document.getElementById('receipt-bill-select');
  const whoSel = document.getElementById('receipt-who');

  const prevCat = catSel?.value || 'groceries';
  populateExpenseCategories(catSel, prevCat);

  if (budgetSel) {
    const prev = budgetSel.value;
    const budgets = Object.values(state.budgets || {}).filter((b) => b && !b.deleted);
    budgetSel.innerHTML =
      '<option value="">None (Category only)</option>' +
      budgets.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
    if (prev && [...budgetSel.options].some((o) => o.value === prev)) {
      budgetSel.value = prev;
    }
  }

  if (billSel) {
    const prev = billSel.value;
    const bills = Object.values(state.bills || {}).filter((b) => b && !b.deleted);
    billSel.innerHTML =
      '<option value="">None</option>' +
      bills.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
    if (prev && [...billSel.options].some((o) => o.value === prev)) {
      billSel.value = prev;
    }
  }

  if (whoSel) {
    const p1 = state.settings?.partner1 || 'Husband';
    const p2 = state.settings?.partner2 || 'Wife';
    const prev = whoSel.value || ctx.getActiveRole();
    whoSel.innerHTML = `
      <option value="partner1">${escapeHtml(p1)}</option>
      <option value="partner2">${escapeHtml(p2)}</option>
      <option value="joint">Joint</option>
    `;
    whoSel.value = prev;
  }
}

function setScanMode(mode) {
  const isPhoto = mode === 'photo';
  const photoBtn = document.getElementById('scan-mode-photo');
  const pasteBtn = document.getElementById('scan-mode-paste');
  const photoPane = document.getElementById('scan-pane-photo');
  const pastePane = document.getElementById('scan-pane-paste');

  photoBtn?.classList.toggle('active', isPhoto);
  photoBtn?.setAttribute('aria-selected', isPhoto ? 'true' : 'false');
  pasteBtn?.classList.toggle('active', !isPhoto);
  pasteBtn?.setAttribute('aria-selected', !isPhoto ? 'true' : 'false');

  if (photoPane) photoPane.style.display = isPhoto ? 'block' : 'none';
  if (pastePane) pastePane.style.display = isPhoto ? 'none' : 'block';
}

function updateLiveBudgetPreview(ctx) {
  const previewEl = document.getElementById('receipt-budget-preview');
  if (!previewEl) return;

  const state = ctx.getState();
  const cur = state.settings?.currency || 'XCG';
  const amount = Number(document.getElementById('receipt-amount')?.value || 0);
  const dateVal = document.getElementById('receipt-date')?.value || getTodayISO();
  const monthKey = getMonthKey(dateVal);
  const category = document.getElementById('receipt-category')?.value || 'other';
  let budgetId = document.getElementById('receipt-budget-select')?.value || '';

  if (!budgetId) {
    const match = Object.values(state.budgets || {}).find(
      (b) => b && !b.deleted && b.category === category
    );
    if (match) budgetId = match.id;
  }

  if (!budgetId || !state.budgets?.[budgetId] || state.budgets[budgetId].deleted) {
    previewEl.style.display = 'none';
    previewEl.className = 'budget-preview-box';
    previewEl.textContent = '';
    return;
  }

  const prog = computeBudgetProgress(state, budgetId, monthKey);
  const addAmt = Number.isFinite(amount) && amount > 0 ? amount : 0;
  const afterSpent = Math.round((prog.spent + addAmt) * 100) / 100;
  const afterRemaining = Math.round((prog.limit - afterSpent) * 100) / 100;
  const afterStatus =
    afterRemaining < 0
      ? 'over_budget'
      : prog.limit > 0 && (afterSpent / prog.limit) * 100 >= 75
        ? 'near_limit'
        : 'on_track';

  const statusText =
    afterStatus === 'over_budget'
      ? 'Over Budget'
      : afterStatus === 'near_limit'
        ? 'Near Limit'
        : 'On Track';

  previewEl.className = `budget-preview-box ${afterStatus}`;
  previewEl.style.display = 'block';
  previewEl.innerHTML = `
    <div><strong>${escapeHtml(prog.budget.name)}</strong> (${statusText})</div>
    <div class="tabular">${escapeHtml(formatMoney(prog.spent, cur))} → <strong>${escapeHtml(formatMoney(afterSpent, cur))}</strong> / ${escapeHtml(formatMoney(prog.limit, cur))} (Left: ${escapeHtml(formatMoney(afterRemaining, cur))})</div>
  `;
}

function renderParsedItems(items, cur) {
  const box = document.getElementById('receipt-items-preview');
  if (!box) return;
  if (!items || items.length === 0) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'block';
  box.innerHTML =
    `<div style="font-weight:700; margin-bottom:4px;">Detected Line Items (${items.length})</div>` +
    items
      .slice(0, 12)
      .map(
        (it) => `
          <div class="parsed-item-row">
            <span>${escapeHtml(it.qty > 1 ? `${it.qty}× ` : '')}${escapeHtml(it.name)}</span>
            <strong class="tabular">${escapeHtml(formatMoney(it.amount, cur))}</strong>
          </div>
        `
      )
      .join('');
}

function renderSuggestions(ctx, suggestion) {
  const box = document.getElementById('receipt-suggestions');
  if (!box) return;
  if (!suggestion) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }

  const state = ctx.getState();
  const chips = [];
  const seen = new Set();
  const candidates = [
    {
      category: suggestion.category,
      budgetId: suggestion.budgetId,
      billId: suggestion.billId,
      billAction: suggestion.billAction,
    },
    ...(suggestion.candidates || []),
  ];

  for (const cand of candidates) {
    const key = `${cand.category}|${cand.budgetId || ''}|${cand.billId || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const catMeta = getCategoryMeta('expense', cand.category);
    let label = `${catMeta.icon} ${catMeta.label}`;
    if (cand.billId && state.bills?.[cand.billId]) {
      label += ` → ${state.bills[cand.billId].name}`;
    } else if (cand.budgetId && state.budgets?.[cand.budgetId]) {
      label += ` → ${state.budgets[cand.budgetId].name}`;
    }
    chips.push({ ...cand, label });
    if (chips.length >= 4) break;
  }

  box.style.display = 'block';
  box.innerHTML = `
    <div class="suggestions-reason">✨ ${escapeHtml(suggestion.reason || 'Smart suggestion')}</div>
    <div class="suggestions-chips">
      ${chips
        .map(
          (c, i) => `
            <button
              type="button"
              class="suggestion-chip${i === 0 ? ' active' : ''}"
              data-testid="suggestion-chip"
              data-cat="${escapeHtml(c.category)}"
              data-budget="${escapeHtml(c.budgetId || '')}"
              data-bill="${escapeHtml(c.billId || '')}"
              data-bill-action="${escapeHtml(c.billAction || (c.billId ? 'partial' : 'none'))}"
            >${escapeHtml(c.label)}</button>
          `
        )
        .join('')}
    </div>
  `;

  box.querySelectorAll('[data-testid="suggestion-chip"]').forEach((chip) => {
    chip.addEventListener('click', () => {
      box.querySelectorAll('[data-testid="suggestion-chip"]').forEach((b) => b.classList.remove('active'));
      chip.classList.add('active');
      const catSel = document.getElementById('receipt-category');
      const budgetSel = document.getElementById('receipt-budget-select');
      const billSel = document.getElementById('receipt-bill-select');
      const actionSel = document.getElementById('receipt-bill-action');

      if (catSel && chip.dataset.cat) catSel.value = chip.dataset.cat;
      if (budgetSel) budgetSel.value = chip.dataset.budget || '';
      if (billSel) billSel.value = chip.dataset.bill || '';
      if (actionSel) actionSel.value = chip.dataset.bill ? (chip.dataset.billAction || 'partial') : 'none';
      updateLiveBudgetPreview(ctx);
    });
  });
}

function applyParsedReceiptText(ctx, rawText, { overwrite = true } = {}) {
  const state = ctx.getState();
  const cur = state.settings?.currency || 'XCG';
  draftRawText = String(rawText || '');

  const parsed = parseReceiptText(draftRawText, { fallbackDate: getTodayISO() });
  draftItems = parsed.items || [];

  const merchantEl = document.getElementById('receipt-merchant');
  const amountEl = document.getElementById('receipt-amount');
  const dateEl = document.getElementById('receipt-date');
  const catSel = document.getElementById('receipt-category');
  const budgetSel = document.getElementById('receipt-budget-select');
  const billSel = document.getElementById('receipt-bill-select');
  const actionSel = document.getElementById('receipt-bill-action');

  if (merchantEl && parsed.merchant && (overwrite || !merchantEl.value.trim())) {
    merchantEl.value = parsed.merchant;
  }
  if (amountEl && parsed.total != null && (overwrite || !amountEl.value)) {
    amountEl.value = Number(parsed.total).toFixed(2);
  }
  if (dateEl && parsed.date && (overwrite || !dateEl.value)) {
    dateEl.value = parsed.date;
  }

  const monthKey = getMonthKey(dateEl?.value || parsed.date || getTodayISO());
  const suggestion = suggestReceiptClassification(parsed, state, monthKey);

  // Domain synonym fallback for Curaçao utility bills (e.g. Pagatinu/Aqualectra -> Elektrisidat)
  if (!suggestion.billId && (suggestion.category === 'bills' || /pagatinu|aqualectra|elektr|koriente|awa|flow|digicel|selikor/i.test(draftRawText))) {
    const activeBills = Object.values(state.bills || {}).filter((b) => b && !b.deleted);
    const hay = `${parsed.merchant || ''} ${draftRawText}`.toLowerCase();
    const synonymGroups = [
      [/pagatinu|aqualectra|electric|elektr|koriente|prepaid|power/i, /elektrisidat|electric|pagatinu|aqualectra|koriente|power/i],
      [/\bawa\b|water/i, /\bawa\b|water/i],
      [/flow|digicel|internet|mobile|wifi/i, /flow|digicel|internet|mobile|telecom/i],
      [/selikor|waste|garbage|afval/i, /selikor|waste|garbage/i],
    ];
    for (const [textRe, billRe] of synonymGroups) {
      if (textRe.test(hay)) {
        const matched = activeBills.find((b) => billRe.test(String(b.name || '')));
        if (matched) {
          suggestion.billId = matched.id;
          const planned = Number(matched.amount || 0);
          const amt = Number(parsed.total || 0);
          suggestion.billAction = planned > 0 && amt >= planned - 0.01 ? 'full' : 'partial';
          suggestion.reason = `${suggestion.reason || 'Utility match'} • Linked to ${matched.name}`;
          break;
        }
      }
    }
  }

  if (catSel && suggestion.category) {
    catSel.value = suggestion.category;
  }
  if (budgetSel) {
    budgetSel.value = suggestion.budgetId || '';
  }
  if (billSel) {
    billSel.value = suggestion.billId || '';
  }
  if (actionSel) {
    actionSel.value = suggestion.billId ? (suggestion.billAction || 'partial') : 'none';
  }

  renderParsedItems(draftItems, cur);
  renderSuggestions(ctx, suggestion);
  updateLiveBudgetPreview(ctx);
}

async function handleImageFileSelected(ctx, file) {
  if (!file) return;
  const sessionId = ++scanSessionCounter;
  const progressBox = document.getElementById('ocr-progress');
  const progressLabel = document.getElementById('ocr-progress-label');
  const progressPct = document.getElementById('ocr-progress-pct');
  const progressFill = document.getElementById('ocr-progress-fill');

  let prepared = null;
  const prepWork = (async () => {
    const res = await prepareReceiptImage(file);
    if (sessionId !== scanSessionCounter) {
      if (res.ocrCanvas) {
        res.ocrCanvas.width = 0;
        res.ocrCanvas.height = 0;
      }
      return null;
    }
    draftMedia = {
      fullBlob: res.fullBlob,
      thumbBlob: res.thumbBlob,
      thumbBytes: res.thumbBytes,
    };
    return res;
  })();
  draftMediaPromise = prepWork.catch(() => null);

  try {
    prepared = await prepWork;
  } catch (err) {
    ctx.showToast(err?.message || 'Could not process image');
    return;
  } finally {
    if (draftMediaPromise === prepWork) draftMediaPromise = null;
  }

  if (!prepared) return;

  revokePreviewUrl();
  previewObjectUrl = URL.createObjectURL(prepared.thumbBlob);
  const previewImg = document.getElementById('receipt-scan-preview');
  const previewWrap = document.getElementById('receipt-preview-wrap');
  if (previewImg) previewImg.src = previewObjectUrl;
  if (previewWrap) previewWrap.style.display = 'block';

  // Run OCR non-blockingly so the user can edit/save immediately even offline
  if (progressBox) progressBox.style.display = 'block';
  if (progressLabel) progressLabel.textContent = 'Reading receipt… (you can edit below anytime)';
  if (progressPct) progressPct.textContent = '5%';
  if (progressFill) progressFill.style.width = '5%';

  runReceiptOcr(prepared.ocrCanvas, {
    byokConfig: ctx.getByokConfig(),
    onProgress: ({ status, progress }) => {
      if (sessionId !== scanSessionCounter) return;
      const pct = Math.round(Math.min(1, Math.max(0, progress || 0)) * 100);
      if (progressLabel) progressLabel.textContent = status || 'Reading receipt…';
      if (progressPct) progressPct.textContent = `${pct}%`;
      if (progressFill) progressFill.style.width = `${pct}%`;
    },
  })
    .then((result) => {
      if (sessionId !== scanSessionCounter) return;
      if (progressBox) progressBox.style.display = 'none';
      if (result?.text && result.text.trim()) {
        applyParsedReceiptText(ctx, result.text, { overwrite: false });
      }
    })
    .catch(() => {
      if (sessionId !== scanSessionCounter) return;
      if (progressLabel) progressLabel.textContent = 'OCR unavailable offline — enter fields manually or paste text';
      if (progressPct) progressPct.textContent = '';
    })
    .finally(() => {
      if (prepared?.ocrCanvas) {
        prepared.ocrCanvas.width = 0;
        prepared.ocrCanvas.height = 0;
      }
    });
}

export function openReceiptScanner(ctx, { mode = 'photo' } = {}) {
  scanSessionCounter++;
  draftMedia = null;
  draftMediaPromise = null;
  draftItems = [];
  draftRawText = '';
  revokePreviewUrl();

  populateScannerDropdowns(ctx);
  setScanMode(mode);

  const form = document.getElementById('receipt-form');
  form?.reset();

  const dateEl = document.getElementById('receipt-date');
  if (dateEl) dateEl.value = getTodayISO();

  const whoEl = document.getElementById('receipt-who');
  if (whoEl) whoEl.value = ctx.getActiveRole();

  const pasteEl = document.getElementById('receipt-paste-input');
  if (pasteEl) pasteEl.value = '';

  const previewWrap = document.getElementById('receipt-preview-wrap');
  if (previewWrap) previewWrap.style.display = 'none';

  const ocrBox = document.getElementById('ocr-progress');
  if (ocrBox) ocrBox.style.display = 'none';

  const sugBox = document.getElementById('receipt-suggestions');
  if (sugBox) sugBox.style.display = 'none';

  const itemsBox = document.getElementById('receipt-items-preview');
  if (itemsBox) itemsBox.style.display = 'none';

  const previewBudget = document.getElementById('receipt-budget-preview');
  if (previewBudget) previewBudget.style.display = 'none';

  ctx.openSheet('receipt-sheet-backdrop');
}

// --- Receipts Database Tab ---

function syncReceiptFilterOptions(state) {
  const monthSel = document.getElementById('receipts-filter-month');
  const catSel = document.getElementById('receipts-filter-category');
  const billSel = document.getElementById('receipts-filter-bill');
  const partnerSel = document.getElementById('receipts-filter-partner');

  const receipts = Object.values(state.receipts || {}).filter((r) => r && !r.deleted);

  if (monthSel) {
    const prev = monthSel.value || 'all';
    const months = [...new Set(receipts.map((r) => getMonthKey(r.date)).filter(Boolean))].sort().reverse();
    monthSel.innerHTML =
      '<option value="all">All Months</option>' +
      months.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
    monthSel.value = [...monthSel.options].some((o) => o.value === prev) ? prev : 'all';
  }

  if (catSel) {
    const prev = catSel.value || 'all';
    catSel.innerHTML =
      '<option value="all">All Categories</option>' +
      CATEGORIES.expense
        .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.icon)} ${escapeHtml(c.label)}</option>`)
        .join('');
    catSel.value = [...catSel.options].some((o) => o.value === prev) ? prev : 'all';
  }

  if (billSel) {
    const prev = billSel.value || 'all';
    const bills = Object.values(state.bills || {}).filter((b) => b && !b.deleted);
    billSel.innerHTML =
      '<option value="all">All Bills</option>' +
      bills.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
    billSel.value = [...billSel.options].some((o) => o.value === prev) ? prev : 'all';
  }

  if (partnerSel) {
    const prev = partnerSel.value || 'all';
    const p1 = state.settings?.partner1 || 'Husband';
    const p2 = state.settings?.partner2 || 'Wife';
    partnerSel.innerHTML = `
      <option value="all">All Partners</option>
      <option value="partner1">${escapeHtml(p1)}</option>
      <option value="partner2">${escapeHtml(p2)}</option>
      <option value="joint">Joint</option>
    `;
    partnerSel.value = [...partnerSel.options].some((o) => o.value === prev) ? prev : 'all';
  }
}

async function hydrateCardThumb(ctx, receiptId, imgEl) {
  if (!receiptId || !imgEl) return;
  if (thumbUrlCache.has(receiptId)) {
    imgEl.src = thumbUrlCache.get(receiptId);
    imgEl.style.display = 'block';
    return;
  }
  if (pendingThumbLoads.has(receiptId)) return;
  pendingThumbLoads.add(receiptId);
  try {
    let blob = await getReceiptThumb(receiptId);
    if (!blob) {
      blob = await ctx.fetchRemoteThumb(receiptId);
    }
    if (blob && blob.size > 0) {
      const url = URL.createObjectURL(blob);
      thumbUrlCache.set(receiptId, url);
      const target = document.querySelector(`[data-thumb-id="${CSS.escape(receiptId)}"]`);
      if (target) {
        target.src = url;
        target.style.display = 'block';
        const fallback = target.nextElementSibling;
        if (fallback) fallback.style.display = 'none';
      }
    }
  } finally {
    pendingThumbLoads.delete(receiptId);
  }
}

export function renderReceiptsTab(ctx) {
  const state = ctx.getState();
  const cur = state.settings?.currency || 'XCG';
  syncReceiptFilterOptions(state);

  const search = (document.getElementById('receipts-search')?.value || '').trim().toLowerCase();
  const fMonth = document.getElementById('receipts-filter-month')?.value || 'all';
  const fCat = document.getElementById('receipts-filter-category')?.value || 'all';
  const fBill = document.getElementById('receipts-filter-bill')?.value || 'all';
  const fPartner = document.getElementById('receipts-filter-partner')?.value || 'all';
  const fVerified = document.getElementById('receipts-filter-verified')?.value || 'all';
  const sortMode = document.getElementById('receipts-sort')?.value || 'newest';

  let list = Object.values(state.receipts || {}).filter((r) => r && !r.deleted);

  if (search) {
    list = list.filter((r) => {
      const hay = [
        r.merchant,
        r.notes,
        r.category,
        r.rawText,
        ...(r.items || []).map((i) => i.name),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(search);
    });
  }
  if (fMonth !== 'all') list = list.filter((r) => getMonthKey(r.date) === fMonth);
  if (fCat !== 'all') list = list.filter((r) => r.category === fCat);
  if (fBill !== 'all') list = list.filter((r) => r.billId === fBill);
  if (fPartner !== 'all') list = list.filter((r) => r.who === fPartner);
  if (fVerified === 'verified') list = list.filter((r) => Boolean(r.verified));
  if (fVerified === 'unverified') list = list.filter((r) => !r.verified);

  list.sort((a, b) => {
    if (sortMode === 'oldest' || sortMode === 'date_asc') return String(a.date || '').localeCompare(String(b.date || '')) || (a.createdAt || 0) - (b.createdAt || 0);
    if (sortMode === 'amount_desc') return Number(b.amount || 0) - Number(a.amount || 0);
    if (sortMode === 'amount_asc') return Number(a.amount || 0) - Number(b.amount || 0);
    return String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt || 0) - (a.createdAt || 0);
  });

  const subtotal = list.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const countEl = document.getElementById('receipts-count');
  const subtotalEl = document.getElementById('receipts-subtotal');
  const emptyEl = document.getElementById('receipts-empty');
  const listEl = document.getElementById('receipts-list');

  if (countEl) countEl.textContent = String(list.length);
  if (subtotalEl) subtotalEl.textContent = formatMoney(subtotal, cur);
  if (emptyEl) emptyEl.style.display = list.length === 0 ? 'flex' : 'none';
  if (!listEl) return;

  listEl.innerHTML = list
    .map((r) => {
      const catMeta = getCategoryMeta('expense', r.category);
      const cachedUrl = thumbUrlCache.get(r.id);
      const whoLabel = getWhoLabel(state, r.who);
      const verifiedBadge = r.verified ? '<span class="receipt-verified-badge">✓ Verified</span>' : '';
      return `
        <article class="receipt-card" data-testid="receipt-card" data-receipt-id="${escapeHtml(r.id)}">
          <div class="receipt-thumb-box">
            ${
              r.hasThumb
                ? `<img data-thumb-id="${escapeHtml(r.id)}" src="${cachedUrl ? escapeHtml(cachedUrl) : ''}" alt="${escapeHtml(r.merchant)}" style="display: ${cachedUrl ? 'block' : 'none'};" /><span style="display: ${cachedUrl ? 'none' : 'inline'};">${escapeHtml(catMeta.icon)}</span>`
                : `<span>${escapeHtml(catMeta.icon)}</span>`
            }
          </div>
          <div class="receipt-card-body">
            <div class="receipt-card-top">
              <div class="receipt-merchant-name">${escapeHtml(r.merchant || 'Receipt')}</div>
              <div class="receipt-card-amount tabular">${escapeHtml(formatMoney(r.amount, r.currency || cur))}</div>
            </div>
            <div class="receipt-card-meta">
              <span>${escapeHtml(r.date || '')}</span>
              <span class="receipt-cat-badge">${escapeHtml(catMeta.icon)} ${escapeHtml(catMeta.label)}</span>
              <span>${escapeHtml(whoLabel)}</span>
              ${verifiedBadge}
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-testid="receipt-card"]').forEach((card) => {
    const rid = card.dataset.receiptId;
    card.addEventListener('click', () => openReceiptDetail(ctx, rid));
    const img = card.querySelector('img[data-thumb-id]');
    if (img && !thumbUrlCache.has(rid)) {
      hydrateCardThumb(ctx, rid, img);
    }
  });
}

// --- Receipt Detail Modal ---

export async function openReceiptDetail(ctx, receiptId) {
  const state = ctx.getState();
  const receipt = state.receipts?.[receiptId];
  if (!receipt || receipt.deleted) return;

  activeDetailReceiptId = receiptId;
  const cur = receipt.currency || state.settings?.currency || 'XCG';
  const catMeta = getCategoryMeta('expense', receipt.category);

  document.getElementById('receipt-detail-title').textContent = receipt.merchant || 'Receipt Details';

  const metaEl = document.getElementById('receipt-detail-meta');
  if (metaEl) {
    const billName = receipt.billId && state.bills?.[receipt.billId] ? state.bills[receipt.billId].name : '—';
    const budgetName = receipt.budgetId && state.budgets?.[receipt.budgetId] ? state.budgets[receipt.budgetId].name : '—';
    metaEl.innerHTML = `
      <div><div class="debt-stat-label">Amount</div><div class="debt-stat-val tabular">${escapeHtml(formatMoney(receipt.amount, cur))}</div></div>
      <div><div class="debt-stat-label">Date</div><div class="debt-stat-val tabular">${escapeHtml(receipt.date || '')}</div></div>
      <div><div class="debt-stat-label">Category</div><div class="debt-stat-val">${escapeHtml(catMeta.icon)} ${escapeHtml(catMeta.label)}</div></div>
      <div><div class="debt-stat-label">Paid By</div><div class="debt-stat-val">${escapeHtml(getWhoLabel(state, receipt.who))}</div></div>
      <div><div class="debt-stat-label">Budget</div><div class="debt-stat-val">${escapeHtml(budgetName)}</div></div>
      <div><div class="debt-stat-label">Bill</div><div class="debt-stat-val">${escapeHtml(billName)}</div></div>
      <div><div class="debt-stat-label">Status</div><div class="debt-stat-val">${receipt.verified ? '✅ Verified' : '⏳ Unverified'}</div></div>
      <div><div class="debt-stat-label">Notes</div><div class="debt-stat-val">${escapeHtml(receipt.notes || '—')}</div></div>
    `;
  }

  const itemsEl = document.getElementById('receipt-detail-items');
  if (itemsEl) {
    if (receipt.items && receipt.items.length > 0) {
      itemsEl.style.display = 'block';
      itemsEl.innerHTML =
        `<div style="font-weight:700; margin-bottom:4px;">Line Items (${receipt.items.length})</div>` +
        receipt.items
          .map(
            (it) => `
              <div class="parsed-item-row">
                <span>${escapeHtml(it.qty > 1 ? `${it.qty}× ` : '')}${escapeHtml(it.name)}</span>
                <strong class="tabular">${escapeHtml(formatMoney(it.amount, cur))}</strong>
              </div>
            `
          )
          .join('');
    } else {
      itemsEl.style.display = 'none';
      itemsEl.innerHTML = '';
    }
  }

  // Hide edit form initially, populate its inputs
  const editForm = document.getElementById('receipt-detail-edit-form');
  if (editForm) editForm.style.display = 'none';
  document.getElementById('detail-edit-id').value = receipt.id;
  document.getElementById('detail-receipt-merchant').value = receipt.merchant || '';
  document.getElementById('detail-receipt-amount').value = Number(receipt.amount || 0).toFixed(2);
  document.getElementById('detail-receipt-date').value = receipt.date || getTodayISO();
  populateExpenseCategories(document.getElementById('detail-receipt-category'), receipt.category || 'groceries');
  document.getElementById('detail-receipt-notes').value = receipt.notes || '';
  document.getElementById('receipt-verified').checked = Boolean(receipt.verified);

  // Load image from IndexedDB or lazy-fetch from remote
  const imgWrap = document.getElementById('receipt-detail-img-wrap');
  const imgEl = document.getElementById('receipt-detail-img');
  revokeDetailUrl();
  if (imgEl) {
    imgEl.classList.remove('zoomed');
    imgEl.removeAttribute('src');
  }
  if (imgWrap) imgWrap.style.display = 'none';

  ctx.openSheet('receipt-detail-backdrop');

  if (receipt.hasThumb) {
    let blob = (await getReceiptFull(receiptId)) || (await getReceiptThumb(receiptId));
    if (!blob) {
      blob = await ctx.fetchRemoteThumb(receiptId);
    }
    if (blob && blob.size > 0 && activeDetailReceiptId === receiptId) {
      detailObjectUrl = URL.createObjectURL(blob);
      if (imgEl) imgEl.src = detailObjectUrl;
      if (imgWrap) imgWrap.style.display = 'block';
    }
  }
}

// --- Initialization & Event Wiring ---

export function initReceiptsUI(ctx) {
  document.getElementById('btn-scan-receipt')?.addEventListener('click', () => openReceiptScanner(ctx, { mode: 'photo' }));
  document.getElementById('btn-receipts-scan')?.addEventListener('click', () => openReceiptScanner(ctx, { mode: 'photo' }));
  document.getElementById('receipt-sheet-close')?.addEventListener('click', () => {
    scanSessionCounter++;
    ctx.closeSheet('receipt-sheet-backdrop');
  });

  document.getElementById('scan-mode-photo')?.addEventListener('click', () => setScanMode('photo'));
  document.getElementById('scan-mode-paste')?.addEventListener('click', () => setScanMode('paste'));

  document.getElementById('receipt-camera-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImageFileSelected(ctx, file);
    e.target.value = '';
  });

  document.getElementById('receipt-file-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImageFileSelected(ctx, file);
    e.target.value = '';
  });

  document.getElementById('btn-parse-receipt-text')?.addEventListener('click', () => {
    const raw = document.getElementById('receipt-paste-input')?.value || '';
    if (!raw.trim()) {
      ctx.showToast('Paste receipt text first');
      return;
    }
    applyParsedReceiptText(ctx, raw, { overwrite: true });
    ctx.showToast('Receipt parsed — review & save');
  });

  // Live progressive budget preview updates
  ['receipt-amount', 'receipt-budget-select', 'receipt-category', 'receipt-date'].forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener('input', () => updateLiveBudgetPreview(ctx));
    el?.addEventListener('change', () => updateLiveBudgetPreview(ctx));
  });

  // Save Receipt form
  document.getElementById('receipt-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const merchant = (document.getElementById('receipt-merchant')?.value || '').trim();
    const amountRaw = document.getElementById('receipt-amount')?.value;
    const amount = Number(amountRaw);
    const date = document.getElementById('receipt-date')?.value || getTodayISO();
    const category = document.getElementById('receipt-category')?.value || 'groceries';
    const who = document.getElementById('receipt-who')?.value || ctx.getActiveRole();
    const budgetId = document.getElementById('receipt-budget-select')?.value || null;
    const billId = document.getElementById('receipt-bill-select')?.value || null;
    const billAction = billId ? (document.getElementById('receipt-bill-action')?.value || 'partial') : 'none';
    const notes = (document.getElementById('receipt-notes')?.value || '').trim();

    if (!merchant) {
      ctx.showToast('Please enter the store or merchant name');
      return;
    }
    if (amountRaw === '' || !Number.isFinite(amount) || amount <= 0) {
      ctx.showToast('Receipt amount must be greater than 0');
      return;
    }

    if (draftMediaPromise) {
      await draftMediaPromise;
    }

    const receiptId = makeId('rcpt');
    const txId = makeId('tx');
    const now = Date.now();
    const roundedAmt = Math.round(amount * 100) / 100;
    const merchantKey = normalizeMerchantKey(merchant);
    const hasThumb = Boolean(draftMedia?.thumbBlob);
    const thumbBytes = draftMedia?.thumbBytes || 0;
    const mediaToSave = draftMedia;

    if (mediaToSave) {
      await saveReceiptMedia(receiptId, {
        fullBlob: mediaToSave.fullBlob,
        thumbBlob: mediaToSave.thumbBlob,
      });
    }

    const cur = ctx.getState().settings?.currency || 'XCG';
    const monthKey = getMonthKey(date);

    ctx.mutateState((state) => {
      state.receipts[receiptId] = {
        id: receiptId,
        txId,
        merchant,
        merchantKey,
        date,
        amount: roundedAmt,
        currency: cur,
        category,
        budgetId,
        billId: billAction === 'none' ? null : billId,
        billAction,
        who,
        notes,
        items: draftItems || [],
        rawText: draftRawText || '',
        verified: false,
        hasThumb,
        thumbBytes,
        createdAt: now,
        updatedAt: now,
        deleted: false,
      };

      state.transactions[txId] = {
        id: txId,
        type: 'expense',
        amount: roundedAmt,
        category,
        budgetId,
        billId: billAction === 'none' ? null : billId,
        receiptId,
        note: notes ? `${merchant} — ${notes}` : merchant,
        who,
        date,
        createdAt: now,
        updatedAt: now,
        deleted: false,
      };

      if (billId && billAction === 'full' && state.bills?.[billId]) {
        const bill = state.bills[billId];
        bill.paidMonths = { ...(bill.paidMonths || {}), [monthKey]: true };
        bill.paidMonthsUpdatedAt = { ...(bill.paidMonthsUpdatedAt || {}), [monthKey]: now };
        bill.updatedAt = now;
      }

      learnMerchantRule(state, {
        merchantKey,
        merchantName: merchant,
        category,
        budgetId,
        billId: billAction === 'none' ? null : billId,
        now,
      });
    }, `Saved receipt: ${merchant}`);

    if (mediaToSave?.thumbBlob) {
      ctx.syncReceiptThumb(receiptId, mediaToSave.thumbBlob);
    }

    draftMedia = null;
    ctx.closeSheet('receipt-sheet-backdrop');
  });

  // Receipts DB filters & reset
  document.getElementById('receipts-search')?.addEventListener('input', () => renderReceiptsTab(ctx));

  [
    'receipts-filter-month',
    'receipts-filter-category',
    'receipts-filter-bill',
    'receipts-filter-partner',
    'receipts-filter-verified',
    'receipts-sort',
  ].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => renderReceiptsTab(ctx));
  });

  document.getElementById('btn-reset-receipt-filters')?.addEventListener('click', () => {
    const search = document.getElementById('receipts-search');
    if (search) search.value = '';
    ['receipts-filter-month', 'receipts-filter-category', 'receipts-filter-bill', 'receipts-filter-partner', 'receipts-filter-verified'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = 'all';
    });
    const sortEl = document.getElementById('receipts-sort');
    if (sortEl) sortEl.value = 'newest';
    renderReceiptsTab(ctx);
  });

  // Receipt Detail Modal controls
  document.getElementById('receipt-detail-close')?.addEventListener('click', () => {
    activeDetailReceiptId = null;
    ctx.closeSheet('receipt-detail-backdrop');
  });

  document.getElementById('receipt-detail-img')?.addEventListener('click', (e) => {
    e.currentTarget.classList.toggle('zoomed');
  });

  document.getElementById('btn-edit-receipt')?.addEventListener('click', () => {
    const editForm = document.getElementById('receipt-detail-edit-form');
    if (!editForm) return;
    const isHidden = editForm.style.display === 'none';
    editForm.style.display = isHidden ? 'block' : 'none';
    if (isHidden) {
      document.getElementById('detail-receipt-amount')?.focus();
    }
  });

  document.getElementById('receipt-detail-edit-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('detail-edit-id').value;
    const merchant = (document.getElementById('detail-receipt-merchant').value || '').trim();
    const amountRaw = document.getElementById('detail-receipt-amount').value;
    const amount = Number(amountRaw);
    const date = document.getElementById('detail-receipt-date').value || getTodayISO();
    const category = document.getElementById('detail-receipt-category').value || 'groceries';
    const notes = (document.getElementById('detail-receipt-notes').value || '').trim();
    const verified = Boolean(document.getElementById('receipt-verified').checked);

    if (!id || !merchant) {
      ctx.showToast('Merchant name is required');
      return;
    }
    if (amountRaw === '' || !Number.isFinite(amount) || amount <= 0) {
      ctx.showToast('Receipt amount must be greater than 0');
      return;
    }

    const now = Date.now();
    const roundedAmt = Math.round(amount * 100) / 100;
    const merchantKey = normalizeMerchantKey(merchant);

    ctx.mutateState((state) => {
      const existing = state.receipts?.[id];
      if (!existing) return;
      state.receipts[id] = {
        ...existing,
        merchant,
        merchantKey,
        amount: roundedAmt,
        date,
        category,
        notes,
        verified,
        updatedAt: now,
      };
      if (existing.txId && state.transactions?.[existing.txId]) {
        state.transactions[existing.txId] = {
          ...state.transactions[existing.txId],
          amount: roundedAmt,
          date,
          category,
          note: notes ? `${merchant} — ${notes}` : merchant,
          updatedAt: now,
        };
      }
      learnMerchantRule(state, {
        merchantKey,
        merchantName: merchant,
        category,
        budgetId: existing.budgetId || null,
        billId: existing.billId || null,
        now,
      });
    }, 'Receipt updated');

    activeDetailReceiptId = null;
    ctx.closeSheet('receipt-detail-backdrop');
  });

  document.getElementById('btn-delete-receipt')?.addEventListener('click', async () => {
    const id = activeDetailReceiptId || document.getElementById('detail-edit-id')?.value;
    if (!id) return;

    const now = Date.now();
    ctx.mutateState((state) => {
      const existing = state.receipts?.[id];
      if (!existing) return;
      state.receipts[id] = { ...existing, deleted: true, updatedAt: now };
      if (existing.txId && state.transactions?.[existing.txId]) {
        state.transactions[existing.txId] = {
          ...state.transactions[existing.txId],
          deleted: true,
          updatedAt: now,
        };
      }
    }, 'Receipt deleted');

    invalidateThumbCache(id);
    await deleteReceiptMedia(id);
    activeDetailReceiptId = null;
    ctx.closeSheet('receipt-detail-backdrop');
  });
}
