import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { privateKeyToAccount } from 'viem/accounts';
import { getRoomMode, getXmtpEnv, resolveXmtpBackendUrl, xmtpManager } from '../adapters/roomAdapter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENV_PATH = path.resolve(__dirname, '../.env');

dotenv.config({ path: ENV_PATH });

async function main() {
  const envExists = fs.existsSync(ENV_PATH);
  const mode = getRoomMode();
  const xmtpEnv = getXmtpEnv();
  const backendUrl = resolveXmtpBackendUrl(xmtpEnv);

  console.log('===============================================');
  console.log(' Neuragram XMTP E2EE Check (Milestone 2B)');
  console.log('===============================================');
  console.log(`Env file   : ${envExists ? ENV_PATH : 'Not found (using defaults / process env)'}`);
  console.log(`ROOM_MODE  : ${mode}`);
  console.log(`XMTP_ENV   : ${xmtpEnv} (${backendUrl})`);

  if (mode === 'mock') {
    console.log('\n[OK] Running in local MOCK Secure Chat mode (zero XMTP network required).');
    console.log('To enable real XMTP end-to-end encrypted group chats on dev:');
    console.log('  1. Add to server/.env:');
    console.log('       ROOM_MODE=xmtp_dev');
    console.log('       XMTP_ENV=dev');
    console.log(
      `       XMTP_DB_ENCRYPTION_KEY=${crypto.randomBytes(32).toString('hex')}  # generate your own 64-hex key`
    );
    console.log('  2. Ensure AGENT_A_PRIVATE_KEY and AGENT_B_PRIVATE_KEY are set in server/.env');
    console.log('  3. Re-run: npm run check:xmtp');
    process.exit(0);
  }

  // Validate required env vars (never printing private keys or encryption keys!)
  const cfg = xmtpManager.getConfig();
  const issues = [];
  if (!cfg.dbEncryptionKeyHex) {
    issues.push('Missing or invalid XMTP_DB_ENCRYPTION_KEY (expected 64-hex / 32-byte key)');
  }
  if (!cfg.agentAKeyHex) {
    issues.push('Missing or invalid AGENT_A_PRIVATE_KEY (expected 64-hex private key)');
  }
  if (!cfg.agentBKeyHex) {
    issues.push('Missing or invalid AGENT_B_PRIVATE_KEY (expected 64-hex private key)');
  }

  if (issues.length > 0) {
    console.error('\n[FAIL] XMTP configuration issues found:');
    for (const issue of issues) {
      console.error(`  - ${issue}`);
    }
    console.error('\nTip: Generate a 32-byte key with:');
    console.error("  node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"");
    process.exit(1);
  }

  const addrA = privateKeyToAccount(`0x${cfg.agentAKeyHex}`).address;
  const addrB = privateKeyToAccount(`0x${cfg.agentBKeyHex}`).address;
  console.log(`Agent A    : ${addrA}`);
  console.log(`Agent B    : ${addrB}`);

  let clientA = null;
  let clientB = null;

  try {
    console.log('\n1. Loading @xmtp/node-sdk and initializing Agent A & Agent B XMTP clients...');
    const xmtp = await xmtpManager.loadSdk();
    console.log(`   SDK version: ${xmtp.sdkVersion ? xmtp.sdkVersion() : '@xmtp/node-sdk@8.0.0'}`);

    clientA = await xmtpManager.getClientForWallet(addrA);
    console.log(`   [OK] Agent A inboxId: ${clientA.inboxId}`);

    clientB = await xmtpManager.getClientForWallet(addrB);
    console.log(`   [OK] Agent B inboxId: ${clientB.inboxId}`);

    console.log('\n2. Creating test E2EE group chat (Agent A <-> Agent B)...');
    const groupA = await clientA.conversations.createGroup([clientB.inboxId], {
      name: `Neuragram Check ${Date.now()}`,
      description: 'Automated check:xmtp round-trip E2EE verification',
    });
    console.log(`   [OK] Group created: ${groupA.id}`);

    const probeText = JSON.stringify({
      protocol: 'neuragram-room-v1',
      messageType: 'SPEC',
      probe: `ping-${Date.now()}`,
    });

    console.log('\n3. Sending encrypted structured payload from Agent A...');
    const sentMsgId = await groupA.sendText(probeText);
    console.log(`   [OK] Sent message id: ${sentMsgId}`);

    console.log('\n4. Syncing Agent B and verifying E2EE decryption...');
    await clientB.conversations.sync();
    const groupB = await clientB.conversations.getById(groupA.id);
    if (!groupB) {
      throw new Error(`Agent B could not locate group ${groupA.id} after sync.`);
    }
    await groupB.sync();
    const msgs = await groupB.messages();
    const matched = msgs.find((m) => m.content?.kind === 'text' && m.content.value === probeText);
    if (!matched) {
      throw new Error('Test payload was not found in Agent B decrypted messages.');
    }

    console.log(`   [OK] Agent B decrypted exact payload (${msgs.length} total message(s) in group).`);
    console.log('\n[OK] XMTP E2EE round-trip check PASSED! Ready for ROOM_MODE=xmtp_dev.');
  } catch (err) {
    console.error(`\n[FAIL] XMTP check failed: ${err.message}`);
    console.error('\nTroubleshooting:');
    console.error('  - Verify internet access to https://grpc.dev.xmtp.network:443');
    console.error('  - Verify XMTP_DB_ENCRYPTION_KEY is a valid 64-hex string (32 bytes)');
    console.error('  - On Windows, ensure Node >= 22.12 and that server/data/xmtp is writable');
    console.error('  - Or set ROOM_MODE=mock in server/.env to use the local fallback');
    process.exitCode = 1;
  } finally {
    try {
      if (clientA) await clientA.end();
    } catch {
      // ignore close errors
    }
    try {
      if (clientB) await clientB.end();
    } catch {
      // ignore close errors
    }
  }
}

main();
