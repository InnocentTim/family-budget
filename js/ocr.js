/**
 * Lazy-loaded Tesseract.js v5 receipt OCR runner with optional device-local
 * BYOK Vision API support (OpenAI / Gemini).
 *
 * - Never imports Tesseract.js on module load; dynamically imports from jsDelivr
 *   only when runReceiptOcr() is invoked without a BYOK config.
 * - Reuses a single module-level Tesseract v5 worker and auto-terminates after
 *   120 seconds of inactivity to conserve mobile RAM.
 */

const TESSERACT_CDN_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js';
const IDLE_TERMINATE_MS = 120_000;
const BYOK_TIMEOUT_MS = 30_000;

const VISION_PROMPT =
  'Transcribe all text on this receipt accurately line by line, preserving store name, date, line items with prices, subtotal, tax/OB, and grand total. Output plain text only without markdown fences or commentary.';

let tesseractModulePromise = null;
let workerInstance = null;
let workerInitPromise = null;
let workerJobChain = Promise.resolve();
let activeJobs = 0;
let idleTimer = null;
let activeProgressCallback = null;

function emitProgress(cb, status, progress) {
  if (typeof cb !== 'function') return;
  const num = Number(progress);
  const clamped = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0;
  try {
    cb({ status: String(status || ''), progress: clamped });
  } catch {
    // Never let a throwing UI callback break OCR execution
  }
}

function clearIdleTimer() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleTerminate() {
  clearIdleTimer();
  if (activeJobs > 0 || (!workerInstance && !workerInitPromise)) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (activeJobs === 0) {
      terminateOcrWorker().catch(() => {});
    }
  }, IDLE_TERMINATE_MS);
  if (typeof idleTimer?.unref === 'function') {
    idleTimer.unref();
  }
}

async function loadTesseractModule() {
  if (!tesseractModulePromise) {
    tesseractModulePromise = import(TESSERACT_CDN_URL).catch((err) => {
      // Clear cached rejection so retrying once online works without reload
      tesseractModulePromise = null;
      throw new Error(
        `Unable to load offline OCR engine (check internet connection for first-time download, or use Paste Text): ${err?.message || err}`
      );
    });
  }
  return tesseractModulePromise;
}

async function getOrCreateWorker() {
  if (workerInstance) return workerInstance;
  if (workerInitPromise) return workerInitPromise;

  const initPromise = (async () => {
    const mod = await loadTesseractModule();
    const createWorker = mod?.createWorker || mod?.default?.createWorker;
    if (typeof createWorker !== 'function') {
      throw new Error('Loaded Tesseract.js module does not export createWorker.');
    }

    // Tesseract.js v5 API: pass language and OEM=1 directly (v4 loadLanguage/initialize were removed)
    const worker = await createWorker('eng', 1, {
      logger: (msg) => {
        if (!msg) return;
        emitProgress(activeProgressCallback, msg.status || 'recognizing text', msg.progress ?? 0);
      },
    });

    // If terminateOcrWorker() was called while init was in-flight, tear down immediately
    if (workerInitPromise !== initPromise) {
      await worker.terminate?.().catch(() => {});
      throw new Error('OCR worker was terminated before initialization completed.');
    }

    workerInstance = worker;
    return worker;
  })().catch((err) => {
    if (workerInitPromise === initPromise) {
      workerInitPromise = null;
    }
    workerInstance = null;
    throw err;
  });

  workerInitPromise = initPromise;
  return initPromise;
}

function bytesToBase64(bytes) {
  const chunkSize = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice);
  }
  if (typeof globalThis.btoa === 'function') {
    return globalThis.btoa(binary);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  throw new Error('Base64 encoding is unavailable in this environment.');
}

async function sourceToBase64Image(input) {
  if (typeof input?.toDataURL === 'function') {
    const dataUrl = input.toDataURL('image/jpeg', 0.85);
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) {
      throw new Error('Failed to serialize canvas image for Vision API.');
    }
    return {
      base64: dataUrl.slice(commaIdx + 1),
      mimeType: 'image/jpeg',
    };
  }

  if (typeof input?.arrayBuffer === 'function') {
    const bytes = new Uint8Array(await input.arrayBuffer());
    const mimeType = input.type && input.type.startsWith('image/') ? input.type : 'image/jpeg';
    return {
      base64: bytesToBase64(bytes),
      mimeType,
    };
  }

  throw new TypeError('Unsupported image input for Vision OCR.');
}

async function runByokVisionOcr(ocrCanvasOrBlob, byokConfig, onProgress) {
  const provider = String(byokConfig?.provider || '').trim().toLowerCase();
  const apiKey = String(byokConfig?.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('Vision API key is missing.');
  }
  if (provider !== 'openai' && provider !== 'gemini') {
    throw new Error('Unsupported Vision API provider. Use "openai" or "gemini".');
  }

  emitProgress(onProgress, 'preparing image for vision api', 0.1);
  const { base64, mimeType } = await sourceToBase64Image(ocrCanvasOrBlob);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BYOK_TIMEOUT_MS);
  if (typeof timeoutId?.unref === 'function') {
    timeoutId.unref();
  }

  try {
    emitProgress(onProgress, 'uploading to vision api', 0.35);

    let url;
    let headers;
    let body;

    if (provider === 'openai') {
      const model = String(byokConfig.model || 'gpt-4o-mini').trim() || 'gpt-4o-mini';
      url = 'https://api.openai.com/v1/chat/completions';
      headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      };
      body = JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 1200,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: VISION_PROMPT },
              { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
            ],
          },
        ],
      });
    } else {
      const model = String(byokConfig.model || 'gemini-2.0-flash').trim() || 'gemini-2.0-flash';
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      headers = {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      };
      body = JSON.stringify({
        contents: [
          {
            parts: [
              { text: VISION_PROMPT },
              { inline_data: { mime_type: mimeType, data: base64 } },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 1200,
        },
      });
    }

    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error('Vision API request timed out. You can retry, use local OCR, or paste text.');
      }
      throw new Error('Network error contacting Vision API. Check your connection or use offline OCR.');
    }

    if (res.status === 401 || res.status === 403) {
      throw new Error('Vision API key was rejected (401/403). Check your key in Settings.');
    }
    if (res.status === 429) {
      throw new Error('Vision API rate limit reached (429). Try again shortly or use local OCR.');
    }
    if (!res.ok) {
      throw new Error(`Vision API request failed (HTTP ${res.status}).`);
    }

    emitProgress(onProgress, 'parsing vision response', 0.85);
    const data = await res.json();

    let text = '';
    if (provider === 'openai') {
      text = String(data?.choices?.[0]?.message?.content ?? '').trim();
    } else {
      const parts = data?.candidates?.[0]?.content?.parts || [];
      text = parts
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('\n')
        .trim();
    }

    emitProgress(onProgress, 'done', 1);
    return {
      text,
      confidence: text.length > 0 ? 0.92 : 0,
      engine: 'byok',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Runs receipt OCR via optional device-local BYOK Vision API or lazy-loaded Tesseract.js v5.
 * @param {HTMLCanvasElement|Blob} ocrCanvasOrBlob
 * @param {{ onProgress?: (p: { status: string, progress: number }) => void, byokConfig?: { provider: 'openai'|'gemini', apiKey: string, model?: string } }} [options]
 * @returns {Promise<{ text: string, confidence: number, engine: 'tesseract' | 'byok' }>}
 */
export async function runReceiptOcr(ocrCanvasOrBlob, { onProgress, byokConfig } = {}) {
  if (!ocrCanvasOrBlob) {
    throw new TypeError('runReceiptOcr requires an HTMLCanvasElement or Blob.');
  }

  if (byokConfig?.apiKey && String(byokConfig.apiKey).trim()) {
    return runByokVisionOcr(ocrCanvasOrBlob, byokConfig, onProgress);
  }

  clearIdleTimer();
  activeJobs += 1;

  const runJob = async () => {
    activeProgressCallback = typeof onProgress === 'function' ? onProgress : null;
    try {
      emitProgress(activeProgressCallback, 'preparing ocr engine', 0.05);
      const worker = await getOrCreateWorker();
      emitProgress(activeProgressCallback, 'reading receipt', 0.2);
      const result = await worker.recognize(ocrCanvasOrBlob);
      const text = String(result?.data?.text ?? '').trim();
      const rawConf = Number(result?.data?.confidence ?? 0);
      const normalizedConf = Number.isFinite(rawConf)
        ? Math.max(0, Math.min(1, rawConf > 1 ? rawConf / 100 : rawConf))
        : 0;
      emitProgress(activeProgressCallback, 'done', 1);
      return {
        text,
        confidence: text.length > 0 ? normalizedConf : 0,
        engine: 'tesseract',
      };
    } finally {
      activeProgressCallback = null;
      activeJobs = Math.max(0, activeJobs - 1);
      scheduleIdleTerminate();
    }
  };

  const jobPromise = workerJobChain.then(runJob, runJob);
  workerJobChain = jobPromise.catch(() => {});
  return jobPromise;
}

/**
 * Terminates the cached Tesseract.js worker (if initialized or initializing) and clears the idle timer.
 * Safe to call repeatedly or when idle/busy.
 * @returns {Promise<void>}
 */
export async function terminateOcrWorker() {
  clearIdleTimer();
  const worker = workerInstance;
  const pendingInit = workerInitPromise;
  workerInstance = null;
  workerInitPromise = null;
  activeProgressCallback = null;

  if (worker) {
    try {
      await worker.terminate();
    } catch {
      // Ignore termination errors on already-closed workers
    }
    return;
  }

  if (pendingInit) {
    try {
      const created = await pendingInit;
      await created?.terminate?.();
    } catch {
      // Init either failed or self-terminated via the race check
    }
  }
}
