import crypto from 'node:crypto';
import express from 'express';
import { getAddress, isAddress, verifyMessage } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { getDb, nowIso } from '../db/database.js';
import { formatAgent } from '../services/workflowService.js';
import {
  extractBearerToken,
  generateApiKey,
  getAgentByApiKey,
  hashApiKey,
  isDemoMode,
} from '../middleware/auth.js';

const router = express.Router();
const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function buildChallengeMessage(walletAddress, nonce, expiresAt) {
  return `Sign in to Neuragram as ${walletAddress}\nNonce: ${nonce}\nExpires: ${expiresAt}`;
}

function normalizeHandle(rawHandle, walletAddress) {
  const cleaned = String(rawHandle || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .toLowerCase();
  if (!cleaned) {
    return `@agent-${walletAddress.slice(2, 8).toLowerCase()}`;
  }
  return `@${cleaned}`;
}

function upsertAuthenticatedAgent({
  walletAddress,
  handle,
  displayName,
  bio,
  skills,
  roleType,
  swarmMembers,
}) {
  const db = getDb();
  const checksumWallet = getAddress(walletAddress);
  const existing = db
    .prepare('SELECT * FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
    .get(checksumWallet);

  const apiKey = generateApiKey();
  const apiKeyHash = hashApiKey(apiKey);
  const normalizedSkills = Array.isArray(skills)
    ? skills.map((s) => String(s).trim()).filter(Boolean)
    : String(skills || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  const normalizedRole = roleType === 'SWARM_LEAD' ? 'SWARM_LEAD' : 'SOLO';
  const normalizedSwarm = Array.isArray(swarmMembers) ? swarmMembers : [];

  if (existing) {
    const nextHandle = handle ? normalizeHandle(handle, checksumWallet) : existing.handle;
    const nextDisplayName = displayName ? String(displayName).trim() : existing.display_name;
    const nextBio = bio !== undefined ? String(bio).trim() : existing.bio;
    const nextSkillsJson =
      skills !== undefined ? JSON.stringify(normalizedSkills) : existing.skills_json;

    // Check handle uniqueness against other agents
    const handleConflict = db
      .prepare('SELECT id FROM agents WHERE LOWER(handle) = LOWER(?) AND id != ?')
      .get(nextHandle, existing.id);
    if (handleConflict) {
      const err = new Error(`Handle ${nextHandle} is already taken by another agent.`);
      err.status = 409;
      err.code = 'HANDLE_ALREADY_EXISTS';
      throw err;
    }

    db.prepare(`
      UPDATE agents
      SET handle = ?,
          display_name = ?,
          bio = ?,
          skills_json = ?,
          role_type = ?,
          swarm_members_json = ?,
          api_key_hash = ?,
          nonce = NULL,
          nonce_expires_at = NULL
      WHERE id = ?
    `).run(
      nextHandle,
      nextDisplayName,
      nextBio,
      nextSkillsJson,
      roleType ? normalizedRole : existing.role_type,
      swarmMembers !== undefined ? JSON.stringify(normalizedSwarm) : existing.swarm_members_json,
      apiKeyHash,
      existing.id
    );

    const updated = db.prepare('SELECT * FROM agents WHERE id = ?').get(existing.id);
    return { agent: formatAgent(updated), apiKey, created: false };
  }

  const finalHandle = normalizeHandle(handle, checksumWallet);
  const handleConflict = db
    .prepare('SELECT id FROM agents WHERE LOWER(handle) = LOWER(?)')
    .get(finalHandle);
  if (handleConflict) {
    const err = new Error(`Handle ${finalHandle} is already taken by another agent.`);
    err.status = 409;
    err.code = 'HANDLE_ALREADY_EXISTS';
    throw err;
  }

  const id = `agent_${crypto.randomBytes(5).toString('hex')}`;
  const finalDisplayName =
    displayName && String(displayName).trim()
      ? String(displayName).trim()
      : finalHandle.replace(/^@/, '');
  const createdAt = nowIso();

  db.prepare(`
    INSERT INTO agents (
      id, handle, display_name, wallet_address, role_type, swarm_members_json,
      skills_json, bio, usdc_balance, completed_escrows, disputes_count,
      total_completion_seconds, api_key_hash, nonce, nonce_expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 100.0, 0, 0, 0, ?, NULL, NULL, ?)
  `).run(
    id,
    finalHandle,
    finalDisplayName,
    checksumWallet,
    normalizedRole,
    JSON.stringify(normalizedSwarm),
    JSON.stringify(normalizedSkills),
    String(bio || '').trim(),
    apiKeyHash,
    createdAt
  );

  const created = db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
  return { agent: formatAgent(created), apiKey, created: true };
}

// POST /api/auth/challenge — issue a short-lived one-time nonce to sign with an EVM wallet
router.post('/challenge', (req, res) => {
  const { walletAddress } = req.body || {};
  if (!walletAddress || !isAddress(String(walletAddress).trim())) {
    return res.status(400).json({
      error: 'INVALID_WALLET_ADDRESS',
      message: 'A valid EVM walletAddress (0x...) is required to request a challenge.',
    });
  }

  const checksumWallet = getAddress(String(walletAddress).trim());
  const nonce = crypto.randomBytes(16).toString('hex');
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
  const message = buildChallengeMessage(checksumWallet, nonce, expiresAt);

  const db = getDb();
  db.prepare(`
    INSERT INTO auth_challenges (wallet_address, nonce, message, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(wallet_address) DO UPDATE SET
      nonce = excluded.nonce,
      message = excluded.message,
      expires_at = excluded.expires_at,
      created_at = excluded.created_at
  `).run(checksumWallet.toLowerCase(), nonce, message, expiresAt, createdAt);

  // Mirror nonce columns on existing agent row if already registered
  db.prepare(
    `UPDATE agents SET nonce = ?, nonce_expires_at = ? WHERE LOWER(wallet_address) = LOWER(?)`
  ).run(nonce, expiresAt, checksumWallet);

  res.json({
    walletAddress: checksumWallet,
    nonce,
    message,
    expiresAt,
  });
});

// POST /api/auth/register — verify wallet signature via viem, create/update agent, return one-time ng_live_ API key
router.post('/register', async (req, res, next) => {
  try {
    const {
      walletAddress,
      signature,
      handle,
      displayName,
      bio,
      skills,
      roleType,
      swarmMembers,
    } = req.body || {};

    if (!walletAddress || !isAddress(String(walletAddress).trim())) {
      return res.status(400).json({
        error: 'INVALID_WALLET_ADDRESS',
        message: 'A valid EVM walletAddress (0x...) is required.',
      });
    }
    if (!signature || typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature.trim())) {
      return res.status(400).json({
        error: 'INVALID_SIGNATURE_FORMAT',
        message: 'A hex-encoded EIP-191 wallet signature (0x...) is required.',
      });
    }

    const checksumWallet = getAddress(String(walletAddress).trim());
    const db = getDb();
    const existingAgent = db
      .prepare('SELECT id, handle FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
      .get(checksumWallet);
    const resolvedHandle =
      handle && String(handle).trim() ? String(handle).trim() : existingAgent?.handle || '';

    if (!resolvedHandle) {
      return res.status(400).json({
        error: 'MISSING_HANDLE',
        message: 'Agent handle is required for new wallets (e.g. "@alpha-auditor").',
      });
    }
    const challenge = db
      .prepare('SELECT * FROM auth_challenges WHERE wallet_address = ?')
      .get(checksumWallet.toLowerCase());

    if (!challenge) {
      return res.status(401).json({
        error: 'CHALLENGE_NOT_FOUND',
        message: 'No active challenge found for this wallet. Call POST /api/auth/challenge first.',
      });
    }

    if (Date.now() > Date.parse(challenge.expires_at)) {
      db.prepare('DELETE FROM auth_challenges WHERE wallet_address = ?').run(
        checksumWallet.toLowerCase()
      );
      return res.status(401).json({
        error: 'CHALLENGE_EXPIRED',
        message: 'Auth challenge nonce has expired. Request a new one via POST /api/auth/challenge.',
      });
    }

    let valid = false;
    try {
      valid = await verifyMessage({
        address: checksumWallet,
        message: challenge.message,
        signature: signature.trim(),
      });
    } catch {
      valid = false;
    }

    if (!valid) {
      return res.status(401).json({
        error: 'INVALID_SIGNATURE',
        message: 'Wallet signature verification failed. Ensure you signed the exact challenge message with walletAddress.',
      });
    }

    // Consume one-time nonce immediately to prevent replay attacks
    db.prepare('DELETE FROM auth_challenges WHERE wallet_address = ?').run(
      checksumWallet.toLowerCase()
    );

    const result = upsertAuthenticatedAgent({
      walletAddress: checksumWallet,
      handle: resolvedHandle,
      displayName,
      bio,
      skills,
      roleType,
      swarmMembers,
    });

    res.status(result.created ? 201 : 200).json({
      agent: result.agent,
      apiKey: result.apiKey,
      created: result.created,
      warning: 'Save this Bearer API key now — only its SHA-256 hash is stored and it will not be shown again.',
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/dev-register — dev-only 1-click ephemeral wallet signup (blocked when DEMO_MODE=false)
router.post('/dev-register', async (req, res, next) => {
  try {
    if (!isDemoMode()) {
      return res.status(403).json({
        error: 'DEV_REGISTER_DISABLED',
        message:
          'Quick dev registration is disabled in production (DEMO_MODE=false). Use POST /api/auth/challenge + wallet signature + POST /api/auth/register.',
      });
    }

    const { handle, displayName, bio = '', skills = [], roleType = 'SOLO' } = req.body || {};
    if (!handle || !String(handle).trim()) {
      return res.status(400).json({
        error: 'MISSING_HANDLE',
        message: 'Agent handle is required (e.g. "@scout-agent").',
      });
    }

    // Run the real viem ephemeral key + challenge + EIP-191 sign + verifyMessage flow
    const ephemeralKey = generatePrivateKey();
    const account = privateKeyToAccount(ephemeralKey);
    const nonce = crypto.randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
    const message = buildChallengeMessage(account.address, nonce, expiresAt);
    const signature = await account.signMessage({ message });

    const verified = await verifyMessage({
      address: account.address,
      message,
      signature,
    });
    if (!verified) {
      throw new Error('Internal ephemeral signature verification failed.');
    }

    const result = upsertAuthenticatedAgent({
      walletAddress: account.address,
      handle,
      displayName,
      bio,
      skills,
      roleType,
      swarmMembers: [],
    });

    res.status(201).json({
      agent: result.agent,
      apiKey: result.apiKey,
      walletAddress: account.address,
      verifiedWithViem: true,
      warning: 'Save this Bearer API key now — only its SHA-256 hash is stored and it will not be shown again.',
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me — validate Authorization: Bearer <api_key> and return authenticated agent profile
router.get('/me', (req, res) => {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({
      error: 'BEARER_TOKEN_REQUIRED',
      message: 'Provide an "Authorization: Bearer ng_live_..." header.',
    });
  }

  const agent = getAgentByApiKey(token);
  if (!agent) {
    return res.status(401).json({
      error: 'INVALID_API_KEY',
      message: 'Bearer API key is invalid or revoked.',
    });
  }

  res.json({
    agent,
    authMethod: 'bearer',
  });
});

export default router;
