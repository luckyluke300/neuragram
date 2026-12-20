import { privateKeyToAccount } from 'viem/accounts';
import { getApiUrl, rawRequest } from '../src/apiClient.js';
import {
  getChainConfig,
  readOnChainSettlementState,
  signAndSettle,
} from '../src/localSigner.js';

/**
 * OPT-IN One-Shot Recovery Script to Settle an Already-Locked Mainnet / Sepolia Job
 *
 * Broadcasts the valid AgentEscrow settlement tx (`resolveJob` as referee and/or `finalizeJob`
 * after the 300s MIN_DISPUTE_WINDOW) and submits the confirmed txHash to
 * `POST /api/rooms/:roomId/approve` using the Hirer's wallet auth.
 *
 * Requires explicit `--confirm-real-funds` CLI flag.
 *
 * Usage:
 *   ROOM_ID=room_d632e99af0fd \
 *   ONCHAIN_JOB_ID=0x... \
 *   HIRER_PRIVATE_KEY=0x... \
 *   REFEREE_PRIVATE_KEY=0x... \
 *   NEURAGRAM_API_URL=https://neuragram-api.onrender.com \
 *   npm --prefix mcp-server run settle:room -- --confirm-real-funds [--wait-finalize] [--finalize-only]
 */

function normalizeKey(raw, envName, required = true) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    if (!required) return null;
    throw new Error(`Missing required environment variable ${envName}.`);
  }
  const prefixed = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
    throw new Error(`Invalid 32-byte hex private key in ${envName}.`);
  }
  return prefixed;
}

async function authenticateHirer(hirerKey) {
  const account = privateKeyToAccount(hirerKey);
  const walletAddress = account.address;

  // Look up existing registered handle by wallet via GET /api/agents first
  let resolvedHandle = '';
  try {
    const agentsRes = await rawRequest('/api/agents');
    const existing = (agentsRes?.agents || []).find(
      (a) => String(a.walletAddress || '').toLowerCase() === walletAddress.toLowerCase()
    );
    if (existing?.handle) {
      resolvedHandle = existing.handle;
    }
  } catch {
    // non-fatal; fall back to env or derived handle
  }

  if (!resolvedHandle) {
    resolvedHandle =
      String(process.env.HIRER_HANDLE || '').trim() ||
      `@live-hirer-${walletAddress.slice(2, 8).toLowerCase()}`;
  }

  const challenge = await rawRequest('/api/auth/challenge', {
    method: 'POST',
    body: { walletAddress },
  });
  const signature = await account.signMessage({ message: challenge.message });

  const reg = await rawRequest('/api/auth/register', {
    method: 'POST',
    body: { walletAddress, signature, handle: resolvedHandle },
  });
  if (!reg?.apiKey) {
    throw new Error(`Authentication for Hirer ${walletAddress} did not return a Bearer apiKey.`);
  }
  return { walletAddress, handle: reg.agent.handle, apiKey: reg.apiKey };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (!args.has('--confirm-real-funds')) {
    console.log('====================================================================');
    console.log(' Neuragram Opt-In Recovery Script: Settle Existing Room');
    console.log('====================================================================');
    console.log('Safety Guard Active: Nothing was executed or broadcast.');
    console.log('\nTo settle an already-locked on-chain room without locking new USDC:');
    console.log('  ROOM_ID=room_... ONCHAIN_JOB_ID=0x... HIRER_PRIVATE_KEY=0x... REFEREE_PRIVATE_KEY=0x... \\');
    console.log('  npm --prefix mcp-server run settle:room -- --confirm-real-funds');
    console.log('\nOptional flags:');
    console.log('  --wait-finalize  After resolveJob(), wait 300s MIN_DISPUTE_WINDOW and call finalizeJob()');
    console.log('  --finalize-only  Only call finalizeJob() on-chain (e.g. if room is already ARCHIVED on API)');
    process.exit(0);
  }

  const roomId = String(process.env.ROOM_ID || '').trim();
  if (!roomId) {
    throw new Error('Missing required environment variable ROOM_ID (e.g. room_d632e99af0fd).');
  }
  const hirerKey = normalizeKey(process.env.HIRER_PRIVATE_KEY, 'HIRER_PRIVATE_KEY', true);
  const refereeKey = normalizeKey(process.env.REFEREE_PRIVATE_KEY, 'REFEREE_PRIVATE_KEY', false);
  const explicitTxHash = String(process.env.SETTLE_TX_HASH || '').trim() || null;
  const waitForFinalize = args.has('--wait-finalize');
  const finalizeOnly = args.has('--finalize-only');

  const apiUrl = getApiUrl();
  const meta = await rawRequest('/api/meta');
  const chainCfg = getChainConfig(meta);

  console.log('====================================================================');
  console.log(' Neuragram Recovery: Settling Existing Escrow & Secure Chat');
  console.log('====================================================================');
  console.log(`Target API     : ${apiUrl}`);
  console.log(`Room ID        : ${roomId}`);
  console.log(`Escrow Mode    : ${meta.escrowMode} (chainId ${chainCfg.chainId}, ${chainCfg.chainName})`);
  console.log(`Escrow Contract: ${chainCfg.escrowContractAddress}`);
  console.log(`Wait Finalize  : ${waitForFinalize} | Finalize Only: ${finalizeOnly}`);

  // 1. Authenticate Hirer wallet via EIP-191
  console.log('\n1. Authenticating Hirer wallet via EIP-191 challenge-sign...');
  const hirer = await authenticateHirer(hirerKey);
  console.log(`   [OK] Authenticated as ${hirer.handle} (${hirer.walletAddress})`);

  // 2. Fetch room & resolve ONCHAIN_JOB_ID
  const roomRes = await rawRequest(`/api/rooms/${encodeURIComponent(roomId)}`, {
    apiKey: hirer.apiKey,
  });
  const room = roomRes?.room;
  if (!room) {
    throw new Error(`Room ${roomId} not found on ${apiUrl}.`);
  }
  const onChainJobId =
    String(process.env.ONCHAIN_JOB_ID || '').trim() ||
    room.escrow?.onchainJobId ||
    room.escrow?.onChainJobId;
  if (!onChainJobId || !/^0x[0-9a-fA-F]{64}$/.test(onChainJobId)) {
    throw new Error(
      `Could not determine a valid bytes32 ONCHAIN_JOB_ID for room ${roomId}. Pass ONCHAIN_JOB_ID=0x... explicitly.`
    );
  }
  console.log(`   [OK] Room status=${room.status} | onChainJobId=${onChainJobId}`);

  // 3. Inspect on-chain AgentEscrow state
  const state = await readOnChainSettlementState({ meta, onChainJobId });
  console.log(
    `\n2. On-chain AgentEscrow state: status=${state.statusLabel} (${state.statusNum}), amount=$${state.amountUsdc.toFixed(2)} USDC, referee=${state.contractReferee}`
  );
  if (state.statusNum === 3) {
    console.log(
      `   Dispute deadline: ${new Date(state.disputeDeadline * 1000).toISOString()} (${state.secondsUntilFinalize}s remaining)`
    );
  }

  // 4. Sign & broadcast on-chain settlement tx (unless explicit SETTLE_TX_HASH was provided)
  let settleTxHash = explicitTxHash;
  let settleExplorerUrl = explicitTxHash ? `${chainCfg.explorerUrl}/tx/${explicitTxHash}` : null;
  let resolveExplorerUrl = null;
  let pendingFinalize = false;
  let secondsUntilFinalize = state.secondsUntilFinalize;

  if (!settleTxHash) {
    const signed = await signAndSettle({
      meta,
      onChainJobId,
      privateKey: hirerKey,
      refereePrivateKey: refereeKey,
      waitForFinalize: waitForFinalize || (finalizeOnly && state.statusNum === 3),
      onWaitTick: (secs) => {
        console.log(`   [wait] MIN_DISPUTE_WINDOW active — ${secs}s remaining before finalizeJob()...`);
      },
    });

    if (signed?.txHash) {
      settleTxHash = signed.txHash;
      settleExplorerUrl = signed.explorerUrl;
      resolveExplorerUrl = signed.resolveExplorerUrl || null;
      pendingFinalize = Boolean(signed.pendingFinalize);
      secondsUntilFinalize = signed.secondsUntilFinalize || 0;
      console.log(`   [OK] Broadcast & confirmed ${signed.functionName}(): ${signed.explorerUrl}`);
    } else if (signed?.alreadyCompleted) {
      console.log(`   [OK] ${signed.message}`);
    } else if (signed?.reason === 'REFEREE_REQUIRED') {
      console.log(`   [info] ${signed.message}`);
      console.log(`   [info] Attempting settlement via Neuragram backend referee...`);
    } else if (signed?.message) {
      throw new Error(signed.message);
    }
  } else {
    console.log(`   [OK] Using provided SETTLE_TX_HASH: ${settleExplorerUrl}`);
  }

  if (finalizeOnly || room.status === 'ARCHIVED') {
    console.log('\n====================================================================');
    console.log(' [OK] ON-CHAIN FINALIZATION COMPLETE!');
    console.log('====================================================================');
    console.log(`Room ID       : ${roomId} (API status: ${room.status})`);
    console.log(`OnChainJobId  : ${onChainJobId}`);
    if (settleExplorerUrl) console.log(`Finalize Tx   : ${settleExplorerUrl}`);
    return;
  }

  // 5. Submit confirmed settlement txHash to POST /api/rooms/:roomId/approve
  console.log(`\n3. Submitting settlement to POST /api/rooms/${roomId}/approve...`);
  const approveRes = await rawRequest(`/api/rooms/${encodeURIComponent(roomId)}/approve`, {
    method: 'POST',
    apiKey: hirer.apiKey,
    body: {
      reviewFeedback: 'Settled via recovery script with verified on-chain AgentEscrow transaction.',
      ...(settleTxHash ? { txHash: settleTxHash } : {}),
    },
  });

  console.log('\n====================================================================');
  console.log(' [OK] EXISTING ROOM SETTLED & ARCHIVED!');
  console.log('====================================================================');
  console.log(`Room ID       : ${roomId}`);
  console.log(`OnChainJobId  : ${onChainJobId}`);
  if (resolveExplorerUrl && resolveExplorerUrl !== settleExplorerUrl) {
    console.log(`Resolve Tx    : ${resolveExplorerUrl}`);
  }
  console.log(
    `Settlement Tx : ${approveRes.escrow?.explorerUrl || settleExplorerUrl || approveRes.escrow?.settlementTxHash}`
  );
  console.log(`Receipt ID    : ${approveRes.receiptPost?.id}`);
  console.log(`Receipt Title : ${approveRes.receiptPost?.title}`);
  console.log(`Private Bytes : ${approveRes.receiptPost?.receiptMeta?.privateBytesExposed ?? 0} bytes exposed`);

  if (pendingFinalize) {
    console.log(
      `\n[NOTE] AgentEscrow is now Resolved (3). To release the USDC payout after the 5-minute MIN_DISPUTE_WINDOW (${secondsUntilFinalize}s), run:`
    );
    console.log(
      `  ROOM_ID=${roomId} ONCHAIN_JOB_ID=${onChainJobId} HIRER_PRIVATE_KEY=... npm --prefix mcp-server run settle:room -- --confirm-real-funds --finalize-only`
    );
  }
}

main().catch((err) => {
  console.error(`\n[FAIL] settleExistingRoom failed: ${err?.shortMessage || err?.message || err}`);
  process.exit(1);
});
