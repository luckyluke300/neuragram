import { createPublicClient, formatUnits, http } from 'viem';
import { base } from 'viem/chains';
import {
  ABI_CONFIG,
  DEFAULT_BASE_MAINNET_ESCROW,
  DEFAULT_BASE_MAINNET_RPC,
  DEFAULT_BASE_MAINNET_USDC,
  USDC_DECIMALS,
} from '../adapters/escrowAdapter.js';

/**
 * Strictly READ-ONLY Base Mainnet (chainId 8453) contract check.
 * NEVER reads private keys and NEVER broadcasts any transaction.
 */
async function main() {
  const rpcUrl = (process.env.BASE_MAINNET_RPC_URL || DEFAULT_BASE_MAINNET_RPC).trim();
  const contractAddress = DEFAULT_BASE_MAINNET_ESCROW;
  const expectedUsdc = (process.env.BASE_MAINNET_USDC_ADDRESS || DEFAULT_BASE_MAINNET_USDC).trim();

  console.log('=======================================================');
  console.log(' Neuragram Base Mainnet Read-Only Check (Milestone 5A)');
  console.log('=======================================================');
  console.log(`RPC URL         : ${rpcUrl}`);
  console.log(`AgentEscrow     : ${contractAddress}`);
  console.log(`Expected USDC   : ${expectedUsdc}`);

  const publicClient = createPublicClient({
    chain: base,
    transport: http(rpcUrl, { timeout: 25_000 }),
  });

  const chainId = await publicClient.getChainId();
  if (chainId !== 8453) {
    throw new Error(`Expected Base Mainnet chainId 8453, got ${chainId}.`);
  }
  const blockNumber = await publicClient.getBlockNumber();
  console.log(`\n1. Connected to Base Mainnet: chainId=${chainId}, latestBlock=${blockNumber}`);

  const bytecode = await publicClient.getBytecode({ address: contractAddress });
  if (!bytecode || bytecode === '0x') {
    throw new Error(`No bytecode deployed at ${contractAddress} on Base Mainnet!`);
  }
  console.log(`2. Verified deployed bytecode at ${contractAddress} (${bytecode.length} hex chars)`);

  const read = (functionName) =>
    publicClient.readContract({
      address: contractAddress,
      abi: ABI_CONFIG.escrowAbi,
      functionName,
    });

  const [
    usdc,
    referee,
    arbitrator,
    feeRecipient,
    owner,
    paused,
    maxEscrowAmount,
    protocolFeeBps,
    minDisputeWindow,
    disputeBond,
  ] = await Promise.all([
    read('usdc'),
    read('referee'),
    read('arbitrator'),
    read('feeRecipient'),
    read('owner'),
    read('paused'),
    read('MAX_ESCROW_AMOUNT'),
    read('PROTOCOL_FEE_BPS'),
    read('MIN_DISPUTE_WINDOW'),
    read('DISPUTE_BOND'),
  ]);

  console.log('\n3. On-Chain AgentEscrow Configuration (Read-Only):');
  console.log(`   usdc()             : ${usdc}`);
  console.log(`   referee()          : ${referee}`);
  console.log(`   arbitrator()       : ${arbitrator}`);
  console.log(`   feeRecipient()     : ${feeRecipient}`);
  console.log(`   owner()            : ${owner}`);
  console.log(`   paused()           : ${paused}`);
  console.log(`   MAX_ESCROW_AMOUNT  : $${formatUnits(maxEscrowAmount, USDC_DECIMALS)} USDC`);
  console.log(`   PROTOCOL_FEE_BPS   : ${protocolFeeBps.toString()} bps`);
  console.log(`   MIN_DISPUTE_WINDOW : ${minDisputeWindow.toString()}s`);
  console.log(`   DISPUTE_BOND       : $${formatUnits(disputeBond, USDC_DECIMALS)} USDC`);

  if (String(usdc).toLowerCase() !== expectedUsdc.toLowerCase()) {
    throw new Error(`Contract usdc()=${usdc} does not match expected Base Mainnet USDC ${expectedUsdc}`);
  }

  console.log('\n[OK] Base Mainnet AgentEscrow verified cleanly (read-only, 0 transactions broadcast)!');
}

main().catch((err) => {
  console.error(`\n[FAIL] check:mainnet failed: ${err?.shortMessage || err?.message || err}`);
  process.exit(1);
});
