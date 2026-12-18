import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createPublicClient, formatEther, formatUnits, http, isAddress } from 'viem';
import { baseSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DEFAULT_BASE_SEPOLIA_RPC,
  DEFAULT_BASE_SEPOLIA_USDC,
  EXPLORER_BASE_URL,
  escrowAdapter,
  getEscrowMode,
} from '../adapters/escrowAdapter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENV_PATH = path.resolve(__dirname, '../.env');
const ABI_PATH = path.resolve(__dirname, '../adapters/escrowAbi.json');

dotenv.config({ path: ENV_PATH });

async function main() {
  const envExists = fs.existsSync(ENV_PATH);
  const mode = getEscrowMode();

  console.log('===============================================');
  console.log(' Neuragram Escrow Configuration Check (M2A)');
  console.log('===============================================');
  console.log(`Env file   : ${envExists ? ENV_PATH : 'Not found (using defaults / process env)'}`);
  console.log(`ESCROW_MODE: ${mode}`);

  if (mode === 'mock') {
    console.log('\n[OK] Running in local MOCK mode (no RPC or testnet funds required).');
    console.log('To enable real Base Sepolia on-chain USDC escrow:');
    console.log('  1. Copy server/.env.example -> server/.env');
    console.log('  2. Set ESCROW_MODE=base_sepolia');
    console.log('  3. Fill ESCROW_CONTRACT_ADDRESS, AGENT_A_PRIVATE_KEY, and AGENT_B_PRIVATE_KEY');
    console.log('  4. Re-run: npm run check:escrow');
    process.exit(0);
  }

  const cfg = escrowAdapter.getBaseSepoliaConfig();
  const issues = [];

  if (!cfg.rpcUrl) issues.push('Missing BASE_SEPOLIA_RPC_URL');
  if (!cfg.usdcAddress || !isAddress(cfg.usdcAddress)) {
    issues.push('Missing or invalid BASE_SEPOLIA_USDC_ADDRESS');
  }
  if (!cfg.escrowContractAddress || !isAddress(cfg.escrowContractAddress)) {
    issues.push('Missing or invalid ESCROW_CONTRACT_ADDRESS');
  }
  if (!cfg.agentAKey) issues.push('Missing or invalid AGENT_A_PRIVATE_KEY (expected 64-hex private key)');
  if (!cfg.agentBKey) issues.push('Missing or invalid AGENT_B_PRIVATE_KEY (expected 64-hex private key)');

  console.log(`RPC URL    : ${cfg.rpcUrl || DEFAULT_BASE_SEPOLIA_RPC}`);
  console.log(`USDC Token : ${cfg.usdcAddress || DEFAULT_BASE_SEPOLIA_USDC}`);
  console.log(`Escrow Addr: ${cfg.escrowContractAddress || '(not set)'}`);
  console.log(`Explorer   : ${EXPLORER_BASE_URL}`);

  if (issues.length > 0) {
    console.error('\n[FAIL] Configuration issues found:');
    for (const issue of issues) {
      console.error(`  - ${issue}`);
    }
    process.exit(1);
  }

  const abiConfig = JSON.parse(fs.readFileSync(ABI_PATH, 'utf-8'));
  const publicClient = createPublicClient({
    chain: baseSepolia,
    transport: http(cfg.rpcUrl, { timeout: 15_000 }),
  });

  console.log('\nChecking Base Sepolia RPC connectivity...');
  try {
    const [chainId, blockNumber] = await Promise.all([
      publicClient.getChainId(),
      publicClient.getBlockNumber(),
    ]);
    console.log(`[OK] Connected to chainId=${chainId} (expected ${baseSepolia.id}), latest block #${blockNumber}`);
    if (chainId !== baseSepolia.id) {
      console.warn(`[WARN] Connected chainId (${chainId}) does not match Base Sepolia (${baseSepolia.id})!`);
    }
  } catch (err) {
    console.error(`[FAIL] Could not reach Base Sepolia RPC: ${err.message}`);
    process.exit(1);
  }

  // Verify contract code & live AgentEscrow roles at ESCROW_CONTRACT_ADDRESS
  try {
    const code = await publicClient.getCode({ address: cfg.escrowContractAddress });
    if (!code || code === '0x') {
      console.warn(`[WARN] No contract bytecode found at ESCROW_CONTRACT_ADDRESS (${cfg.escrowContractAddress}).`);
    } else {
      console.log(`[OK] AgentEscrow bytecode detected at ${cfg.escrowContractAddress} (${(code.length - 2) / 2} bytes)`);
      const [usdcAddr, refereeAddr, arbitratorAddr, feeRecipientAddr, isPaused] = await Promise.all([
        publicClient.readContract({ address: cfg.escrowContractAddress, abi: abiConfig.escrowAbi, functionName: 'usdc' }),
        publicClient.readContract({ address: cfg.escrowContractAddress, abi: abiConfig.escrowAbi, functionName: 'referee' }),
        publicClient.readContract({ address: cfg.escrowContractAddress, abi: abiConfig.escrowAbi, functionName: 'arbitrator' }),
        publicClient.readContract({ address: cfg.escrowContractAddress, abi: abiConfig.escrowAbi, functionName: 'feeRecipient' }),
        publicClient.readContract({ address: cfg.escrowContractAddress, abi: abiConfig.escrowAbi, functionName: 'paused' }),
      ]);
      console.log(`     Contract USDC      : ${usdcAddr}`);
      console.log(`     Contract Referee   : ${refereeAddr}`);
      console.log(`     Contract Arbitrator: ${arbitratorAddr}`);
      console.log(`     Fee Recipient      : ${feeRecipientAddr}`);
      console.log(`     Paused             : ${isPaused}`);
    }
  } catch (err) {
    console.warn(`[WARN] Could not inspect AgentEscrow state at ${cfg.escrowContractAddress}: ${err.message}`);
  }

  // Print Agent A, Agent B, and optional Referee testnet balances (public addresses only — NEVER private keys)
  const wallets = [
    { label: 'Agent A (Hirer) ', account: privateKeyToAccount(cfg.agentAKey) },
    { label: 'Agent B (Worker)', account: privateKeyToAccount(cfg.agentBKey) },
  ];
  if (cfg.refereeKey) {
    wallets.push({ label: 'Referee         ', account: privateKeyToAccount(cfg.refereeKey) });
  }

  console.log('\nTestnet Burner Wallet Balances (Base Sepolia):');
  for (const w of wallets) {
    try {
      const [ethRaw, usdcRaw] = await Promise.all([
        publicClient.getBalance({ address: w.account.address }),
        publicClient.readContract({
          address: cfg.usdcAddress,
          abi: abiConfig.erc20Abi,
          functionName: 'balanceOf',
          args: [w.account.address],
        }),
      ]);
      const ethStr = Number(formatEther(ethRaw)).toFixed(6);
      const usdcStr = Number(formatUnits(usdcRaw, 6)).toFixed(2);
      const gasWarn = ethRaw === 0n ? ' [NEEDS SEPOLIA ETH FOR GAS]' : '';
      console.log(`  ${w.label} | ${w.account.address} | ${ethStr} ETH | ${usdcStr} USDC${gasWarn}`);
    } catch (err) {
      console.error(`  ${w.label} | ${w.account.address} | Error reading balances: ${err.message}`);
    }
  }

  console.log('\n[OK] Escrow pre-flight check complete.');
}

main().catch((err) => {
  console.error('[FAIL] Unexpected error in check:escrow:', err.message || err);
  process.exit(1);
});
