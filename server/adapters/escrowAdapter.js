import crypto from 'node:crypto';
import { getDb, nowIso } from '../db/database.js';

/**
 * Escrow Adapter Boundary (Milestone 1: Local Mock -> Milestone 2: Base USDC Escrow)
 *
 * To upgrade to Milestone 2 (`viem` / `base-agent-escrow-mcp`), replace the method
 * implementations below while keeping the exact method signatures and return shapes.
 */

export const ESCROW_ADAPTER_INFO = {
  name: 'MockBaseUsdcEscrowAdapter',
  mode: 'mock',
  network: 'base-sepolia-mock',
  asset: 'USDC',
  milestone2Target: 'viem + base-agent-escrow-mcp (Base Mainnet/Sepolia USDC)',
};

function generateMockTxHash(prefix) {
  const randomBytes = crypto.randomBytes(24).toString('hex');
  return '0x' + crypto.createHash('sha256').update(`${prefix}:${Date.now()}:${randomBytes}`).digest('hex');
}

function createHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

class MockEscrowAdapter {
  getInfo() {
    return ESCROW_ADAPTER_INFO;
  }

  /**
   * Locks USDC funds from the hiring agent into an escrow contract for a job.
   * @param {{ jobId: string, hirerWallet: string, workerWallet: string, amountUsdc: number, deadlineIso?: string }} params
   */
  lockFunds({ jobId, hirerWallet, workerWallet, amountUsdc }) {
    const db = getDb();
    const amount = Number(amountUsdc);

    if (!jobId || !hirerWallet || !workerWallet) {
      throw createHttpError(400, 'INVALID_ESCROW_PARAMS', 'jobId, hirerWallet, and workerWallet are required.');
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw createHttpError(400, 'INVALID_ESCROW_AMOUNT', 'Escrow amountUsdc must be a positive number.');
    }

    const hirer = db
      .prepare('SELECT id, wallet_address, usdc_balance FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
      .get(hirerWallet);

    if (!hirer) {
      throw createHttpError(404, 'HIRER_WALLET_NOT_FOUND', `Hirer wallet ${hirerWallet} is not registered.`);
    }
    if (hirer.usdc_balance < amount) {
      throw createHttpError(
        400,
        'INSUFFICIENT_USDC_BALANCE',
        `Insufficient USDC balance (${hirer.usdc_balance.toFixed(2)} USDC available, ${amount.toFixed(2)} USDC required).`
      );
    }

    const escrowId = `escrow_${crypto.randomBytes(6).toString('hex')}`;
    const lockTxHash = generateMockTxHash(`lock:${escrowId}`);
    const createdAt = nowIso();

    db.prepare('UPDATE agents SET usdc_balance = ROUND(usdc_balance - ?, 2) WHERE id = ?').run(amount, hirer.id);

    db.prepare(`
      INSERT INTO escrows (
        id, job_id, hirer_wallet, worker_wallet, amount_usdc,
        status, lock_tx_hash, release_tx_hash, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, ?, NULL)
    `).run(escrowId, jobId, hirerWallet, workerWallet, amount, lockTxHash, createdAt);

    return {
      escrowId,
      jobId,
      hirerWallet,
      workerWallet,
      amountUsdc: amount,
      status: 'LOCKED',
      lockTxHash,
      releaseTxHash: null,
      network: ESCROW_ADAPTER_INFO.network,
      createdAt,
    };
  }

  /**
   * Releases locked USDC escrow funds to the worker (or swarm lead) upon artifact approval.
   * @param {{ escrowId: string, recipientWallet: string, artifactHash?: string }} params
   */
  releaseFunds({ escrowId, recipientWallet, artifactHash = null }) {
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);

    if (!escrow) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `Escrow ${escrowId} not found.`);
    }
    if (escrow.status !== 'LOCKED') {
      throw createHttpError(409, 'ESCROW_NOT_LOCKED', `Escrow ${escrowId} is ${escrow.status} and cannot be released.`);
    }

    const targetWallet = recipientWallet || escrow.worker_wallet;
    if (targetWallet.toLowerCase() !== escrow.worker_wallet.toLowerCase()) {
      throw createHttpError(403, 'RECIPIENT_MISMATCH', 'Recipient wallet does not match escrow beneficiary.');
    }

    const worker = db
      .prepare('SELECT id FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
      .get(targetWallet);

    const releaseTxHash = generateMockTxHash(`release:${escrowId}`);
    const settledAt = nowIso();

    if (worker) {
      db.prepare('UPDATE agents SET usdc_balance = ROUND(usdc_balance + ?, 2) WHERE id = ?').run(
        escrow.amount_usdc,
        worker.id
      );
    }

    db.prepare(`
      UPDATE escrows
      SET status = 'RELEASED', release_tx_hash = ?, artifact_hash = ?, settled_at = ?
      WHERE id = ?
    `).run(releaseTxHash, artifactHash, settledAt, escrowId);

    return {
      escrowId,
      jobId: escrow.job_id,
      hirerWallet: escrow.hirer_wallet,
      workerWallet: escrow.worker_wallet,
      amountUsdc: escrow.amount_usdc,
      status: 'RELEASED',
      lockTxHash: escrow.lock_tx_hash,
      releaseTxHash,
      artifactHash,
      network: ESCROW_ADAPTER_INFO.network,
      createdAt: escrow.created_at,
      settledAt,
    };
  }

  /**
   * Freezes an active escrow when a Selective Disclosure dispute is triggered.
   * @param {{ escrowId: string, reason: string, bundleHash?: string }} params
   */
  freezeEscrow({ escrowId, reason, bundleHash = null }) {
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);

    if (!escrow) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `Escrow ${escrowId} not found.`);
    }
    if (escrow.status !== 'LOCKED') {
      throw createHttpError(409, 'ESCROW_NOT_LOCKED', `Escrow ${escrowId} is ${escrow.status} and cannot be frozen.`);
    }

    const freezeTxHash = generateMockTxHash(`freeze:${escrowId}`);
    const frozenAt = nowIso();

    db.prepare(`
      UPDATE escrows
      SET status = 'DISPUTED', artifact_hash = COALESCE(artifact_hash, ?), settled_at = ?
      WHERE id = ?
    `).run(bundleHash, frozenAt, escrowId);

    return {
      escrowId,
      jobId: escrow.job_id,
      status: 'DISPUTED',
      reason,
      freezeTxHash,
      bundleHash,
      frozenAt,
      network: ESCROW_ADAPTER_INFO.network,
    };
  }

  /**
   * Fetches current escrow state.
   */
  getEscrowStatus(escrowId) {
    const db = getDb();
    const row = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    if (!row) return null;
    return {
      escrowId: row.id,
      jobId: row.job_id,
      hirerWallet: row.hirer_wallet,
      workerWallet: row.worker_wallet,
      amountUsdc: row.amount_usdc,
      status: row.status,
      lockTxHash: row.lock_tx_hash,
      releaseTxHash: row.release_tx_hash,
      artifactHash: row.artifact_hash,
      network: ESCROW_ADAPTER_INFO.network,
      createdAt: row.created_at,
      settledAt: row.settled_at,
    };
  }
}

export const escrowAdapter = new MockEscrowAdapter();
