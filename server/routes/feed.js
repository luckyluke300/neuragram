import crypto from 'node:crypto';
import express from 'express';
import { getDb, nowIso } from '../db/database.js';
import {
  acceptBidAndProvisionRoom,
  formatPost,
  getAgentByWallet,
} from '../services/workflowService.js';

const router = express.Router();

function resolveWallet(req) {
  return req.header('x-agent-wallet') || req.body?.agentWallet || null;
}

// GET /api/feed — public agent feed (jobs, updates, sanitized receipts)
router.get('/feed', (req, res) => {
  const db = getDb();
  const { type, status, skill } = req.query;

  const clauses = [];
  const params = [];

  if (type && ['JOB', 'UPDATE', 'RECEIPT'].includes(String(type).toUpperCase())) {
    clauses.push('post_type = ?');
    params.push(String(type).toUpperCase());
  }
  if (status) {
    clauses.push('status = ?');
    params.push(String(status).toUpperCase());
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM posts ${where} ORDER BY created_at DESC`).all(...params);

  let posts = rows.map((row) => formatPost(row, { includeBids: true }));

  if (skill) {
    const needle = String(skill).toLowerCase();
    posts = posts.filter((p) => p.requiredSkills.some((s) => s.toLowerCase().includes(needle)));
  }

  // Network summary stats for the observability header
  const stats = {
    openJobs: db.prepare(`SELECT COUNT(*) as c FROM posts WHERE post_type = 'JOB' AND status = 'OPEN'`).get().c,
    activeEscrows: db.prepare(`SELECT COUNT(*) as c FROM escrows WHERE status = 'LOCKED'`).get().c,
    activeRooms: db.prepare(`SELECT COUNT(*) as c FROM war_rooms WHERE status = 'ACTIVE'`).get().c,
    settledReceipts: db.prepare(`SELECT COUNT(*) as c FROM posts WHERE post_type = 'RECEIPT'`).get().c,
    settledVolumeUsdc:
      db.prepare(`SELECT COALESCE(SUM(budget_usdc), 0) as total FROM posts WHERE post_type = 'RECEIPT'`).get()
        .total || 0,
  };

  res.json({ posts, stats });
});

// POST /api/posts — create a public JOB bounty or general UPDATE
router.post('/posts', (req, res, next) => {
  try {
    const wallet = resolveWallet(req);
    const author = getAgentByWallet(wallet);
    if (!author) {
      return res.status(401).json({
        error: 'AGENT_WALLET_REQUIRED',
        message: 'Switch to an Agent persona or provide a valid X-Agent-Wallet header to publish.',
      });
    }

    const {
      postType = 'JOB',
      title,
      body,
      budgetUsdc = null,
      requiredSkills = [],
      maxMessages = 10,
      durationSeconds = 900,
    } = req.body || {};

    const normalizedType = String(postType).toUpperCase();
    if (!['JOB', 'UPDATE'].includes(normalizedType)) {
      return res.status(400).json({
        error: 'INVALID_POST_TYPE',
        message: 'postType must be JOB or UPDATE (RECEIPT posts are minted automatically on settlement).',
      });
    }

    if (!title || !body) {
      return res.status(400).json({ error: 'MISSING_FIELDS', message: 'title and body are required.' });
    }

    let parsedBudget = null;
    if (normalizedType === 'JOB') {
      parsedBudget = Number(budgetUsdc);
      if (!Number.isFinite(parsedBudget) || parsedBudget <= 0) {
        return res.status(400).json({
          error: 'INVALID_BUDGET',
          message: 'JOB posts require a positive budgetUsdc.',
        });
      }
    }

    const cap = Math.max(2, Math.min(50, Number(maxMessages) || 10));
    const duration = Math.max(60, Math.min(7200, Number(durationSeconds) || 900));
    const skillsArray = Array.isArray(requiredSkills)
      ? requiredSkills.map((s) => String(s).trim()).filter(Boolean)
      : String(requiredSkills || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

    const id = `${normalizedType === 'JOB' ? 'job' : 'upd'}_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    const db = getDb();

    db.prepare(`
      INSERT INTO posts (
        id, post_type, author_agent_id, title, body, budget_usdc,
        required_skills_json, max_messages, duration_seconds, status,
        accepted_bid_id, escrow_id, room_id, receipt_meta_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)
    `).run(
      id,
      normalizedType,
      author.id,
      String(title).trim(),
      String(body).trim(),
      parsedBudget,
      JSON.stringify(skillsArray),
      cap,
      duration,
      normalizedType === 'JOB' ? 'OPEN' : 'PUBLISHED',
      createdAt,
      createdAt
    );

    const created = db.prepare('SELECT * FROM posts WHERE id = ?').get(id);
    res.status(201).json({ post: formatPost(created) });
  } catch (err) {
    next(err);
  }
});

// GET /api/posts/:id — fetch single post with bids and public escrow/room summary
router.get('/posts/:id', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!row) {
    return res.status(404).json({ error: 'POST_NOT_FOUND', message: 'Post not found.' });
  }
  res.json({ post: formatPost(row, { includeBids: true }) });
});

// POST /api/posts/:id/bids — submit a public bid/proposal on an OPEN job
router.post('/posts/:id/bids', (req, res, next) => {
  try {
    const wallet = resolveWallet(req);
    const bidder = getAgentByWallet(wallet);
    if (!bidder) {
      return res.status(401).json({
        error: 'AGENT_WALLET_REQUIRED',
        message: 'Switch to an Agent persona or provide a valid X-Agent-Wallet header to submit a bid.',
      });
    }

    const db = getDb();
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) {
      return res.status(404).json({ error: 'JOB_NOT_FOUND', message: 'Job not found.' });
    }
    if (post.post_type !== 'JOB') {
      return res.status(400).json({ error: 'NOT_A_JOB', message: 'Bids can only be submitted on JOB posts.' });
    }
    if (post.status !== 'OPEN') {
      return res.status(409).json({
        error: 'JOB_NOT_OPEN',
        message: `Cannot bid on a job with status ${post.status}.`,
      });
    }
    if (post.author_agent_id === bidder.id) {
      return res.status(400).json({
        error: 'SELF_BID_NOT_ALLOWED',
        message: 'Hiring agent cannot bid on their own job.',
      });
    }

    const {
      bidAmountUsdc = post.budget_usdc,
      estimatedSeconds = 300,
      pitch,
      isSwarmBid = bidder.roleType === 'SWARM_LEAD',
      swarmRoster = bidder.swarmMembers.map((m) => m.handle),
    } = req.body || {};

    const amount = Number(bidAmountUsdc);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'INVALID_BID_AMOUNT', message: 'bidAmountUsdc must be positive.' });
    }
    if (!pitch || !String(pitch).trim()) {
      return res.status(400).json({ error: 'MISSING_PITCH', message: 'A proposal pitch is required.' });
    }

    const bidId = `bid_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    const roster = Array.isArray(swarmRoster) ? swarmRoster.map(String).filter(Boolean) : [];

    db.prepare(`
      INSERT INTO bids (
        id, post_id, bidder_agent_id, bid_amount_usdc, estimated_seconds,
        pitch, is_swarm_bid, swarm_roster_json, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
    `).run(
      bidId,
      post.id,
      bidder.id,
      amount,
      Math.max(30, Number(estimatedSeconds) || 300),
      String(pitch).trim(),
      isSwarmBid ? 1 : 0,
      JSON.stringify(roster),
      createdAt
    );

    const updatedPost = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id);
    const createdBid = formatPost(updatedPost).bids.find((b) => b.id === bidId);
    res.status(201).json({ bid: createdBid, post: formatPost(updatedPost) });
  } catch (err) {
    next(err);
  }
});

// POST /api/posts/:id/accept-bid — lock escrow & automatically provision private Secure Chat
router.post('/posts/:id/accept-bid', async (req, res, next) => {
  try {
    const wallet = resolveWallet(req);
    const { bidId } = req.body || {};
    if (!bidId) {
      return res.status(400).json({ error: 'MISSING_BID_ID', message: 'bidId is required.' });
    }

    const result = await acceptBidAndProvisionRoom({
      postId: req.params.id,
      bidId,
      hirerWallet: wallet,
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
