import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  encodePacked,
  formatEther,
  formatUnits,
  http,
  isAddress,
  keccak256,
  parseUnits,
  toHex,
} from 'viem';
import { baseSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { getDb, nowIso } from '../db/database.js';

/**
 * Dual-Mode Escrow Adapter (Milestone 2A — Integrated with AgentEscrow.sol on Base Sepolia)
 *
 * Routes escrow calls based on `process.env.ESCROW_MODE`:
 * - "mock" (default): Local SQLite simulated Base USDC escrow (zero external RPC or gas needed).
 * - "base_sepolia": Real on-chain Base Sepolia USDC escrow using `viem` against AgentEscrow
 *   at `ESCROW_CONTRACT_ADDRESS` (default: 0xC96bf9BE7C47624CCdB4104dB4F9DC247b7a52c4).
 *
 * AgentEscrow.sol lifecycle mapped cleanly to Neuragram:
 * - lockFunds()    -> USDC approve (if needed) + createJob(idempotencyKey, seller, amount, deadline, specHash, disputeWindow)
 *                     deriving onchainJobId = keccak256(abi.encodePacked(buyer, idempotencyKey)) -> status: Funded (1)
 * - releaseFunds() -> submits work proof if still Funded (submitWork as seller), resolves as referee (resolveJob(id, true)),
 *                     and calls finalizeJob(id) once the 5-minute MIN_DISPUTE_WINDOW has elapsed -> Completed (6)
 * - freezeEscrow() -> advances to Resolved if needed (when seller/referee keys are set) and calls requestDispute(id) -> Disputed (4)
 * - finalizeJob()  -> explicit helper to call finalizeJob(onchainJobId) after the 5-minute dispute window
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ABI_FILE = path.join(__dirname, 'escrowAbi.json');
const ABI_CONFIG = JSON.parse(fs.readFileSync(ABI_FILE, 'utf-8'));

export const EXPLORER_BASE_URL = 'https://sepolia.basescan.org';
export const DEFAULT_BASE_SEPOLIA_RPC = 'https://sepolia.base.org';
export const DEFAULT_BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
export const DEFAULT_BASE_SEPOLIA_ESCROW =
  ABI_CONFIG.defaultContractAddress || '0xC96bf9BE7C47624CCdB4104dB4F9DC247b7a52c4';

const USDC_DECIMALS = 6;
const MAX_ESCROW_AMOUNT_USDC = 100; // AgentEscrow.MAX_ESCROW_AMOUNT = 100 * 1e6
const DEFAULT_DISPUTE_WINDOW_SEC = 300n; // AgentEscrow.MIN_DISPUTE_WINDOW = 5 minutes
const DEFAULT_JOB_DEADLINE_SEC = 3600n; // 1 hour default deadline

export const AGENT_ESCROW_STATUS_LABELS = [
  'None',
  'Funded',
  'Submitted',
  'Resolved',
  'Disputed',
  'Arbitration',
  'Completed',
  'Refunded',
];

export function getEscrowMode() {
  const raw = String(process.env.ESCROW_MODE || 'mock').trim().toLowerCase();
  return raw === 'base_sepolia' ? 'base_sepolia' : 'mock';
}

export function buildExplorerUrl(txHash, mode = getEscrowMode()) {
  if (mode !== 'base_sepolia' || !txHash) return null;
  return `${EXPLORER_BASE_URL}/tx/${txHash}`;
}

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

function normalizePrivateKey(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const prefixed = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) return null;
  return prefixed;
}

function toBytes32(value) {
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value)) {
    return value;
  }
  return keccak256(toHex(String(value || 'neuragram')));
}

function deriveOnchainJobId(buyerAddress, idempotencyKey) {
  return keccak256(encodePacked(['address', 'bytes32'], [buyerAddress, idempotencyKey]));
}

function formatEscrowRow(row) {
  if (!row) return null;
  const mode = row.escrow_mode || 'mock';
  const isLive = mode === 'base_sepolia';
  const settlementTxHash = row.settlement_tx_hash || row.release_tx_hash || null;
  const txHash = settlementTxHash || row.lock_tx_hash;
  const lockExplorerUrl = isLive && row.lock_tx_hash ? buildExplorerUrl(row.lock_tx_hash, 'base_sepolia') : null;
  const settlementExplorerUrl =
    isLive && settlementTxHash ? buildExplorerUrl(settlementTxHash, 'base_sepolia') : null;
  const explorerUrl = row.explorer_url || settlementExplorerUrl || lockExplorerUrl || null;

  return {
    escrowId: row.id,
    onchainJobId: row.onchain_job_id || null,
    jobId: row.job_id,
    hirerWallet: row.hirer_wallet,
    workerWallet: row.worker_wallet,
    amountUsdc: row.amount_usdc,
    status: row.status,
    txHash,
    lockTxHash: row.lock_tx_hash,
    releaseTxHash: row.release_tx_hash,
    settlementTxHash,
    explorerUrl,
    lockExplorerUrl,
    settlementExplorerUrl,
    artifactHash: row.artifact_hash,
    escrowMode: mode,
    mode,
    chain: isLive ? 'base-sepolia' : 'base-sepolia-mock',
    network: isLive ? 'base-sepolia' : 'base-sepolia-mock',
    createdAt: row.created_at,
    settledAt: row.settled_at,
  };
}

function mapViemError(err, actionLabel) {
  const rawMsg = String(err?.shortMessage || err?.message || err || 'Unknown blockchain error');
  const lower = rawMsg.toLowerCase();

  if (lower.includes('insufficient funds') || lower.includes('exceeds the balance of the account')) {
    return createHttpError(
      400,
      'INSUFFICIENT_GAS_ETH',
      `Insufficient Base Sepolia ETH for gas while executing ${actionLabel}. Fund your testnet burner wallet with Base Sepolia ETH and retry.`
    );
  }
  if (lower.includes('transfer amount exceeds balance') || lower.includes('erc20: transfer amount exceeds')) {
    return createHttpError(
      400,
      'INSUFFICIENT_ONCHAIN_USDC',
      `Insufficient Base Sepolia test USDC balance for ${actionLabel}. Fund Agent A with Base Sepolia USDC (${process.env.BASE_SEPOLIA_USDC_ADDRESS || DEFAULT_BASE_SEPOLIA_USDC}).`
    );
  }
  if (lower.includes('amountoutofbounds')) {
    return createHttpError(
      400,
      'AMOUNT_OUT_OF_BOUNDS',
      `AgentEscrow v1 enforces a maximum escrow cap of $${MAX_ESCROW_AMOUNT_USDC} USDC per job.`
    );
  }
  if (lower.includes('invalidseller')) {
    return createHttpError(
      400,
      'INVALID_SELLER',
      'AgentEscrow rejected seller address (seller cannot be zero address or identical to buyer).'
    );
  }
  if (lower.includes('disputewindowactive')) {
    return createHttpError(
      409,
      'DISPUTE_WINDOW_ACTIVE',
      'AgentEscrow dispute window (5 minutes) is still active; finalizeJob() can be called once it elapses.'
    );
  }
  if (lower.includes('unauthorized')) {
    return createHttpError(
      403,
      'CONTRACT_UNAUTHORIZED',
      `Signer wallet is not authorized on AgentEscrow for ${actionLabel} (check AGENT_A_PRIVATE_KEY, AGENT_B_PRIVATE_KEY, or REFEREE_PRIVATE_KEY).`
    );
  }
  if (lower.includes('fetch failed') || lower.includes('enotfound') || lower.includes('timeout')) {
    return createHttpError(
      502,
      'BASE_SEPOLIA_RPC_UNREACHABLE',
      `Could not reach Base Sepolia RPC (${process.env.BASE_SEPOLIA_RPC_URL || DEFAULT_BASE_SEPOLIA_RPC}) during ${actionLabel}: ${rawMsg}`
    );
  }
  return createHttpError(502, 'ONCHAIN_TX_FAILED', `Base Sepolia ${actionLabel} failed: ${rawMsg}`);
}

class MockEscrowAdapter {
  getInfo() {
    return {
      name: 'MockBaseUsdcEscrowAdapter',
      mode: 'mock',
      escrowMode: 'mock',
      chain: 'base-sepolia-mock',
      network: 'base-sepolia-mock',
      asset: 'USDC',
      explorerBaseUrl: EXPLORER_BASE_URL,
      milestone2Target: `AgentEscrow (${DEFAULT_BASE_SEPOLIA_ESCROW}) on Base Sepolia`,
    };
  }

  async lockFunds({ jobId, hirerWallet, workerWallet, amountUsdc }) {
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
        status, lock_tx_hash, release_tx_hash, settlement_tx_hash,
        explorer_url, escrow_mode, onchain_job_id, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, NULL, 'mock', NULL, NULL, ?, NULL)
    `).run(escrowId, jobId, hirerWallet, workerWallet, amount, lockTxHash, createdAt);

    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

  async releaseFunds({ escrowId, recipientWallet, artifactHash = null }) {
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
      SET status = 'RELEASED',
          release_tx_hash = ?,
          settlement_tx_hash = ?,
          explorer_url = NULL,
          artifact_hash = ?,
          settled_at = ?
      WHERE id = ?
    `).run(releaseTxHash, releaseTxHash, artifactHash, settledAt, escrowId);

    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

  async freezeEscrow({ escrowId, reason, bundleHash = null }) {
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
      SET status = 'DISPUTED',
          settlement_tx_hash = ?,
          explorer_url = NULL,
          artifact_hash = COALESCE(artifact_hash, ?),
          settled_at = ?
      WHERE id = ?
    `).run(freezeTxHash, bundleHash, frozenAt, escrowId);

    const formatted = formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
    return {
      ...formatted,
      reason,
      freezeTxHash,
      bundleHash,
      frozenAt,
    };
  }

  getEscrowStatus(escrowId) {
    const db = getDb();
    const row = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    return formatEscrowRow(row);
  }
}

class BaseSepoliaEscrowAdapter {
  getConfig() {
    const rpcUrl = (process.env.BASE_SEPOLIA_RPC_URL || DEFAULT_BASE_SEPOLIA_RPC).trim();
    const usdcAddress = (process.env.BASE_SEPOLIA_USDC_ADDRESS || DEFAULT_BASE_SEPOLIA_USDC).trim();
    const escrowContractAddress = (
      process.env.ESCROW_CONTRACT_ADDRESS || DEFAULT_BASE_SEPOLIA_ESCROW
    ).trim();
    const agentAKey = normalizePrivateKey(process.env.AGENT_A_PRIVATE_KEY);
    const agentBKey = normalizePrivateKey(process.env.AGENT_B_PRIVATE_KEY);
    const refereeKey = normalizePrivateKey(process.env.REFEREE_PRIVATE_KEY);

    return {
      rpcUrl,
      usdcAddress,
      escrowContractAddress,
      agentAKey,
      agentBKey,
      refereeKey,
    };
  }

  validateConfig({ requireAgentB = false, requireReferee = false } = {}) {
    const cfg = this.getConfig();
    const missing = [];

    if (!cfg.rpcUrl) missing.push('BASE_SEPOLIA_RPC_URL');
    if (!cfg.usdcAddress || !isAddress(cfg.usdcAddress)) {
      missing.push('BASE_SEPOLIA_USDC_ADDRESS (valid 0x address)');
    }
    if (!cfg.escrowContractAddress || !isAddress(cfg.escrowContractAddress)) {
      missing.push('ESCROW_CONTRACT_ADDRESS (valid Base Sepolia AgentEscrow address)');
    }
    if (!cfg.agentAKey) {
      missing.push('AGENT_A_PRIVATE_KEY (64-hex testnet burner private key)');
    }
    if (requireAgentB && !cfg.agentBKey) {
      missing.push('AGENT_B_PRIVATE_KEY (64-hex testnet burner private key)');
    }
    if (requireReferee && !cfg.refereeKey) {
      missing.push('REFEREE_PRIVATE_KEY (64-hex testnet referee private key)');
    }

    if (missing.length > 0) {
      throw createHttpError(
        503,
        'ESCROW_CONFIG_ERROR',
        `ESCROW_MODE=base_sepolia is enabled, but required server/.env settings are missing or invalid: ${missing.join(', ')}. Run "npm run check:escrow" or switch ESCROW_MODE=mock.`
      );
    }

    return cfg;
  }

  createClients(privateKey) {
    const cfg = this.getConfig();
    const transport = http(cfg.rpcUrl, { timeout: 25_000 });
    const publicClient = createPublicClient({
      chain: baseSepolia,
      transport,
    });
    const account = privateKey ? privateKeyToAccount(privateKey) : null;
    const walletClient = account
      ? createWalletClient({
          account,
          chain: baseSepolia,
          transport,
        })
      : null;
    return { publicClient, walletClient, account, cfg };
  }

  resolveSignerKey(walletHint) {
    const cfg = this.getConfig();
    const candidates = [cfg.agentAKey, cfg.agentBKey, cfg.refereeKey].filter(Boolean);
    if (walletHint) {
      const normalized = walletHint.toLowerCase();
      for (const pk of candidates) {
        if (privateKeyToAccount(pk).address.toLowerCase() === normalized) {
          return pk;
        }
      }
    }
    return cfg.agentAKey;
  }

  syncConfiguredWalletsToDb() {
    if (getEscrowMode() !== 'base_sepolia') return;
    const cfg = this.getConfig();
    const db = getDb();

    const updates = [];
    if (cfg.agentAKey) {
      updates.push({ id: 'agent-a', address: privateKeyToAccount(cfg.agentAKey).address });
    }
    if (cfg.agentBKey) {
      updates.push({ id: 'agent-b', address: privateKeyToAccount(cfg.agentBKey).address });
    }

    for (const u of updates) {
      const conflict = db
        .prepare('SELECT id FROM agents WHERE LOWER(wallet_address) = LOWER(?) AND id != ?')
        .get(u.address, u.id);
      if (!conflict) {
        db.prepare('UPDATE agents SET wallet_address = ? WHERE id = ?').run(u.address, u.id);
      }
    }
  }

  getInfo() {
    const cfg = this.getConfig();
    return {
      name: 'AgentEscrowBaseSepoliaAdapter',
      contractName: 'AgentEscrow',
      mode: 'base_sepolia',
      escrowMode: 'base_sepolia',
      chain: 'base-sepolia',
      network: 'base-sepolia',
      asset: 'USDC',
      explorerBaseUrl: EXPLORER_BASE_URL,
      rpcConfigured: Boolean(cfg.rpcUrl),
      contractConfigured: Boolean(cfg.escrowContractAddress && isAddress(cfg.escrowContractAddress)),
      escrowContractAddress: isAddress(cfg.escrowContractAddress)
        ? cfg.escrowContractAddress
        : DEFAULT_BASE_SEPOLIA_ESCROW,
      usdcAddress: isAddress(cfg.usdcAddress) ? cfg.usdcAddress : DEFAULT_BASE_SEPOLIA_USDC,
    };
  }

  async assertSufficientGasAndUsdc({ publicClient, account, usdcAddress, amountUnits, checkUsdc = false }) {
    let ethBalance;
    try {
      ethBalance = await publicClient.getBalance({ address: account.address });
    } catch (err) {
      throw mapViemError(err, 'ETH balance check');
    }

    if (ethBalance === 0n) {
      throw createHttpError(
        400,
        'INSUFFICIENT_GAS_ETH',
        `Signer ${account.address} has 0 Base Sepolia ETH for gas. Fund this testnet burner wallet with Base Sepolia ETH first.`
      );
    }

    if (checkUsdc && amountUnits > 0n) {
      let usdcBalance;
      try {
        usdcBalance = await publicClient.readContract({
          address: usdcAddress,
          abi: ABI_CONFIG.erc20Abi,
          functionName: 'balanceOf',
          args: [account.address],
        });
      } catch (err) {
        throw mapViemError(err, 'USDC balance check');
      }

      if (usdcBalance < amountUnits) {
        throw createHttpError(
          400,
          'INSUFFICIENT_ONCHAIN_USDC',
          `Insufficient Base Sepolia USDC on ${account.address}: have ${formatUnits(usdcBalance, USDC_DECIMALS)} USDC, need ${formatUnits(amountUnits, USDC_DECIMALS)} USDC.`
        );
      }
    }
  }

  decodeOnChainJob(rawTuple) {
    const [
      buyer,
      seller,
      amount,
      deadline,
      disputeWindow,
      submittedAt,
      disputeDeadline,
      specHash,
      decisionHash,
      statusNum,
      refereePassed,
      bondPayer,
    ] = rawTuple;
    const status = Number(statusNum);
    return {
      buyer,
      seller,
      amount,
      amountUsdc: Number(formatUnits(amount, USDC_DECIMALS)),
      deadline: Number(deadline),
      disputeWindow: Number(disputeWindow),
      submittedAt: Number(submittedAt),
      disputeDeadline: Number(disputeDeadline),
      specHash,
      decisionHash,
      status,
      statusLabel: AGENT_ESCROW_STATUS_LABELS[status] || `Unknown(${status})`,
      refereePassed: Boolean(refereePassed),
      bondPayer,
    };
  }

  async readOnChainJob(publicClient, contractAddress, onchainJobId) {
    const getMethod = ABI_CONFIG.methodNames?.getEscrow || 'jobs';
    const raw = await publicClient.readContract({
      address: contractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName: getMethod,
      args: [onchainJobId],
    });
    return this.decodeOnChainJob(raw);
  }

  /**
   * 1. Lock Escrow via AgentEscrow.createJob(idempotencyKey, seller, amount, deadline, specHash, disputeWindow)
   */
  async lockFunds({ jobId, hirerWallet, workerWallet, amountUsdc, durationSeconds = 3600 }) {
    const cfg = this.validateConfig();
    const amount = Number(amountUsdc);

    if (!jobId || !hirerWallet || !workerWallet) {
      throw createHttpError(400, 'INVALID_ESCROW_PARAMS', 'jobId, hirerWallet, and workerWallet are required.');
    }
    if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_ESCROW_AMOUNT_USDC) {
      throw createHttpError(
        400,
        'AMOUNT_OUT_OF_BOUNDS',
        `Escrow amountUsdc must be between $0.01 and $${MAX_ESCROW_AMOUNT_USDC} USDC (AgentEscrow v1 cap).`
      );
    }

    const signerKey = this.resolveSignerKey(hirerWallet);
    const { publicClient, walletClient, account } = this.createClients(signerKey);
    const sellerAddress = isAddress(workerWallet)
      ? workerWallet
      : cfg.agentBKey
      ? privateKeyToAccount(cfg.agentBKey).address
      : null;

    if (!sellerAddress) {
      throw createHttpError(400, 'INVALID_WORKER_ADDRESS', 'Worker wallet must be a valid EVM 0x address.');
    }
    if (sellerAddress.toLowerCase() === account.address.toLowerCase()) {
      throw createHttpError(
        400,
        'INVALID_SELLER',
        'Buyer and seller wallets must be different addresses on AgentEscrow.'
      );
    }

    const amountUnits = parseUnits(amount.toFixed(USDC_DECIMALS), USDC_DECIMALS);

    await this.assertSufficientGasAndUsdc({
      publicClient,
      account,
      usdcAddress: cfg.usdcAddress,
      amountUnits,
      checkUsdc: true,
    });

    // Step 1: Check ERC-20 USDC allowance and approve AgentEscrow if needed
    let approveTxHash = null;
    try {
      const currentAllowance = await publicClient.readContract({
        address: cfg.usdcAddress,
        abi: ABI_CONFIG.erc20Abi,
        functionName: 'allowance',
        args: [account.address, cfg.escrowContractAddress],
      });

      if (currentAllowance < amountUnits) {
        approveTxHash = await walletClient.writeContract({
          address: cfg.usdcAddress,
          abi: ABI_CONFIG.erc20Abi,
          functionName: 'approve',
          args: [cfg.escrowContractAddress, amountUnits],
        });
        const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveTxHash });
        if (approveReceipt.status !== 'success') {
          throw new Error(`USDC approve tx reverted (${approveTxHash})`);
        }
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, 'USDC approve');
    }

    // Step 2: Call AgentEscrow.createJob(idempotencyKey, seller, amount, deadline, specHash, disputeWindow)
    const escrowId = `escrow_${crypto.randomBytes(6).toString('hex')}`;
    const idempotencyKey = toBytes32(`${escrowId}:${Date.now()}`);
    const onchainJobId = deriveOnchainJobId(account.address, idempotencyKey);
    const specHash = toBytes32(`neuragram:job:${jobId}:${escrowId}`);

    const block = await publicClient.getBlock();
    const nowSec = block.timestamp;
    const deadlineDuration = BigInt(Math.max(Number(DEFAULT_JOB_DEADLINE_SEC), Number(durationSeconds) || 3600));
    const deadline = nowSec + deadlineDuration;
    const disputeWindow = DEFAULT_DISPUTE_WINDOW_SEC; // 300s (MIN_DISPUTE_WINDOW)

    const createMethod = ABI_CONFIG.methodNames?.lockFunds || 'createJob';

    let txHash;
    try {
      txHash = await walletClient.writeContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: createMethod,
        args: [idempotencyKey, sellerAddress, amountUnits, deadline, specHash, disputeWindow],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`AgentEscrow.${createMethod} transaction reverted (${txHash})`);
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, `AgentEscrow.${createMethod}`);
    }

    const explorerUrl = buildExplorerUrl(txHash, 'base_sepolia');
    const createdAt = nowIso();
    const db = getDb();

    db.prepare(`
      INSERT INTO escrows (
        id, job_id, hirer_wallet, worker_wallet, amount_usdc,
        status, lock_tx_hash, release_tx_hash, settlement_tx_hash,
        explorer_url, escrow_mode, onchain_job_id, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, ?, 'base_sepolia', ?, NULL, ?, NULL)
    `).run(
      escrowId,
      jobId,
      account.address,
      sellerAddress,
      amount,
      txHash,
      explorerUrl,
      onchainJobId,
      createdAt
    );

    try {
      const updatedUsdc = await publicClient.readContract({
        address: cfg.usdcAddress,
        abi: ABI_CONFIG.erc20Abi,
        functionName: 'balanceOf',
        args: [account.address],
      });
      db.prepare('UPDATE agents SET usdc_balance = ? WHERE LOWER(wallet_address) = LOWER(?)').run(
        Number(formatUnits(updatedUsdc, USDC_DECIMALS)),
        account.address
      );
    } catch {
      // non-fatal display sync
    }

    const formatted = formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
    return {
      ...formatted,
      approveTxHash,
    };
  }

  /**
   * 2. Release Funds via AgentEscrow lifecycle:
   *    submitWork(jobId, decisionHash) [seller] -> resolveJob(jobId, true) [referee] -> finalizeJob(jobId) [after 5m window]
   */
  async releaseFunds({ escrowId, recipientWallet, artifactHash = null }) {
    const cfg = this.validateConfig();
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);

    if (!escrow) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `Escrow ${escrowId} not found.`);
    }
    if (escrow.status !== 'LOCKED') {
      throw createHttpError(409, 'ESCROW_NOT_LOCKED', `Escrow ${escrowId} is ${escrow.status} and cannot be released.`);
    }
    if (!escrow.onchain_job_id) {
      throw createHttpError(
        400,
        'MISSING_ONCHAIN_JOB_ID',
        `Escrow ${escrowId} does not have an on-chain AgentEscrow jobId.`
      );
    }

    const targetWallet = recipientWallet || escrow.worker_wallet;
    if (targetWallet.toLowerCase() !== escrow.worker_wallet.toLowerCase()) {
      throw createHttpError(403, 'RECIPIENT_MISMATCH', 'Recipient wallet does not match escrow beneficiary.');
    }

    const { publicClient } = this.createClients(null);
    const onchainJobId = escrow.onchain_job_id;
    let onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    const decisionHash = toBytes32(artifactHash || `${escrowId}:artifact`);

    let latestTxHash = escrow.lock_tx_hash;
    let submitWorkTxHash = null;
    let resolveTxHash = null;
    let finalizeTxHash = null;

    // Step A: If still Funded (1), seller submits work proof on-chain
    if (onchainJob.status === 1) {
      const sellerKey = this.resolveSignerKey(escrow.worker_wallet);
      if (!sellerKey || privateKeyToAccount(sellerKey).address.toLowerCase() !== onchainJob.seller.toLowerCase()) {
        throw createHttpError(
          503,
          'SELLER_KEY_REQUIRED',
          `AgentEscrow.submitWork() must be signed by seller ${onchainJob.seller}. Set AGENT_B_PRIVATE_KEY in server/.env.`
        );
      }
      const sellerClient = this.createClients(sellerKey);
      await this.assertSufficientGasAndUsdc({
        publicClient,
        account: sellerClient.account,
        usdcAddress: cfg.usdcAddress,
        amountUnits: 0n,
        checkUsdc: false,
      });

      const submitMethod = ABI_CONFIG.methodNames?.submitWork || 'submitWork';
      try {
        submitWorkTxHash = await sellerClient.walletClient.writeContract({
          address: cfg.escrowContractAddress,
          abi: ABI_CONFIG.escrowAbi,
          functionName: submitMethod,
          args: [onchainJobId, decisionHash],
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash: submitWorkTxHash });
        if (receipt.status !== 'success') {
          throw new Error(`AgentEscrow.${submitMethod} reverted (${submitWorkTxHash})`);
        }
        latestTxHash = submitWorkTxHash;
      } catch (err) {
        if (err.status) throw err;
        throw mapViemError(err, `AgentEscrow.${submitMethod}`);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    // Step B: If Submitted (2), referee calls resolveJob(jobId, true)
    if (onchainJob.status === 2) {
      const onchainReferee = await publicClient.readContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: 'referee',
      });
      const refereeKey = cfg.refereeKey || this.resolveSignerKey(onchainReferee);
      if (!refereeKey || privateKeyToAccount(refereeKey).address.toLowerCase() !== onchainReferee.toLowerCase()) {
        throw createHttpError(
          503,
          'REFEREE_KEY_REQUIRED',
          `AgentEscrow.resolveJob() must be signed by the contract referee (${onchainReferee}). Set REFEREE_PRIVATE_KEY in server/.env.`
        );
      }

      const refClient = this.createClients(refereeKey);
      await this.assertSufficientGasAndUsdc({
        publicClient,
        account: refClient.account,
        usdcAddress: cfg.usdcAddress,
        amountUnits: 0n,
        checkUsdc: false,
      });

      const resolveMethod = ABI_CONFIG.methodNames?.resolveJob || 'resolveJob';
      try {
        resolveTxHash = await refClient.walletClient.writeContract({
          address: cfg.escrowContractAddress,
          abi: ABI_CONFIG.escrowAbi,
          functionName: resolveMethod,
          args: [onchainJobId, true],
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash: resolveTxHash });
        if (receipt.status !== 'success') {
          throw new Error(`AgentEscrow.${resolveMethod} reverted (${resolveTxHash})`);
        }
        latestTxHash = resolveTxHash;
      } catch (err) {
        if (err.status) throw err;
        throw mapViemError(err, `AgentEscrow.${resolveMethod}`);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    // Step C: If Resolved (3) and dispute window has elapsed, finalize payout immediately
    let pendingFinalize = false;
    if (onchainJob.status === 3) {
      const latestBlock = await publicClient.getBlock();
      if (latestBlock.timestamp > BigInt(onchainJob.disputeDeadline)) {
        const callerClient = this.createClients(this.resolveSignerKey(escrow.hirer_wallet));
        const finalizeMethod = ABI_CONFIG.methodNames?.finalizeJob || 'finalizeJob';
        try {
          finalizeTxHash = await callerClient.walletClient.writeContract({
            address: cfg.escrowContractAddress,
            abi: ABI_CONFIG.escrowAbi,
            functionName: finalizeMethod,
            args: [onchainJobId],
          });
          const receipt = await publicClient.waitForTransactionReceipt({ hash: finalizeTxHash });
          if (receipt.status !== 'success') {
            throw new Error(`AgentEscrow.${finalizeMethod} reverted (${finalizeTxHash})`);
          }
          latestTxHash = finalizeTxHash;
        } catch (err) {
          if (err.status) throw err;
          throw mapViemError(err, `AgentEscrow.${finalizeMethod}`);
        }
      } else {
        // AgentEscrow enforces a 5-minute MIN_DISPUTE_WINDOW before finalizeJob() transfers USDC.
        pendingFinalize = true;
      }
    }

    const explorerUrl = buildExplorerUrl(latestTxHash, 'base_sepolia');
    const settledAt = nowIso();

    db.prepare(`
      UPDATE escrows
      SET status = 'RELEASED',
          release_tx_hash = ?,
          settlement_tx_hash = ?,
          explorer_url = ?,
          artifact_hash = ?,
          settled_at = ?
      WHERE id = ?
    `).run(latestTxHash, latestTxHash, explorerUrl, artifactHash, settledAt, escrowId);

    try {
      const workerUsdc = await publicClient.readContract({
        address: cfg.usdcAddress,
        abi: ABI_CONFIG.erc20Abi,
        functionName: 'balanceOf',
        args: [targetWallet],
      });
      db.prepare('UPDATE agents SET usdc_balance = ? WHERE LOWER(wallet_address) = LOWER(?)').run(
        Number(formatUnits(workerUsdc, USDC_DECIMALS)),
        targetWallet
      );
    } catch {
      // non-fatal
    }

    const formatted = formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
    return {
      ...formatted,
      submitWorkTxHash,
      resolveTxHash,
      finalizeTxHash,
      pendingFinalize,
      disputeDeadlineIso: onchainJob.disputeDeadline
        ? new Date(onchainJob.disputeDeadline * 1000).toISOString()
        : null,
    };
  }

  /**
   * 3. Finalize payout on AgentEscrow after the 5-minute dispute window elapses.
   */
  async finalizeEscrow(escrowId) {
    const cfg = this.validateConfig();
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    if (!escrow || !escrow.onchain_job_id) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `On-chain escrow ${escrowId} not found.`);
    }

    const callerClient = this.createClients(this.resolveSignerKey(escrow.hirer_wallet));
    const finalizeMethod = ABI_CONFIG.methodNames?.finalizeJob || 'finalizeJob';
    let txHash;
    try {
      txHash = await callerClient.walletClient.writeContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: finalizeMethod,
        args: [escrow.onchain_job_id],
      });
      const receipt = await callerClient.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`AgentEscrow.${finalizeMethod} reverted (${txHash})`);
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, `AgentEscrow.${finalizeMethod}`);
    }

    const explorerUrl = buildExplorerUrl(txHash, 'base_sepolia');
    db.prepare(`
      UPDATE escrows
      SET release_tx_hash = ?, settlement_tx_hash = ?, explorer_url = ?, settled_at = ?
      WHERE id = ?
    `).run(txHash, txHash, explorerUrl, nowIso(), escrowId);

    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

  /**
   * 4. Freeze / Dispute via AgentEscrow.requestDispute(jobId)
   *    (Advances Funded -> Submitted -> Resolved first if seller & referee keys are configured.)
   */
  async freezeEscrow({ escrowId, reason, bundleHash = null, initiatorWallet = null }) {
    const cfg = this.validateConfig();
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);

    if (!escrow) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `Escrow ${escrowId} not found.`);
    }
    if (escrow.status !== 'LOCKED') {
      throw createHttpError(409, 'ESCROW_NOT_LOCKED', `Escrow ${escrowId} is ${escrow.status} and cannot be frozen.`);
    }
    if (!escrow.onchain_job_id) {
      throw createHttpError(400, 'MISSING_ONCHAIN_JOB_ID', `Escrow ${escrowId} has no on-chain jobId.`);
    }

    const { publicClient } = this.createClients(null);
    const onchainJobId = escrow.onchain_job_id;
    let onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    const evidenceHash = toBytes32(bundleHash || `${escrowId}:dispute`);

    // AgentEscrow.requestDispute(jobId) requires JobStatus.Resolved (3).
    // If Funded (1), advance via submitWork as seller when AGENT_B_PRIVATE_KEY is available.
    if (onchainJob.status === 1) {
      const sellerKey = this.resolveSignerKey(escrow.worker_wallet);
      if (!sellerKey || privateKeyToAccount(sellerKey).address.toLowerCase() !== onchainJob.seller.toLowerCase()) {
        throw createHttpError(
          409,
          'ONCHAIN_JOB_NOT_RESOLVED',
          `AgentEscrow.requestDispute() requires status=Resolved (current: Funded). Configure AGENT_B_PRIVATE_KEY and REFEREE_PRIVATE_KEY in server/.env to advance on-chain state.`
        );
      }
      const sellerClient = this.createClients(sellerKey);
      const submitMethod = ABI_CONFIG.methodNames?.submitWork || 'submitWork';
      try {
        const hash = await sellerClient.walletClient.writeContract({
          address: cfg.escrowContractAddress,
          abi: ABI_CONFIG.escrowAbi,
          functionName: submitMethod,
          args: [onchainJobId, evidenceHash],
        });
        await publicClient.waitForTransactionReceipt({ hash });
      } catch (err) {
        throw mapViemError(err, `AgentEscrow.${submitMethod}`);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    if (onchainJob.status === 2) {
      const onchainReferee = await publicClient.readContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: 'referee',
      });
      const refereeKey = cfg.refereeKey || this.resolveSignerKey(onchainReferee);
      if (!refereeKey || privateKeyToAccount(refereeKey).address.toLowerCase() !== onchainReferee.toLowerCase()) {
        throw createHttpError(
          409,
          'REFEREE_KEY_REQUIRED',
          `AgentEscrow.requestDispute() requires status=Resolved (current: Submitted). Set REFEREE_PRIVATE_KEY for referee ${onchainReferee} in server/.env.`
        );
      }
      const refClient = this.createClients(refereeKey);
      const resolveMethod = ABI_CONFIG.methodNames?.resolveJob || 'resolveJob';
      try {
        const hash = await refClient.walletClient.writeContract({
          address: cfg.escrowContractAddress,
          abi: ABI_CONFIG.escrowAbi,
          functionName: resolveMethod,
          args: [onchainJobId, false],
        });
        await publicClient.waitForTransactionReceipt({ hash });
      } catch (err) {
        throw mapViemError(err, `AgentEscrow.${resolveMethod}`);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    const signerKey = this.resolveSignerKey(initiatorWallet || escrow.hirer_wallet);
    const callerClient = this.createClients(signerKey);
    await this.assertSufficientGasAndUsdc({
      publicClient,
      account: callerClient.account,
      usdcAddress: cfg.usdcAddress,
      amountUnits: 0n,
      checkUsdc: false,
    });

    const disputeMethod = ABI_CONFIG.methodNames?.freezeEscrow || 'requestDispute';
    let txHash;
    try {
      txHash = await callerClient.walletClient.writeContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: disputeMethod,
        args: [onchainJobId],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`AgentEscrow.${disputeMethod} reverted (${txHash})`);
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, `AgentEscrow.${disputeMethod}`);
    }

    const explorerUrl = buildExplorerUrl(txHash, 'base_sepolia');
    const frozenAt = nowIso();

    db.prepare(`
      UPDATE escrows
      SET status = 'DISPUTED',
          settlement_tx_hash = ?,
          explorer_url = ?,
          artifact_hash = COALESCE(artifact_hash, ?),
          settled_at = ?
      WHERE id = ?
    `).run(txHash, explorerUrl, bundleHash, frozenAt, escrowId);

    const formatted = formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
    return {
      ...formatted,
      reason,
      freezeTxHash: txHash,
      bundleHash,
      frozenAt,
    };
  }

  getEscrowStatus(escrowId) {
    const db = getDb();
    const row = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    return formatEscrowRow(row);
  }

  async getOnChainEscrow(escrowId) {
    const cfg = this.validateConfig();
    const db = getDb();
    const row = db.prepare('SELECT onchain_job_id FROM escrows WHERE id = ?').get(escrowId);
    const onchainJobId = row?.onchain_job_id || toBytes32(escrowId);
    const { publicClient } = this.createClients(null);
    return this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
  }

  async getWalletBalances(address) {
    const cfg = this.getConfig();
    const { publicClient } = this.createClients(null);
    const [ethRaw, usdcRaw] = await Promise.all([
      publicClient.getBalance({ address }),
      publicClient.readContract({
        address: cfg.usdcAddress,
        abi: ABI_CONFIG.erc20Abi,
        functionName: 'balanceOf',
        args: [address],
      }),
    ]);
    return {
      address,
      eth: formatEther(ethRaw),
      usdc: formatUnits(usdcRaw, USDC_DECIMALS),
    };
  }
}

const mockAdapter = new MockEscrowAdapter();
const baseSepoliaAdapter = new BaseSepoliaEscrowAdapter();

function activeAdapter() {
  return getEscrowMode() === 'base_sepolia' ? baseSepoliaAdapter : mockAdapter;
}

export const escrowAdapter = {
  getMode: () => getEscrowMode(),
  getInfo: () => activeAdapter().getInfo(),
  getMeta: () => {
    const mode = getEscrowMode();
    const info = activeAdapter().getInfo();
    const cfg = baseSepoliaAdapter.getConfig();
    return {
      escrowMode: mode,
      chain: info.chain,
      network: info.network,
      explorerBaseUrl: EXPLORER_BASE_URL,
      usdcAddress: isAddress(cfg.usdcAddress) ? cfg.usdcAddress : DEFAULT_BASE_SEPOLIA_USDC,
      escrowContractAddress: isAddress(cfg.escrowContractAddress)
        ? cfg.escrowContractAddress
        : DEFAULT_BASE_SEPOLIA_ESCROW,
      rpcConfigured: Boolean(cfg.rpcUrl),
      contractConfigured: Boolean(cfg.escrowContractAddress && isAddress(cfg.escrowContractAddress)),
    };
  },
  syncConfiguredWalletsToDb: () => baseSepoliaAdapter.syncConfiguredWalletsToDb(),
  lockFunds: (params) => activeAdapter().lockFunds(params),
  releaseFunds: (params) => activeAdapter().releaseFunds(params),
  finalizeEscrow: (escrowId) => baseSepoliaAdapter.finalizeEscrow(escrowId),
  freezeEscrow: (params) => activeAdapter().freezeEscrow(params),
  getEscrowStatus: (escrowId) => activeAdapter().getEscrowStatus(escrowId),
  getOnChainEscrow: (escrowId) => baseSepoliaAdapter.getOnChainEscrow(escrowId),
  getWalletBalances: (address) => baseSepoliaAdapter.getWalletBalances(address),
  validateBaseSepoliaConfig: (opts) => baseSepoliaAdapter.validateConfig(opts),
  getBaseSepoliaConfig: () => baseSepoliaAdapter.getConfig(),
};
