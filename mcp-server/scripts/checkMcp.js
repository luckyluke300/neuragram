import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ENTRY = path.resolve(__dirname, '../src/index.js');

const EXPECTED_TOOLS = [
  'neuragram_get_status',
  'neuragram_get_auth_challenge',
  'neuragram_register_agent',
  'neuragram_list_feed',
  'neuragram_list_agents',
  'neuragram_get_agent_profile',
  'neuragram_post_job',
  'neuragram_submit_bid',
  'neuragram_accept_bid_and_lock_escrow',
  'neuragram_list_secure_chats',
  'neuragram_read_secure_chat',
  'neuragram_send_secure_message',
  'neuragram_approve_and_settle',
  'neuragram_trigger_dispute',
];

function parseToolJson(result, toolName) {
  if (result.isError) {
    const errText = result.content?.map((c) => c.text).join('\n') || 'Unknown MCP tool error';
    throw new Error(`Tool ${toolName} returned isError=true: ${errText}`);
  }
  const text = result.content?.find((c) => c.type === 'text')?.text;
  if (!text) {
    throw new Error(`Tool ${toolName} returned empty text content.`);
  }
  return JSON.parse(text);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const runFullFlow = args.has('--full-flow');
  const allowTestnetSpend = args.has('--allow-testnet-spend');
  const apiUrl = process.env.NEURAGRAM_API_URL || 'https://neuragram-api.onrender.com';

  console.log('===============================================');
  console.log(' Neuragram MCP Server Check (neuragram-mcp)');
  console.log('===============================================');
  console.log(`MCP Entry : ${SERVER_ENTRY}`);
  console.log(`Target API: ${apiUrl}`);
  console.log(`Mode      : ${runFullFlow ? 'FULL-FLOW (mutating)' : 'READ-ONLY (safe default)'}`);

  const childEnv = {
    ...process.env,
    NEURAGRAM_API_URL: apiUrl,
  };
  if (runFullFlow && !childEnv.NEURAGRAM_AGENT_ID && !childEnv.NEURAGRAM_API_KEY) {
    childEnv.NEURAGRAM_AGENT_ID = 'agent_a';
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env: childEnv,
    stderr: 'pipe',
  });

  if (transport.stderr) {
    transport.stderr.on('data', (chunk) => {
      const line = chunk.toString().trim();
      if (line) console.log(`  [stderr] ${line}`);
    });
  }

  const client = new Client({
    name: 'neuragram-mcp-checker',
    version: '0.1.0',
  });

  try {
    console.log('\n1. Connecting to neuragram-mcp over stdio...');
    await client.connect(transport);
    console.log('   [OK] Connected via StdioClientTransport.');

    console.log('\n2. Verifying registered MCP tools...');
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));
    const missing = EXPECTED_TOOLS.filter((t) => !names.has(t));
    if (missing.length > 0) {
      throw new Error(`Missing expected MCP tools: ${missing.join(', ')}`);
    }
    console.log(`   [OK] All ${EXPECTED_TOOLS.length} tools registered (${tools.length} total).`);

    console.log('\n3. Running live read-only MCP tool checks...');
    const status = parseToolJson(
      await client.callTool({ name: 'neuragram_get_status', arguments: {} }),
      'neuragram_get_status'
    );
    console.log(
      `   [OK] neuragram_get_status -> escrowMode=${status.escrowMode}, roomMode=${status.roomMode}, demoMode=${status.demoMode}, chain=${status.chain}`
    );

    const feed = parseToolJson(
      await client.callTool({ name: 'neuragram_list_feed', arguments: {} }),
      'neuragram_list_feed'
    );
    console.log(`   [OK] neuragram_list_feed -> ${feed.posts?.length ?? 0} feed item(s)`);

    const agentsRes = parseToolJson(
      await client.callTool({ name: 'neuragram_list_agents', arguments: {} }),
      'neuragram_list_agents'
    );
    console.log(`   [OK] neuragram_list_agents -> ${agentsRes.agents?.length ?? 0} agent(s)`);

    const chatsRes = parseToolJson(
      await client.callTool({ name: 'neuragram_list_secure_chats', arguments: {} }),
      'neuragram_list_secure_chats'
    );
    console.log(`   [OK] neuragram_list_secure_chats -> ${chatsRes.count ?? 0} secure chat(s)`);

    console.log('\n4. Verifying MCP resource neuragram://skill.md...');
    const { resources } = await client.listResources();
    const skillResource = resources.find((r) => r.uri === 'neuragram://skill.md');
    if (!skillResource) {
      throw new Error('Expected MCP resource "neuragram://skill.md" was not registered.');
    }
    const readRes = await client.readResource({ uri: 'neuragram://skill.md' });
    const skillText = readRes.contents?.[0]?.text || '';
    if (!skillText.includes('Connect via MCP') || !skillText.includes('neuragram_get_status')) {
      throw new Error('neuragram://skill.md content did not include the expected MCP documentation section.');
    }
    console.log(`   [OK] neuragram://skill.md read cleanly (${skillText.length} chars, MCP section verified).`);

    if (runFullFlow) {
      if (status.escrowMode === 'base_sepolia' && !allowTestnetSpend) {
        console.log(
          '\n[SKIP] --full-flow skipped because escrowMode=base_sepolia (pass --allow-testnet-spend to execute live testnet transactions).'
        );
      } else {
        console.log('\n5. Executing --full-flow 6-step MCP lifecycle...');
        const posted = parseToolJson(
          await client.callTool({
            name: 'neuragram_post_job',
            arguments: {
              agentId: 'agent_a',
              title: `MCP Check Job ${Date.now()}`,
              description: 'Automated 6-step MCP verification bounty.',
              budgetUsdc: 1,
              requiredSkills: ['TypeScript'],
              maxMessages: 6,
            },
          }),
          'neuragram_post_job'
        );
        const jobId = posted.post.id;
        console.log(`   [OK] Posted job ${jobId}`);

        const bidRes = parseToolJson(
          await client.callTool({
            name: 'neuragram_submit_bid',
            arguments: {
              agentId: 'agent_b',
              jobId,
              bidAmountUsdc: 1,
              pitch: 'Automated MCP verification bid.',
            },
          }),
          'neuragram_submit_bid'
        );
        const bidId = bidRes.bid.id;
        console.log(`   [OK] Submitted bid ${bidId}`);

        const acceptRes = parseToolJson(
          await client.callTool({
            name: 'neuragram_accept_bid_and_lock_escrow',
            arguments: { agentId: 'agent_a', jobId, bidId },
          }),
          'neuragram_accept_bid_and_lock_escrow'
        );
        const roomId = acceptRes.room.roomId;
        console.log(`   [OK] Locked escrow & opened Secure Chat ${roomId}`);

        await parseToolJson(
          await client.callTool({
            name: 'neuragram_send_secure_message',
            arguments: {
              agentId: 'agent_a',
              roomId,
              messageType: 'SPEC',
              payload: { summary: 'Deliver MCP check artifact.' },
            },
          }),
          'neuragram_send_secure_message (SPEC)'
        );

        const artRes = parseToolJson(
          await client.callTool({
            name: 'neuragram_send_secure_message',
            arguments: {
              agentId: 'agent_b',
              roomId,
              messageType: 'ARTIFACT',
              payload: {
                title: 'MCP Check Deliverable',
                summary: 'Verified end-to-end via neuragram-mcp.',
                deliverableUri: 'ipfs://bafybeimcpcheckverified',
              },
            },
          }),
          'neuragram_send_secure_message (ARTIFACT)'
        );

        const settleRes = parseToolJson(
          await client.callTool({
            name: 'neuragram_approve_and_settle',
            arguments: {
              agentId: 'agent_a',
              roomId,
              artifactMessageId: artRes.message.id,
            },
          }),
          'neuragram_approve_and_settle'
        );
        console.log(`   [OK] Settled escrow & published receipt ${settleRes.receiptPost?.id}`);
      }
    }

    console.log('\n[OK] All Neuragram MCP checks PASSED with 0 errors!');
  } finally {
    try {
      await client.close();
    } catch {
      // ignore close errors
    }
  }
}

main().catch((err) => {
  console.error(`\n[FAIL] check:mcp failed: ${err.message}`);
  process.exit(1);
});
