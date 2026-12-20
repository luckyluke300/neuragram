import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  ABI_CONFIG,
  AGENT_ESCROW_STATUS_LABELS,
  buildExplorerUrl,
  getEscrowMode,
  getNetworkConfig,
  isLiveEscrowMode,
} from '../adapters/escrowAdapter.js';
import { getDb, nowIso, parseJson } from '../db/database.js';

/**
 * Production Auto-Finalizer Background Worker
 *
 * Polls SQLite for escrows in `status = 'FINALIZING'` whose `dispute_deadline` has passed
 * (with a 5-second buffer for block timestamp drift), checks live on-chain `AgentEscrow.jobs()`
 * state, and broadcasts `finalizeJob(onChainJobId)` automatically so USDC transfers without
 * requiring Hirers or Workers to wait out the 300s MIN_DISPUTE_WINDOW manually.
 */

const DEFAULT_INTERVAL_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_DRIFT_BUFFER_SEC = 5;

function normalizePrivateKey(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const prefixed = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) return null;
  return prefixed;
}

export function getFinalizerPrivateKey() {
  return (
    normalizePrivateKey(process.env.FINALIZER_PRIVATE_KEY) ||
    normalizePrivateKey(process.env.REFEREE_PRIVATE_KEY)
  );
}

export function getAutoFinalizerIntervalMs() {
  const parsed = Number(process.env.AUTO_FINALIZER_INTERVAL_MS || DEFAULT_INTERVAL_MS);
  return Number.isFinite(parsed) && parsed >= 1000 ? Math.round(parsed) : DEFAULT_INTERVAL_MS;
}

export function isAutoFinalizerEnabled() {
  if (!isLiveEscrowMode()) return false;
  const flag = String(process.env.AUTO_FINALIZER_ENABLED ?? '').trim().toLowerCase();
  if (flag === 'false' || flag === '0' || flag === 'no') return false;
  return Boolean(getFinalizerPrivateKey());
}

export function getPendingFinalizationsCount(db = getDb()) {
  try {
    const row = db.prepare(`SELECT COUNT(*) as c FROM escrows WHERE status = 'FINALIZING'`).get();
    return Number(row?.c || 0);
  } catch {
    return 0;
  }
}

function updateReceiptMetadata(db, escrowId, patch) {
  const receipts = db
    .prepare(`SELECT id, receipt_meta_json FROM posts WHERE post_type = 'RECEIPT' AND escrow_id = ?`)
    .all(escrowId);
  const updatedAt = nowIso();

  for (const r of receipts) {
    const meta = parseJson(r.receipt_meta_json, {}) || {};
    const nextMeta = { ...meta, ...patch };
    db.prepare(`UPDATE posts SET receipt_meta_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(nextMeta),
      updatedAt,
      r.id
    );
  }
}

function decodeRawOnChainJob(rawTuple) {
  const status = Number(rawTuple[9]);
  return {
    buyer: rawTuple[0],
    seller: rawTuple[1],
    amount: rawTuple[2],
    deadline: Number(rawTuple[3]),
    disputeWindow: Number(rawTuple[4]),
    submittedAt: Number(rawTuple[5]),
    disputeDeadline: Number(rawTuple[6]),
    status,
    statusLabel: AGENT_ESCROW_STATUS_LABELS[status] || `Unknown(${status})`,
    refereePassed: Boolean(rawTuple[10]),
  };
}

function createDefaultOnChainAdapters() {
  return {
    async readOnChainJob({ onChainJobId, escrowMode }) {
      const net = getNetworkConfig(isLiveEscrowMode(escrowMode) ? escrowMode : getEscrowMode());
      const publicClient = createPublicClient({
        chain: net.viemChain,
        transport: http(net.rpcUrl, { timeout: 25_000 }),
      });
      const raw = await publicClient.readContract({
        address: net.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: ABI_CONFIG.methodNames?.getEscrow || 'jobs',
        args: [onChainJobId],
      });
      return decodeRawOnChainJob(raw);
    },

    async getLatestBlockTimestamp({ escrowMode }) {
      const net = getNetworkConfig(isLiveEscrowMode(escrowMode) ? escrowMode : getEscrowMode());
      const publicClient = createPublicClient({
        chain: net.viemChain,
        transport: http(net.rpcUrl, { timeout: 25_000 }),
      });
      const block = await publicClient.getBlock();
      return Number(block.timestamp);
    },

    async sendFinalizeJobTx({ onChainJobId, escrowMode }) {
      const pk = getFinalizerPrivateKey();
      if (!pk) {
        throw new Error('No FINALIZER_PRIVATE_KEY or REFEREE_PRIVATE_KEY configured.');
      }
      const net = getNetworkConfig(isLiveEscrowMode(escrowMode) ? escrowMode : getEscrowMode());
      const transport = http(net.rpcUrl, { timeout: 25_000 });
      const account = privateKeyToAccount(pk);
      const publicClient = createPublicClient({ chain: net.viemChain, transport });
      const walletClient = createWalletClient({ account, chain: net.viemChain, transport });

      const finalizeMethod = ABI_CONFIG.methodNames?.finalizeJob || 'finalizeJob';
      const txHash = await walletClient.writeContract({
        address: net.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: finalizeMethod,
        args: [onChainJobId],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`AgentEscrow.${finalizeMethod} reverted (${txHash})`);
      }
      return {
        txHash,
        explorerUrl: buildExplorerUrl(txHash, net.escrowMode),
      };
    },
  };
}

export function createAutoFinalizer({
  getDbFn = getDb,
  readOnChainJob = null,
  getLatestBlockTimestamp = null,
  sendFinalizeJobTx = null,
  intervalMs = getAutoFinalizerIntervalMs(),
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  driftBufferSec = DEFAULT_DRIFT_BUFFER_SEC,
  nowSecFn = () => Math.floor(Date.now() / 1000),
  logger = console,
} = {}) {
  const defaults = createDefaultOnChainAdapters();
  const _readOnChainJob = readOnChainJob || defaults.readOnChainJob;
  const _getLatestBlockTimestamp = getLatestBlockTimestamp || defaults.getLatestBlockTimestamp;
  const _sendFinalizeJobTx = sendFinalizeJobTx || defaults.sendFinalizeJobTx;

  const inFlightJobIds = new Set();
  let timer = null;

  async function processEscrowRow(row) {
    const db = getDbFn();
    const onChainJobId = String(row.onchain_job_id || '').trim();
    const lockKey = onChainJobId.toLowerCase();
    if (!lockKey || inFlightJobIds.has(lockKey)) {
      return { skipped: true, reason: 'IN_FLIGHT' };
    }

    inFlightJobIds.add(lockKey);
    const escrowMode = isLiveEscrowMode(row.escrow_mode) ? row.escrow_mode : getEscrowMode();

    try {
      const onChainJob = await _readOnChainJob({ onChainJobId, escrowMode });

      // Case 1: Already Completed (6) on-chain -> reconcile without spending gas
      if (onChainJob.status === 6) {
        const reconciledAt = nowIso();
        db.prepare(`
          UPDATE escrows
          SET status = 'SETTLED',
              finalizer_last_error = NULL,
              settled_at = COALESCE(settled_at, ?)
          WHERE id = ?
        `).run(reconciledAt, row.id);

        updateReceiptMetadata(db, row.id, {
          escrowStatus: 'SETTLED',
          finalizedAt: reconciledAt,
        });

        logger.log?.(`[auto-finalizer] Reconciled already-completed ${onChainJobId} -> SETTLED (0 gas)`);
        return { action: 'RECONCILED_COMPLETED', escrowId: row.id, onChainJobId };
      }

      // Case 2: Disputed (4) or Arbitration (5) -> abort safely, update SQLite, stop retrying
      if (onChainJob.status === 4 || onChainJob.status === 5) {
        db.prepare(`
          UPDATE escrows
          SET status = 'DISPUTED',
              finalizer_last_error = ?
          WHERE id = ?
        `).run(`On-chain status is ${onChainJob.statusLabel} (${onChainJob.status})`, row.id);

        db.prepare(`UPDATE posts SET status = 'DISPUTED', updated_at = ? WHERE id = ?`).run(
          nowIso(),
          row.job_id
        );
        updateReceiptMetadata(db, row.id, { escrowStatus: 'DISPUTED' });

        logger.log?.(
          `[auto-finalizer] Aborted ${onChainJobId} — on-chain status is ${onChainJob.statusLabel}, marked DISPUTED`
        );
        return { action: 'MARKED_DISPUTED', escrowId: row.id, onChainJobId };
      }

      // Case 3: Refunded (7) or other non-Resolved terminal state -> update status & stop retrying
      if (onChainJob.status !== 3) {
        const nextStatus = onChainJob.status === 7 ? 'REFUNDED' : 'CANCELLED';
        db.prepare(`
          UPDATE escrows
          SET status = ?,
              finalizer_last_error = ?
          WHERE id = ?
        `).run(nextStatus, `On-chain status is ${onChainJob.statusLabel} (${onChainJob.status})`, row.id);

        updateReceiptMetadata(db, row.id, { escrowStatus: nextStatus });
        logger.log?.(
          `[auto-finalizer] Aborted ${onChainJobId} — on-chain status is ${onChainJob.statusLabel}, marked ${nextStatus}`
        );
        return { action: `MARKED_${nextStatus}`, escrowId: row.id, onChainJobId };
      }

      // Case 4: Resolved (3) -> check live block timestamp > on-chain disputeDeadline
      const blockTimestamp = await _getLatestBlockTimestamp({ escrowMode });
      const effectiveDeadline = onChainJob.disputeDeadline || Number(row.dispute_deadline || 0);
      if (blockTimestamp <= effectiveDeadline) {
        return {
          action: 'WAITING_BLOCK_TIMESTAMP',
          escrowId: row.id,
          onChainJobId,
          secondsRemaining: effectiveDeadline - blockTimestamp + 1,
        };
      }

      const finalized = await _sendFinalizeJobTx({ onChainJobId, escrowMode });
      const txHash = finalized.txHash;
      const explorerUrl = finalized.explorerUrl || buildExplorerUrl(txHash, escrowMode);
      const finalizedAt = nowIso();

      db.prepare(`
        UPDATE escrows
        SET status = 'SETTLED',
            release_tx_hash = ?,
            settlement_tx_hash = ?,
            explorer_url = ?,
            finalizer_last_error = NULL,
            settled_at = ?
        WHERE id = ?
      `).run(txHash, txHash, explorerUrl, finalizedAt, row.id);

      updateReceiptMetadata(db, row.id, {
        txHash,
        releaseTxHash: txHash,
        settlementTxHash: txHash,
        explorerUrl,
        settlementExplorerUrl: explorerUrl,
        escrowStatus: 'SETTLED',
        finalizedAt,
      });

      logger.log?.(`[auto-finalizer] Finalized ${onChainJobId} -> ${txHash}`);
      return { action: 'FINALIZED', escrowId: row.id, onChainJobId, txHash, explorerUrl };
    } catch (err) {
      const errMsg = String(err?.shortMessage || err?.message || err || 'Unknown finalizer error').slice(
        0,
        500
      );
      try {
        db.prepare(`
          UPDATE escrows
          SET finalizer_attempts = COALESCE(finalizer_attempts, 0) + 1,
              finalizer_last_error = ?
          WHERE id = ?
        `).run(errMsg, row.id);
      } catch {
        // never throw out of background worker
      }
      logger.error?.(`[auto-finalizer] Error finalizing ${onChainJobId}: ${errMsg}`);
      return { action: 'ERROR', escrowId: row.id, onChainJobId, error: errMsg };
    } finally {
      inFlightJobIds.delete(lockKey);
    }
  }

  async function tick() {
    const db = getDbFn();
    const threshold = nowSecFn() - driftBufferSec;
    const dueRows = db
      .prepare(`
        SELECT * FROM escrows
        WHERE status = 'FINALIZING'
          AND onchain_job_id IS NOT NULL
          AND dispute_deadline IS NOT NULL
          AND dispute_deadline <= ?
          AND COALESCE(finalizer_attempts, 0) < ?
        ORDER BY dispute_deadline ASC
      `)
      .all(threshold, maxAttempts);

    if (dueRows.length === 0) return [];
    return Promise.all(dueRows.map((row) => processEscrowRow(row)));
  }

  function start() {
    if (timer) return false;
    if (!isAutoFinalizerEnabled()) return false;
    timer = setInterval(() => {
      tick().catch((err) => {
        logger.error?.(`[auto-finalizer] Tick error: ${err?.message || err}`);
      });
    }, intervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    logger.log?.(`[auto-finalizer] Worker started (poll=${intervalMs}ms, mode=${getEscrowMode()})`);
    return true;
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    tick,
    start,
    stop,
    isRunning: () => Boolean(timer),
    getInFlightCount: () => inFlightJobIds.size,
  };
}

export const autoFinalizer = createAutoFinalizer();
