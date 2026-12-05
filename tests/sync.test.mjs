import assert from 'node:assert/strict';
import {
  generateRoomCode,
  normalizeRoomCode,
  deriveTopicHash,
  encryptPayload,
  decryptPayload,
} from '../js/crypto.js';
import {
  encodeRemainingLength,
  decodeRemainingLength,
  buildConnectPacket,
  buildSubscribePacket,
  buildPublishPacket,
  parsePackets,
} from '../js/mqtt.js';
import { createEmptyState, mergeStates, formatMoney } from '../js/state.js';

async function runTests() {
  // 1. Crypto & Room Code Tests
  const room = generateRoomCode();
  assert.match(room, /^FAM-[A-Z2-9]{4}-[A-Z2-9]{4}$/, 'Room code format');
  assert.equal(normalizeRoomCode(' fam-ab12-cd34 '), 'FAM-AB12-CD34');

  const hash1 = await deriveTopicHash(room);
  const hash2 = await deriveTopicHash(room.toLowerCase());
  assert.equal(hash1, hash2, 'Topic hash should be deterministic and case-insensitive');
  assert.equal(hash1.length, 32, 'Topic hash should be 32 hex chars');

  const sample = { senderId: 'dev_1', state: { balance: 1234.56, note: 'Groceries 🛒' } };
  const encrypted = await encryptPayload(room, sample);
  assert.match(encrypted, /^v[12]:/, 'Encrypted payload prefix');
  assert.ok(!encrypted.includes('Groceries'), 'Plaintext must not appear in ciphertext');

  const decrypted = await decryptPayload(room, encrypted);
  assert.deepEqual(decrypted, sample, 'Decrypt round-trip matches');

  const encryptedV1 = await encryptPayload(room, sample, { compress: false });
  assert.ok(encryptedV1.startsWith('v1:'), 'Uncompressed payload uses v1: prefix');
  assert.deepEqual(await decryptPayload(room, encryptedV1), sample, 'v1 decrypt round-trip matches');

  await assert.rejects(
    () => decryptPayload('FAM-WRONG-CODE', encrypted),
    'Decryption with wrong room code must fail'
  );

  // 2. MQTT 3.1.1 Packet Encoding / Decoding Tests
  for (const len of [0, 1, 127, 128, 300, 16383, 16384, 25000]) {
    const enc = new Uint8Array(encodeRemainingLength(len));
    const dec = decodeRemainingLength(enc, 0);
    assert.equal(dec.length, len, `Remaining length round-trip for ${len}`);
  }

  const conn = buildConnectPacket('fb_test_client', 25);
  assert.equal(conn[0], 0x10, 'CONNECT packet header');

  const sub = buildSubscribePacket(1, 'familybudget/v1/abc/state');
  assert.equal(sub[0], 0x82, 'SUBSCRIBE packet header');

  const largePayload = 'x'.repeat(20000);
  const pubSmall = buildPublishPacket('familybudget/v1/abc/state', encrypted, { retain: true });
  const pubLarge = buildPublishPacket('familybudget/v1/abc/state', largePayload, { retain: false });
  const connack = new Uint8Array([0x20, 0x02, 0x00, 0x00]);

  // Concatenate 3 packets into one stream and parse
  const combined = new Uint8Array(connack.length + pubSmall.length + pubLarge.length);
  combined.set(connack, 0);
  combined.set(pubSmall, connack.length);
  combined.set(pubLarge, connack.length + pubSmall.length);

  const { packets, remaining } = parsePackets(combined);
  assert.equal(remaining.length, 0, 'No leftover bytes after full stream');
  assert.equal(packets.length, 3, 'Parsed all 3 packets');
  assert.equal(packets[0].type, 'CONNACK');
  assert.equal(packets[0].returnCode, 0);
  assert.equal(packets[1].type, 'PUBLISH');
  assert.equal(packets[1].retain, true);
  assert.equal(packets[1].payload, encrypted);
  assert.equal(packets[2].type, 'PUBLISH');
  assert.equal(packets[2].payload.length, 20000);

  // 3. CRDT State Merge Tests (Husband & Wife concurrent edits)
  const phoneA = createEmptyState();
  const phoneB = createEmptyState();

  phoneA.transactions.tx_1 = {
    id: 'tx_1',
    type: 'income',
    amount: 3250,
    category: 'salary',
    note: 'Payday',
    who: 'partner1',
    date: '2026-12-04',
    createdAt: 1000,
    updatedAt: 1000,
    deleted: false,
  };

  phoneB.transactions.tx_2 = {
    id: 'tx_2',
    type: 'expense',
    amount: 145.5,
    category: 'groceries',
    note: 'Supermarket',
    who: 'partner2',
    date: '2026-12-04',
    createdAt: 1005,
    updatedAt: 1005,
    deleted: false,
  };

  const mergedA = mergeStates(phoneA, phoneB);
  const mergedB = mergeStates(phoneB, phoneA);
  assert.equal(mergedA.changed, true);
  assert.equal(mergedB.changed, true);
  assert.deepEqual(mergedA.state, mergedB.state, 'Both phones converge to identical state');
  assert.equal(Object.keys(mergedA.state.transactions).length, 2, 'Both concurrent entries preserved');

  // Tombstone deletion beats older non-deleted entry
  const phoneBDelete = structuredClone(mergedB.state);
  phoneBDelete.transactions.tx_2 = {
    ...phoneBDelete.transactions.tx_2,
    deleted: true,
    updatedAt: 2000,
  };
  const afterDelete = mergeStates(mergedA.state, phoneBDelete);
  assert.equal(afterDelete.state.transactions.tx_2.deleted, true, 'Delete syncs cleanly');

  // Format check
  assert.equal(formatMoney(1863.5, 'XCG'), 'XCG 1,863.50');
  assert.equal(formatMoney(-42.1, 'XCG'), '-XCG 42.10');

  console.log('ALL TESTS PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
