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

test('T1-10a: js/crypto.js supports v2: gzip+AES-GCM compression and legacy v1: decryption', async () => {
  const cryptoMod = await import(repoModuleUrl('js/crypto.js'));
  const room = 'FAM-TEST-9988';

  // Realistic multi-receipt state payload where gzip compression must reduce size
  const largeState = {
    version: 2,
    settings: { currency: 'XCG', partner1: 'Husband', partner2: 'Wife', updatedAt: 1700000000000 },
    transactions: {},
    receipts: {},
  };
  for (let i = 0; i < 20; i++) {
    largeState.receipts[`rcpt_${i}`] = {
      id: `rcpt_${i}`,
      merchant: 'Mangusa Hypermarket',
      merchantKey: 'mangusahypermarket',
      date: '2026-12-04',
      amount: 45.5 + i,
      currency: 'XCG',
      category: 'groceries',
      who: i % 2 === 0 ? 'partner1' : 'partner2',
      notes: 'Weekly household grocery shopping trip in Curacao',
      items: [
        { name: 'Melk Halfvol 1L', qty: 2, amount: 13.0 },
        { name: 'Brood Volkoren', qty: 1, amount: 4.25 },
        { name: 'Groente Mix', qty: 1, amount: 18.0 },
      ],
      verified: true,
      hasThumb: true,
      thumbBytes: 14200,
      createdAt: 1700000000000 + i,
      updatedAt: 1700000000000 + i,
      deleted: false,
    };
  }

  const encrypted = await cryptoMod.encryptPayload(room, largeState);
  assert.equal(typeof encrypted, 'string');
  assert.ok(
    encrypted.startsWith('v2:'),
    `Expected encryptPayload to emit v2: gzip prefix, got: ${encrypted.slice(0, 12)}`
  );

  const plainJsonSize = Buffer.byteLength(JSON.stringify(largeState), 'utf8');
  assert.ok(
    encrypted.length < plainJsonSize,
    `Expected v2: gzip payload (${encrypted.length}) to be smaller than raw JSON (${plainJsonSize})`
  );

  const decrypted = await cryptoMod.decryptPayload(room, encrypted);
  assert.deepEqual(decrypted, largeState);

  // Construct an authentic legacy v1: AES-256-GCM payload using the documented PBKDF2 derivation
  const enc = new TextEncoder();
  const normalized = cryptoMod.normalizeRoomCode(room);
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(normalized),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const aesKey = await globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode(`family-budget-e2ee-v1:key:${normalized}`),
      iterations: 100000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  const legacyObj = { version: 1, settings: { currency: 'XCG', partner1: 'Husband', partner2: 'Wife' } };
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    enc.encode(JSON.stringify(legacyObj))
  );
  const combined = new Uint8Array(iv.length + cipherBuf.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipherBuf), iv.length);
  const v1Payload = `v1:${Buffer.from(combined).toString('base64')}`;

  const decodedLegacy = await cryptoMod.decryptPayload(room, v1Payload);
  assert.deepEqual(decodedLegacy, legacyObj);
});

test('T1-10b: js/state.js creates State v2 and upgrades legacy v1 state via mergeStates', async () => {
  const stateMod = await import(repoModuleUrl('js/state.js'));
  const empty = stateMod.createEmptyState();

  assert.equal(empty.version, 2, 'createEmptyState() must return version: 2');
  assert.equal(empty.settings.currency, 'XCG');
  assert.equal(empty.settings.partner1, 'Husband');
  assert.equal(empty.settings.partner2, 'Wife');
  for (const mapKey of ['income', 'transactions', 'bills', 'debts', 'budgets', 'receipts', 'merchantRules']) {
    assert.equal(typeof empty[mapKey], 'object', `State v2 must include ${mapKey} map`);
    assert.ok(empty[mapKey] !== null, `State v2 ${mapKey} must not be null`);
  }

  // Legacy v1 state payload (missing budgets, receipts, merchantRules, income)
  const v1Remote = {
    version: 1,
    settings: { currency: 'XCG', partner1: 'Husband', partner2: 'Wife', updatedAt: 1000 },
    transactions: {
      tx_legacy_1: {
        id: 'tx_legacy_1',
        type: 'expense',
        amount: 55.25,
        category: 'groceries',
        note: 'Mangusa legacy trip',
        who: 'partner1',
        date: '2026-12-01',
        createdAt: 1000,
        updatedAt: 1000,
        deleted: false,
      },
    },
    bills: {
      bill_legacy_1: {
        id: 'bill_legacy_1',
        name: 'Awa',
        amount: 120,
        dueDay: 28,
        paidMonths: { '2026-12': true },
        createdAt: 1000,
        updatedAt: 1000,
        deleted: false,
      },
    },
    debts: {},
  };

  const { state: merged, changed } = stateMod.mergeStates(empty, v1Remote);
  assert.equal(changed, true);
  assert.equal(merged.version, 2);
  assert.equal(merged.transactions.tx_legacy_1.amount, 55.25);
  assert.equal(merged.bills.bill_legacy_1.name, 'Awa');
  assert.equal(merged.bills.bill_legacy_1.paidMonths['2026-12'], true);
  assert.equal(typeof merged.receipts, 'object');
  assert.equal(typeof merged.budgets, 'object');
});

test('T1-10c: js/mqtt.js split-channel topics & js/firebase-sync.js thumbnail methods contract', async () => {
  const mqttMod = await import(repoModuleUrl('js/mqtt.js'));
  const fbMod = await import(repoModuleUrl('js/firebase-sync.js'));

  assert.equal(typeof mqttMod.MqttSyncClient, 'function');
  const client = new mqttMod.MqttSyncClient({
    topics: [
      'familybudget/v1/abcd1234/state',
      'familybudget/v1/abcd1234/img/+',
      'familybudget/v1/abcd1234/req',
    ],
    onMessage: () => {},
  });
  assert.equal(
    typeof client.publishTopic,
    'function',
    'MqttSyncClient must expose publishTopic(topic, payloadString, { retain })'
  );

  const fb = new fbMod.FirebaseRtdbSync();
  assert.equal(typeof fb.putThumb, 'function', 'FirebaseRtdbSync must expose putThumb(receiptId, payload)');
  assert.equal(typeof fb.getThumb, 'function', 'FirebaseRtdbSync must expose getThumb(receiptId)');
});

test('T1-11: manifest.json shortcut (./?action=scan) & sw.js family-budget-v2 precache list', async () => {
  const manifestRaw = await fs.readFile(path.join(REPO_ROOT, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 1, 'manifest.json must define shortcuts');
  const scanShortcut = manifest.shortcuts.find((s) => String(s.url || '').includes('action=scan'));
  assert.ok(scanShortcut, 'manifest.json shortcuts must include an entry targeting ./?action=scan');
  assert.ok(
    scanShortcut.url.startsWith('./'),
    `Scan shortcut URL must be relative (./?action=scan), got ${scanShortcut.url}`
  );

  const swSrc = await fs.readFile(path.join(REPO_ROOT, 'sw.js'), 'utf8');
  assert.match(swSrc, /family-budget-v[2-9]/, 'sw.js must define CACHE_NAME >= family-budget-v2');

  const requiredModules = [
    './js/state.js',
    './js/media-db.js',
    './js/crypto.js',
    './js/mqtt.js',
    './js/firebase-sync.js',
    './js/image-prep.js',
    './js/ocr.js',
    './js/receipt-parser.js',
    './js/receipt-suggester.js',
    './js/ui-budgets.js',
    './js/ui-receipts.js',
    './js/ui-plan.js',
    './js/app.js',
  ];
  for (const modPath of requiredModules) {
    assert.ok(swSrc.includes(modPath), `sw.js precache list must include ${modPath}`);
  }
});

test('T1-12: .gitignore excludes orchestration docs & repo has zero PII', async () => {
  const gitignorePath = path.join(REPO_ROOT, '.gitignore');
  const gitignore = await fs.readFile(gitignorePath, 'utf8');

  for (const entry of ['.agents/', 'PROJECT.md', 'TEST_INFRA.md', 'TEST_READY.md']) {
    assert.ok(
      gitignore.includes(entry) || gitignore.includes(entry.replace(/\/$/, '')),
      `.gitignore must exclude ${entry}`
    );
  }

  // Scan tracked public app files for generic defaults and zero personal bank/email/SSN patterns
  const jsFiles = (await fs.readdir(path.join(REPO_ROOT, 'js')))
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(REPO_ROOT, 'js', f));
  const filesToScan = [
    path.join(REPO_ROOT, 'index.html'),
    path.join(REPO_ROOT, 'styles.css'),
    path.join(REPO_ROOT, 'manifest.json'),
    path.join(REPO_ROOT, 'sw.js'),
    path.join(REPO_ROOT, 'README.md'),
    ...jsFiles,
  ];

  // Ensure no personal email addresses, real bank IBAN/account strings, or private Drive/Sheets links leak into app code
  const forbiddenPatterns = [
    /docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}/i, // private Google Sheets link
    /drive\.google\.com\/file\/d\/[A-Za-z0-9_-]{20,}/i, // private Google Drive file link
    /[A-Z]{2}\d{2}[A-Z0-9]{11,30}/, // IBAN
    /\b[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, // real email
  ];

  for (const filePath of filesToScan) {
    const content = await fs.readFile(filePath, 'utf8');
    for (const pat of forbiddenPatterns) {
      assert.doesNotMatch(
        content,
        pat,
        `Potential PII or forbidden reference found in ${path.relative(REPO_ROOT, filePath)}`
      );
    }
  }
});
