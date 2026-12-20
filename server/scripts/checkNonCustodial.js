import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { encodeEventTopics, encodeAbiParameters, keccak256, parseUnits, toHex } from 'viem';
import {
  ABI_CONFIG,
  DEFAULT_BASE_MAINNET_ESCROW,
  USDC_DECIMALS,
} from '../adapters/escrowAdapter.js';
import {
  recordVerifiedTx,
  verifyDisputeTx,
  verifyLockTx,
  verifySettleTx,
  verifySubmitWorkTx,
} from '../services/txVerifier.js';

/**
 * Zero-spend automated unit + integration test for non-custodial on-chain txHash verification
 * and SQLite txHash replay protection. Uses synthetic ABI-encoded AgentEscrow event logs
 * and an isolated in-memory SQLite database (zero Mainnet transactions, zero DB pollution).
 */

const CONTRACT = DEFAULT_BASE_MAINNET_ESCROW;
const WRONG_CONTRACT = '0x1111111111111111111111111111111111111111';
const HIRER = '0x5db2b38c9910099110000000000000000000a08b';
const WORKER = '0xe8cf1234567890abcdef1234567890abcdef4cc9';
const REFEREE = '0x9999999999999999999999999999999999999999';
const ATTACKER = '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

const ONCHAIN_JOB_ID = keccak256(toHex('test-onchain-job-1'));
const OTHER_JOB_ID = keccak256(toHex('test-onchain-job-other'));
const SPEC_HASH = keccak256(toHex('test-spec-hash'));
const DECISION_HASH = keccak256(toHex('test-decision-hash'));

function buildEventLog(eventName, args, address = CONTRACT) {
  const eventAbi = ABI_CONFIG.escrowAbi.find(
    (item) => item.type === 'event' && item.name === eventName
  );
  if (!eventAbi) throw new Error(`Event ${eventName} not found in escrowAbi`);

  const topics = encodeEventTopics({
    abi: ABI_CONFIG.escrowAbi,
    eventName,
    args,
  });
  const nonIndexedInputs = eventAbi.inputs.filter((i) => !i.indexed);
  const data =
    nonIndexedInputs.length > 0
      ? encodeAbiParameters(
          nonIndexedInputs,
          nonIndexedInputs.map((i) => args[i.name])
        )
      : '0x';

  return { address, topics, data };
}

function createMockDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE verified_tx_hashes (
      tx_hash TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      job_id TEXT,
      escrow_id TEXT,
      onchain_job_id TEXT,
      sender_wallet TEXT NOT NULL,
      verified_at TEXT NOT NULL
    );
  `);
  return db;
}

function createMockPublicClient(fixtures) {
  return {
    async getTransactionReceipt({ hash }) {
      const f = fixtures.get(hash.toLowerCase());
      if (!f) throw new Error(`Receipt not found for ${hash}`);
      return f.receipt;
    },
    async getTransaction({ hash }) {
      const f = fixtures.get(hash.toLowerCase());
      if (!f) throw new Error(`Tx not found for ${hash}`);
      return f.tx;
    },
  };
}

async function expectErrorCode(promise, expectedCode, label) {
  try {
    await promise;
    assert.fail(`Expected ${label} to reject with ${expectedCode}, but it succeeded.`);
  } catch (err) {
    assert.equal(
      err.code,
      expectedCode,
      `${label}: expected code ${expectedCode}, got ${err.code} (${err.message})`
    );
    console.log(`   [OK] Rejected ${label} -> ${err.code}`);
  }
}

async function main() {
  console.log('==========================================================');
  console.log(' Neuragram Non-Custodial txVerifier Test (Milestone 5A)');
  console.log('==========================================================');

  const db = createMockDb();
  const fixtures = new Map();

  const txLockOk = keccak256(toHex('tx-lock-ok'));
  const txLockReverted = keccak256(toHex('tx-lock-reverted'));
  const txLockWrongContract = keccak256(toHex('tx-lock-wrong-contract'));
  const txLockLowAmount = keccak256(toHex('tx-lock-low-amount'));
  const txSubmitOk = keccak256(toHex('tx-submit-ok'));
  const txResolveOk = keccak256(toHex('tx-resolve-ok'));
  const txResolveFailed = keccak256(toHex('tx-resolve-failed'));
  const txCompleteOk = keccak256(toHex('tx-complete-ok'));
  const txDisputeReqOk = keccak256(toHex('tx-dispute-req-ok'));
  const txDisputeEscOk = keccak256(toHex('tx-dispute-esc-ok'));

  const amount25 = parseUnits('25', USDC_DECIMALS);
  const amount5 = parseUnits('5', USDC_DECIMALS);

  fixtures.set(txLockOk, {
    tx: { hash: txLockOk, from: HIRER, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000001n,
      logs: [
        buildEventLog('JobCreated', {
          jobId: ONCHAIN_JOB_ID,
          buyer: HIRER,
          seller: WORKER,
          amount: amount25,
          specHash: SPEC_HASH,
        }),
      ],
    },
  });

  fixtures.set(txLockReverted, {
    tx: { hash: txLockReverted, from: HIRER, to: CONTRACT, input: '0x' },
    receipt: { status: 'reverted', to: CONTRACT, blockNumber: 28000002n, logs: [] },
  });

  fixtures.set(txLockWrongContract, {
    tx: { hash: txLockWrongContract, from: HIRER, to: WRONG_CONTRACT, input: '0x' },
    receipt: { status: 'success', to: WRONG_CONTRACT, blockNumber: 28000003n, logs: [] },
  });

  fixtures.set(txLockLowAmount, {
    tx: { hash: txLockLowAmount, from: HIRER, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000004n,
      logs: [
        buildEventLog('JobCreated', {
          jobId: ONCHAIN_JOB_ID,
          buyer: HIRER,
          seller: WORKER,
          amount: amount5,
          specHash: SPEC_HASH,
        }),
      ],
    },
  });

  fixtures.set(txSubmitOk, {
    tx: { hash: txSubmitOk, from: WORKER, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000005n,
      logs: [
        buildEventLog('WorkSubmitted', {
          jobId: ONCHAIN_JOB_ID,
          decisionHash: DECISION_HASH,
        }),
      ],
    },
  });

  fixtures.set(txResolveOk, {
    tx: { hash: txResolveOk, from: REFEREE, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000006n,
      logs: [
        buildEventLog('JobResolved', {
          jobId: ONCHAIN_JOB_ID,
          passed: true,
          disputeDeadline: 1900000000n,
        }),
      ],
    },
  });

  fixtures.set(txResolveFailed, {
    tx: { hash: txResolveFailed, from: REFEREE, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000007n,
      logs: [
        buildEventLog('JobResolved', {
          jobId: ONCHAIN_JOB_ID,
          passed: false,
          disputeDeadline: 1900000000n,
        }),
      ],
    },
  });

  fixtures.set(txCompleteOk, {
    tx: { hash: txCompleteOk, from: HIRER, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000008n,
      logs: [
        buildEventLog('JobCompleted', {
          jobId: ONCHAIN_JOB_ID,
          seller: WORKER,
          sellerAmount: parseUnits('24.5', USDC_DECIMALS),
          fee: parseUnits('0.5', USDC_DECIMALS),
        }),
      ],
    },
  });

  fixtures.set(txDisputeReqOk, {
    tx: { hash: txDisputeReqOk, from: HIRER, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000009n,
      logs: [
        buildEventLog('DisputeRequested', {
          jobId: ONCHAIN_JOB_ID,
          by: HIRER,
        }),
      ],
    },
  });

  fixtures.set(txDisputeEscOk, {
    tx: { hash: txDisputeEscOk, from: WORKER, to: CONTRACT, input: '0x' },
    receipt: {
      status: 'success',
      to: CONTRACT,
      blockNumber: 28000010n,
      logs: [
        buildEventLog('DisputeEscalated', {
          jobId: ONCHAIN_JOB_ID,
          bondPayer: WORKER,
          bondAmount: parseUnits('5', USDC_DECIMALS),
        }),
      ],
    },
  });

  const opts = {
    escrowMode: 'base_mainnet',
    escrowContractAddress: CONTRACT,
    publicClient: createMockPublicClient(fixtures),
    db,
  };

  console.log('\n1. Testing verifyLockTx + txHash replay protection...');
  const lockRes = await verifyLockTx(
    {
      txHash: txLockOk,
      expectedHirer: HIRER,
      expectedWorker: WORKER,
      expectedAmountUsdc: 25,
    },
    opts
  );
  assert.equal(lockRes.onChainJobId, ONCHAIN_JOB_ID);
  assert.equal(lockRes.amountUsdc, 25);
  assert.equal(lockRes.chainId, 8453);
  assert.equal(lockRes.explorerUrl, `https://basescan.org/tx/${txLockOk}`);
  recordVerifiedTx(
    {
      txHash: lockRes.txHash,
      action: 'LOCK_ESCROW',
      chainId: lockRes.chainId,
      jobId: 'job_test_1',
      escrowId: 'escrow_test_1',
      onChainJobId: lockRes.onChainJobId,
      senderWallet: lockRes.senderWallet,
    },
    { db }
  );
  console.log(`   [OK] verifyLockTx decoded onChainJobId=${lockRes.onChainJobId.slice(0, 14)}... ($25 USDC, Base Mainnet)`);

  await expectErrorCode(
    verifyLockTx(
      { txHash: txLockOk, expectedHirer: HIRER, expectedWorker: WORKER, expectedAmountUsdc: 25 },
      opts
    ),
    'TX_HASH_ALREADY_USED',
    'replayed lock txHash'
  );
  await expectErrorCode(
    verifyLockTx(
      { txHash: txLockReverted, expectedHirer: HIRER, expectedWorker: WORKER, expectedAmountUsdc: 25 },
      opts
    ),
    'TX_REVERTED',
    'reverted tx'
  );
  await expectErrorCode(
    verifyLockTx(
      { txHash: txLockWrongContract, expectedHirer: HIRER, expectedWorker: WORKER, expectedAmountUsdc: 25 },
      opts
    ),
    'TX_CONTRACT_MISMATCH',
    'wrong contract address'
  );
  await expectErrorCode(
    verifyLockTx(
      { txHash: txLockLowAmount, expectedHirer: HIRER, expectedWorker: WORKER, expectedAmountUsdc: 25 },
      opts
    ),
    'LOCK_AMOUNT_TOO_LOW',
    'underfunded escrow amount'
  );
  await expectErrorCode(
    verifyLockTx(
      { txHash: txLockLowAmount, expectedHirer: ATTACKER, expectedWorker: WORKER, expectedAmountUsdc: 5 },
      opts
    ),
    'TX_SENDER_MISMATCH',
    'wrong hirer sender'
  );

  console.log('\n2. Testing verifySubmitWorkTx...');
  const submitRes = await verifySubmitWorkTx(
    { txHash: txSubmitOk, expectedWorker: WORKER, expectedJobId: ONCHAIN_JOB_ID },
    opts
  );
  assert.equal(submitRes.onChainJobId, ONCHAIN_JOB_ID);
  assert.equal(submitRes.decisionHash, DECISION_HASH);
  console.log(`   [OK] verifySubmitWorkTx decoded WorkSubmitted decisionHash=${submitRes.decisionHash.slice(0, 14)}...`);

  await expectErrorCode(
    verifySubmitWorkTx({ txHash: txSubmitOk, expectedWorker: WORKER, expectedJobId: OTHER_JOB_ID }, opts),
    'ONCHAIN_JOB_ID_MISMATCH',
    'wrong jobId on submitWork'
  );
  await expectErrorCode(
    verifySubmitWorkTx({ txHash: txSubmitOk, expectedWorker: ATTACKER, expectedJobId: ONCHAIN_JOB_ID }, opts),
    'TX_SENDER_MISMATCH',
    'wrong worker on submitWork'
  );

  console.log('\n3. Testing verifySettleTx (JobResolved & JobCompleted)...');
  const resolveRes = await verifySettleTx(
    { txHash: txResolveOk, expectedCaller: HIRER, expectedJobId: ONCHAIN_JOB_ID },
    opts
  );
  assert.equal(resolveRes.eventName, 'JobResolved');
  assert.equal(resolveRes.passed, true);
  console.log(`   [OK] verifySettleTx verified JobResolved(passed=true)`);

  const completeRes = await verifySettleTx(
    { txHash: txCompleteOk, expectedCaller: HIRER, expectedJobId: ONCHAIN_JOB_ID },
    opts
  );
  assert.equal(completeRes.eventName, 'JobCompleted');
  console.log(`   [OK] verifySettleTx verified JobCompleted`);

  await expectErrorCode(
    verifySettleTx({ txHash: txResolveFailed, expectedCaller: HIRER, expectedJobId: ONCHAIN_JOB_ID }, opts),
    'JOB_RESOLVED_AS_FAILED',
    'JobResolved with passed=false'
  );

  console.log('\n4. Testing verifyDisputeTx (DisputeRequested & DisputeEscalated)...');
  const dispReq = await verifyDisputeTx(
    { txHash: txDisputeReqOk, expectedCaller: HIRER, expectedJobId: ONCHAIN_JOB_ID },
    opts
  );
  assert.equal(dispReq.eventName, 'DisputeRequested');
  console.log(`   [OK] verifyDisputeTx verified DisputeRequested`);

  const dispEsc = await verifyDisputeTx(
    { txHash: txDisputeEscOk, expectedCaller: WORKER, expectedJobId: ONCHAIN_JOB_ID },
    opts
  );
  assert.equal(dispEsc.eventName, 'DisputeEscalated');
  console.log(`   [OK] verifyDisputeTx verified DisputeEscalated`);

  await expectErrorCode(
    verifyDisputeTx({ txHash: txDisputeReqOk, expectedCaller: ATTACKER, expectedJobId: ONCHAIN_JOB_ID }, opts),
    'TX_SENDER_MISMATCH',
    'wrong caller on dispute'
  );

  console.log('\n[OK] All Non-Custodial txVerifier & replay-protection tests PASSED with 0 errors!');
}

main().catch((err) => {
  console.error(`\n[FAIL] check:noncustodial failed: ${err.message}`);
  process.exit(1);
});
