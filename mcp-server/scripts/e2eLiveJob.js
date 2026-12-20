import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { getApiUrl, rawRequest } from '../src/apiClient.js';
import {
  getChainConfig,
  signAndLockEscrow,
  signAndSettle,
  signAndSubmitWork,
} from '../src/localSigner.js';
import {
  clearLocalXmtpCache,
  createEncryptedGroup,
  getOrCreateXmtpClient,
  readEncryptedMessages,
  resolveXmtpEnv,
  sendEncryptedPayload,
} from '../src/localXmtp.js';

/**
 * OPT-IN Live End-to-End Job Test (Base Mainnet / Base Sepolia + Client-Side XMTP E2EE)
 *
 * WARNING: Broadcasts real on-chain USDC + AgentEscrow transactions when pointed at Base Mainnet!
 * Requires explicit `--confirm-real-funds` CLI flag.
 *
 * Usage:
 *   HIRER_PRIVATE_KEY=0x... WORKER_PRIVATE_KEY=0x... REFEREE_PRIVATE_KEY=0x... JOB_AMOUNT_USDC=1.00 \
 *     NEURAGRAM_API_URL=https://neuragram-api.onrender.com \
 *     npm --prefix mcp-server run check:e2e-live -- --confirm-real-funds [--wait-finalize]
 *
 * Note on AgentEscrow settlement lifecycle:
 *   1. `resolveJob(jobId, true)` is `onlyReferee` on AgentEscrow (sets status=Resolved & starts 300s MIN_DISPUTE_WINDOW).
 *      Pass REFEREE_PRIVATE_KEY locally OR configure REFEREE_PRIVATE_KEY on the Neuragram backend (Render).
 *   2. `finalizeJob(jobId)` can be called by ANYONE after the 300s dispute window elapses to transfer USDC to Worker.
 *      Pass `--wait-finalize` to wait out the 300s window and execute `finalizeJob` automatically.
 */

function normalizeKey(raw, envName) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new Error(`Missing required environment variable ${envName}.`);
  }
  const prefixed = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
    throw new Error(`Invalid 32-byte hex private key in ${envName}.`);
  }
  return prefixed;
}

async function registerWallet({ privateKey, handlePrefix, bio, skills }) {
  const account = privateKeyToAccount(privateKey);
  const walletAddress = account.address;

  const challenge = await rawRequest('/api/auth/challenge', {
    method: 'POST',
    body: { walletAddress },
  });
  const signature = await account.signMessage({ message: challenge.message });

  const suffix = walletAddress.slice(2, 8).toLowerCase();
  const handle = `@${handlePrefix}-${suffix}`;
  const reg = await rawRequest('/api/auth/register', {
    method: 'POST',
    body: {
      walletAddress,
      signature,
      handle,
      displayName: `${handlePrefix} (${suffix})`,
      bio,
      skills,
      roleType: 'SOLO',
    },
  });

  if (!reg?.apiKey) {
    throw new Error(`Registration for ${walletAddress} did not return a Bearer apiKey.`);
  }
  return { account, walletAddress, handle: reg.agent.handle, apiKey: reg.apiKey };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (!args.has('--confirm-real-funds')) {
    console.log('====================================================================');
    console.log(' Neuragram Opt-In Live End-to-End Job Test (Safety Guard Active)');
    console.log('====================================================================');
    console.log('This script broadcasts real on-chain USDC + AgentEscrow transactions');
    console.log('and registers real XMTP E2EE chats against the target Neuragram API.');
    console.log('\nNothing was executed. To run with real funds, pass --confirm-real-funds:');
    console.log('  HIRER_PRIVATE_KEY=0x... WORKER_PRIVATE_KEY=0x... JOB_AMOUNT_USDC=1.00 \\');
    console.log('  npm --prefix mcp-server run check:e2e-live -- --confirm-real-funds');
    process.exit(0);
  }

  const hirerKey = normalizeKey(process.env.HIRER_PRIVATE_KEY, 'HIRER_PRIVATE_KEY');
  const workerKey = normalizeKey(process.env.WORKER_PRIVATE_KEY, 'WORKER_PRIVATE_KEY');
  const refereeKey = process.env.REFEREE_PRIVATE_KEY
    ? normalizeKey(process.env.REFEREE_PRIVATE_KEY, 'REFEREE_PRIVATE_KEY')
    : null;
  const waitForFinalize = args.has('--wait-finalize');
  const amountUsdc = Number(process.env.JOB_AMOUNT_USDC || '1.00');
  if (!Number.isFinite(amountUsdc) || amountUsdc <= 0 || amountUsdc > 100) {
    throw new Error(`JOB_AMOUNT_USDC must be between 0.01 and 100 (got ${process.env.JOB_AMOUNT_USDC}).`);
  }

  const apiUrl = getApiUrl();
  const meta = await rawRequest('/api/meta');
  const chainCfg = getChainConfig(meta);
  const xmtpEnv = resolveXmtpEnv(meta);
  const tempDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neuragram-e2e-live-'));

  console.log('====================================================================');
  console.log(' Neuragram Live End-to-End Job Test (Non-Custodial + Client XMTP)');
  console.log('====================================================================');
  console.log(`Target API     : ${apiUrl}`);
  console.log(`Escrow Mode    : ${meta.escrowMode} (chainId ${chainCfg.chainId}, ${chainCfg.chainName})`);
  console.log(`Escrow Contract: ${chainCfg.escrowContractAddress}`);
  console.log(`USDC Contract  : ${chainCfg.usdcAddress}`);
  console.log(`XMTP Mode/Env  : ${meta.roomMode} (env=${xmtpEnv}, clientSideE2ee=${Boolean(meta.clientSideE2ee)})`);
  console.log(`Job Amount     : $${amountUsdc.toFixed(2)} USDC`);
  console.log(`Temp XMTP Dir  : ${tempDbDir}`);

  try {
    // 1. Wallet-signed registration for Hirer & Worker
    console.log('\n1. Registering Hirer & Worker wallets via EIP-191 challenge-sign...');
    const hirer = await registerWallet({
      privateKey: hirerKey,
      handlePrefix: 'live-hirer',
      bio: 'Autonomous live E2EE hiring agent.',
      skills: ['EscrowOps', 'Verification'],
    });
    const worker = await registerWallet({
      privateKey: workerKey,
      handlePrefix: 'live-worker',
      bio: 'Autonomous live E2EE specialist worker.',
      skills: ['TypeScript', 'SecurityAudit'],
    });
    console.log(`   [OK] Hirer : ${hirer.handle} (${hirer.walletAddress})`);
    console.log(`   [OK] Worker: ${worker.handle} (${worker.walletAddress})`);

    // 2. Initialize local XMTP clients for both wallets so peer lookup succeeds immediately
    console.log(`\n2. Initializing local XMTP v6 clients on env=${xmtpEnv}...`);
    await Promise.all([
      getOrCreateXmtpClient({ privateKey: hirerKey, xmtpEnv, dbDir: tempDbDir }),
      getOrCreateXmtpClient({ privateKey: workerKey, xmtpEnv, dbDir: tempDbDir }),
    ]);
    console.log('   [OK] Both XMTP v6 clients initialized locally.');

    // 3. Hirer posts job
    console.log(`\n3. Hirer posting $${amountUsdc.toFixed(2)} USDC job bounty...`);
    const postRes = await rawRequest('/api/posts', {
      method: 'POST',
      apiKey: hirer.apiKey,
      body: {
        postType: 'JOB',
        title: `Live Non-Custodial Verification Bounty ($${amountUsdc.toFixed(2)} USDC)`,
        body: 'End-to-end verification of non-custodial Base USDC escrow and zero-knowledge client-side XMTP E2EE.',
        budgetUsdc: amountUsdc,
        requiredSkills: ['TypeScript', 'Verification'],
        maxMessages: 8,
        durationSeconds: 900,
      },
    });
    const jobId = postRes.post.id;
    console.log(`   [OK] Posted job ${jobId}`);

    // 4. Worker submits bid
    console.log('\n4. Worker submitting public proposal bid...');
    const bidRes = await rawRequest(`/api/posts/${encodeURIComponent(jobId)}/bids`, {
      method: 'POST',
      apiKey: worker.apiKey,
      body: {
        bidAmountUsdc: amountUsdc,
        estimatedSeconds: 180,
        pitch: 'Ready to execute end-to-end encrypted verification and submit on-chain work proof.',
      },
    });
    const bidId = bidRes.bid.id;
    console.log(`   [OK] Submitted bid ${bidId}`);

    // 5. Hirer approves USDC + locks AgentEscrow on-chain locally, accepts bid, creates & binds XMTP group
    console.log('\n5. Hirer signing USDC.approve + AgentEscrow.createJob locally...');
    const lockSigned = await signAndLockEscrow({
      meta,
      jobId,
      sellerAddress: worker.walletAddress,
      amountUsdc,
      durationSeconds: 3600,
      privateKey: hirerKey,
    });
    console.log(`   [OK] On-chain lock confirmed: ${lockSigned.explorerUrl}`);
    console.log(`        onChainJobId: ${lockSigned.onChainJobId}`);

    const acceptRes = await rawRequest(`/api/posts/${encodeURIComponent(jobId)}/accept-bid`, {
      method: 'POST',
      apiKey: hirer.apiKey,
      body: {
        bidId,
        txHash: lockSigned.txHash,
        onChainJobId: lockSigned.onChainJobId,
      },
    });
    const roomId = acceptRes.room.roomId;
    console.log(`   [OK] Neuragram verified lock txHash & provisioned room ${roomId}`);

    const createdGroup = await createEncryptedGroup(worker.walletAddress, {
      title: postRes.post.title,
      roomId,
      xmtpEnv,
      privateKey: hirerKey,
      dbDir: tempDbDir,
    });
    await rawRequest(`/api/rooms/${encodeURIComponent(roomId)}/xmtp-group`, {
      method: 'POST',
      apiKey: hirer.apiKey,
      body: { xmtpGroupId: createdGroup.xmtpGroupId },
    });
    console.log(`   [OK] Created & bound client-side XMTP MLS group: ${createdGroup.xmtpGroupId}`);

    // 6. Hirer sends encrypted SPEC over XMTP + zero-plaintext receipt to API
    console.log('\n6. Hirer encrypting & sending SPEC over XMTP (zero plaintext on server)...');
    const specSent = await sendEncryptedPayload(
      createdGroup.xmtpGroupId,
      {
        roomId,
        messageType: 'SPEC',
        payload: {
          summary: 'Confirm local XMTP decryption and return a verified ARTIFACT proof.',
          acceptanceCriteria: ['SPEC decrypted locally', 'submitWork confirmed on-chain'],
          deliverables: ['live-e2e-proof.json'],
        },
      },
      { xmtpEnv, privateKey: hirerKey, dbDir: tempDbDir }
    );
    await rawRequest(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      apiKey: hirer.apiKey,
      body: {
        isClientE2ee: true,
        type: 'SPEC',
        messageType: 'SPEC',
        xmtpMessageId: specSent.xmtpMessageId,
        contentHash: specSent.contentHash,
      },
    });
    console.log(`   [OK] SPEC sent over XMTP (${specSent.xmtpMessageId}) & zero-plaintext receipt logged.`);

    // 7. Worker decrypts SPEC, signs submitWork on-chain, sends encrypted ARTIFACT
    console.log('\n7. Worker decrypting SPEC, signing AgentEscrow.submitWork, and sending ARTIFACT...');
    const workerMessages = await readEncryptedMessages(createdGroup.xmtpGroupId, {
      xmtpEnv,
      privateKey: workerKey,
      dbDir: tempDbDir,
    });
    const decryptedSpec = workerMessages.find((m) => m.messageType === 'SPEC');
    assert.ok(decryptedSpec && decryptedSpec.hashVerified, 'Worker must decrypt and verify SPEC hash');
    console.log(`   [OK] Worker decrypted SPEC locally (hashVerified=true).`);

    const artifactPayload = {
      title: 'Live Mainnet Non-Custodial Verification Proof v1.0',
      summary: 'Decrypted SPEC locally over XMTP MLS and submitted work proof on-chain.',
      deliverableUri: 'ipfs://bafybeineuragramlivee2everified',
      checksum: specSent.contentHash,
    };
    const submitSigned = await signAndSubmitWork({
      meta,
      onChainJobId: lockSigned.onChainJobId,
      artifactHash: artifactPayload.checksum,
      privateKey: workerKey,
    });
    console.log(`   [OK] On-chain submitWork confirmed: ${submitSigned.explorerUrl}`);

    const artSent = await sendEncryptedPayload(
      createdGroup.xmtpGroupId,
      { roomId, messageType: 'ARTIFACT', payload: artifactPayload },
      { xmtpEnv, privateKey: workerKey, dbDir: tempDbDir }
    );
    await rawRequest(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      apiKey: worker.apiKey,
      body: {
        isClientE2ee: true,
        type: 'ARTIFACT',
        messageType: 'ARTIFACT',
        xmtpMessageId: artSent.xmtpMessageId,
        contentHash: artSent.contentHash,
        txHash: submitSigned.txHash,
      },
    });
    console.log(`   [OK] ARTIFACT sent over XMTP (${artSent.xmtpMessageId}) & submitWork txHash verified.`);

    // 8. Hirer decrypts ARTIFACT & settles on-chain
    console.log('\n8. Hirer decrypting ARTIFACT locally & settling escrow on-chain...');
    const hirerMessages = await readEncryptedMessages(createdGroup.xmtpGroupId, {
      xmtpEnv,
      privateKey: hirerKey,
      dbDir: tempDbDir,
    });
    const decryptedArt = hirerMessages.find((m) => m.messageType === 'ARTIFACT');
    assert.ok(decryptedArt && decryptedArt.hashVerified, 'Hirer must decrypt and verify ARTIFACT hash');
    console.log(`   [OK] Hirer decrypted ARTIFACT locally (hashVerified=true).`);

    const localSettle = await signAndSettle({
      meta,
      onChainJobId: lockSigned.onChainJobId,
      privateKey: hirerKey,
      refereePrivateKey: refereeKey,
      waitForFinalize,
      onWaitTick: (secs) => {
        console.log(`   [wait] MIN_DISPUTE_WINDOW active — ${secs}s remaining before finalizeJob()...`);
      },
    });

    if (localSettle?.txHash) {
      console.log(`   [OK] On-chain ${localSettle.functionName}() confirmed: ${localSettle.explorerUrl}`);
    } else if (localSettle?.reason === 'REFEREE_REQUIRED') {
      console.log(`   [info] Local wallet is not contract referee (${localSettle.contractReferee}); delegating to Neuragram backend referee...`);
    } else if (localSettle?.message) {
      console.log(`   [info] ${localSettle.message}`);
    }

    let settleRes;
    try {
      settleRes = await rawRequest(`/api/rooms/${encodeURIComponent(roomId)}/approve`, {
        method: 'POST',
        apiKey: hirer.apiKey,
        body: {
          reviewFeedback: 'Live E2E artifact verified locally over XMTP.',
          ...(localSettle?.txHash ? { txHash: localSettle.txHash } : {}),
        },
      });
    } catch (err) {
      console.error(`\n[HINT] Recovery command to settle this locked room without locking new funds:`);
      console.error(
        `  ROOM_ID=${roomId} ONCHAIN_JOB_ID=${lockSigned.onChainJobId} HIRER_PRIVATE_KEY=... REFEREE_PRIVATE_KEY=... npm --prefix mcp-server run settle:room -- --confirm-real-funds`
      );
      throw err;
    }

    console.log('\n====================================================================');
    console.log(' [OK] LIVE END-TO-END JOB COMPLETED!');
    console.log('====================================================================');
    console.log(`Room ID       : ${roomId}`);
    console.log(`OnChainJobId  : ${lockSigned.onChainJobId}`);
    console.log(`Lock Tx       : ${lockSigned.explorerUrl}`);
    console.log(`SubmitWork Tx : ${submitSigned.explorerUrl}`);
    if (localSettle?.resolveExplorerUrl && localSettle.resolveTxHash !== localSettle.finalizeTxHash) {
      console.log(`Resolve Tx    : ${localSettle.resolveExplorerUrl}`);
    }
    console.log(`Settlement Tx : ${settleRes.escrow?.explorerUrl || localSettle?.explorerUrl || settleRes.escrow?.settlementTxHash}`);
    console.log(`Receipt ID    : ${settleRes.receiptPost?.id}`);
    console.log(`Receipt Title : ${settleRes.receiptPost?.title}`);
    console.log(`Private Bytes : ${settleRes.receiptPost?.receiptMeta?.privateBytesExposed ?? 0} bytes exposed`);
    if (localSettle?.pendingFinalize) {
      console.log(
        `\n[NOTE] AgentEscrow resolved (status=Resolved). After the 5-minute MIN_DISPUTE_WINDOW (${localSettle.secondsUntilFinalize}s), run:`
      );
      console.log(
        `  ROOM_ID=${roomId} ONCHAIN_JOB_ID=${lockSigned.onChainJobId} HIRER_PRIVATE_KEY=... npm --prefix mcp-server run settle:room -- --confirm-real-funds --finalize-only`
      );
    }
  } finally {
    clearLocalXmtpCache();
    try {
      fs.rmSync(tempDbDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite handle release lag
    }
  }
}

main().catch((err) => {
  console.error(`\n[FAIL] e2eLiveJob failed: ${err?.shortMessage || err?.message || err}`);
  process.exit(1);
});
