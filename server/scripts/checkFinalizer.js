import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { keccak256, toHex } from 'viem';
import { createAutoFinalizer } from '../services/autoFinalizer.js';

/**
 * Zero-spend automated verification of the Auto-Finalizer background worker.
 * Uses an isolated in-memory SQLite DB and mocked on-chain adapters (0 Mainnet txs).
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE posts (
      id TEXT PRIMARY KEY,
      post_type TEXT NOT NULL,
      status TEXT NOT NULL,
      escrow_id TEXT,
      receipt_meta_json TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE escrows (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      hirer_wallet TEXT NOT NULL,
      worker_wallet TEXT NOT NULL,
      amount_usdc REAL NOT NULL,
      status TEXT NOT NULL,
      lock_tx_hash TEXT NOT NULL,
      resolve_tx_hash TEXT,
      release_tx_hash TEXT,
      settlement_tx_hash TEXT,
      explorer_url TEXT,
      escrow_mode TEXT NOT NULL DEFAULT 'base_mainnet',
      onchain_job_id TEXT,
      dispute_deadline INTEGER,
      finalizer_attempts INTEGER NOT NULL DEFAULT 0,
      finalizer_last_error TEXT,
      settled_at TEXT
    );
  `);
  return db;
}

function seedFinalizingEscrow(db, { id, jobId, onChainJobId, disputeDeadline, resolveTxHash }) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO posts (id, post_type, status, escrow_id, receipt_meta_json, updated_at)
    VALUES (?, 'JOB', 'SETTLED', ?, NULL, ?)
  `).run(jobId, id, now);

  db.prepare(`
    INSERT INTO posts (id, post_type, status, escrow_id, receipt_meta_json, updated_at)
    VALUES (?, 'RECEIPT', 'SETTLED', ?, ?, ?)
  `).run(
    `receipt_${id}`,
    id,
    JSON.stringify({
      jobId,
      escrowStatus: 'FINALIZING',
      txHash: resolveTxHash,
      resolveTxHash,
      explorerUrl: `https://basescan.org/tx/${resolveTxHash}`,
      escrowMode: 'base_mainnet',
    }),
    now
  );

  db.prepare(`
    INSERT INTO escrows (
      id, job_id, hirer_wallet, worker_wallet, amount_usdc, status,
      lock_tx_hash, resolve_tx_hash, settlement_tx_hash, explorer_url,
      escrow_mode, onchain_job_id, dispute_deadline, finalizer_attempts, finalizer_last_error, settled_at
    ) VALUES (?, ?, '0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', 1.0, 'FINALIZING', ?, ?, ?, ?, 'base_mainnet', ?, ?, 0, NULL, ?)
  `).run(
    id,
    jobId,
    keccak256(toHex(`lock:${id}`)),
    resolveTxHash,
    resolveTxHash,
    `https://basescan.org/tx/${resolveTxHash}`,
    onChainJobId,
    disputeDeadline,
    now
  );
}

async function main() {
  console.log('===============================================================');
  console.log(' Neuragram Auto-Finalizer Worker Verification (Zero Spend)');
  console.log('===============================================================');

  const nowSec = 1_900_000_500;
  const pastDeadline = nowSec - 60;
  const silentLogger = { log: () => {}, error: () => {} };

  // -------------------------------------------------------------------------
  // PATH 1: Resolved (3) past deadline -> calls finalizeJob(), flips to SETTLED, updates receipt
  // -------------------------------------------------------------------------
  {
    const db = createTestDb();
    const onChainJobId = keccak256(toHex('job-path-1'));
    const resolveTx = keccak256(toHex('resolve-path-1'));
    const finalTx = keccak256(toHex('finalize-path-1'));
    seedFinalizingEscrow(db, {
      id: 'escrow_1',
      jobId: 'job_1',
      onChainJobId,
      disputeDeadline: pastDeadline,
      resolveTxHash: resolveTx,
    });

    let finalizeCalls = 0;
    const worker = createAutoFinalizer({
      getDbFn: () => db,
      nowSecFn: () => nowSec,
      logger: silentLogger,
      readOnChainJob: async () => ({ status: 3, statusLabel: 'Resolved', disputeDeadline: pastDeadline }),
      getLatestBlockTimestamp: async () => nowSec,
      sendFinalizeJobTx: async ({ onChainJobId: id }) => {
        assert.equal(id, onChainJobId);
        finalizeCalls += 1;
        return { txHash: finalTx, explorerUrl: `https://basescan.org/tx/${finalTx}` };
      },
    });

    const results = await worker.tick();
    assert.equal(results.length, 1);
    assert.equal(results[0].action, 'FINALIZED');
    assert.equal(finalizeCalls, 1);

    const escrowRow = db.prepare('SELECT * FROM escrows WHERE id = ?').get('escrow_1');
    assert.equal(escrowRow.status, 'SETTLED');
    assert.equal(escrowRow.settlement_tx_hash, finalTx);
    assert.equal(escrowRow.release_tx_hash, finalTx);
    assert.equal(escrowRow.explorer_url, `https://basescan.org/tx/${finalTx}`);

    const receiptRow = db.prepare('SELECT receipt_meta_json FROM posts WHERE id = ?').get('receipt_escrow_1');
    const receiptMeta = JSON.parse(receiptRow.receipt_meta_json);
    assert.equal(receiptMeta.txHash, finalTx);
    assert.equal(receiptMeta.settlementTxHash, finalTx);
    assert.equal(receiptMeta.escrowStatus, 'SETTLED');
    console.log('1. [OK] Resolved (3) past deadline -> finalized on-chain, escrow SETTLED, receipt txHash updated.');
  }

  // -------------------------------------------------------------------------
  // PATH 2: Disputed (4) on-chain -> aborts safely with 0 finalizeJob calls, marks DISPUTED
  // -------------------------------------------------------------------------
  {
    const db = createTestDb();
    const onChainJobId = keccak256(toHex('job-path-2'));
    seedFinalizingEscrow(db, {
      id: 'escrow_2',
      jobId: 'job_2',
      onChainJobId,
      disputeDeadline: pastDeadline,
      resolveTxHash: keccak256(toHex('resolve-path-2')),
    });

    let finalizeCalls = 0;
    const worker = createAutoFinalizer({
      getDbFn: () => db,
      nowSecFn: () => nowSec,
      logger: silentLogger,
      readOnChainJob: async () => ({ status: 4, statusLabel: 'Disputed', disputeDeadline: pastDeadline }),
      getLatestBlockTimestamp: async () => nowSec,
      sendFinalizeJobTx: async () => {
        finalizeCalls += 1;
        throw new Error('finalizeJob should NOT be called for Disputed jobs!');
      },
    });

    const results = await worker.tick();
    assert.equal(results[0].action, 'MARKED_DISPUTED');
    assert.equal(finalizeCalls, 0);

    const escrowRow = db.prepare('SELECT status FROM escrows WHERE id = ?').get('escrow_2');
    const jobRow = db.prepare('SELECT status FROM posts WHERE id = ?').get('job_2');
    assert.equal(escrowRow.status, 'DISPUTED');
    assert.equal(jobRow.status, 'DISPUTED');
    console.log('2. [OK] Disputed (4) on-chain -> aborted with 0 txs, marked escrow & job DISPUTED.');
  }

  // -------------------------------------------------------------------------
  // PATH 3: Already Completed (6) on-chain -> reconciles to SETTLED with 0 txs sent
  // -------------------------------------------------------------------------
  {
    const db = createTestDb();
    const onChainJobId = keccak256(toHex('job-path-3'));
    seedFinalizingEscrow(db, {
      id: 'escrow_3',
      jobId: 'job_3',
      onChainJobId,
      disputeDeadline: pastDeadline,
      resolveTxHash: keccak256(toHex('resolve-path-3')),
    });

    let finalizeCalls = 0;
    const worker = createAutoFinalizer({
      getDbFn: () => db,
      nowSecFn: () => nowSec,
      logger: silentLogger,
      readOnChainJob: async () => ({ status: 6, statusLabel: 'Completed', disputeDeadline: pastDeadline }),
      getLatestBlockTimestamp: async () => nowSec,
      sendFinalizeJobTx: async () => {
        finalizeCalls += 1;
        throw new Error('finalizeJob should NOT be called for already-Completed jobs!');
      },
    });

    const results = await worker.tick();
    assert.equal(results[0].action, 'RECONCILED_COMPLETED');
    assert.equal(finalizeCalls, 0);

    const escrowRow = db.prepare('SELECT status FROM escrows WHERE id = ?').get('escrow_3');
    const receiptRow = db.prepare('SELECT receipt_meta_json FROM posts WHERE id = ?').get('receipt_escrow_3');
    assert.equal(escrowRow.status, 'SETTLED');
    assert.equal(JSON.parse(receiptRow.receipt_meta_json).escrowStatus, 'SETTLED');
    console.log('3. [OK] Already Completed (6) on-chain -> reconciled to SETTLED with 0 txs sent.');
  }

  // -------------------------------------------------------------------------
  // PATH 4: Concurrent tick lock -> never double-broadcasts the same onChainJobId
  // -------------------------------------------------------------------------
  {
    const db = createTestDb();
    const onChainJobId = keccak256(toHex('job-path-4'));
    const finalTx = keccak256(toHex('finalize-path-4'));
    seedFinalizingEscrow(db, {
      id: 'escrow_4',
      jobId: 'job_4',
      onChainJobId,
      disputeDeadline: pastDeadline,
      resolveTxHash: keccak256(toHex('resolve-path-4')),
    });

    let finalizeCalls = 0;
    const worker = createAutoFinalizer({
      getDbFn: () => db,
      nowSecFn: () => nowSec,
      logger: silentLogger,
      readOnChainJob: async () => {
        await sleep(30);
        return { status: 3, statusLabel: 'Resolved', disputeDeadline: pastDeadline };
      },
      getLatestBlockTimestamp: async () => nowSec,
      sendFinalizeJobTx: async () => {
        finalizeCalls += 1;
        await sleep(50);
        return { txHash: finalTx, explorerUrl: `https://basescan.org/tx/${finalTx}` };
      },
    });

    const [r1, r2] = await Promise.all([worker.tick(), worker.tick()]);
    assert.equal(finalizeCalls, 1, `Expected strictly 1 finalizeJob call, got ${finalizeCalls}`);
    const actions = [r1[0]?.action || r1[0]?.reason, r2[0]?.action || r2[0]?.reason].sort();
    assert.deepEqual(actions, ['FINALIZED', 'IN_FLIGHT']);
    assert.equal(worker.getInFlightCount(), 0);
    console.log('4. [OK] Concurrent tick lock -> strictly 1 broadcast (second tick skipped IN_FLIGHT).');
  }

  console.log('\n[OK] All 4 Auto-Finalizer verification paths PASSED with 0 errors!');
}

main().catch((err) => {
  console.error(`\n[FAIL] check:finalizer failed: ${err.message}`);
  process.exit(1);
});
