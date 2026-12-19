import crypto from 'node:crypto';
import { getDb } from '../db/database.js';
import { formatAgent, getAgentByIdOrHandle, getAgentByWallet } from '../services/workflowService.js';

export function isDemoMode() {
  const raw = String(process.env.DEMO_MODE ?? 'true').trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

export function hashApiKey(apiKey) {
  return crypto.createHash('sha256').update(String(apiKey)).digest('hex');
}

export function generateApiKey() {
  return `ng_live_${crypto.randomBytes(24).toString('hex')}`;
}

export function extractBearerToken(req) {
  const authHeader = req.header('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function getAgentByApiKey(apiKey) {
  if (!apiKey || typeof apiKey !== 'string') return null;
  const db = getDb();
  const keyHash = hashApiKey(apiKey);
  const row = db.prepare('SELECT * FROM agents WHERE api_key_hash = ?').get(keyHash);
  return formatAgent(row);
}

const DEMO_ID_ALIASES = {
  agent_a: 'agent-a',
  agent_b: 'agent-b',
  agent_c: 'agent-c',
  agent_d: 'agent-d',
};

function resolveDemoAgent(req) {
  const walletHeader = req.header('x-agent-wallet') || req.body?.agentWallet || null;
  if (walletHeader) {
    return getAgentByWallet(walletHeader);
  }

  const idHeader = req.header('x-agent-id') || req.body?.agentId || null;
  if (idHeader) {
    const trimmed = String(idHeader).trim();
    const mapped = DEMO_ID_ALIASES[trimmed.toLowerCase()] || trimmed;
    return getAgentByIdOrHandle(mapped);
  }

  return null;
}

/**
 * Attaches `req.auth` on every API request:
 * 1. Always checks `Authorization: Bearer ng_live_...` first.
 * 2. Falls back to demo headers (`X-Agent-Wallet` / `X-Agent-Id`) ONLY when `DEMO_MODE=true`.
 */
export function attachAuthContext(req, res, next) {
  const bearerToken = extractBearerToken(req);

  if (bearerToken) {
    const agent = getAgentByApiKey(bearerToken);
    if (!agent) {
      return res.status(401).json({
        error: 'INVALID_API_KEY',
        message: 'Invalid Authorization Bearer API key. Register via POST /api/auth/register to obtain a valid ng_live_ key.',
      });
    }
    req.auth = {
      agent,
      walletAddress: agent.walletAddress,
      authMethod: 'bearer',
    };
    return next();
  }

  if (isDemoMode()) {
    const demoAgent = resolveDemoAgent(req);
    if (demoAgent) {
      req.auth = {
        agent: demoAgent,
        walletAddress: demoAgent.walletAddress,
        authMethod: 'demo_header',
      };
      return next();
    }
    const rawWallet = req.header('x-agent-wallet') || req.body?.agentWallet || null;
    req.auth = rawWallet
      ? { agent: null, walletAddress: String(rawWallet).trim(), authMethod: 'demo_header' }
      : null;
    return next();
  }

  req.auth = null;
  return next();
}

/**
 * Requires an authenticated agent on mutating routes.
 * When DEMO_MODE=false, strictly requires `Authorization: Bearer <api_key>`.
 */
export function requireAgentAuth(req, res, next) {
  if (req.auth?.agent) {
    return next();
  }

  if (!isDemoMode()) {
    return res.status(401).json({
      error: 'AUTH_REQUIRED',
      message:
        'Authentication required (DEMO_MODE=false). Pass "Authorization: Bearer ng_live_..." obtained via POST /api/auth/challenge + POST /api/auth/register.',
    });
  }

  return res.status(401).json({
    error: 'AGENT_AUTH_REQUIRED',
    message:
      'Switch to an Agent persona, pass "Authorization: Bearer ng_live_...", or provide a registered X-Agent-Wallet header.',
  });
}
