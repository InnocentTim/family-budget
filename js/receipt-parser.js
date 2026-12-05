/**
 * Pure JavaScript, zero-DOM Curaçao / XCG / EN / NL / PAP receipt parser.
 * 100% Node unit-testable with zero browser dependencies.
 */

export const CURACAO_MERCHANTS = [
  { key: 'centrum', canonical: 'Centrum Supermarkt', defaultCategory: 'groceries', pattern: /\bcentrum\b/i },
  { key: 'mangusa', canonical: 'Mangusa', defaultCategory: 'groceries', pattern: /\bmangusa\b/i },
  { key: 'vreugdenhil', canonical: 'Vreugdenhil Supermarket', defaultCategory: 'groceries', pattern: /\bvreugdenhil\b/i },
  { key: 'esperamos', canonical: 'Esperamos Supermarket', defaultCategory: 'groceries', pattern: /\besperamos\b/i },
  { key: 'carrefour', canonical: 'Carrefour Market', defaultCategory: 'groceries', pattern: /\bcarrefour\b/i },
  { key: 'vandentweel', canonical: 'Van den Tweel', defaultCategory: 'groceries', pattern: /\bvan\s*den\s*tweel\b/i },
  { key: 'goisco', canonical: 'Goisco', defaultCategory: 'groceries', pattern: /\bgoisco\b/i },
  { key: 'costuless', canonical: 'Cost-U-Less', defaultCategory: 'groceries', pattern: /\bcost[\s-]*u[\s-]*less\b/i },
  { key: 'lunapark', canonical: 'Luna Park', defaultCategory: 'groceries', pattern: /\bluna\s*park\b/i },
  { key: 'bonbini', canonical: 'Bon Bini Supermarket', defaultCategory: 'groceries', pattern: /\bbon\s*bini\b/i },
  { key: 'panaderia', canonical: 'Panaderia', defaultCategory: 'groceries', pattern: /\bpanaderia\b|\bbakkerij\b/i, preserveBranch: true },
  { key: 'aqualectra', canonical: 'Aqualectra', defaultCategory: 'bills', pattern: /\baqualectra\b/i },
  { key: 'pagatinu', canonical: 'Pagatinu', defaultCategory: 'bills', pattern: /\bpagatinu\b/i },
  { key: 'flow', canonical: 'Flow', defaultCategory: 'bills', pattern: /\bflow\b|\buts\b/i },
  { key: 'digicel', canonical: 'Digicel', defaultCategory: 'bills', pattern: /\bdigicel\b/i },
  { key: 'selikor', canonical: 'Selikor', defaultCategory: 'bills', pattern: /\bselikor\b/i },
  { key: 'ennia', canonical: 'Ennia', defaultCategory: 'bills', pattern: /\bennia\b/i },
  { key: 'fatum', canonical: 'Fatum', defaultCategory: 'bills', pattern: /\bfatum\b|\bguardian\s*group\b/i },
  { key: 'nagico', canonical: 'Nagico', defaultCategory: 'bills', pattern: /\bnagico\b/i },
  { key: 'omni', canonical: 'Omni', defaultCategory: 'debt', pattern: /\bomni\b/i },
  { key: 'botika', canonical: 'Botika', defaultCategory: 'health', pattern: /\bbotika\b|\bapotheek\b/i, preserveBranch: true },
  { key: 'farmacia', canonical: 'Farmacia', defaultCategory: 'health', pattern: /\bfarmacia\b/i, preserveBranch: true },
  { key: 'shell', canonical: 'Shell', defaultCategory: 'fuel', pattern: /\bshell\b/i },
  { key: 'curoil', canonical: 'Curoil', defaultCategory: 'fuel', pattern: /\bcuroil\b/i },
  { key: 'vanddis', canonical: 'Vanddis', defaultCategory: 'fuel', pattern: /\bvanddis\b/i },
  { key: 'kooyman', canonical: 'Kooyman', defaultCategory: 'household', pattern: /\bkooyman\b/i },
  { key: 'buildingdepot', canonical: 'Building Depot', defaultCategory: 'household', pattern: /\bbuilding\s*depot\b/i },
  { key: 'doitcenter', canonical: 'Do It Center', defaultCategory: 'household', pattern: /\bdo\s*it\s*center\b/i },
  { key: 'babyworld', canonical: 'Baby World', defaultCategory: 'kids', pattern: /\bbaby\s*world\b/i },
  { key: 'kfc', canonical: 'KFC', defaultCategory: 'dining', pattern: /\bkfc\b|\bkentucky\s*fried\b/i },
  { key: 'mcdonalds', canonical: "McDonald's", defaultCategory: 'dining', pattern: /\bmcdonald/i },
  { key: 'subway', canonical: 'Subway', defaultCategory: 'dining', pattern: /\bsubway\b/i },
  { key: 'pizzahut', canonical: 'Pizza Hut', defaultCategory: 'dining', pattern: /\bpizza\s*hut\b/i },
  { key: 'dominos', canonical: "Domino's", defaultCategory: 'dining', pattern: /\bdomino'?s\b/i },
  { key: 'trukipan', canonical: 'Truki Pan', defaultCategory: 'dining', pattern: /\btruki\s*pan\b|\btruk'?i\s*pan\b/i },
];

const MONTH_NAME_MAP = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2,
  mar: 3, mrt: 3, maart: 3, march: 3,
  apr: 4, april: 4,
  may: 5, mei: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  aug: 8, augustus: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, okt: 10, oktober: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const CURRENCY_PREFIX_RE = /^(?:XCG|ANG|NAf\.?|NAF\.?|NAƒ|Cg\.?|CG\.?|USD|US\$|fl\.?|ƒ|\$|€)\s*/i;
const CURRENCY_SUFFIX_RE = /\s*(?:XCG|ANG|NAf\.?|NAF\.?|NAƒ|Cg\.?|CG\.?|USD|US\$|fl\.?|ƒ|\$|€)$/i;
const CURRENCY_TOKEN_ONLY_RE = /^(?:XCG|ANG|NAf\.?|NAF\.?|NAƒ|Cg\.?|CG\.?|USD|US\$|fl\.?|ƒ|\$|€)$/i;
const NEG_CURRENCY_TOKEN_ONLY_RE = /^-(?:XCG|ANG|NAf\.?|NAF\.?|NAƒ|Cg\.?|CG\.?|USD|US\$|fl\.?|ƒ|\$|€)$/i;

const CURACAO_CURRENCY_RE = /\b(?:XCG|ANG|NAF|CG)\b|NAƒ|NAf\.?|ƒ|\bfl\.?\s*\d/i;
const USD_CURRENCY_RE = /\bUSD\b|US\$|\$\s*\d/i;

const CHANGE_TRAP_RE = /\b(change|wisselgeld|terug|kambio|cambio|wissel|retour)\b/i;
const CASH_TRAP_RE = /\b(cash|kontant|contant|tendered|betaald|ontvangen|received|gegeven)\b/i;
const DISCOUNT_TRAP_RE = /\b(discount|korting|descuento|savings|bespaard|coupon|bonus)\b/i;
const COUNT_LOYALTY_TRAP_RE = /\b(fun\s*miles|punten|points|items?\s*count|aantal\s*artikelen|totaal\s*artikelen|total\s*items|total\s*qty|aantal\s*stuks|aantal|artikelen|stuks|qty|pcs)\b/i;
const METADATA_LINE_RE = /\b(?:(?:crib|kvk|tel|fax|auth|term|batch|kassa|cashier|cassiere)\b|(?:bon|ref|trans(?:actie)?|receipt|invoice|order)\s*#|(?:b\.?t\.?w\.?|o\.?b\.?)[\s-]*(?:nr(?:\.(?![a-zA-Z])|\b)|nummer\b|no(?:\.(?![a-zA-Z])|\b)|id\b)|(?:vat|tax)[\s-]*(?:nr(?:\.(?![a-zA-Z])|\b)|no(?:\.(?![a-zA-Z])|\b)|number\b|id\b))/i;
const FOOTER_LINE_RE = /\b(dank\s*u|bedankt|thank\s*you|masha\s*danki|welkom|welcome|tot\s*ziens|have\s*a\s*nice|copy|kopie|klantbon)\b/i;
const ADDRESS_HEADER_SKIP_RE = /\b(kaya|weg\s*naar|p\.?o\.?\s*box|willemstad|curacao|curaçao|tel|fax|crib|kvk|bon|kassa|receipt|www\.|http|@)\b/i;

const SUBTOTAL_RE = /\b(?:sub[\s-]?totaal\b|sub[\s-]?total\b|subtot\b|netto\b|excl\.?\s*(?:o\.?b(?:\.(?![a-zA-Z])|\b)|b\.?t\.?w(?:\.(?![a-zA-Z])|\b)|tax\b))/i;
const TAX_RE = /\b(?:o\.?b(?:\.(?![a-zA-Z])|\b)(?:\s*\d{1,2}(?:[.,]\d+)?\s*%)?|omzetbelasting\b|b\.?t\.?w(?:\.(?![a-zA-Z])|\b)(?:\s*\d{1,2}(?:[.,]\d+)?\s*%)?|sales\s*tax\b|tax\b|vat\b|impuesto\b)/i;
const TAX_SUMMARY_RE = /\b(?:totaal|total)\s+(?:o\.?b(?:\.(?![a-zA-Z])|\b)|omzetbelasting\b|b\.?t\.?w(?:\.(?![a-zA-Z])|\b)|sales\s*tax\b|tax\b|vat\b|impuesto\b)|\b(?:o\.?b\.?|omzetbelasting|b\.?t\.?w\.?|sales\s*tax|tax|vat|impuesto)\s+(?:totaal|total)\b/i;
const TOTAL_INCL_RE = /\b(?:totaal|total)\b.*\b(?:incl(?:\.(?![a-zA-Z])|\b)|inclusief\b|including\b)|\b(?:incl(?:\.(?![a-zA-Z])|\b)|inclusief\b).*\b(?:totaal|total)\b/i;
const STRONG_TOTAL_RE = /\b(?:grand\s*total\b|totaal\s*te\s*betalen\b|te\s*betalen\b|total\s*due\b|amount\s*due\b|balance\s*due\b|total\s*to\s*pay\b|totaal\s*incl(?:\.(?![a-zA-Z])|\b)|totaal\b|total\b)/i;
const PAYMENT_LINE_RE = /\b(pin|debit|maestro|visa|mastercard|card\s*payment|eftpos|kompa\s*leon|contactless)\b/i;
const EQUIV_LINE_RE = /\bequiv(?:alent)?\b/i;
const USD_EQUIV_RE = /\b(equiv(?:alent)?|usd|us\$)\b|\$/i;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function getTodayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isValidISODate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function formatISODate(y, m, d) {
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Normalizes a merchant name to a lowercase alphanumeric key (accent-stripped).
 * @param {string} name
 * @returns {string}
 */
export function normalizeMerchantKey(name) {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Parses a single monetary token into a rounded number, or null if non-monetary.
 * Handles Curaçao/USD currencies, EU/US decimals, Dutch dash-cents (`45,-`),
 * and scoped OCR digit typos (`O/o->0`, `I/l->1`, `S->5`).
 *
 * @param {string|number} token
 * @param {{ allowNegative?: boolean }} [options]
 * @returns {number|null}
 */
export function parseAmountToken(token, { allowNegative = false } = {}) {
  if (typeof token === 'number') {
    if (!Number.isFinite(token)) return null;
    if (!allowNegative && token < 0) return null;
    if (Math.abs(token) > 999999.99) return null;
    return round2(token);
  }

  if (typeof token !== 'string') return null;
  let s = token.trim();
  if (!s) return null;

  // Early non-monetary rejections
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(s)) return null;
  if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(s)) return null;
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s)) return null;
  if (/%$/.test(s)) return null;
  if (/^(?:\+599|599|\(599\)|tel|fax)/i.test(s)) return null;
  if (/^\d{3,4}-\d{4}$/.test(s)) return null;
  if (/^\d{7,}$/.test(s)) return null;

  // Strip trailing POS tax flags first
  s = s.replace(/\s+[ABET*]$/, '').trim();
  if (!s) return null;

  // Detect leading `-` BEFORE currency prefix (e.g. `-$5.00`, `-XCG 1,50`, `- XCG 1,50`)
  let isNeg = false;
  if (s.startsWith('-')) {
    isNeg = true;
    s = s.slice(1).trim();
  }

  // Strip currency prefix, then detect leading `-` AFTER currency prefix (e.g. `XCG -1,50`, `$ -5.00`)
  s = s.replace(CURRENCY_PREFIX_RE, '').trim();
  if (s.startsWith('-')) {
    if (isNeg) return null;
    isNeg = true;
    s = s.slice(1).trim();
  }

  // Strip currency suffix
  s = s.replace(CURRENCY_SUFFIX_RE, '').trim();
  if (!s) return null;

  // Normalize Dutch/Curaçao dash-cents (`45,-`, `120,--`) before trailing minus detection
  s = s.replace(/[.,]\s*[-–—]{1,2}$/, '.00');

  // Detect POS trailing `-` (e.g. `1,50-`, `XCG 1,50-`)
  if (s.endsWith('-')) {
    if (isNeg) return null;
    isNeg = true;
    s = s.slice(0, -1).trim();
  }
  if (isNeg && !allowNegative) return null;
  if (!s) return null;

  // Scoped OCR digit-typo repair (only when at least one real digit is present)
  if (!/\d/.test(s)) return null;
  if (/[^0-9.,\sOoIlS]/.test(s)) return null;
  if (/[OoIlS]{3,}/.test(s)) return null;

  s = s
    .replace(/[Oo]/g, '0')
    .replace(/[Il]/g, '1')
    .replace(/S/g, '5')
    .replace(/\s*([.,])\s*/g, '$1')
    .replace(/\s+/g, '');

  if (!/^\d+(?:[.,]\d+)*$/.test(s)) return null;

  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  let normalized = s;

  if (hasDot && hasComma) {
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastComma > lastDot) {
      // EU format: 1.234,56
      const intPart = s.slice(0, lastComma);
      const decPart = s.slice(lastComma + 1);
      if (decPart.length < 1 || decPart.length > 2) return null;
      if (!/^\d{1,3}(?:\.\d{3})+$/.test(intPart)) return null;
      normalized = `${intPart.replace(/\./g, '')}.${decPart}`;
    } else {
      // US format: 1,234.56
      const intPart = s.slice(0, lastDot);
      const decPart = s.slice(lastDot + 1);
      if (decPart.length < 1 || decPart.length > 2) return null;
      if (!/^\d{1,3}(?:,\d{3})+$/.test(intPart)) return null;
      normalized = `${intPart.replace(/,/g, '')}.${decPart}`;
    }
  } else if (hasComma) {
    const parts = s.split(',');
    if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
      normalized = `${parts[0]}.${parts[1]}`;
    } else if (/^\d{1,3}(?:,\d{3})+$/.test(s)) {
      normalized = s.replace(/,/g, '');
    } else {
      return null;
    }
  } else if (hasDot) {
    const parts = s.split('.');
    if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
      normalized = s;
    } else if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) {
      normalized = s.replace(/\./g, '');
    } else if (parts.length > 2 && parts[parts.length - 1].length === 2) {
      const intPart = parts.slice(0, -1).join('.');
      if (!/^\d{1,3}(?:\.\d{3})+$/.test(intPart)) return null;
      normalized = `${intPart.replace(/\./g, '')}.${parts[parts.length - 1]}`;
    } else {
      return null;
    }
  } else {
    // Bare integer without separator
    if (s.length > 6) return null;
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || num > 999999.99) return null;
  return round2(isNeg ? -num : num);
}

function hasMonetaryFormatting(rawToken) {
  const withoutLeadingMinus = rawToken.replace(/^-\s*/, '');
  return /[.,]/.test(rawToken) || CURRENCY_PREFIX_RE.test(withoutLeadingMinus) || CURRENCY_SUFFIX_RE.test(rawToken);
}

function extractRightmostAmount(line, { allowNegative = false, requireMonetary = false } = {}) {
  if (!line) return null;
  // Strip trailing single-character POS tax flag (e.g. `12,50 A` or `14,95 *`)
  const cleaned = line.replace(/\s+[A-Z*]$/, '').trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  for (let i = tokens.length - 1; i >= 0; i--) {
    const tok = tokens[i];

    // Try joined detached minus + currency + token (e.g. `-` + `XCG` + `1,50`) when allowNegative is enabled
    if (allowNegative && i >= 2 && tokens[i - 2] === '-' && CURRENCY_TOKEN_ONLY_RE.test(tokens[i - 1])) {
      const joined = `- ${tokens[i - 1]} ${tok}`;
      const val = parseAmountToken(joined, { allowNegative: true });
      if (val !== null) {
        if (!requireMonetary || hasMonetaryFormatting(joined)) {
          return { value: val, startIndex: i - 2, endIndex: i, raw: joined };
        }
      }
    }

    // Try joined negative-currency + token (e.g. `-XCG` + `1,50` or `-NAf` + `2,50`)
    if (i > 0 && NEG_CURRENCY_TOKEN_ONLY_RE.test(tokens[i - 1])) {
      const joined = `${tokens[i - 1]} ${tok}`;
      const val = parseAmountToken(joined, { allowNegative });
      if (val !== null) {
        if (!requireMonetary || hasMonetaryFormatting(joined)) {
          return { value: val, startIndex: i - 1, endIndex: i, raw: joined };
        }
      }
      if (!allowNegative && parseAmountToken(joined, { allowNegative: true }) !== null) {
        i -= 1;
        continue;
      }
    }

    // Try joined `currency + token` (e.g. `XCG` + `45.50` or `NAf.` + `45,-`)
    if (i > 0 && CURRENCY_TOKEN_ONLY_RE.test(tokens[i - 1])) {
      const joined = `${tokens[i - 1]} ${tok}`;
      const val = parseAmountToken(joined, { allowNegative });
      if (val !== null) {
        if (!requireMonetary || hasMonetaryFormatting(joined)) {
          return { value: val, startIndex: i - 1, endIndex: i, raw: joined };
        }
      }
    }

    // Try split decimal like `12 . 50` or `12 , 50`
    if (i >= 2 && (tokens[i - 1] === '.' || tokens[i - 1] === ',')) {
      const joined = `${tokens[i - 2]}${tokens[i - 1]}${tok}`;
      const val = parseAmountToken(joined, { allowNegative });
      if (val !== null) {
        return { value: val, startIndex: i - 2, endIndex: i, raw: joined };
      }
    }

    // Try detached leading minus sign (e.g. `-` + `2,50`) when allowNegative is enabled
    if (allowNegative && i > 0 && tokens[i - 1] === '-') {
      const joined = `-${tok}`;
      const val = parseAmountToken(joined, { allowNegative: true });
      if (val !== null) {
        if (!requireMonetary || hasMonetaryFormatting(tok)) {
          return { value: val, startIndex: i - 1, endIndex: i, raw: joined };
        }
      }
    }

    const val = parseAmountToken(tok, { allowNegative });
    if (val !== null) {
      if (!requireMonetary || hasMonetaryFormatting(tok)) {
        return { value: val, startIndex: i, endIndex: i, raw: tok };
      }
    }
  }

  return null;
}

function isTrapLine(line) {
  if (CHANGE_TRAP_RE.test(line)) return true;
  if (DISCOUNT_TRAP_RE.test(line)) return true;
  if (COUNT_LOYALTY_TRAP_RE.test(line)) return true;
  if (CASH_TRAP_RE.test(line) && !/\bte\s+betalen\b/i.test(line)) return true;
  return false;
}

function isSeparatorLine(line) {
  return /^[-=_*#~.:\s]{3,}$/.test(line);
}

function looksLikeDateLine(line) {
  return (
    /\b20\d{2}[/.-]\d{1,2}[/.-]\d{1,2}\b/.test(line) ||
    /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/.test(line) ||
    /\b\d{1,2}[\s.-]+(?:jan|feb|mar|mrt|apr|may|mei|jun|jul|aug|sep|sept|oct|okt|nov|dec)[a-z]*\.?[\s,-]+20\d{2}\b/i.test(line)
  );
}

function extractDate(lines, fallbackDate) {
  for (const line of lines) {
    // 1. ISO YYYY-MM-DD
    const isoMatch = line.match(/\b(20\d{2})[/.-](\d{1,2})[/.-](\d{1,2})\b/);
    if (isoMatch) {
      const formatted = formatISODate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
      if (formatted) return { date: formatted, dateSource: 'parsed' };
    }

    // 2a. Named Month: DD MMM YYYY (EN/NL)
    const dmyNamed = line.match(/\b(\d{1,2})[\s.-]+([a-z]{3,9})\.?[\s,-]+(20\d{2})\b/i);
    if (dmyNamed) {
      const mKey = dmyNamed[2].toLowerCase();
      const month = Object.prototype.hasOwnProperty.call(MONTH_NAME_MAP, mKey) ? MONTH_NAME_MAP[mKey] : null;
      if (month) {
        const formatted = formatISODate(Number(dmyNamed[3]), month, Number(dmyNamed[1]));
        if (formatted) return { date: formatted, dateSource: 'parsed' };
      }
    }

    // 2b. Named Month: MMM DD, YYYY
    const mdyNamed = line.match(/\b([a-z]{3,9})\.?[\s-]+(\d{1,2}),?[\s-]+(20\d{2})\b/i);
    if (mdyNamed) {
      const mKey = mdyNamed[1].toLowerCase();
      const month = Object.prototype.hasOwnProperty.call(MONTH_NAME_MAP, mKey) ? MONTH_NAME_MAP[mKey] : null;
      if (month) {
        const formatted = formatISODate(Number(mdyNamed[3]), month, Number(mdyNamed[2]));
        if (formatted) return { date: formatted, dateSource: 'parsed' };
      }
    }

    // 3. Numeric DD-MM-YYYY / DD/MM/YYYY / DD.MM.YYYY / DD-MM-YY
    const numMatch = line.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/);
    if (numMatch) {
      const p1 = Number(numMatch[1]);
      const p2 = Number(numMatch[2]);
      let y = Number(numMatch[3]);
      if (y < 100) y += 2000;

      // Prefer DD-MM-YYYY (Curaçao/Dutch convention) unless p1 <= 12 && p2 > 12 (MM/DD/YYYY)
      let formatted = null;
      if (p1 <= 12 && p2 > 12 && p2 <= 31) {
        formatted = formatISODate(y, p1, p2);
      } else {
        formatted = formatISODate(y, p2, p1);
      }
      if (formatted) return { date: formatted, dateSource: 'parsed' };
    }
  }

  const fallback = isValidISODate(fallbackDate) ? fallbackDate : getTodayISO();
  return { date: fallback, dateSource: 'fallback' };
}

function extractMerchant(lines, fullText) {
  const topLines = lines.slice(0, 8);

  // Pass 1: Match Curaçao merchant dictionary in top 8 lines first
  for (let idx = 0; idx < topLines.length; idx++) {
    const line = topLines[idx];
    for (const entry of CURACAO_MERCHANTS) {
      if (entry.pattern.test(line)) {
        const cleanHeader = line.replace(/\s+/g, ' ').trim();
        const useBranch =
          entry.preserveBranch &&
          cleanHeader.length <= 40 &&
          !looksLikeDateLine(cleanHeader) &&
          extractRightmostAmount(cleanHeader, { requireMonetary: true }) === null;
        const merchant = useBranch ? cleanHeader : entry.canonical;
        const merchantKey = useBranch ? normalizeMerchantKey(merchant) : entry.key;
        return {
          merchant,
          merchantKey,
          merchantSource: 'dictionary',
          dictionaryCategory: entry.defaultCategory,
          merchantLineIndex: idx,
        };
      }
    }
  }

  // Pass 2: Match Curaçao merchant dictionary anywhere in full text
  for (const entry of CURACAO_MERCHANTS) {
    if (entry.pattern.test(fullText)) {
      return {
        merchant: entry.canonical,
        merchantKey: entry.key,
        merchantSource: 'dictionary',
        dictionaryCategory: entry.defaultCategory,
        merchantLineIndex: -1,
      };
    }
  }

  // Pass 3: Header fallback from top 5 lines
  const headerCandidates = lines.slice(0, 5);
  for (let idx = 0; idx < headerCandidates.length; idx++) {
    const line = headerCandidates[idx];
    if (isSeparatorLine(line)) continue;
    if (looksLikeDateLine(line)) continue;
    if (ADDRESS_HEADER_SKIP_RE.test(line)) continue;
    if (METADATA_LINE_RE.test(line)) continue;
    if (STRONG_TOTAL_RE.test(line) || SUBTOTAL_RE.test(line) || TAX_RE.test(line) || PAYMENT_LINE_RE.test(line)) continue;
    if (extractRightmostAmount(line, { requireMonetary: true }) !== null) continue;
    if (!/[a-zA-Z]{2,}/.test(line)) continue;

    const cleaned = line.replace(/\s+/g, ' ').trim();
    const key = normalizeMerchantKey(cleaned);
    if (key.length >= 2) {
      return {
        merchant: cleaned,
        merchantKey: key,
        merchantSource: 'header',
        dictionaryCategory: null,
        merchantLineIndex: idx,
      };
    }
  }

  return {
    merchant: '',
    merchantKey: '',
    merchantSource: 'none',
    dictionaryCategory: null,
    merchantLineIndex: -1,
  };
}

function extractLineItems(lines, { merchantLineIndex, total, currency }) {
  const items = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === merchantLineIndex) continue;
    if (isSeparatorLine(line)) continue;
    if (looksLikeDateLine(line)) continue;
    if (METADATA_LINE_RE.test(line)) continue;
    if (FOOTER_LINE_RE.test(line)) continue;
    if (isTrapLine(line)) continue;
    if (SUBTOTAL_RE.test(line)) continue;
    if (TAX_RE.test(line)) continue;
    if (STRONG_TOTAL_RE.test(line)) continue;
    if (PAYMENT_LINE_RE.test(line)) continue;
    if (currency === 'XCG' && USD_EQUIV_RE.test(line) && !CURACAO_CURRENCY_RE.test(line)) continue;

    const cleaned = line.replace(/\s+[A-Z*]$/, '').trim();
    const tokens = cleaned.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;

    // Require monetary formatting (decimal, dash-cents, or currency) for line-item amounts.
    // Parse with allowNegative: true so lines ending in a trailing-minus/leading-minus discount
    // (e.g. `ACTIE 1.50 2,50-` or `PROMO 1.50 -2.50`) are detected as negative credits and skipped
    // rather than scanning leftward to extract an earlier positive number.
    const amountInfo = extractRightmostAmount(cleaned, { allowNegative: true, requireMonetary: true });
    if (!amountInfo || amountInfo.value <= 0) continue;
    if (total !== null && amountInfo.value > total + 0.01) continue;

    const descTokens = tokens.slice(0, amountInfo.startIndex);
    let desc = descTokens.join(' ').trim();
    if (!desc) continue;

    let qty = 1;

    // Inline math suffix: `Melk 1L 2 x 5,95 =` or `Item 3 * 2.50`
    const inlineMath = desc.match(/^(.*?)\s+(\d{1,2})\s*[xX*×]\s*(?:[A-Za-z$ƒ.]+\s*)?[\d.,OoIlS]+(?:\s*=)?$/);
    if (inlineMath) {
      const q = Number(inlineMath[2]);
      if (q >= 1 && q <= 50 && inlineMath[1].trim().length >= 2) {
        qty = q;
        desc = inlineMath[1].trim();
      }
    } else {
      // Leading `2x Item` / `2 x Item` / `2*Item`
      const leadingX = desc.match(/^(\d{1,2})\s*[xX*×]\s*(.+)$/);
      if (leadingX) {
        const q = Number(leadingX[1]);
        if (q >= 1 && q <= 50) {
          qty = q;
          desc = leadingX[2].trim();
        }
      } else {
        // Leading `2 Milk @ 3.50` or `3 Pastechi`
        const leadingNum = desc.match(/^(\d{1,2})\s+([A-Za-z].+)$/);
        if (leadingNum) {
          const q = Number(leadingNum[1]);
          if (q >= 1 && q <= 50) {
            qty = q;
            desc = leadingNum[2].trim();
          }
        }
      }
    }

    // Strip inline `@ 3.50` unit price suffix
    desc = desc.replace(/\s*@\s*(?:[A-Za-z$ƒ.]+\s*)?[\d.,OoIlS]+$/, '');
    // Clean trailing dots, dashes, equals, or stray currency words
    desc = desc.replace(/[\s.=:-]+$/, '').replace(CURRENCY_SUFFIX_RE, '').replace(/\s+/g, ' ').trim();

    if (desc.length < 2 || !/[a-zA-Z]{2,}/.test(desc)) continue;
    if (ADDRESS_HEADER_SKIP_RE.test(desc)) continue;

    items.push({
      name: desc,
      qty,
      amount: amountInfo.value,
    });
  }

  return items;
}

/**
 * Parses raw receipt text (from OCR or Paste Text) into structured receipt data.
 *
 * @param {string} rawText
 * @param {{ fallbackDate?: string }} [options]
 * @returns {{
 *   merchant: string,
 *   merchantKey: string,
 *   date: string,
 *   currency: 'XCG' | 'USD',
 *   total: number | null,
 *   subtotal: number | null,
 *   tax: number | null,
 *   items: Array<{ name: string, qty: number, amount: number }>,
 *   confidence: number,
 *   signals: {
 *     merchantSource: 'dictionary' | 'header' | 'none',
 *     totalSource: 'keyword' | 'payment' | 'fallback' | 'none',
 *     dateSource: 'parsed' | 'fallback',
 *     currencyDetected: boolean,
 *     dictionaryCategory: string | null,
 *     taxLinesFound: number,
 *     lineCount: number,
 *   }
 * }}
 */
export function parseReceiptText(rawText, { fallbackDate } = {}) {
  const safeText = typeof rawText === 'string' ? rawText : '';
  const lines = safeText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const { date, dateSource } = extractDate(lines, fallbackDate);

  if (lines.length === 0) {
    return {
      merchant: '',
      merchantKey: '',
      date,
      currency: 'XCG',
      total: null,
      subtotal: null,
      tax: null,
      items: [],
      confidence: 0,
      signals: {
        merchantSource: 'none',
        totalSource: 'none',
        dateSource,
        currencyDetected: false,
        dictionaryCategory: null,
        taxLinesFound: 0,
        lineCount: 0,
      },
    };
  }

  const merchantInfo = extractMerchant(lines, safeText);

  // Currency detection (Curaçao guilder markers take strict precedence over USD/$;
  // lines containing `equiv`/`equivalent` such as `USD EQUIV 29.69` are ignored so
  // Curaçao receipts without explicit XCG/NAf prefixes stay `'XCG'`).
  let currency = 'XCG';
  let currencyDetected = false;
  const hasNonEquivUsd = lines.some((l) => !EQUIV_LINE_RE.test(l) && USD_CURRENCY_RE.test(l));
  if (CURACAO_CURRENCY_RE.test(safeText)) {
    currency = 'XCG';
    currencyDetected = true;
  } else if (hasNonEquivUsd) {
    currency = 'USD';
    currencyDetected = true;
  }

  let subtotal = null;
  let taxLineSum = 0;
  let taxLineCount = 0;
  let taxTotalSummary = null;
  let taxSummaryCount = 0;
  let strongTotal = null;
  let paymentTotal = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isSeparatorLine(line)) continue;
    if (METADATA_LINE_RE.test(line)) continue;
    if (isTrapLine(line)) continue;

    // Deprioritize USD conversion lines when receipt currency is XCG
    const isForeignEquiv = currency === 'XCG' && USD_EQUIV_RE.test(line) && !CURACAO_CURRENCY_RE.test(line);
    if (isForeignEquiv) continue;

    // 1. Subtotal lines (evaluated before Total so SUBTOTAL never matches TOTAL)
    if (SUBTOTAL_RE.test(line)) {
      const found = extractRightmostAmount(line);
      if (found && found.value >= 0) {
        subtotal = found.value;
      }
      continue;
    }

    // 2. Tax (OB / BTW / Tax) lines — treat `TOTAL TAX` / `TOTAAL OB` / `TOTAAL BTW` as tax
    //    summary lines (NOT grand totals), while keeping `TOTAAL INCL. OB` as a grand total.
    const isTaxSummaryLine = TAX_SUMMARY_RE.test(line) && !TOTAL_INCL_RE.test(line);
    const isPerRateTaxLine = TAX_RE.test(line) && !TOTAL_INCL_RE.test(line) && !STRONG_TOTAL_RE.test(line);
    if (isTaxSummaryLine || isPerRateTaxLine) {
      const withoutPct = line.replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ');
      const found = extractRightmostAmount(withoutPct);
      if (found && found.value >= 0) {
        if (isTaxSummaryLine) {
          taxTotalSummary = found.value;
          taxSummaryCount += 1;
        } else {
          taxLineSum = round2(taxLineSum + found.value);
          taxLineCount += 1;
        }
      }
      continue;
    }

    // 3. Strong Total lines (Tier 1)
    if (STRONG_TOTAL_RE.test(line) || TOTAL_INCL_RE.test(line)) {
      const withoutPct = line.replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ');
      let found = extractRightmostAmount(withoutPct);
      // Support wrapped total on next line if current line has no amount
      if (!found && i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (!isTrapLine(nextLine) && !SUBTOTAL_RE.test(nextLine) && !TAX_RE.test(nextLine)) {
          const nextVal = parseAmountToken(nextLine);
          if (nextVal !== null && nextVal >= 0) {
            found = { value: nextVal };
          }
        }
      }
      if (found && found.value > 0) {
        strongTotal = found.value;
      }
      continue;
    }

    // 4. Payment Card Fallback lines (Tier 2)
    if (PAYMENT_LINE_RE.test(line)) {
      const strippedCard = line
        .replace(/\*{2,}\s*\d{4}/g, ' ')
        .replace(/x{4}\s*\d{4}/gi, ' ');
      const found = extractRightmostAmount(strippedCard, { requireMonetary: true });
      if (found && found.value > 0) {
        paymentTotal = found.value;
      }
    }
  }

  // Prefer explicit tax summary (`TOTAL TAX` / `TOTAAL OB`) over summed per-rate lines to avoid double-counting
  const tax = taxTotalSummary !== null ? taxTotalSummary : (taxLineCount > 0 ? taxLineSum : null);
  const taxLinesFound = taxLineCount + taxSummaryCount;
  let total = null;
  let totalSource = 'none';

  if (strongTotal !== null) {
    total = strongTotal;
    totalSource = 'keyword';
  } else if (paymentTotal !== null) {
    total = paymentTotal;
    totalSource = 'payment';
  } else {
    // Tier 3: Bottom-40% fallback
    const startIdx = Math.floor(lines.length * 0.6);
    let maxVal = null;
    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i];
      if (isSeparatorLine(line) || METADATA_LINE_RE.test(line) || isTrapLine(line)) continue;
      if (SUBTOTAL_RE.test(line) || TAX_RE.test(line) || looksLikeDateLine(line)) continue;
      if (currency === 'XCG' && USD_EQUIV_RE.test(line) && !CURACAO_CURRENCY_RE.test(line)) continue;
      const found = extractRightmostAmount(line, { requireMonetary: true });
      if (found && found.value > 0 && (maxVal === null || found.value > maxVal)) {
        maxVal = found.value;
      }
    }
    if (maxVal !== null) {
      total = maxVal;
      totalSource = 'fallback';
    }
  }

  // Cross-check subtotal + tax when total still missing
  if (total === null && subtotal !== null && tax !== null) {
    total = round2(subtotal + tax);
    totalSource = 'fallback';
  }

  const items = extractLineItems(lines, {
    merchantLineIndex: merchantInfo.merchantLineIndex,
    total,
    currency,
  });

  // Compute overall parser confidence in [0, 1]
  let confidence = 0;
  if (total !== null) {
    if (totalSource === 'keyword') confidence += 0.45;
    else if (totalSource === 'payment') confidence += 0.35;
    else confidence += 0.25;
  }
  if (merchantInfo.merchantSource === 'dictionary') confidence += 0.25;
  else if (merchantInfo.merchantSource === 'header') confidence += 0.12;
  if (dateSource === 'parsed') confidence += 0.15;
  if (currencyDetected) confidence += 0.05;
  if (items.length > 0) confidence += 0.10;
  if (total === null && merchantInfo.merchantSource === 'none' && items.length === 0) {
    confidence = 0;
  }
  confidence = round2(Math.min(1, confidence));

  return {
    merchant: merchantInfo.merchant,
    merchantKey: merchantInfo.merchantKey,
    date,
    currency,
    total,
    subtotal,
    tax,
    items,
    confidence,
    signals: {
      merchantSource: merchantInfo.merchantSource,
      totalSource,
      dateSource,
      currencyDetected,
      dictionaryCategory: merchantInfo.dictionaryCategory,
      taxLinesFound,
      lineCount: lines.length,
    },
  };
}
