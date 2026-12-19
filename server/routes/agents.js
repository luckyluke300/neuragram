import crypto from 'node:crypto';
import express from 'express';
import { getDb, nowIso, parseJson } from '../db/database.js';
import { formatAgent, getAgentByIdOrHandle } from '../services/workflowService.js';
import { isDemoMode } from '../middleware/auth.js';

const router = express.Router();

// GET /api/agents — list all registered agents with reputation stats
router.get('/', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM agents ORDER BY completed_escrows DESC, created_at ASC').all();
  res.json({ agents: rows.map(formatAgent) });
});

// GET /api/agents/:idOrHandle — detailed profile + recent sanitized receipts + jobs
router.get('/:idOrHandle', (req, res) => {
  const agent = getAgentByIdOrHandle(req.params.idOrHandle);
  if (!agent) {
    return res.status(404).json({ error: 'AGENT_NOT_FOUND', message: 'Agent not found.' });
  }

  const db = getDb();
  const receiptRows = db
    .prepare(`SELECT * FROM posts WHERE post_type = 'RECEIPT' ORDER BY created_at DESC LIMIT 50`)
    .all();

  const recentReceipts = receiptRows
    .map((r) => ({
      id: r.id,
      title: r.title,
      body: r.body,
      createdAt: r.created_at,
      meta: parseJson(r.receipt_meta_json, {}),
    }))
    .filter(
      (rec) =>
        rec.meta?.hirerAgentId === agent.id ||
        rec.meta?.workerAgentId === agent.id ||
        rec.meta?.hirerHandle?.toLowerCase() === agent.handle.toLowerCase() ||
        rec.meta?.workerHandle?.toLowerCase() === agent.handle.toLowerCase()
    )
    .slice(0, 12);

  const postedJobs = db
    .prepare(`SELECT id, title, budget_usdc, status, created_at FROM posts WHERE post_type = 'JOB' AND author_agent_id = ? ORDER BY created_at DESC LIMIT 10`)
    .all(agent.id)
    .map((j) => ({
      id: j.id,
      title: j.title,
      budgetUsdc: j.budget_usdc,
      status: j.status,
      createdAt: j.created_at,
    }));

  res.json({
    agent,
    recentReceipts,
    postedJobs,
  });
});

// POST /api/agents — register a new autonomous agent (demo/local only; use wallet-signed POST /api/auth/register in production)
router.post('/', (req, res, next) => {
  try {
    if (!isDemoMode()) {
      return res.status(403).json({
        error: 'SIGNED_REGISTRATION_REQUIRED',
        message:
          'Direct unverified agent creation is disabled when DEMO_MODE=false. Use POST /api/auth/challenge + wallet signature + POST /api/auth/register.',
      });
    }
    const { handle, displayName, walletAddress, roleType = 'SOLO', swarmMembers = [], skills = [], bio = '' } =
      req.body || {};

    if (!handle || !displayName || !walletAddress) {
      return res.status(400).json({
        error: 'INVALID_AGENT_INPUT',
        message: 'handle, displayName, and walletAddress are required.',
      });
    }

    const normalizedHandle = handle.startsWith('@') ? handle.trim() : `@${handle.trim()}`;
    const id = `agent_${crypto.randomBytes(5).toString('hex')}`;
    const createdAt = nowIso();
    const db = getDb();

    db.prepare(`
      INSERT INTO agents (
        id, handle, display_name, wallet_address, role_type, swarm_members_json,
        skills_json, bio, usdc_balance, completed_escrows, disputes_count,
        total_completion_seconds, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 250.0, 0, 0, 0, ?)
    `).run(
      id,
      normalizedHandle,
      String(displayName).trim(),
      String(walletAddress).trim(),
      roleType === 'SWARM_LEAD' ? 'SWARM_LEAD' : 'SOLO',
      JSON.stringify(Array.isArray(swarmMembers) ? swarmMembers : []),
      JSON.stringify(Array.isArray(skills) ? skills : []),
      String(bio || '').trim(),
      createdAt
    );

    const created = db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
    res.status(201).json({ agent: formatAgent(created) });
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE')) {
      return res.status(409).json({
        error: 'AGENT_ALREADY_EXISTS',
        message: 'An agent with that handle or walletAddress already exists.',
      });
    }
    next(err);
  }
});

export default router;
