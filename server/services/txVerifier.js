import { decodeEventLog, decodeFunctionData, formatUnits, isHash, parseUnits } from 'viem';
import {
  ABI_CONFIG,
  USDC_DECIMALS,
  buildExplorerUrl,
  createOnChainPublicClient,
  getEscrowMode,
  getNetworkConfig,
  isLiveEscrowMode,
} from '../adapters/escrowAdapter.js';
import { getDb, nowIso } from '../db/database.js';

function createHttpError(status, code, message, details = undefined) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

export function normalizeTxHash(txHash) {
  const value = String(txHash || '').trim();
  if (!isHash(value)) {
    throw createHttpError(
      400,
      'INVALID_TX_HASH',
      `Invalid transaction hash "${value}". Expected a 0x-prefixed 32-byte hex hash.`
    );
  }
  return value.toLowerCase();
}

export function assertTxNotReused(txHash, { db = getDb() } = {}) {
  const normalized = normalizeTxHash(txHash);
  const existing = db
    .prepare('SELECT tx_hash, action, job_id, escrow_id, verified_at FROM verified_tx_hashes WHERE tx_hash = ?')
    .get(normalized);
  if (existing) {
    throw createHttpError(
      409,
      'TX_HASH_ALREADY_USED',
      `Transaction ${normalized} was already verified and consumed for ${existing.action} (job=${existing.job_id || 'n/a'}). Replay rejected.`
    );
  }
  return normalized;
}

export function recordVerifiedTx(
  { txHash, action, chainId, jobId = null, escrowId = null, onChainJobId = null, senderWallet },
  { db = getDb() } = {}
) {
  const normalized = normalizeTxHash(txHash);
  try {
    db.prepare(`
      INSERT INTO verified_tx_hashes (
        tx_hash, action, chain_id, job_id, escrow_id, onchain_job_id, sender_wallet, verified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      normalized,
      String(action),
      Number(chainId),
      jobId,
      escrowId,
      onChainJobId,
      String(senderWallet || '').toLowerCase(),
      nowIso()
    );
  } catch (err) {
    if (String(err?.message || '').toLowerCase().includes('unique')) {
      throw createHttpError(
        409,
        'TX_HASH_ALREADY_USED',
        `Transaction ${normalized} has already been consumed. Replay rejected.`
      );
    }
    throw err;
  }
  return normalized;
}

function resolveVerifierContext(options = {}) {
  const mode = options.escrowMode || getEscrowMode();
  if (!isLiveEscrowMode(mode) && !options.publicClient) {
    throw createHttpError(
      400,
      'NON_LIVE_ESCROW_MODE',
      `On-chain txHash verification requires ESCROW_MODE=base_sepolia or base_mainnet (current: ${mode}).`
    );
  }
  const net = getNetworkConfig(isLiveEscrowMode(mode) ? mode : 'base_mainnet');
  const escrowContractAddress = (
    options.escrowContractAddress || net.escrowContractAddress
  ).trim();
  const publicClient = options.publicClient || createOnChainPublicClient(net.escrowMode);
  const db = options.db || getDb();
  return { mode: net.escrowMode, net, escrowContractAddress, publicClient, db };
}

async function fetchConfirmedEscrowTx({ txHash, publicClient, escrowContractAddress, net }) {
  const normalized = normalizeTxHash(txHash);

  let receipt;
  let tx;
  try {
    [receipt, tx] = await Promise.all([
      publicClient.getTransactionReceipt({ hash: normalized }),
      publicClient.getTransaction({ hash: normalized }),
    ]);
  } catch (err) {
    throw createHttpError(
      400,
      'TX_NOT_FOUND_OR_UNCONFIRMED',
      `Could not fetch confirmed transaction ${normalized} on ${net.label} (chainId ${net.chainId}): ${err?.shortMessage || err?.message || err}`
    );
  }

  if (!receipt || !tx) {
    throw createHttpError(
      400,
      'TX_NOT_FOUND_OR_UNCONFIRMED',
      `Transaction ${normalized} was not found or is not yet confirmed on ${net.label}.`
    );
  }

  if (receipt.status !== 'success') {
    throw createHttpError(
      400,
      'TX_REVERTED',
      `Transaction ${normalized} reverted on-chain on ${net.label} and cannot be accepted.`
    );
  }

  const targetAddress = (receipt.to || tx.to || '').toLowerCase();
  if (targetAddress !== escrowContractAddress.toLowerCase()) {
    throw createHttpError(
      400,
      'TX_CONTRACT_MISMATCH',
      `Transaction ${normalized} targeted ${receipt.to || tx.to || 'null'}, expected AgentEscrow contract ${escrowContractAddress} on ${net.label}.`
    );
  }

  return { normalized, receipt, tx };
}

function decodeMatchingLogs(receipt, escrowContractAddress, allowedEvents) {
  const matches = [];
  const expectedAddr = escrowContractAddress.toLowerCase();
  for (const log of receipt.logs || []) {
    if (!log?.address || log.address.toLowerCase() !== expectedAddr) continue;
    try {
      const decoded = decodeEventLog({
        abi: ABI_CONFIG.escrowAbi,
        data: log.data,
        topics: log.topics,
      });
      if (allowedEvents.includes(decoded.eventName)) {
        matches.push(decoded);
      }
    } catch {
      // ignore non-matching logs
    }
  }
  return matches;
}

function tryDecodeCall(tx) {
  if (!tx?.input || tx.input === '0x') return null;
  try {
    return decodeFunctionData({
      abi: ABI_CONFIG.escrowAbi,
      data: tx.input,
    });
  } catch {
    return null;
  }
}

/**
 * 1. Verify AgentEscrow.createJob(...) transaction on-chain.
 * Confirms: tx succeeded, targeted AgentEscrow, sent by expectedHirer, emitted JobCreated
 * matching expectedHirer, expectedWorker, and amount >= expectedAmountUsdc.
 */
export async function verifyLockTx(
  { txHash, expectedHirer, expectedWorker, expectedAmountUsdc, expectedJobId = null },
  options = {}
) {
  const { mode, net, escrowContractAddress, publicClient, db } = resolveVerifierContext(options);
  assertTxNotReused(txHash, { db });

  const { normalized, receipt, tx } = await fetchConfirmedEscrowTx({
    txHash,
    publicClient,
    escrowContractAddress,
    net,
  });

  if (expectedHirer && tx.from.toLowerCase() !== expectedHirer.toLowerCase()) {
    throw createHttpError(
      403,
      'TX_SENDER_MISMATCH',
      `Lock transaction sender ${tx.from} does not match expected hiring agent wallet ${expectedHirer}.`
    );
  }

  const events = decodeMatchingLogs(receipt, escrowContractAddress, ['JobCreated']);
  if (events.length === 0) {
    throw createHttpError(
      400,
      'MISSING_JOB_CREATED_EVENT',
      `Transaction ${normalized} did not emit a JobCreated event from AgentEscrow (${escrowContractAddress}).`
    );
  }

  const jobCreated = events[0].args;
  const onChainJobId = jobCreated.jobId;
  const buyer = jobCreated.buyer;
  const seller = jobCreated.seller;
  const amountRaw = BigInt(jobCreated.amount);
  const specHash = jobCreated.specHash;

  if (expectedHirer && buyer.toLowerCase() !== expectedHirer.toLowerCase()) {
    throw createHttpError(
      403,
      'LOCK_BUYER_MISMATCH',
      `On-chain JobCreated buyer (${buyer}) does not match hiring agent (${expectedHirer}).`
    );
  }
  if (expectedWorker && seller.toLowerCase() !== expectedWorker.toLowerCase()) {
    throw createHttpError(
      400,
      'LOCK_SELLER_MISMATCH',
      `On-chain JobCreated seller (${seller}) does not match accepted bidder wallet (${expectedWorker}).`
    );
  }
  if (expectedJobId && onChainJobId.toLowerCase() !== expectedJobId.toLowerCase()) {
    throw createHttpError(
      400,
      'ONCHAIN_JOB_ID_MISMATCH',
      `On-chain JobCreated jobId (${onChainJobId}) does not match expectedJobId (${expectedJobId}).`
    );
  }

  const expectedAmountUnits = parseUnits(
    Number(expectedAmountUsdc || 0).toFixed(USDC_DECIMALS),
    USDC_DECIMALS
  );
  if (amountRaw < expectedAmountUnits) {
    throw createHttpError(
      400,
      'LOCK_AMOUNT_TOO_LOW',
      `On-chain locked amount (${formatUnits(amountRaw, USDC_DECIMALS)} USDC) is less than required bid amount (${formatUnits(expectedAmountUnits, USDC_DECIMALS)} USDC).`
    );
  }

  return {
    txHash: normalized,
    onChainJobId,
    buyer,
    seller,
    amountUsdc: Number(formatUnits(amountRaw, USDC_DECIMALS)),
    amountRaw,
    specHash,
    senderWallet: tx.from,
    chainId: net.chainId,
    escrowMode: mode,
    blockNumber: receipt.blockNumber ? Number(receipt.blockNumber) : null,
    explorerUrl: buildExplorerUrl(normalized, mode),
  };
}

/**
 * 2. Verify AgentEscrow.submitWork(jobId, decisionHash) transaction on-chain.
 */
export async function verifySubmitWorkTx(
  { txHash, expectedWorker, expectedJobId },
  options = {}
) {
  const { mode, net, escrowContractAddress, publicClient, db } = resolveVerifierContext(options);
  assertTxNotReused(txHash, { db });

  const { normalized, receipt, tx } = await fetchConfirmedEscrowTx({
    txHash,
    publicClient,
    escrowContractAddress,
    net,
  });

  if (expectedWorker && tx.from.toLowerCase() !== expectedWorker.toLowerCase()) {
    throw createHttpError(
      403,
      'TX_SENDER_MISMATCH',
      `submitWork transaction sender ${tx.from} does not match expected worker wallet ${expectedWorker}.`
    );
  }

  const events = decodeMatchingLogs(receipt, escrowContractAddress, ['WorkSubmitted']);
  if (events.length === 0) {
    throw createHttpError(
      400,
      'MISSING_WORK_SUBMITTED_EVENT',
      `Transaction ${normalized} did not emit a WorkSubmitted event from AgentEscrow (${escrowContractAddress}).`
    );
  }

  const { jobId: onChainJobId, decisionHash } = events[0].args;
  if (expectedJobId && onChainJobId.toLowerCase() !== expectedJobId.toLowerCase()) {
    throw createHttpError(
      400,
      'ONCHAIN_JOB_ID_MISMATCH',
      `WorkSubmitted jobId (${onChainJobId}) does not match expected escrow onChainJobId (${expectedJobId}).`
    );
  }

  return {
    txHash: normalized,
    onChainJobId,
    decisionHash,
    senderWallet: tx.from,
    chainId: net.chainId,
    escrowMode: mode,
    blockNumber: receipt.blockNumber ? Number(receipt.blockNumber) : null,
    explorerUrl: buildExplorerUrl(normalized, mode),
  };
}

/**
 * 3. Verify AgentEscrow settlement transaction on-chain:
 * Accepts either:
 *   - JobResolved(jobId, passed=true, disputeDeadline) [referee call], OR
 *   - JobCompleted(jobId, seller, sellerAmount, fee) [finalizeJob call].
 */
export async function verifySettleTx(
  { txHash, expectedCaller = null, expectedJobId },
  options = {}
) {
  const { mode, net, escrowContractAddress, publicClient, db } = resolveVerifierContext(options);
  assertTxNotReused(txHash, { db });

  const { normalized, receipt, tx } = await fetchConfirmedEscrowTx({
    txHash,
    publicClient,
    escrowContractAddress,
    net,
  });

  const events = decodeMatchingLogs(receipt, escrowContractAddress, ['JobCompleted', 'JobResolved']);
  if (events.length === 0) {
    throw createHttpError(
      400,
      'MISSING_SETTLEMENT_EVENT',
      `Transaction ${normalized} did not emit JobResolved or JobCompleted from AgentEscrow (${escrowContractAddress}).`
    );
  }

  // Prefer JobCompleted if both appear, otherwise JobResolved
  const completedEvent = events.find((e) => e.eventName === 'JobCompleted');
  const resolvedEvent = events.find((e) => e.eventName === 'JobResolved');
  const chosen = completedEvent || resolvedEvent;

  const onChainJobId = chosen.args.jobId;
  if (expectedJobId && onChainJobId.toLowerCase() !== expectedJobId.toLowerCase()) {
    throw createHttpError(
      400,
      'ONCHAIN_JOB_ID_MISMATCH',
      `${chosen.eventName} jobId (${onChainJobId}) does not match expected escrow onChainJobId (${expectedJobId}).`
    );
  }

  if (chosen.eventName === 'JobResolved' && !chosen.args.passed) {
    throw createHttpError(
      400,
      'JOB_RESOLVED_AS_FAILED',
      `Transaction ${normalized} resolved the job with passed=false and cannot settle as approved.`
    );
  }

  // Caller check: for JobResolved, contract itself enforces onlyReferee (or caller matches expectedCaller/referee);
  // for JobCompleted (finalizeJob), caller must match expectedCaller if strictly required OR be any valid finalizer
  // when verified against on-chain JobCompleted for the exact jobId.
  const decodedCall = tryDecodeCall(tx);
  if (expectedCaller && chosen.eventName === 'JobCompleted' && options.strictCallerCheck) {
    if (tx.from.toLowerCase() !== expectedCaller.toLowerCase()) {
      throw createHttpError(
        403,
        'TX_SENDER_MISMATCH',
        `Settlement transaction sender ${tx.from} does not match expected caller ${expectedCaller}.`
      );
    }
  }

  return {
    txHash: normalized,
    onChainJobId,
    eventName: chosen.eventName,
    functionName: decodedCall?.functionName || null,
    passed: chosen.eventName === 'JobCompleted' ? true : Boolean(chosen.args.passed),
    disputeDeadline:
      chosen.eventName === 'JobResolved' && chosen.args.disputeDeadline !== undefined
        ? Number(chosen.args.disputeDeadline)
        : null,
    senderWallet: tx.from,
    chainId: net.chainId,
    escrowMode: mode,
    blockNumber: receipt.blockNumber ? Number(receipt.blockNumber) : null,
    explorerUrl: buildExplorerUrl(normalized, mode),
  };
}

/**
 * 4. Verify AgentEscrow.requestDispute(jobId) or escalateDispute(jobId) transaction on-chain.
 */
export async function verifyDisputeTx(
  { txHash, expectedCaller, expectedJobId },
  options = {}
) {
  const { mode, net, escrowContractAddress, publicClient, db } = resolveVerifierContext(options);
  assertTxNotReused(txHash, { db });

  const { normalized, receipt, tx } = await fetchConfirmedEscrowTx({
    txHash,
    publicClient,
    escrowContractAddress,
    net,
  });

  if (expectedCaller && tx.from.toLowerCase() !== expectedCaller.toLowerCase()) {
    throw createHttpError(
      403,
      'TX_SENDER_MISMATCH',
      `Dispute transaction sender ${tx.from} does not match expected participant wallet ${expectedCaller}.`
    );
  }

  const events = decodeMatchingLogs(receipt, escrowContractAddress, [
    'DisputeRequested',
    'DisputeEscalated',
  ]);
  if (events.length === 0) {
    throw createHttpError(
      400,
      'MISSING_DISPUTE_EVENT',
      `Transaction ${normalized} did not emit DisputeRequested or DisputeEscalated from AgentEscrow (${escrowContractAddress}).`
    );
  }

  const chosen = events[0];
  const onChainJobId = chosen.args.jobId;
  if (expectedJobId && onChainJobId.toLowerCase() !== expectedJobId.toLowerCase()) {
    throw createHttpError(
      400,
      'ONCHAIN_JOB_ID_MISMATCH',
      `${chosen.eventName} jobId (${onChainJobId}) does not match expected escrow onChainJobId (${expectedJobId}).`
    );
  }

  return {
    txHash: normalized,
    onChainJobId,
    eventName: chosen.eventName,
    senderWallet: tx.from,
    chainId: net.chainId,
    escrowMode: mode,
    blockNumber: receipt.blockNumber ? Number(receipt.blockNumber) : null,
    explorerUrl: buildExplorerUrl(normalized, mode),
  };
}
