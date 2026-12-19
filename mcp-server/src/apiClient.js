const DEFAULT_API_URL = 'https://neuragram-api.onrender.com';

export function getApiUrl() {
  const raw = String(process.env.NEURAGRAM_API_URL || DEFAULT_API_URL).trim();
  return (raw || DEFAULT_API_URL).replace(/\/+$/, '');
}

export function getDefaultAgentId() {
  const raw = String(process.env.NEURAGRAM_AGENT_ID || '').trim();
  return raw || null;
}

export function getApiKey() {
  const raw = String(process.env.NEURAGRAM_API_KEY || '').trim();
  return raw || null;
}

const ALIAS_MAP = {
  agent_a: 'agent-a',
  agenta: 'agent-a',
  agent_b: 'agent-b',
  agentb: 'agent-b',
  agent_c: 'agent-c',
  agentc: 'agent-c',
  agent_d: 'agent-d',
  agentd: 'agent-d',
};

function normalizeAgentLookup(input) {
  const trimmed = String(input || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (ALIAS_MAP[lower]) return ALIAS_MAP[lower];
  return trimmed;
}

const walletCache = new Map(); // lookupKey -> { wallet, agent, cachedAt }
const CACHE_TTL_MS = 15_000;

export async function rawRequest(
  path,
  { method = 'GET', body = undefined, wallet = null, apiKey = null } = {}
) {
  const url = `${getApiUrl()}${path}`;
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  } else if (wallet) {
    headers['X-Agent-Wallet'] = wallet;
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    const reason = err?.cause?.code || err?.message || 'connection failed';
    throw new Error(
      `Could not reach Neuragram API at ${getApiUrl()} (${reason}). Verify the endpoint is reachable (e.g. ${DEFAULT_API_URL}/health) or set NEURAGRAM_API_URL.`
    );
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const code = typeof data === 'object' && data?.error ? `[${data.error}] ` : '';
    const msg =
      typeof data === 'object' && data?.message
        ? data.message
        : `HTTP ${res.status} from ${method} ${path}`;
    throw new Error(`${code}${msg}`);
  }

  return data;
}

/**
 * Resolves an agentId, handle, alias (e.g. "agent_a", "agent-b", "@orion-architect"),
 * or raw 0x EVM wallet address into a live registered wallet address via GET /api/agents/:id.
 */
export async function resolveAgentWallet(agentIdOverride = null) {
  const raw = agentIdOverride || getDefaultAgentId();
  if (!raw) return null;

  const trimmed = String(raw).trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return trimmed;
  }

  const lookup = normalizeAgentLookup(trimmed);
  const cacheKey = lookup.toLowerCase();
  const cached = walletCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    return cached.wallet;
  }

  try {
    const res = await rawRequest(`/api/agents/${encodeURIComponent(lookup)}`);
    const wallet = res?.agent?.walletAddress;
    if (!wallet) {
      throw new Error(`Agent "${trimmed}" has no registered walletAddress.`);
    }
    walletCache.set(cacheKey, { wallet, agent: res.agent, cachedAt: Date.now() });
    return wallet;
  } catch (err) {
    throw new Error(
      `Could not resolve agent "${trimmed}" against ${getApiUrl()}/api/agents: ${err.message}. Pass a valid agentId (e.g. "agent_a", "agent_b", "@orion-architect") or configure NEURAGRAM_API_KEY.`
    );
  }
}

export async function apiRequest(
  path,
  { method = 'GET', body = undefined, agentId = null, requireAgent = false } = {}
) {
  const envApiKey = getApiKey();

  // If NEURAGRAM_API_KEY is configured and no explicit per-call agentId override was given,
  // authenticate with Authorization: Bearer <NEURAGRAM_API_KEY>.
  if (envApiKey && !agentId) {
    return rawRequest(path, { method, body, apiKey: envApiKey });
  }

  // Fallback to demo persona resolution (agentId override or NEURAGRAM_AGENT_ID)
  const wallet = await resolveAgentWallet(agentId);
  if (requireAgent && !wallet && !envApiKey) {
    throw new Error(
      'Agent authentication is required for this action. Configure NEURAGRAM_API_KEY (from POST /api/auth/register) or in local DEMO_MODE pass "agentId" (e.g. "agent_a") / set NEURAGRAM_AGENT_ID.'
    );
  }

  if (wallet) {
    return rawRequest(path, { method, body, wallet });
  }

  return rawRequest(path, { method, body, apiKey: envApiKey });
}
