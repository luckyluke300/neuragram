import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  encodePacked,
  formatUnits,
  http,
  keccak256,
  parseUnits,
  toHex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ABI_CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'escrowAbi.json'), 'utf-8'));

const USDC_DECIMALS = 6;
const DEFAULT_DISPUTE_WINDOW_SEC = 300n;
const DEFAULT_JOB_DEADLINE_SEC = 3600n;

const JOB_STATUS_LABELS = [
  'None',
  'Funded',
  'Submitted',
  'Resolved',
  'Disputed',
  'Arbitration',
  'Completed',
  'Refunded',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizePrivateKey(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const prefixed = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) return null;
  return prefixed;
}

export function getLocalPrivateKey() {
  return normalizePrivateKey(process.env.AGENT_PRIVATE_KEY);
}

export function getLocalRefereeKey() {
  return normalizePrivateKey(process.env.REFEREE_PRIVATE_KEY);
}

export function getLocalAccount() {
  const pk = getLocalPrivateKey();
  if (!pk) return null;
  return privateKeyToAccount(pk);
}

export async function signChallengeMessage(message) {
  const account = getLocalAccount();
  if (!account) {
    throw new Error(
      'AGENT_PRIVATE_KEY is not configured in local MCP environment. Set AGENT_PRIVATE_KEY (stays 100% local) or pass "walletAddress" and "signature" explicitly.'
    );
  }
  return account.signMessage({ message });
}

export function isLiveMeta(meta) {
  const mode = meta?.escrowMode;
  return mode === 'base_mainnet' || mode === 'base_sepolia';
}

export function getChainConfig(meta) {
  const isMainnet = meta?.escrowMode === 'base_mainnet' || Number(meta?.chainId) === 8453;
  const chain = isMainnet ? base : baseSepolia;
  const defaultRpc = isMainnet ? 'https://mainnet.base.org' : 'https://sepolia.base.org';
  const rpcUrl = (process.env.BASE_RPC_URL || defaultRpc).trim();
  const usdcAddress =
    meta?.usdcAddress ||
    (isMainnet
      ? '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
      : '0x036CbD53842c5426634e7929541eC2318f3dCF7e');
  const escrowContractAddress =
    meta?.escrowContractAddress ||
    (isMainnet
      ? '0x94A5f618011814398f3C9C7C61f98D105B5897d0'
      : '0xC96bf9BE7C47624CCdB4104dB4F9DC247b7a52c4');
  const explorerUrl =
    meta?.explorerUrl || (isMainnet ? 'https://basescan.org' : 'https://sepolia.basescan.org');

  return {
    isMainnet,
    chain,
    chainId: chain.id,
    chainName: isMainnet ? 'base' : 'base-sepolia',
    rpcUrl,
    usdcAddress,
    escrowContractAddress,
    explorerUrl,
  };
}

function createLocalClients(meta, privateKeyOverride = null) {
  const pk = normalizePrivateKey(privateKeyOverride) || getLocalPrivateKey();
  const account = pk ? privateKeyToAccount(pk) : null;
  if (!account) {
    throw new Error('AGENT_PRIVATE_KEY is not configured for local on-chain signing.');
  }
  const cfg = getChainConfig(meta);
  const transport = http(cfg.rpcUrl, { timeout: 30_000 });
  const publicClient = createPublicClient({ chain: cfg.chain, transport });
  const walletClient = createWalletClient({ account, chain: cfg.chain, transport });
  return { account, cfg, publicClient, walletClient };
}

function toBytes32(value) {
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value)) {
    return value;
  }
  return keccak256(toHex(String(value || 'neuragram')));
}

function deriveOnChainJobId(buyerAddress, idempotencyKey) {
  return keccak256(encodePacked(['address', 'bytes32'], [buyerAddress, idempotencyKey]));
}

export function buildUnsignedCallSpec(action, { meta, ...params }) {
  const cfg = getChainConfig(meta);
  if (action === 'createJob') {
    const amountUnits = parseUnits(Number(params.amountUsdc || 0).toFixed(USDC_DECIMALS), USDC_DECIMALS);
    const idempotencyKey = toBytes32(`neuragram:${params.jobId}:${Date.now()}`);
    const specHash = toBytes32(`neuragram:job:${params.jobId}`);
    const deadline = Math.floor(Date.now() / 1000) + Math.max(3600, Number(params.durationSeconds) || 3600);
    return {
      error: 'ONCHAIN_SIGNATURE_REQUIRED',
      message: `No txHash or local AGENT_PRIVATE_KEY was provided for live ${cfg.chainName} (chainId ${cfg.chainId}). Execute these transactions with your external wallet/signer and retry with { txHash }.`,
      chainId: cfg.chainId,
      chainName: cfg.chainName,
      rpcUrl: cfg.rpcUrl,
      steps: [
        {
          step: 1,
          description: 'Ensure USDC allowance covers escrow amount',
          contractAddress: cfg.usdcAddress,
          functionName: 'approve',
          args: [cfg.escrowContractAddress, amountUnits.toString()],
        },
        {
          step: 2,
          description: 'Lock USDC in AgentEscrow',
          contractAddress: cfg.escrowContractAddress,
          functionName: 'createJob',
          args: [
            idempotencyKey,
            params.sellerAddress,
            amountUnits.toString(),
            deadline,
            specHash,
            Number(DEFAULT_DISPUTE_WINDOW_SEC),
          ],
        },
      ],
    };
  }

  if (action === 'submitWork') {
    const decisionHash = toBytes32(params.artifactHash || `${params.onChainJobId}:artifact`);
    return {
      error: 'ONCHAIN_SIGNATURE_REQUIRED',
      message: `Execute AgentEscrow.submitWork on ${cfg.chainName} (chainId ${cfg.chainId}) and pass { txHash } when sending the ARTIFACT message.`,
      chainId: cfg.chainId,
      contractAddress: cfg.escrowContractAddress,
      functionName: 'submitWork',
      args: [params.onChainJobId, decisionHash],
    };
  }

  if (action === 'settle') {
    return {
      error: 'ONCHAIN_SIGNATURE_REQUIRED',
      message: `Execute AgentEscrow.finalizeJob (or referee resolveJob) on ${cfg.chainName} (chainId ${cfg.chainId}) and pass { txHash } to neuragram_approve_and_settle.`,
      chainId: cfg.chainId,
      contractAddress: cfg.escrowContractAddress,
      functionName: 'finalizeJob',
      args: [params.onChainJobId],
      alternativeFunction: 'resolveJob(jobId, true) [contract referee]',
    };
  }

  if (action === 'dispute') {
    return {
      error: 'ONCHAIN_SIGNATURE_REQUIRED',
      message: `Execute AgentEscrow.requestDispute (or escalateDispute) on ${cfg.chainName} (chainId ${cfg.chainId}) and pass { txHash } to neuragram_trigger_dispute.`,
      chainId: cfg.chainId,
      contractAddress: cfg.escrowContractAddress,
      functionName: 'requestDispute',
      args: [params.onChainJobId],
      alternativeFunction: 'escalateDispute(jobId)',
    };
  }

  return { error: 'ONCHAIN_SIGNATURE_REQUIRED', chainId: cfg.chainId, contractAddress: cfg.escrowContractAddress };
}

/**
 * Locally signs USDC.approve (if needed) + AgentEscrow.createJob on Base Mainnet / Base Sepolia.
 */
export async function signAndLockEscrow({
  meta,
  jobId,
  sellerAddress,
  amountUsdc,
  durationSeconds = 3600,
  privateKey = null,
}) {
  const { account, cfg, publicClient, walletClient } = createLocalClients(meta, privateKey);
  const amountUnits = parseUnits(Number(amountUsdc).toFixed(USDC_DECIMALS), USDC_DECIMALS);

  const [ethBal, usdcBal, allowance] = await Promise.all([
    publicClient.getBalance({ address: account.address }),
    publicClient.readContract({
      address: cfg.usdcAddress,
      abi: ABI_CONFIG.erc20Abi,
      functionName: 'balanceOf',
      args: [account.address],
    }),
    publicClient.readContract({
      address: cfg.usdcAddress,
      abi: ABI_CONFIG.erc20Abi,
      functionName: 'allowance',
      args: [account.address, cfg.escrowContractAddress],
    }),
  ]);

  if (ethBal === 0n) {
    throw new Error(`Local wallet ${account.address} has 0 ETH for gas on ${cfg.chainName}.`);
  }
  if (usdcBal < amountUnits) {
    throw new Error(
      `Insufficient USDC on local wallet ${account.address} (${cfg.chainName}): have ${formatUnits(usdcBal, USDC_DECIMALS)} USDC, need ${formatUnits(amountUnits, USDC_DECIMALS)} USDC.`
    );
  }

  let approveTxHash = null;
  if (allowance < amountUnits) {
    approveTxHash = await walletClient.writeContract({
      address: cfg.usdcAddress,
      abi: ABI_CONFIG.erc20Abi,
      functionName: 'approve',
      args: [cfg.escrowContractAddress, amountUnits],
    });
    const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveTxHash });
    if (approveReceipt.status !== 'success') {
      throw new Error(`USDC approve reverted (${approveTxHash})`);
    }
  }

  const idempotencyKey = toBytes32(`mcp:${jobId}:${crypto.randomBytes(6).toString('hex')}`);
  const onChainJobId = deriveOnChainJobId(account.address, idempotencyKey);
  const specHash = toBytes32(`neuragram:job:${jobId}`);
  const block = await publicClient.getBlock();
  const deadline =
    block.timestamp + BigInt(Math.max(Number(DEFAULT_JOB_DEADLINE_SEC), Number(durationSeconds) || 3600));

  const txHash = await walletClient.writeContract({
    address: cfg.escrowContractAddress,
    abi: ABI_CONFIG.escrowAbi,
    functionName: 'createJob',
    args: [idempotencyKey, sellerAddress, amountUnits, deadline, specHash, DEFAULT_DISPUTE_WINDOW_SEC],
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'success') {
    throw new Error(`AgentEscrow.createJob reverted (${txHash})`);
  }

  return {
    txHash,
    onChainJobId,
    approveTxHash,
    explorerUrl: `${cfg.explorerUrl}/tx/${txHash}`,
  };
}

/**
 * Locally signs AgentEscrow.submitWork(onChainJobId, decisionHash) if job is still Funded (1).
 */
export async function signAndSubmitWork({ meta, onChainJobId, artifactHash, privateKey = null }) {
  const { cfg, publicClient, walletClient } = createLocalClients(meta, privateKey);
  const rawJob = await publicClient.readContract({
    address: cfg.escrowContractAddress,
    abi: ABI_CONFIG.escrowAbi,
    functionName: 'jobs',
    args: [onChainJobId],
  });
  const statusNum = Number(rawJob[9]);
  if (statusNum !== 1) {
    return { skipped: true, reason: `On-chain job status is already ${statusNum} (not Funded).` };
  }

  const decisionHash = toBytes32(artifactHash || `${onChainJobId}:artifact`);
  const txHash = await walletClient.writeContract({
    address: cfg.escrowContractAddress,
    abi: ABI_CONFIG.escrowAbi,
    functionName: 'submitWork',
    args: [onChainJobId, decisionHash],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'success') {
    throw new Error(`AgentEscrow.submitWork reverted (${txHash})`);
  }

  return {
    txHash,
    onChainJobId,
    decisionHash,
    explorerUrl: `${cfg.explorerUrl}/tx/${txHash}`,
  };
}

/**
 * Reads on-chain AgentEscrow job status, contract referee, and remaining MIN_DISPUTE_WINDOW seconds.
 */
export async function readOnChainSettlementState({ meta, onChainJobId }) {
  const cfg = getChainConfig(meta);
  const publicClient = createPublicClient({
    chain: cfg.chain,
    transport: http(cfg.rpcUrl, { timeout: 30_000 }),
  });

  const [rawJob, contractReferee, latestBlock] = await Promise.all([
    publicClient.readContract({
      address: cfg.escrowContractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName: 'jobs',
      args: [onChainJobId],
    }),
    publicClient.readContract({
      address: cfg.escrowContractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName: 'referee',
    }),
    publicClient.getBlock(),
  ]);

  const statusNum = Number(rawJob[9]);
  const disputeDeadline = Number(rawJob[6]);
  const nowSec = Number(latestBlock.timestamp);
  const secondsUntilFinalize =
    statusNum === 3 ? Math.max(0, disputeDeadline - nowSec + 1) : 0;

  return {
    cfg,
    publicClient,
    buyer: rawJob[0],
    seller: rawJob[1],
    amountRaw: rawJob[2],
    amountUsdc: Number(formatUnits(rawJob[2], USDC_DECIMALS)),
    deadline: Number(rawJob[3]),
    disputeWindow: Number(rawJob[4]),
    submittedAt: Number(rawJob[5]),
    disputeDeadline,
    statusNum,
    statusLabel: JOB_STATUS_LABELS[statusNum] || `Unknown(${statusNum})`,
    refereePassed: Boolean(rawJob[10]),
    contractReferee,
    nowSec,
    secondsUntilFinalize,
  };
}

/**
 * Locally signs the valid AgentEscrow settlement lifecycle step(s):
 * - Status 2 (Submitted): `resolveJob(jobId, true)` — restricted by AgentEscrow to `contractReferee`.
 *   Uses `refereePrivateKey` || `process.env.REFEREE_PRIVATE_KEY` || `privateKey` if it matches `contractReferee`.
 *   If `waitForFinalize: true`, waits out `MIN_DISPUTE_WINDOW` (300s) and then calls `finalizeJob(jobId)`
 *   to transfer USDC (`JobCompleted`).
 * - Status 3 (Resolved): `finalizeJob(jobId)` — callable by ANY wallet (Hirer, Worker, or Referee) once
 *   `block.timestamp > disputeDeadline`. If the dispute window is still active, waits when `waitForFinalize: true`
 *   or returns `{ signed: false, reason: 'DISPUTE_WINDOW_ACTIVE', secondsRemaining }` with clear guidance.
 * - Status 6 (Completed): returns `{ signed: false, alreadyCompleted: true }` without broadcasting a redundant tx.
 */
export async function signAndSettle({
  meta,
  onChainJobId,
  privateKey = null,
  refereePrivateKey = null,
  waitForFinalize = false,
  onWaitTick = null,
}) {
  const state = await readOnChainSettlementState({ meta, onChainJobId });
  const { cfg, publicClient, contractReferee } = state;

  const callerPk = normalizePrivateKey(privateKey) || getLocalPrivateKey();
  const refPk = normalizePrivateKey(refereePrivateKey) || getLocalRefereeKey();

  const findMatchingRefereeKey = () => {
    for (const candidate of [refPk, callerPk].filter(Boolean)) {
      if (privateKeyToAccount(candidate).address.toLowerCase() === String(contractReferee).toLowerCase()) {
        return candidate;
      }
    }
    return null;
  };

  if (state.statusNum === 6) {
    return {
      signed: false,
      alreadyCompleted: true,
      statusNum: 6,
      statusLabel: 'Completed',
      message: `On-chain job ${onChainJobId} is already Completed (6) on ${cfg.chainName}.`,
    };
  }

  if (state.statusNum === 1) {
    return {
      signed: false,
      reason: 'WORK_NOT_SUBMITTED',
      statusNum: 1,
      statusLabel: 'Funded',
      message: `On-chain job ${onChainJobId} is still Funded (1). The worker (${state.seller}) must sign AgentEscrow.submitWork(jobId, decisionHash) before settlement.`,
    };
  }

  let resolveTxHash = null;
  let currentStatus = state.statusNum;
  let currentDisputeDeadline = state.disputeDeadline;

  // Stage 1: Submitted (2) -> Resolved (3) via referee.resolveJob(jobId, true)
  if (currentStatus === 2) {
    const matchingRefKey = findMatchingRefereeKey();
    if (!matchingRefKey) {
      return {
        signed: false,
        reason: 'REFEREE_REQUIRED',
        statusNum: 2,
        statusLabel: 'Submitted',
        contractReferee,
        onChainJobId,
        message:
          `On-chain job ${onChainJobId} is Submitted (2). AgentEscrow.resolveJob(jobId, true) can ONLY be called by contract referee ${contractReferee}. ` +
          `Set REFEREE_PRIVATE_KEY on the Neuragram backend (Render) OR locally in your environment, or pass a confirmed resolveJob/finalizeJob txHash.`,
      };
    }

    const refClients = createLocalClients(meta, matchingRefKey);
    resolveTxHash = await refClients.walletClient.writeContract({
      address: cfg.escrowContractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName: 'resolveJob',
      args: [onChainJobId, true],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: resolveTxHash });
    if (receipt.status !== 'success') {
      throw new Error(`AgentEscrow.resolveJob reverted (${resolveTxHash})`);
    }

    const refreshed = await readOnChainSettlementState({ meta, onChainJobId });
    currentStatus = refreshed.statusNum;
    currentDisputeDeadline = refreshed.disputeDeadline;

    if (!waitForFinalize) {
      return {
        signed: true,
        txHash: resolveTxHash,
        resolveTxHash,
        finalizeTxHash: null,
        functionName: 'resolveJob',
        explorerUrl: `${cfg.explorerUrl}/tx/${resolveTxHash}`,
        resolveExplorerUrl: `${cfg.explorerUrl}/tx/${resolveTxHash}`,
        pendingFinalize: true,
        disputeDeadline: currentDisputeDeadline,
        secondsUntilFinalize: refreshed.secondsUntilFinalize,
      };
    }
  }

  // Stage 2: Resolved (3) -> Completed (6) via finalizeJob(jobId) after MIN_DISPUTE_WINDOW (300s)
  if (currentStatus === 3) {
    const finalizeSignerKey = callerPk || refPk;
    if (!finalizeSignerKey) {
      return {
        signed: false,
        reason: 'SIGNER_REQUIRED',
        statusNum: 3,
        statusLabel: 'Resolved',
        message: 'Provide AGENT_PRIVATE_KEY (or HIRER_PRIVATE_KEY / REFEREE_PRIVATE_KEY) to sign finalizeJob(jobId).',
      };
    }

    let latestBlock = await publicClient.getBlock();
    let remaining = currentDisputeDeadline - Number(latestBlock.timestamp) + 2;

    if (remaining > 0 && !waitForFinalize) {
      return {
        signed: false,
        reason: 'DISPUTE_WINDOW_ACTIVE',
        statusNum: 3,
        statusLabel: 'Resolved',
        onChainJobId,
        disputeDeadline: currentDisputeDeadline,
        disputeDeadlineIso: new Date(currentDisputeDeadline * 1000).toISOString(),
        secondsRemaining: remaining,
        message:
          `On-chain job ${onChainJobId} is Resolved (3), but MIN_DISPUTE_WINDOW (300s) has ${remaining}s remaining (unlocks at ${new Date(currentDisputeDeadline * 1000).toISOString()}). ` +
          `Wait ${remaining}s and call finalizeJob(jobId), or pass the confirmed resolveJob txHash now.`,
      };
    }

    while (remaining > 0) {
      if (typeof onWaitTick === 'function') {
        onWaitTick(remaining, currentDisputeDeadline);
      }
      const stepMs = Math.min(15_000, Math.max(2_000, remaining * 1000));
      await sleep(stepMs);
      latestBlock = await publicClient.getBlock();
      remaining = currentDisputeDeadline - Number(latestBlock.timestamp) + 2;
    }

    const finClients = createLocalClients(meta, finalizeSignerKey);
    const finalizeTxHash = await finClients.walletClient.writeContract({
      address: cfg.escrowContractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName: 'finalizeJob',
      args: [onChainJobId],
    });
    const finReceipt = await publicClient.waitForTransactionReceipt({ hash: finalizeTxHash });
    if (finReceipt.status !== 'success') {
      throw new Error(`AgentEscrow.finalizeJob reverted (${finalizeTxHash})`);
    }

    return {
      signed: true,
      txHash: finalizeTxHash,
      resolveTxHash,
      finalizeTxHash,
      functionName: 'finalizeJob',
      explorerUrl: `${cfg.explorerUrl}/tx/${finalizeTxHash}`,
      resolveExplorerUrl: resolveTxHash ? `${cfg.explorerUrl}/tx/${resolveTxHash}` : null,
      pendingFinalize: false,
    };
  }

  return {
    signed: false,
    reason: 'UNSETTLEABLE_STATUS',
    statusNum: currentStatus,
    statusLabel: JOB_STATUS_LABELS[currentStatus] || `Unknown(${currentStatus})`,
    message: `On-chain job ${onChainJobId} is in status ${JOB_STATUS_LABELS[currentStatus] || currentStatus} and cannot be settled via resolveJob/finalizeJob.`,
  };
}

/**
 * Locally signs AgentEscrow.requestDispute(onChainJobId) (or escalateDispute if already Disputed).
 */
export async function signAndDispute({ meta, onChainJobId, privateKey = null }) {
  const { cfg, publicClient, walletClient } = createLocalClients(meta, privateKey);
  const rawJob = await publicClient.readContract({
    address: cfg.escrowContractAddress,
    abi: ABI_CONFIG.escrowAbi,
    functionName: 'jobs',
    args: [onChainJobId],
  });
  const statusNum = Number(rawJob[9]);
  const functionName = statusNum === 4 ? 'escalateDispute' : 'requestDispute';

  const txHash = await walletClient.writeContract({
    address: cfg.escrowContractAddress,
    abi: ABI_CONFIG.escrowAbi,
    functionName,
    args: [onChainJobId],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'success') {
    throw new Error(`AgentEscrow.${functionName} reverted (${txHash})`);
  }

  return {
    txHash,
    functionName,
    explorerUrl: `${cfg.explorerUrl}/tx/${txHash}`,
  };
}
