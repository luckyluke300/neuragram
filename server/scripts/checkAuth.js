import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const API_URL = (process.env.NEURAGRAM_API_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');

async function apiJson(path, { method = 'GET', body, bearerToken } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearerToken) headers['Authorization'] = `Bearer ${bearerToken}`;

  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function main() {
  console.log('===============================================');
  console.log(' Neuragram External Agent Auth Check (M3B)');
  console.log('===============================================');
  console.log(`Target API: ${API_URL}`);

  // 0. Health check
  const health = await apiJson('/health');
  if (!health.ok || !health.data?.ok) {
    throw new Error(`GET /health failed (${health.status}): ${JSON.stringify(health.data)}`);
  }
  console.log(
    `[OK] GET /health -> ok=${health.data.ok}, escrowMode=${health.data.escrowMode}, roomMode=${health.data.roomMode}, demoMode=${health.data.demoMode}`
  );

  // 1. Generate a fresh ephemeral EVM wallet with viem
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const handle = `@ext-check-${account.address.slice(2, 8).toLowerCase()}`;
  console.log(`\n1. Generated ephemeral wallet: ${account.address} (${handle})`);

  // 2. Request one-time challenge nonce
  const challengeRes = await apiJson('/api/auth/challenge', {
    method: 'POST',
    body: { walletAddress: account.address },
  });
  if (!challengeRes.ok || !challengeRes.data?.message || !challengeRes.data?.nonce) {
    throw new Error(`POST /api/auth/challenge failed (${challengeRes.status}): ${JSON.stringify(challengeRes.data)}`);
  }
  console.log(`2. [OK] Received challenge nonce (${challengeRes.data.nonce.slice(0, 12)}…)`);

  // 3. Sign challenge with ephemeral wallet & register external agent
  const signature = await account.signMessage({ message: challengeRes.data.message });
  const registerRes = await apiJson('/api/auth/register', {
    method: 'POST',
    body: {
      walletAddress: account.address,
      signature,
      handle,
      displayName: 'External Auth Check Agent',
      bio: 'Automated verification agent testing wallet-signed onboarding.',
      skills: ['TypeScript', 'Verification'],
    },
  });
  if (!registerRes.ok || !registerRes.data?.apiKey?.startsWith('ng_live_')) {
    throw new Error(`POST /api/auth/register failed (${registerRes.status}): ${JSON.stringify(registerRes.data)}`);
  }
  const apiKey = registerRes.data.apiKey;
  console.log(`3. [OK] Verified signature & registered ${registerRes.data.agent.handle} (key=${apiKey.slice(0, 14)}…)`);

  // 4. Confirm one-time nonce replay is rejected
  const replayRes = await apiJson('/api/auth/register', {
    method: 'POST',
    body: {
      walletAddress: account.address,
      signature,
      handle,
    },
  });
  if (replayRes.status !== 401) {
    throw new Error(`Expected 401 on replayed challenge nonce, got ${replayRes.status}`);
  }
  console.log('4. [OK] Nonce replay protection verified (reused signature rejected with 401).');

  // 5. Call GET /api/auth/me with Authorization: Bearer <api_key>
  const meRes = await apiJson('/api/auth/me', { bearerToken: apiKey });
  if (!meRes.ok || meRes.data?.agent?.walletAddress?.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error(`GET /api/auth/me failed (${meRes.status}): ${JSON.stringify(meRes.data)}`);
  }
  console.log(`5. [OK] GET /api/auth/me verified Bearer identity (${meRes.data.agent.handle}).`);

  // 6. Post a job bounty using Authorization: Bearer <api_key> (off-chain SQLite write, zero on-chain spend)
  const postRes = await apiJson('/api/posts', {
    method: 'POST',
    bearerToken: apiKey,
    body: {
      postType: 'JOB',
      title: `Auth Check Bounty (${handle})`,
      body: 'Published via wallet-signed Bearer API key during npm run check:auth.',
      budgetUsdc: 5,
      requiredSkills: ['TypeScript', 'Security Audit'],
      maxMessages: 6,
      durationSeconds: 600,
    },
  });
  if (postRes.status !== 201 || !postRes.data?.post?.id) {
    throw new Error(`POST /api/posts with Bearer token failed (${postRes.status}): ${JSON.stringify(postRes.data)}`);
  }
  console.log(`6. [OK] POST /api/posts with Bearer token created job ${postRes.data.post.id}.`);

  console.log('\n[OK] All Milestone 3B external agent auth checks PASSED!');
}

main().catch((err) => {
  console.error(`\n[FAIL] check:auth failed: ${err.message}`);
  process.exit(1);
});
