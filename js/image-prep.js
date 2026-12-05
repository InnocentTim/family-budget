/**
 * Single-decode, EXIF-safe Canvas receipt image preprocessing pipeline.
 * Produces three outputs from a single image decode:
 *  - ocrCanvas: maxWidth 1400px grayscale + 2nd-98th percentile contrast stretch
 *  - fullBlob:  maxWidth 1200px JPEG (q=0.78) for local IndexedDB archive
 *  - thumbBlob: max 360x640px JPEG (q=0.60) for E2E-encrypted couple sync
 *
 * Always encodes as 'image/jpeg' (NEVER 'image/webp' due to iOS Safari PNG fallback).
 */

const OCR_MAX_WIDTH = 1400;
const FULL_MAX_WIDTH = 1200;
const FULL_JPEG_QUALITY = 0.78;
const THUMB_MAX_WIDTH = 360;
const THUMB_MAX_HEIGHT = 640;
const THUMB_JPEG_QUALITY = 0.60;
const JPEG_MIME = 'image/jpeg';

/**
 * Promisified wrapper around HTMLCanvasElement.toBlob().
 * @param {HTMLCanvasElement} canvas
 * @param {string} [mimeType='image/jpeg']
 * @param {number} [quality=0.78]
 * @returns {Promise<Blob>}
 */
export function canvasToBlob(canvas, mimeType = JPEG_MIME, quality = FULL_JPEG_QUALITY) {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      reject(new TypeError('canvasToBlob requires a valid HTMLCanvasElement.'));
      return;
    }
    try {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error(`Failed to encode image as ${mimeType}.`));
          }
        },
        mimeType,
        quality
      );
    } catch (err) {
      reject(err);
    }
  });
}

function fitDimensions(srcWidth, srcHeight, maxWidth, maxHeight = Infinity) {
  const scaleW = srcWidth > maxWidth ? maxWidth / srcWidth : 1;
  const scaleH = srcHeight > maxHeight ? maxHeight / srcHeight : 1;
  const scale = Math.min(1, scaleW, scaleH);
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function drawResizedCanvas(source, targetWidth, targetHeight, { willReadFrequently = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d', willReadFrequently ? { willReadFrequently: true } : undefined);
  if (!ctx) {
    throw new Error('2D canvas context is unavailable.');
  }
  // White backdrop prevents transparent PNGs/screenshots turning black in JPEG/grayscale
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
  return { canvas, ctx };
}

function applyGrayscaleContrastStretch(ctx, width, height) {
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const totalPixels = width * height;
  if (totalPixels === 0) return;

  // Pass 1: BT.601 luminance + 256-bin histogram (reuse red channel temporarily)
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    const clamped = lum < 0 ? 0 : lum > 255 ? 255 : lum;
    data[i] = clamped;
    hist[clamped]++;
  }

  // Compute 2nd and 98th luminance percentiles (p2, p98)
  const lowTarget = Math.max(1, Math.floor(totalPixels * 0.02));
  const highTarget = Math.max(1, Math.ceil(totalPixels * 0.98));
  let p2 = 0;
  let p98 = 255;
  let cum = 0;
  let foundLow = false;

  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (!foundLow && cum >= lowTarget) {
      p2 = v;
      foundLow = true;
    }
    if (cum >= highTarget) {
      p98 = v;
      break;
    }
  }

  // Pass 2: Contrast stretch via 256-entry LUT (safe for flat/uniform images)
  const range = p98 - p2;
  if (range > 0) {
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const stretched = ((v - p2) * 255) / range;
      lut[v] = stretched <= 0 ? 0 : stretched >= 255 ? 255 : Math.round(stretched);
    }
    for (let i = 0; i < data.length; i += 4) {
      const out = lut[data[i]];
      data[i] = out;
      data[i + 1] = out;
      data[i + 2] = out;
      data[i + 3] = 255;
    }
  } else {
    for (let i = 0; i < data.length; i += 4) {
      const out = data[i];
      data[i + 1] = out;
      data[i + 2] = out;
      data[i + 3] = 255;
    }
  }

  ctx.putImageData(imageData, 0, 0);
}

async function decodeImageSource(file) {
  // Primary path: createImageBitmap honors EXIF orientation natively in modern browsers
  if (typeof globalThis.createImageBitmap === 'function') {
    try {
      const bitmap = await globalThis.createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          try {
            bitmap.close?.();
          } catch {
            // Ignore close errors
          }
        },
      };
    } catch {
      // Fall through to URL.createObjectURL + Image fallback
    }
  }

  if (typeof URL?.createObjectURL !== 'function' || typeof Image !== 'function') {
    throw new Error('Image decoding is unavailable in this environment.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode receipt image. The file may be corrupted.'));
      el.src = objectUrl;
    });

    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke errors
        }
      },
    };
  } catch (err) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Ignore revoke errors
    }
    throw err;
  }
}

/**
 * Decodes a receipt image file once and produces OCR canvas + local archive & synced thumbnail blobs.
 * @param {File|Blob} file
 * @returns {Promise<{ ocrCanvas: HTMLCanvasElement, fullBlob: Blob, thumbBlob: Blob, thumbBytes: number, width: number, height: number }>}
 */
export async function prepareReceiptImage(file) {
  if (!file || typeof file !== 'object' || typeof file.size !== 'number' || typeof file.slice !== 'function') {
    throw new TypeError('prepareReceiptImage requires a valid File or Blob.');
  }
  if (file.size === 0) {
    throw new Error('Receipt image file is empty.');
  }
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error(`Unsupported file type "${file.type}". Please select an image.`);
  }

  const decoded = await decodeImageSource(file);
  try {
    const { source, width, height } = decoded;
    if (!width || !height || width <= 0 || height <= 0) {
      throw new Error('Decoded receipt image has invalid dimensions.');
    }

    // 1. OCR Canvas: maxWidth 1400px, luminance grayscale + 2nd-98th percentile contrast stretch
    const ocrDims = fitDimensions(width, height, OCR_MAX_WIDTH);
    const { canvas: ocrCanvas, ctx: ocrCtx } = drawResizedCanvas(source, ocrDims.width, ocrDims.height, {
      willReadFrequently: true,
    });
    applyGrayscaleContrastStretch(ocrCtx, ocrDims.width, ocrDims.height);

    // 2. Full local archive JPEG: maxWidth 1200px, q=0.78
    const fullDims = fitDimensions(width, height, FULL_MAX_WIDTH);
    const { canvas: fullCanvas } = drawResizedCanvas(source, fullDims.width, fullDims.height);
    let fullBlob;
    try {
      fullBlob = await canvasToBlob(fullCanvas, JPEG_MIME, FULL_JPEG_QUALITY);
    } finally {
      fullCanvas.width = 0;
      fullCanvas.height = 0;
    }

    // 3. Synced thumbnail JPEG: max 360x640px, q=0.60 (never image/webp)
    const thumbDims = fitDimensions(width, height, THUMB_MAX_WIDTH, THUMB_MAX_HEIGHT);
    const { canvas: thumbCanvas } = drawResizedCanvas(source, thumbDims.width, thumbDims.height);
    let thumbBlob;
    try {
      thumbBlob = await canvasToBlob(thumbCanvas, JPEG_MIME, THUMB_JPEG_QUALITY);
    } finally {
      thumbCanvas.width = 0;
      thumbCanvas.height = 0;
    }

    return {
      ocrCanvas,
      fullBlob,
      thumbBlob,
      thumbBytes: thumbBlob.size,
      width,
      height,
    };
  } finally {
    decoded.cleanup();
  }
}
