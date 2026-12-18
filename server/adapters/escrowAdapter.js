import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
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
 * Dual-Mode Escrow Adapter (Milestone 2A)
 *
 * Routes escrow calls based on `process.env.ESCROW_MODE`:
 * - "mock" (default): Local SQLite simulated Base USDC escrow (zero external RPC or gas needed).
 * - "base_sepolia": Real on-chain Base Sepolia USDC escrow using `viem` against ESCROW_CONTRACT_ADDRESS.
 *
 * Contract ABI & Method Mapping:
 * - Edit `server/adapters/escrowAbi.json` to drop in your deployed Base Sepolia contract ABI.
 * - Adjust `methodNames` in `escrowAbi.json` if your contract uses e.g. `createEscrow` or `disputeEscrow`.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ABI_FILE = path.join(__dirname, 'escrowAbi.json');
const ABI_CONFIG = JSON.parse(fs.readFileSync(ABI_FILE, 'utf-8'));

export const EXPLORER_BASE_URL = 'https://sepolia.basescan.org';
export const DEFAULT_BASE_SEPOLIA_RPC = 'https://sepolia.base.org';
export const DEFAULT_BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const USDC_DECIMALS = 6;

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
  return keccak256(toHex(String(value || '')));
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
  const explorerUrl =
    row.explorer_url || settlementExplorerUrl || lockExplorerUrl || null;

  return {
    escrowId: row.id,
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
      milestone2Target: 'viem on Base Sepolia (set ESCROW_MODE=base_sepolia in server/.env)',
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
        explorer_url, escrow_mode, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, NULL, 'mock', NULL, ?, NULL)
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
    const escrowContractAddress = (process.env.ESCROW_CONTRACT_ADDRESS || '').trim();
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

  validateConfig({ requireAgentB = false } = {}) {
    const cfg = this.getConfig();
    const missing = [];

    if (!cfg.rpcUrl) missing.push('BASE_SEPOLIA_RPC_URL');
    if (!cfg.usdcAddress || !isAddress(cfg.usdcAddress)) {
      missing.push('BASE_SEPOLIA_USDC_ADDRESS (valid 0x address)');
    }
    if (!cfg.escrowContractAddress || !isAddress(cfg.escrowContractAddress)) {
      missing.push('ESCROW_CONTRACT_ADDRESS (deployed Base Sepolia contract address)');
    }
    if (!cfg.agentAKey) {
      missing.push('AGENT_A_PRIVATE_KEY (64-hex testnet burner private key)');
    }
    if (requireAgentB && !cfg.agentBKey) {
      missing.push('AGENT_B_PRIVATE_KEY (64-hex testnet burner private key)');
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

  /**
   * Optional startup sync: when ESCROW_MODE=base_sepolia and burner private keys are configured,
   * align Agent A & Agent B database wallet addresses with the derived testnet burner addresses
   * so persona switching matches the funded testnet wallets cleanly.
   */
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
      name: 'BaseSepoliaViemEscrowAdapter',
      mode: 'base_sepolia',
      escrowMode: 'base_sepolia',
      chain: 'base-sepolia',
      network: 'base-sepolia',
      asset: 'USDC',
      explorerBaseUrl: EXPLORER_BASE_URL,
      rpcConfigured: Boolean(cfg.rpcUrl),
      contractConfigured: Boolean(cfg.escrowContractAddress && isAddress(cfg.escrowContractAddress)),
      escrowContractAddress: isAddress(cfg.escrowContractAddress) ? cfg.escrowContractAddress : null,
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

  async lockFunds({ jobId, hirerWallet, workerWallet, amountUsdc }) {
    const cfg = this.validateConfig();
    const amount = Number(amountUsdc);

    if (!jobId || !hirerWallet || !workerWallet) {
      throw createHttpError(400, 'INVALID_ESCROW_PARAMS', 'jobId, hirerWallet, and workerWallet are required.');
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw createHttpError(400, 'INVALID_ESCROW_AMOUNT', 'Escrow amountUsdc must be a positive number.');
    }

    const signerKey = this.resolveSignerKey(hirerWallet);
    const { publicClient, walletClient, account } = this.createClients(signerKey);
    const workerAddress = isAddress(workerWallet)
      ? workerWallet
      : cfg.agentBKey
      ? privateKeyToAccount(cfg.agentBKey).address
      : null;

    if (!workerAddress) {
      throw createHttpError(400, 'INVALID_WORKER_ADDRESS', 'Worker wallet must be a valid EVM 0x address.');
    }

    const amountUnits = parseUnits(amount.toFixed(USDC_DECIMALS), USDC_DECIMALS);

    await this.assertSufficientGasAndUsdc({
      publicClient,
      account,
      usdcAddress: cfg.usdcAddress,
      amountUnits,
      checkUsdc: true,
    });

    // Step 1: Check ERC-20 USDC allowance and approve escrow contract if needed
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

    // Step 2: Submit on-chain escrow lock transaction and wait for confirmation
    const escrowId = `escrow_${crypto.randomBytes(6).toString('hex')}`;
    const escrowKey = toBytes32(escrowId);
    const lockMethod = ABI_CONFIG.methodNames?.lockFunds || 'lockFunds';

    let txHash;
    try {
      txHash = await walletClient.writeContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: lockMethod,
        args: [escrowKey, workerAddress, amountUnits],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`Escrow ${lockMethod} transaction reverted (${txHash})`);
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, `escrow ${lockMethod}`);
    }

    const explorerUrl = buildExplorerUrl(txHash, 'base_sepolia');
    const createdAt = nowIso();
    const db = getDb();

    db.prepare(`
      INSERT INTO escrows (
        id, job_id, hirer_wallet, worker_wallet, amount_usdc,
        status, lock_tx_hash, release_tx_hash, settlement_tx_hash,
        explorer_url, escrow_mode, artifact_hash, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, 'LOCKED', ?, NULL, NULL, ?, 'base_sepolia', NULL, ?, NULL)
    `).run(escrowId, jobId, account.address, workerAddress, amount, txHash, explorerUrl, createdAt);

    // Refresh Agent A's displayed USDC balance from chain (best-effort)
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
      // non-fatal balance display sync
    }

    const formatted = formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
    return {
      ...formatted,
      approveTxHash,
    };
  }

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

    const targetWallet = recipientWallet || escrow.worker_wallet;
    if (targetWallet.toLowerCase() !== escrow.worker_wallet.toLowerCase()) {
      throw createHttpError(403, 'RECIPIENT_MISMATCH', 'Recipient wallet does not match escrow beneficiary.');
    }

    const signerKey = this.resolveSignerKey(escrow.hirer_wallet);
    const { publicClient, walletClient, account } = this.createClients(signerKey);

    await this.assertSufficientGasAndUsdc({
      publicClient,
      account,
      usdcAddress: cfg.usdcAddress,
      amountUnits: 0n,
      checkUsdc: false,
    });

    const releaseMethod = ABI_CONFIG.methodNames?.releaseFunds || 'releaseFunds';
    const escrowKey = toBytes32(escrowId);
    const artifactBytes32 = toBytes32(artifactHash || `${escrowId}:approved`);

    let txHash;
    try {
      txHash = await walletClient.writeContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: releaseMethod,
        args: [escrowKey, targetWallet, artifactBytes32],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`Escrow ${releaseMethod} transaction reverted (${txHash})`);
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, `escrow ${releaseMethod}`);
    }

    const explorerUrl = buildExplorerUrl(txHash, 'base_sepolia');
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
    `).run(txHash, txHash, explorerUrl, artifactHash, settledAt, escrowId);

    // Refresh worker USDC display balance from chain (best-effort)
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

    return formatEscrowRow(db.prepare('SELECT * FROM escrows WHERE id = ?').get(escrowId));
  }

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

    const signerKey = this.resolveSignerKey(initiatorWallet || escrow.hirer_wallet);
    const { publicClient, walletClient, account } = this.createClients(signerKey);

    await this.assertSufficientGasAndUsdc({
      publicClient,
      account,
      usdcAddress: cfg.usdcAddress,
      amountUnits: 0n,
      checkUsdc: false,
    });

    const freezeMethod = ABI_CONFIG.methodNames?.freezeEscrow || 'freezeEscrow';
    const escrowKey = toBytes32(escrowId);
    const bundleBytes32 = toBytes32(bundleHash || `${escrowId}:dispute`);

    let txHash;
    try {
      txHash = await walletClient.writeContract({
        address: cfg.escrowContractAddress,
        abi: ABI_CONFIG.escrowAbi,
        functionName: freezeMethod,
        args: [escrowKey, bundleBytes32, String(reason || 'Dispute triggered')],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== 'success') {
        throw new Error(`Escrow ${freezeMethod} transaction reverted (${txHash})`);
      }
    } catch (err) {
      if (err.status) throw err;
      throw mapViemError(err, `escrow ${freezeMethod}`);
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
    const { publicClient } = this.createClients(null);
    const getMethod = ABI_CONFIG.methodNames?.getEscrow || 'getEscrow';
    return publicClient.readContract({
      address: cfg.escrowContractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName: getMethod,
      args: [toBytes32(escrowId)],
    });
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
      escrowContractAddress:
        mode === 'base_sepolia' && isAddress(cfg.escrowContractAddress)
          ? cfg.escrowContractAddress
          : null,
      rpcConfigured: Boolean(cfg.rpcUrl),
      contractConfigured: Boolean(cfg.escrowContractAddress && isAddress(cfg.escrowContractAddress)),
    };
  },
  syncConfiguredWalletsToDb: () => baseSepoliaAdapter.syncConfiguredWalletsToDb(),
  lockFunds: (params) => activeAdapter().lockFunds(params),
  releaseFunds: (params) => activeAdapter().releaseFunds(params),
  freezeEscrow: (params) => activeAdapter().freezeEscrow(params),
  getEscrowStatus: (escrowId) => activeAdapter().getEscrowStatus(escrowId),
  getOnChainEscrow: (escrowId) => baseSepoliaAdapter.getOnChainEscrow(escrowId),
  getWalletBalances: (address) => baseSepoliaAdapter.getWalletBalances(address),
  validateBaseSepoliaConfig: (opts) => baseSepoliaAdapter.validateConfig(opts),
  getBaseSepoliaConfig: () => baseSepoliaAdapter.getConfig(),
};
