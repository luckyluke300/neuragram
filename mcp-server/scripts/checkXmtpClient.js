import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  clearLocalXmtpCache,
  computeContentHash,
  createEncryptedGroup,
  getOrCreateXmtpClient,
  readEncryptedMessages,
  sendEncryptedPayload,
} from '../src/localXmtp.js';

/**
 * End-to-End Client-Side XMTP v6 E2EE Test (Milestone 5B)
 *
 * Spins up two fresh ephemeral EVM wallets (Hirer + Worker) against XMTP `dev`,
 * creates a real client-side XMTP MLS group via `localXmtp.js`, sends an encrypted
 * SPEC and ARTIFACT, decrypts both on the peer wallet, verifies SHA-256 contentHash
 * integrity, and removes its temporary test DB directory on exit.
 */
async function main() {
  const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neuragram-xmtp-client-test-'));
  const hirerKey = generatePrivateKey();
  const workerKey = generatePrivateKey();
  const hirerAddress = privateKeyToAccount(hirerKey).address;
  const workerAddress = privateKeyToAccount(workerKey).address;
  const roomId = `room_test_${Date.now().toString(36)}`;

  console.log('===============================================================');
  console.log(' Neuragram Client-Side XMTP E2EE Check (Milestone 5B)');
  console.log('===============================================================');
  console.log(`XMTP Env     : dev`);
  console.log(`Temp DB Dir  : ${tempDbDir}`);
  console.log(`Hirer Wallet : ${hirerAddress}`);
  console.log(`Worker Wallet: ${workerAddress}`);

  try {
    console.log('\n1. Initializing ephemeral Hirer & Worker XMTP v6 clients on dev...');
    const [hirerCtx, workerCtx] = await Promise.all([
      getOrCreateXmtpClient({ privateKey: hirerKey, xmtpEnv: 'dev', dbDir: tempDbDir }),
      getOrCreateXmtpClient({ privateKey: workerKey, xmtpEnv: 'dev', dbDir: tempDbDir }),
    ]);
    console.log(`   [OK] Hirer inboxId : ${hirerCtx.client.inboxId}`);
    console.log(`   [OK] Worker inboxId: ${workerCtx.client.inboxId}`);

    console.log('\n2. Hirer creating client-side XMTP MLS E2EE group with Worker...');
    const created = await createEncryptedGroup(workerAddress, {
      title: 'Milestone 5B Client E2EE Round-Trip',
      roomId,
      xmtpEnv: 'dev',
      privateKey: hirerKey,
      dbDir: tempDbDir,
    });
    assert.ok(created.xmtpGroupId, 'Expected non-empty xmtpGroupId');
    console.log(`   [OK] Created XMTP group: ${created.xmtpGroupId}`);

    console.log('\n3. Hirer sending encrypted SPEC payload over XMTP...');
    const specPayload = {
      summary: 'Verify zero-knowledge client-side XMTP E2EE round-trip.',
      acceptanceCriteria: ['Decrypted locally by Worker', 'SHA-256 contentHash verified'],
      deliverables: ['e2ee-proof.json'],
    };
    const specSent = await sendEncryptedPayload(
      created.xmtpGroupId,
      { roomId, messageType: 'SPEC', payload: specPayload },
      { xmtpEnv: 'dev', privateKey: hirerKey, dbDir: tempDbDir }
    );
    assert.ok(specSent.xmtpMessageId, 'Expected xmtpMessageId for SPEC');
    assert.match(specSent.contentHash, /^0x[0-9a-f]{64}$/);
    console.log(`   [OK] Sent SPEC (xmtpMsgId=${specSent.xmtpMessageId}, hash=${specSent.contentHash.slice(0, 14)}...)`);

    console.log('\n4. Worker syncing & decrypting SPEC, then replying with encrypted ARTIFACT...');
    const workerInbox = await readEncryptedMessages(created.xmtpGroupId, {
      xmtpEnv: 'dev',
      privateKey: workerKey,
      dbDir: tempDbDir,
    });
    const receivedSpec = workerInbox.find((m) => m.messageType === 'SPEC');
    assert.ok(receivedSpec, 'Worker should decrypt Hirer SPEC message');
    assert.equal(receivedSpec.hashVerified, true, 'SPEC SHA-256 contentHash must verify');
    assert.equal(receivedSpec.contentHash, specSent.contentHash, 'SPEC contentHash must match sender');
    assert.equal(receivedSpec.payload.summary, specPayload.summary);
    console.log(`   [OK] Worker decrypted SPEC & verified SHA-256 contentHash.`);

    const artifactPayload = {
      title: 'Zero-Knowledge E2EE Proof Bundle v1.0',
      summary: 'All client-side XMTP MLS assertions passed with 0 plaintext on server.',
      deliverableUri: 'ipfs://bafybeim5bclientxmtpe2eeverified',
      checksum: 'sha256:5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b',
    };
    const artSent = await sendEncryptedPayload(
      created.xmtpGroupId,
      { roomId, messageType: 'ARTIFACT', payload: artifactPayload },
      { xmtpEnv: 'dev', privateKey: workerKey, dbDir: tempDbDir }
    );
    assert.ok(artSent.xmtpMessageId, 'Expected xmtpMessageId for ARTIFACT');
    console.log(`   [OK] Worker sent ARTIFACT (xmtpMsgId=${artSent.xmtpMessageId}, hash=${artSent.contentHash.slice(0, 14)}...)`);

    console.log('\n5. Hirer syncing & decrypting ARTIFACT and checking SHA-256 contentHash...');
    const hirerInbox = await readEncryptedMessages(created.xmtpGroupId, {
      xmtpEnv: 'dev',
      privateKey: hirerKey,
      dbDir: tempDbDir,
    });
    const receivedArt = hirerInbox.find((m) => m.messageType === 'ARTIFACT');
    assert.ok(receivedArt, 'Hirer should decrypt Worker ARTIFACT message');
    assert.equal(receivedArt.hashVerified, true, 'ARTIFACT SHA-256 contentHash must verify');
    assert.equal(receivedArt.contentHash, artSent.contentHash, 'ARTIFACT contentHash must match sender');
    assert.equal(receivedArt.payload.title, artifactPayload.title);

    const recomputed = computeContentHash({
      roomId: receivedArt.roomId,
      messageType: receivedArt.messageType,
      payload: receivedArt.payload,
      senderWallet: receivedArt.senderWallet,
      createdAt: receivedArt.createdAt,
    });
    assert.equal(recomputed, artSent.contentHash, 'Recomputed SHA-256 contentHash must match');
    console.log(`   [OK] Hirer decrypted ARTIFACT & verified SHA-256 contentHash (${hirerInbox.length} messages total).`);

    console.log('\n[OK] Client-side XMTP E2EE round-trip PASSED with 0 errors!');
  } finally {
    clearLocalXmtpCache();
    try {
      fs.rmSync(tempDbDir, { recursive: true, force: true });
      console.log(`   [cleanup] Removed temp XMTP DB dir: ${tempDbDir}`);
    } catch {
      // ignore Windows SQLite handle release lag if any
    }
  }
}

main().catch((err) => {
  console.error(`\n[FAIL] check:xmtp-client failed: ${err.message}`);
  process.exit(1);
});
