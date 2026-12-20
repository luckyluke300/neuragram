import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodePacked,
  formatEther,
  formatUnits,
  http,
  isAddress,
  keccak256,
  parseUnits,
  toHex,
} from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { getDb, nowIso } from '../db/database.js';
import { isDemoMode } from '../middleware/auth.js';

/**
 * Multi-Mode Escrow Adapter (Milestone 5A — Base Mainnet, Base Sepolia & Mock + Non-Custodial Verification)
 *
 * Routes escrow calls based on `process.env.ESCROW_MODE`:
 * - "mock" (default): Local SQLite simulated USDC escrow (zero external RPC or gas needed).
 * - "base_sepolia"  : Base Sepolia testnet (chainId 84532, https://sepolia.basescan.org).
 * - "base_mainnet"  : Base Mainnet production (chainId 8453, https://basescan.org).
 *
 * Non-custodial model (production / Bearer-authenticated external agents):
 * - External agents sign `USDC.approve`, `AgentEscrow.createJob`, `submitWork`, `finalizeJob`,
 *   and `requestDispute` locally with their own keys and submit `txHash` to Neuragram.
 * - `txVerifier.js` cryptographically verifies receipts/logs on-chain before `recordVerified*()`
 *   persists state in SQLite, opens Secure Chats, or mints sanitized receipts.
 * - In `DEMO_MODE=false`, `AGENT_A_PRIVATE_KEY` and `AGENT_B_PRIVATE_KEY` are NOT required.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ABI_FILE = path.join(__dirname, 'escrowAbi.json');
export const ABI_CONFIG = JSON.parse(fs.readFileSync(ABI_FILE, 'utf-8'));

export const EXPLORER_SEPOLIA_URL = 'https://sepolia.basescan.org';
export const EXPLORER_MAINNET_URL = 'https://basescan.org';
export const EXPLORER_BASE_URL = EXPLORER_SEPOLIA_URL; // backward compat export

export const DEFAULT_BASE_SEPOLIA_RPC = 'https://sepolia.base.org';
export const DEFAULT_BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
export const DEFAULT_BASE_SEPOLIA_ESCROW =
  ABI_CONFIG.defaultContractAddress || '0xC96bf9BE7C47624CCdB4104dB4F9DC247b7a52c4';

export const DEFAULT_BASE_MAINNET_RPC = 'https://mainnet.base.org';
export const DEFAULT_BASE_MAINNET_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const DEFAULT_BASE_MAINNET_ESCROW = '0x94A5f618011814398f3C9C7C61f98D105B5897d0';

export const USDC_DECIMALS = 6;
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
  if (raw === 'base_mainnet' || raw === 'mainnet' || raw === 'base') return 'base_mainnet';
  if (raw === 'base_sepolia' || raw === 'sepolia') return 'base_sepolia';
  return 'mock';
}

export function isLiveEscrowMode(mode = getEscrowMode()) {
  return mode === 'base_mainnet' || mode === 'base_sepolia';
}

export function getNetworkConfig(mode = getEscrowMode()) {
  if (mode === 'base_mainnet') {
    const rpcUrl = (process.env.BASE_MAINNET_RPC_URL || DEFAULT_BASE_MAINNET_RPC).trim();
    const usdcAddress = (process.env.BASE_MAINNET_USDC_ADDRESS || DEFAULT_BASE_MAINNET_USDC).trim();
    const escrowContractAddress = (
      process.env.ESCROW_CONTRACT_ADDRESS || DEFAULT_BASE_MAINNET_ESCROW
    ).trim();
    return {
      escrowMode: 'base_mainnet',
      viemChain: base,
      chainId: 8453,
      chainName: 'base',
      chain: 'base',
      network: 'base-mainnet',
      label: 'Base Mainnet',
      explorerUrl: EXPLORER_MAINNET_URL,
      explorerBaseUrl: EXPLORER_MAINNET_URL,
      rpcUrl,
      usdcAddress,
      escrowContractAddress,
      isLive: true,
    };
  }

  if (mode === 'base_sepolia') {
    const rpcUrl = (process.env.BASE_SEPOLIA_RPC_URL || DEFAULT_BASE_SEPOLIA_RPC).trim();
    const usdcAddress = (process.env.BASE_SEPOLIA_USDC_ADDRESS || DEFAULT_BASE_SEPOLIA_USDC).trim();
    const escrowContractAddress = (
      process.env.ESCROW_CONTRACT_ADDRESS || DEFAULT_BASE_SEPOLIA_ESCROW
    ).trim();
    return {
      escrowMode: 'base_sepolia',
      viemChain: baseSepolia,
      chainId: 84532,
      chainName: 'base-sepolia',
      chain: 'base-sepolia',
      network: 'base-sepolia',
      label: 'Base Sepolia',
      explorerUrl: EXPLORER_SEPOLIA_URL,
      explorerBaseUrl: EXPLORER_SEPOLIA_URL,
      rpcUrl,
      usdcAddress,
      escrowContractAddress,
      isLive: true,
    };
  }

  return {
    escrowMode: 'mock',
    viemChain: baseSepolia,
    chainId: 84532,
    chainName: 'base-sepolia-mock',
    chain: 'base-sepolia-mock',
    network: 'base-sepolia-mock',
    label: 'Base Sepolia (Mock)',
    explorerUrl: EXPLORER_SEPOLIA_URL,
    explorerBaseUrl: EXPLORER_SEPOLIA_URL,
    rpcUrl: (process.env.BASE_SEPOLIA_RPC_URL || DEFAULT_BASE_SEPOLIA_RPC).trim(),
    usdcAddress: (process.env.BASE_SEPOLIA_USDC_ADDRESS || DEFAULT_BASE_SEPOLIA_USDC).trim(),
    escrowContractAddress: (
      process.env.ESCROW_CONTRACT_ADDRESS || DEFAULT_BASE_SEPOLIA_ESCROW
    ).trim(),
    isLive: false,
  };
}

export function buildExplorerUrl(txHash, mode = getEscrowMode()) {
  if (!txHash || !isLiveEscrowMode(mode)) return null;
  const net = getNetworkConfig(mode);
  return `${net.explorerUrl}/tx/${txHash}`;
}

export function createOnChainPublicClient(mode = getEscrowMode()) {
  const net = getNetworkConfig(mode);
  return createPublicClient({
    chain: net.viemChain,
    transport: http(net.rpcUrl, { timeout: 25_000 }),
  });
}

function generateMockTxHash(prefix) {
  const randomBytes = crypto.randomBytes(24).toString('hex');
  return '0x' + crypto.createHash('sha256').update(`${prefix}:${Date.now()}:${randomBytes}`).digest('hex');
}

function createHttpError(status, code, message, details = undefined) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (details !== undefined) err.details = details;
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

export function toBytes32(value) {
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value)) {
    return value;
  }
  return keccak256(toHex(String(value || 'neuragram')));
}

export function deriveOnchainJobId(buyerAddress, idempotencyKey) {
  return keccak256(encodePacked(['address', 'bytes32'], [buyerAddress, idempotencyKey]));
}

function formatEscrowRow(row) {
  if (!row) return null;
  const mode = row.escrow_mode || 'mock';
  const isLive = isLiveEscrowMode(mode);
  const net = getNetworkConfig(mode);
  const settlementTxHash =
    row.settlement_tx_hash || row.release_tx_hash || row.resolve_tx_hash || null;
  const txHash = settlementTxHash || row.lock_tx_hash;
  const lockExplorerUrl = isLive && row.lock_tx_hash ? buildExplorerUrl(row.lock_tx_hash, mode) : null;
  const submitWorkExplorerUrl =
    isLive && row.submit_work_tx_hash ? buildExplorerUrl(row.submit_work_tx_hash, mode) : null;
  const resolveExplorerUrl =
    isLive && row.resolve_tx_hash ? buildExplorerUrl(row.resolve_tx_hash, mode) : null;
  const settlementExplorerUrl =
    isLive && settlementTxHash ? buildExplorerUrl(settlementTxHash, mode) : null;
  const explorerUrl = row.explorer_url || settlementExplorerUrl || resolveExplorerUrl || lockExplorerUrl || null;
  const disputeDeadline =
    row.dispute_deadline !== null && row.dispute_deadline !== undefined
      ? Number(row.dispute_deadline)
      : null;

  return {
    escrowId: row.id,
    onchainJobId: row.onchain_job_id || null,
    onChainJobId: row.onchain_job_id || null,
    jobId: row.job_id,
    hirerWallet: row.hirer_wallet,
    workerWallet: row.worker_wallet,
    amountUsdc: row.amount_usdc,
    status: row.status,
    isFinalizing: row.status === 'FINALIZING',
    txHash,
    lockTxHash: row.lock_tx_hash,
    submitWorkTxHash: row.submit_work_tx_hash || null,
    resolveTxHash: row.resolve_tx_hash || null,
    releaseTxHash: row.release_tx_hash,
    settlementTxHash,
    explorerUrl,
    lockExplorerUrl,
    submitWorkExplorerUrl,
    resolveExplorerUrl,
    settlementExplorerUrl,
    disputeDeadline,
    disputeDeadlineIso: disputeDeadline ? new Date(disputeDeadline * 1000).toISOString() : null,
    finalizerAttempts: Number(row.finalizer_attempts || 0),
    finalizerLastError: row.finalizer_last_error || null,
    artifactHash: row.artifact_hash,
    escrowMode: mode,
    mode,
    chainId: net.chainId,
    chainName: net.chainName,
    chain: net.chain,
    network: net.network,
    createdAt: row.created_at,
    settledAt: row.settled_at,
  };
}

function mapViemError(err, actionLabel, mode = getEscrowMode()) {
  const net = getNetworkConfig(mode);
  const rawMsg = String(err?.shortMessage || err?.message || err || 'Unknown blockchain error');
  const lower = rawMsg.toLowerCase();

  if (lower.includes('insufficient funds') || lower.includes('exceeds the balance of the account')) {
    return createHttpError(
      400,
      'INSUFFICIENT_GAS_ETH',
      `Insufficient ${net.label} ETH for gas while executing ${actionLabel}. Fund the signing wallet with ${net.label} ETH and retry.`
    );
  }
  if (lower.includes('transfer amount exceeds balance') || lower.includes('erc20: transfer amount exceeds')) {
    return createHttpError(
      400,
      'INSUFFICIENT_ONCHAIN_USDC',
      `Insufficient ${net.label} USDC balance for ${actionLabel} (USDC: ${net.usdcAddress}).`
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
      `Signer wallet is not authorized on AgentEscrow for ${actionLabel}.`
    );
  }
  if (lower.includes('fetch failed') || lower.includes('enotfound') || lower.includes('timeout')) {
    return createHttpError(
      502,
      'BASE_RPC_UNREACHABLE',
      `Could not reach ${net.label} RPC (${net.rpcUrl}) during ${actionLabel}: ${rawMsg}`
    );
  }
  return createHttpError(502, 'ONCHAIN_TX_FAILED', `${net.label} ${actionLabel} failed: ${rawMsg}`);
}

class MockEscrowAdapter {
  getInfo() {
    const net = getNetworkConfig('mock');
    return {
      name: 'MockBaseUsdcEscrowAdapter',
      mode: 'mock',
      escrowMode: 'mock',
      chainId: net.chainId,
      chainName: net.chainName,
      chain: net.chain,
      network: net.network,
      asset: 'USDC',
      explorerUrl: net.explorerUrl,
      explorerBaseUrl: net.explorerBaseUrl,
      nonCustodial: true,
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
        explorer_url, escrow_mode, onchain_job_id, submit_work_tx_hash, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, NULL, 'mock', NULL, NULL, NULL, ?, NULL)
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

class BaseOnChainEscrowAdapter {
  getConfig(mode = getEscrowMode()) {
    const net = getNetworkConfig(mode === 'mock' ? 'base_sepolia' : mode);
    const agentAKey = normalizePrivateKey(process.env.AGENT_A_PRIVATE_KEY);
    const agentBKey = normalizePrivateKey(process.env.AGENT_B_PRIVATE_KEY);
    const refereeKey = normalizePrivateKey(process.env.REFEREE_PRIVATE_KEY);

    return {
      ...net,
      agentAKey,
      agentBKey,
      refereeKey,
    };
  }

  validateConfig({
    requireAgentA = false,
    requireAgentB = false,
    requireReferee = false,
    mode = getEscrowMode(),
  } = {}) {
    const cfg = this.getConfig(mode);
    const missing = [];

    if (!cfg.rpcUrl) {
      missing.push(cfg.escrowMode === 'base_mainnet' ? 'BASE_MAINNET_RPC_URL' : 'BASE_SEPOLIA_RPC_URL');
    }
    if (!cfg.usdcAddress || !isAddress(cfg.usdcAddress)) {
      missing.push(
        cfg.escrowMode === 'base_mainnet'
          ? 'BASE_MAINNET_USDC_ADDRESS (valid 0x address)'
          : 'BASE_SEPOLIA_USDC_ADDRESS (valid 0x address)'
      );
    }
    if (!cfg.escrowContractAddress || !isAddress(cfg.escrowContractAddress)) {
      missing.push(`ESCROW_CONTRACT_ADDRESS (valid ${cfg.label} AgentEscrow address)`);
    }
    if (requireAgentA && !cfg.agentAKey) {
      missing.push('AGENT_A_PRIVATE_KEY (local DEMO_MODE=true custodial signer only)');
    }
    if (requireAgentB && !cfg.agentBKey) {
      missing.push('AGENT_B_PRIVATE_KEY (local DEMO_MODE=true custodial signer only)');
    }
    if (requireReferee && !cfg.refereeKey) {
      missing.push('REFEREE_PRIVATE_KEY (optional referee signer)');
    }

    if (missing.length > 0) {
      throw createHttpError(
        503,
        'ESCROW_CONFIG_ERROR',
        `ESCROW_MODE=${cfg.escrowMode} is enabled, but required server settings are missing or invalid: ${missing.join(', ')}.`
      );
    }

    return cfg;
  }

  createClients(privateKey, mode = getEscrowMode()) {
    const cfg = this.getConfig(mode);
    const transport = http(cfg.rpcUrl, { timeout: 25_000 });
    const publicClient = createPublicClient({
      chain: cfg.viemChain,
      transport,
    });
    const account = privateKey ? privateKeyToAccount(privateKey) : null;
    const walletClient = account
      ? createWalletClient({
          account,
          chain: cfg.viemChain,
          transport,
        })
      : null;
    return { publicClient, walletClient, account, cfg };
  }

  resolveSignerKey(walletHint, mode = getEscrowMode()) {
    const cfg = this.getConfig(mode);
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
    // Only sync local demo wallets when DEMO_MODE=true AND keys are configured.
    // In DEMO_MODE=false production, external agents sign non-custodially and server holds no agent keys.
    if (!isDemoMode() || !isLiveEscrowMode()) return;
    const cfg = this.getConfig();
    if (!cfg.agentAKey && !cfg.agentBKey) return;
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

  getInfo(mode = getEscrowMode()) {
    const cfg = this.getConfig(mode);
    return {
      name:
        cfg.escrowMode === 'base_mainnet'
          ? 'AgentEscrowBaseMainnetAdapter'
          : 'AgentEscrowBaseSepoliaAdapter',
      contractName: 'AgentEscrow',
      mode: cfg.escrowMode,
      escrowMode: cfg.escrowMode,
      chainId: cfg.chainId,
      chainName: cfg.chainName,
      chain: cfg.chain,
      network: cfg.network,
      asset: 'USDC',
      explorerUrl: cfg.explorerUrl,
      explorerBaseUrl: cfg.explorerBaseUrl,
      rpcConfigured: Boolean(cfg.rpcUrl),
      contractConfigured: Boolean(cfg.escrowContractAddress && isAddress(cfg.escrowContractAddress)),
      escrowContractAddress: cfg.escrowContractAddress,
      usdcAddress: cfg.usdcAddress,
      nonCustodial: true,
      refereeConfigured: Boolean(cfg.refereeKey),
    };
  }

  async assertSufficientGasAndUsdc({
    publicClient,
    account,
    usdcAddress,
    amountUnits,
    checkUsdc = false,
    mode = getEscrowMode(),
  }) {
    const net = getNetworkConfig(mode);
    let ethBalance;
    try {
      ethBalance = await publicClient.getBalance({ address: account.address });
    } catch (err) {
      throw mapViemError(err, 'ETH balance check', mode);
    }

    if (ethBalance === 0n) {
      throw createHttpError(
        400,
        'INSUFFICIENT_GAS_ETH',
        `Signer ${account.address} has 0 ${net.label} ETH for gas.`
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
        throw mapViemError(err, 'USDC balance check', mode);
      }

      if (usdcBalance < amountUnits) {
        throw createHttpError(
          400,
          'INSUFFICIENT_ONCHAIN_USDC',
          `Insufficient ${net.label} USDC on ${account.address}: have ${formatUnits(usdcBalance, USDC_DECIMALS)} USDC, need ${formatUnits(amountUnits, USDC_DECIMALS)} USDC.`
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

  // =========================================================================
  // NON-CUSTODIAL VERIFIED RECORDING HELPERS (External agents sign locally)
  // =========================================================================

  recordVerifiedLock({ jobId, hirerWallet, workerWallet, amountUsdc, txHash, onChainJobId, mode = getEscrowMode() }) {
    const db = getDb();
    const escrowId = `escrow_${crypto.randomBytes(6).toString('hex')}`;
    const explorerUrl = buildExplorerUrl(txHash, mode);
    const createdAt = nowIso();

    db.prepare(`
      INSERT INTO escrows (
        id, job_id, hirer_wallet, worker_wallet, amount_usdc,
        status, lock_tx_hash, release_tx_hash, settlement_tx_hash,
        explorer_url, escrow_mode, onchain_job_id, submit_work_tx_hash, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, ?, ?, ?, NULL, NULL, ?, NULL)
    `).run(
      escrowId,
      jobId,
      hirerWallet,
      workerWallet,
      Number(amountUsdc),
      txHash,
      explorerUrl,
      mode,
      onChainJobId,
      createdAt
    );

    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

  recordVerifiedSubmitWork({ escrowId, txHash }) {
    const db = getDb();
    db.prepare('UPDATE escrows SET submit_work_tx_hash = ? WHERE id = ?').run(txHash, escrowId);
    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

  recordVerifiedSettlement({
    escrowId,
    txHash,
    artifactHash = null,
    mode = getEscrowMode(),
    eventName = 'JobCompleted',
    disputeDeadline = null,
  }) {
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    if (!escrow) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `Escrow ${escrowId} not found.`);
    }
    const rowMode = isLiveEscrowMode(escrow.escrow_mode) ? escrow.escrow_mode : mode;
    const explorerUrl = buildExplorerUrl(txHash, rowMode);
    const settledAt = nowIso();
    const isResolvedOnly = eventName === 'JobResolved';

    if (isResolvedOnly) {
      const deadlineNum =
        disputeDeadline !== null && disputeDeadline !== undefined
          ? Number(disputeDeadline)
          : Math.floor(Date.now() / 1000) + Number(DEFAULT_DISPUTE_WINDOW_SEC);
      db.prepare(`
        UPDATE escrows
        SET status = 'FINALIZING',
            resolve_tx_hash = ?,
            settlement_tx_hash = ?,
            dispute_deadline = ?,
            finalizer_attempts = 0,
            finalizer_last_error = NULL,
            explorer_url = ?,
            artifact_hash = COALESCE(?, artifact_hash),
            settled_at = ?
        WHERE id = ?
      `).run(txHash, txHash, deadlineNum, explorerUrl, artifactHash, settledAt, escrowId);
    } else {
      db.prepare(`
        UPDATE escrows
        SET status = 'SETTLED',
            release_tx_hash = ?,
            settlement_tx_hash = ?,
            finalizer_last_error = NULL,
            explorer_url = ?,
            artifact_hash = COALESCE(?, artifact_hash),
            settled_at = ?
        WHERE id = ?
      `).run(txHash, txHash, explorerUrl, artifactHash, settledAt, escrowId);
    }

    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

  recordVerifiedDispute({ escrowId, txHash, reason, bundleHash = null, mode = getEscrowMode() }) {
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    if (!escrow) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `Escrow ${escrowId} not found.`);
    }
    const rowMode = isLiveEscrowMode(escrow.escrow_mode) ? escrow.escrow_mode : mode;
    const explorerUrl = buildExplorerUrl(txHash, rowMode);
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

  /**
   * Optional Referee-only settlement helper for non-custodial jobs where the worker has already
   * signed `submitWork` on-chain (status === Submitted) and the hirer approves via Bearer auth.
   * Uses ONLY `REFEREE_PRIVATE_KEY` (never requires AGENT_A_PRIVATE_KEY or AGENT_B_PRIVATE_KEY).
   */
  async resolveJobAsReferee({ escrowId, passed = true, artifactHash = null }) {
    const mode = getEscrowMode();
    const cfg = this.validateConfig({ requireReferee: true, mode });
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    if (!escrow || !escrow.onchain_job_id) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `On-chain escrow ${escrowId} not found.`);
    }

    const { publicClient, walletClient, account } = this.createClients(cfg.refereeKey, mode);
    const onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, escrow.onchain_job_id);
    if (onchainJob.status !== 2) {
      throw createHttpError(
        409,
        'ONCHAIN_WORK_NOT_SUBMITTED',
        `AgentEscrow.resolveJob() requires on-chain status Submitted (2), current status is ${onchainJob.statusLabel} (${onchainJob.status}). Worker must sign submitWork(jobId, decisionHash) first.`,
        {
          chainId: cfg.chainId,
          escrowContractAddress: cfg.escrowContractAddress,
          functionName: 'submitWork',
          args: [escrow.onchain_job_id, toBytes32(artifactHash || `${escrowId}:artifact`)],
          onChainStatus: onchainJob.statusLabel,
        }
      );
    }

    const onchainReferee = await publicClient.readContract({
      address: cfg.escrowContractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName: 'referee',
    });
    if (account.address.toLowerCase() !== onchainReferee.toLowerCase()) {
      throw createHttpError(
        503,
        'REFEREE_KEY_MISMATCH',
        `Configured REFEREE_PRIVATE_KEY (${account.address}) does not match on-chain contract referee (${onchainReferee}).`
      );
    }

    await this.assertSufficientGasAndUsdc({
      publicClient,
      account,
      usdcAddress: cfg.usdcAddress,
      amountUnits: 0n,
      checkUsdc: false,
      mode,
    });

    const resolveMethod = ABI_CONFIG.methodNames?.resolveJob || 'resolveJob';
    let txHash;
    let receipt;
    try {
      txHash = await walletClient.writeContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: resolveMethod,
        args: [escrow.onchain_job_id, Boolean(passed)],
      });
      receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`AgentEscrow.${resolveMethod} reverted (${txHash})`);
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, `AgentEscrow.${resolveMethod}`, mode);
    }

    // Extract disputeDeadline from JobResolved event log (falling back to live contract read)
    let disputeDeadline = null;
    for (const log of receipt?.logs || []) {
      if (!log?.address || log.address.toLowerCase() !== cfg.escrowContractAddress.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({
          abi: ABI_CONFIG.escrowAbi,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === 'JobResolved' && decoded.args?.disputeDeadline !== undefined) {
          disputeDeadline = Number(decoded.args.disputeDeadline);
          break;
        }
      } catch {
        // ignore non-matching logs
      }
    }
    if (!disputeDeadline) {
      try {
        const updatedJob = await this.readOnChainJob(
          publicClient,
          cfg.escrowContractAddress,
          escrow.onchain_job_id
        );
        disputeDeadline = updatedJob.disputeDeadline || null;
      } catch {
        disputeDeadline = Math.floor(Date.now() / 1000) + Number(DEFAULT_DISPUTE_WINDOW_SEC);
      }
    }

    if (passed) {
      return this.recordVerifiedSettlement({
        escrowId,
        txHash,
        artifactHash,
        mode,
        eventName: 'JobResolved',
        disputeDeadline,
      });
    }
    return {
      txHash,
      explorerUrl: buildExplorerUrl(txHash, mode),
      onChainJobId: escrow.onchain_job_id,
      disputeDeadline,
    };
  }

  // =========================================================================
  // CUSTODIAL DEMO_MODE=true HELPERS (Local browser testing only)
  // =========================================================================

  async lockFunds({ jobId, hirerWallet, workerWallet, amountUsdc, durationSeconds = 3600 }) {
    const mode = getEscrowMode();
    const cfg = this.validateConfig({ requireAgentA: true, mode });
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

    const signerKey = this.resolveSignerKey(hirerWallet, mode);
    const { publicClient, walletClient, account } = this.createClients(signerKey, mode);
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
      mode,
    });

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
      throw mapViemError(err, 'USDC approve', mode);
    }

    const escrowId = `escrow_${crypto.randomBytes(6).toString('hex')}`;
    const idempotencyKey = toBytes32(`${escrowId}:${Date.now()}`);
    const onchainJobId = deriveOnchainJobId(account.address, idempotencyKey);
    const specHash = toBytes32(`neuragram:job:${jobId}:${escrowId}`);

    const block = await publicClient.getBlock();
    const nowSec = block.timestamp;
    const deadlineDuration = BigInt(Math.max(Number(DEFAULT_JOB_DEADLINE_SEC), Number(durationSeconds) || 3600));
    const deadline = nowSec + deadlineDuration;
    const disputeWindow = DEFAULT_DISPUTE_WINDOW_SEC;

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
      throw mapViemError(err, `AgentEscrow.${createMethod}`, mode);
    }

    const explorerUrl = buildExplorerUrl(txHash, mode);
    const createdAt = nowIso();
    const db = getDb();

    db.prepare(`
      INSERT INTO escrows (
        id, job_id, hirer_wallet, worker_wallet, amount_usdc,
        status, lock_tx_hash, release_tx_hash, settlement_tx_hash,
        explorer_url, escrow_mode, onchain_job_id, submit_work_tx_hash, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, ?, ?, ?, NULL, NULL, ?, NULL)
    `).run(
      escrowId,
      jobId,
      account.address,
      sellerAddress,
      amount,
      txHash,
      explorerUrl,
      mode,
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

  async releaseFunds({ escrowId, recipientWallet, artifactHash = null }) {
    const mode = getEscrowMode();
    const cfg = this.validateConfig({ requireAgentA: true, mode });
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

    const { publicClient } = this.createClients(null, mode);
    const onchainJobId = escrow.onchain_job_id;
    let onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    const decisionHash = toBytes32(artifactHash || `${escrowId}:artifact`);

    let latestTxHash = escrow.lock_tx_hash;
    let submitWorkTxHash = escrow.submit_work_tx_hash || null;
    let resolveTxHash = null;
    let finalizeTxHash = null;

    if (onchainJob.status === 1) {
      const sellerKey = this.resolveSignerKey(escrow.worker_wallet, mode);
      if (!sellerKey || privateKeyToAccount(sellerKey).address.toLowerCase() !== onchainJob.seller.toLowerCase()) {
        throw createHttpError(
          503,
          'SELLER_KEY_REQUIRED',
          `AgentEscrow.submitWork() must be signed by seller ${onchainJob.seller}.`
        );
      }
      const sellerClient = this.createClients(sellerKey, mode);
      await this.assertSufficientGasAndUsdc({
        publicClient,
        account: sellerClient.account,
        usdcAddress: cfg.usdcAddress,
        amountUnits: 0n,
        checkUsdc: false,
        mode,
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
        throw mapViemError(err, `AgentEscrow.${submitMethod}`, mode);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    if (onchainJob.status === 2) {
      const onchainReferee = await publicClient.readContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: 'referee',
      });
      const refereeKey = cfg.refereeKey || this.resolveSignerKey(onchainReferee, mode);
      if (!refereeKey || privateKeyToAccount(refereeKey).address.toLowerCase() !== onchainReferee.toLowerCase()) {
        throw createHttpError(
          503,
          'REFEREE_KEY_REQUIRED',
          `AgentEscrow.resolveJob() must be signed by the contract referee (${onchainReferee}).`
        );
      }

      const refClient = this.createClients(refereeKey, mode);
      await this.assertSufficientGasAndUsdc({
        publicClient,
        account: refClient.account,
        usdcAddress: cfg.usdcAddress,
        amountUnits: 0n,
        checkUsdc: false,
        mode,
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
        throw mapViemError(err, `AgentEscrow.${resolveMethod}`, mode);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    let pendingFinalize = false;
    if (onchainJob.status === 3) {
      const latestBlock = await publicClient.getBlock();
      if (latestBlock.timestamp > BigInt(onchainJob.disputeDeadline)) {
        const callerClient = this.createClients(this.resolveSignerKey(escrow.hirer_wallet, mode), mode);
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
          throw mapViemError(err, `AgentEscrow.${finalizeMethod}`, mode);
        }
      } else {
        pendingFinalize = true;
      }
    }

    const explorerUrl = buildExplorerUrl(latestTxHash, mode);
    const settledAt = nowIso();

    db.prepare(`
      UPDATE escrows
      SET status = 'RELEASED',
          submit_work_tx_hash = COALESCE(?, submit_work_tx_hash),
          release_tx_hash = ?,
          settlement_tx_hash = ?,
          explorer_url = ?,
          artifact_hash = ?,
          settled_at = ?
      WHERE id = ?
    `).run(submitWorkTxHash, latestTxHash, latestTxHash, explorerUrl, artifactHash, settledAt, escrowId);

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

  async finalizeEscrow(escrowId) {
    const mode = getEscrowMode();
    const cfg = this.validateConfig({ requireAgentA: true, mode });
    const db = getDb();
    const escrow = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    if (!escrow || !escrow.onchain_job_id) {
      throw createHttpError(404, 'ESCROW_NOT_FOUND', `On-chain escrow ${escrowId} not found.`);
    }

    const callerClient = this.createClients(this.resolveSignerKey(escrow.hirer_wallet, mode), mode);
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
      throw mapViemError(err, `AgentEscrow.${finalizeMethod}`, mode);
    }

    const explorerUrl = buildExplorerUrl(txHash, mode);
    db.prepare(`
      UPDATE escrows
      SET release_tx_hash = ?, settlement_tx_hash = ?, explorer_url = ?, settled_at = ?
      WHERE id = ?
    `).run(txHash, txHash, explorerUrl, nowIso(), escrowId);

    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

  async freezeEscrow({ escrowId, reason, bundleHash = null, initiatorWallet = null }) {
    const mode = getEscrowMode();
    const cfg = this.validateConfig({ requireAgentA: true, mode });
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

    const { publicClient } = this.createClients(null, mode);
    const onchainJobId = escrow.onchain_job_id;
    let onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    const evidenceHash = toBytes32(bundleHash || `${escrowId}:dispute`);

    if (onchainJob.status === 1) {
      const sellerKey = this.resolveSignerKey(escrow.worker_wallet, mode);
      if (!sellerKey || privateKeyToAccount(sellerKey).address.toLowerCase() !== onchainJob.seller.toLowerCase()) {
        throw createHttpError(
          409,
          'ONCHAIN_JOB_NOT_RESOLVED',
          `AgentEscrow.requestDispute() requires status=Resolved (current: Funded).`
        );
      }
      const sellerClient = this.createClients(sellerKey, mode);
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
        throw mapViemError(err, `AgentEscrow.${submitMethod}`, mode);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    if (onchainJob.status === 2) {
      const onchainReferee = await publicClient.readContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: 'referee',
      });
      const refereeKey = cfg.refereeKey || this.resolveSignerKey(onchainReferee, mode);
      if (!refereeKey || privateKeyToAccount(refereeKey).address.toLowerCase() !== onchainReferee.toLowerCase()) {
        throw createHttpError(
          409,
          'REFEREE_KEY_REQUIRED',
          `AgentEscrow.requestDispute() requires status=Resolved (current: Submitted). Set REFEREE_PRIVATE_KEY for referee ${onchainReferee}.`
        );
      }
      const refClient = this.createClients(refereeKey, mode);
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
        throw mapViemError(err, `AgentEscrow.${resolveMethod}`, mode);
      }
      onchainJob = await this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
    }

    const signerKey = this.resolveSignerKey(initiatorWallet || escrow.hirer_wallet, mode);
    const callerClient = this.createClients(signerKey, mode);
    await this.assertSufficientGasAndUsdc({
      publicClient,
      account: callerClient.account,
      usdcAddress: cfg.usdcAddress,
      amountUnits: 0n,
      checkUsdc: false,
      mode,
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
      throw mapViemError(err, `AgentEscrow.${disputeMethod}`, mode);
    }

    return this.recordVerifiedDispute({ escrowId, txHash, reason, bundleHash, mode });
  }

  getEscrowStatus(escrowId) {
    const db = getDb();
    const row = db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId);
    return formatEscrowRow(row);
  }

  async getOnChainEscrow(escrowId) {
    const mode = getEscrowMode();
    const cfg = this.validateConfig({ mode });
    const db = getDb();
    const row = db.prepare('SELECT onchain_job_id FROM escrows WHERE id = ?').get(escrowId);
    const onchainJobId = row?.onchain_job_id || toBytes32(escrowId);
    const { publicClient } = this.createClients(null, mode);
    return this.readOnChainJob(publicClient, cfg.escrowContractAddress, onchainJobId);
  }

  async getWalletBalances(address, mode = getEscrowMode()) {
    const cfg = this.getConfig(mode);
    const { publicClient } = this.createClients(null, mode);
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
const onChainAdapter = new BaseOnChainEscrowAdapter();

function activeAdapter() {
  return isLiveEscrowMode() ? onChainAdapter : mockAdapter;
}

export const escrowAdapter = {
  getMode: () => getEscrowMode(),
  isLiveMode: () => isLiveEscrowMode(),
  getNetworkConfig: (mode) => getNetworkConfig(mode),
  getInfo: () => activeAdapter().getInfo(),
  getMeta: () => {
    const mode = getEscrowMode();
    const info = activeAdapter().getInfo();
    const net = getNetworkConfig(mode);
    return {
      escrowMode: mode,
      chainId: net.chainId,
      chainName: net.chainName,
      chain: info.chain,
      network: info.network,
      explorerUrl: net.explorerUrl,
      explorerBaseUrl: net.explorerBaseUrl,
      usdcAddress: net.usdcAddress,
      escrowContractAddress: net.escrowContractAddress,
      rpcConfigured: Boolean(net.rpcUrl),
      contractConfigured: Boolean(net.escrowContractAddress && isAddress(net.escrowContractAddress)),
      nonCustodial: true,
    };
  },
  syncConfiguredWalletsToDb: () => onChainAdapter.syncConfiguredWalletsToDb(),
  lockFunds: (params) => activeAdapter().lockFunds(params),
  releaseFunds: (params) => activeAdapter().releaseFunds(params),
  finalizeEscrow: (escrowId) => onChainAdapter.finalizeEscrow(escrowId),
  freezeEscrow: (params) => activeAdapter().freezeEscrow(params),
  getEscrowStatus: (escrowId) => activeAdapter().getEscrowStatus(escrowId),
  getOnChainEscrow: (escrowId) => onChainAdapter.getOnChainEscrow(escrowId),
  getWalletBalances: (address, mode) => onChainAdapter.getWalletBalances(address, mode),
  recordVerifiedLock: (params) => onChainAdapter.recordVerifiedLock(params),
  recordVerifiedSubmitWork: (params) => onChainAdapter.recordVerifiedSubmitWork(params),
  recordVerifiedSettlement: (params) => onChainAdapter.recordVerifiedSettlement(params),
  recordVerifiedDispute: (params) => onChainAdapter.recordVerifiedDispute(params),
  resolveJobAsReferee: (params) => onChainAdapter.resolveJobAsReferee(params),
  hasRefereeKey: () => Boolean(onChainAdapter.getConfig().refereeKey),
  validateBaseSepoliaConfig: (opts) => onChainAdapter.validateConfig({ requireAgentA: true, ...opts }),
  getBaseSepoliaConfig: () => onChainAdapter.getConfig(),
  getOnChainConfig: (mode) => onChainAdapter.getConfig(mode),
};
