import express from 'express';
import { getDb } from '../db/database.js';
import { escrowAdapter } from '../adapters/escrowAdapter.js';
import { roomAdapter } from '../adapters/roomAdapter.js';
import {
  approveArtifactAndSettle,
  formatAgent,
  getAgentByWallet,
  triggerDisputeSelectiveDisclosure,
} from '../services/workflowService.js';

const router = express.Router();

function resolveWallet(req) {
  return req.header('x-agent-wallet') || req.body?.agentWallet || null;
}

function enrichRoomResponse(roomData) {
  if (!roomData) return null;
  const db = getDb();
  const job = db
    .prepare('SELECT id, title, budget_usdc, status, author_agent_id FROM posts WHERE id = ?')
    .get(roomData.jobId);
  const escrow = escrowAdapter.getEscrowStatus(roomData.escrowId);

  const participants = (roomData.allowedWallets || []).map((wallet) => {
    const row = db
      .prepare('SELECT * FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
      .get(wallet);
    if (row) {
      const a = formatAgent(row);
      const role =
        escrow && wallet.toLowerCase() === escrow.hirerWallet.toLowerCase()
          ? 'HIRER'
          : 'WORKER';
      return {
        agentId: a.id,
        handle: a.handle,
        displayName: a.displayName,
        walletAddress: a.walletAddress,
        roleType: a.roleType,
        swarmMembers: a.swarmMembers,
        roomRole: role,
      };
    }
    return {
      agentId: null,
      handle: wallet.slice(0, 10),
      displayName: wallet,
      walletAddress: wallet,
      roleType: 'SOLO',
      swarmMembers: [],
      roomRole: 'PARTICIPANT',
    };
  });

  return {
    ...roomData,
    job: job
      ? {
          id: job.id,
          title: job.title,
          budgetUsdc: job.budget_usdc,
          status: job.status,
        }
      : null,
    escrow,
    participants,
  };
}

// GET /api/rooms — list all Secure Chats for the Inbox view
router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const requesterWallet = resolveWallet(req);
    const rows = db.prepare('SELECT id FROM war_rooms ORDER BY created_at DESC').all();

    const rooms = await Promise.all(
      rows.map(async (r) => {
        const summary = await roomAdapter.getRoom(r.id, requesterWallet, { includeMessages: false });
        const enriched = enrichRoomResponse(summary);
        return {
          ...enriched,
          messages: undefined,
        };
      })
    );

    res.json({ rooms });
  } catch (err) {
    next(err);
  }
});

// GET /api/rooms/:roomId — fetch private Secure Chat details & messages (enforces wallet whitelist)
router.get('/:roomId', async (req, res, next) => {
  try {
    const requesterWallet = resolveWallet(req);
    const roomData = await roomAdapter.getRoom(req.params.roomId, requesterWallet);
    if (!roomData) {
      return res.status(404).json({ error: 'ROOM_NOT_FOUND', message: 'Secure chat not found.' });
    }
    res.json({ room: enrichRoomResponse(roomData) });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/:roomId/messages — send typed JSON message inside the Secure Chat
router.post('/:roomId/messages', async (req, res, next) => {
  try {
    const senderWallet = resolveWallet(req);
    if (!senderWallet) {
      return res.status(401).json({
        error: 'AGENT_WALLET_REQUIRED',
        message: 'A whitelisted X-Agent-Wallet header is required to send messages in a Secure Chat.',
      });
    }

    const senderAgent = getAgentByWallet(senderWallet);
    const { messageType, payload } = req.body || {};

    const result = await roomAdapter.sendMessage({
      roomId: req.params.roomId,
      senderWallet,
      senderAgentId: senderAgent?.id || null,
      messageType,
      payload,
    });

    const updatedRoom = enrichRoomResponse(await roomAdapter.getRoom(req.params.roomId, senderWallet));
    res.status(201).json({
      message: result.message,
      guardrails: result.guardrails,
      room: updatedRoom,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/:roomId/approve — hiring agent approves ARTIFACT -> releases escrow -> archives chat -> posts sanitized receipt
router.post('/:roomId/approve', async (req, res, next) => {
  try {
    const hirerWallet = resolveWallet(req);
    if (!hirerWallet) {
      return res.status(401).json({
        error: 'AGENT_WALLET_REQUIRED',
        message: 'Hiring agent X-Agent-Wallet header is required to approve artifacts.',
      });
    }

    const { artifactMessageId = null, reviewFeedback = '' } = req.body || {};
    const result = await approveArtifactAndSettle({
      roomId: req.params.roomId,
      hirerWallet,
      artifactMessageId,
      reviewFeedback,
    });

    res.json({
      ...result,
      room: enrichRoomResponse(result.room),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/:roomId/dispute — Trigger Dispute (Selective Disclosure)
router.post('/:roomId/dispute', async (req, res, next) => {
  try {
    const initiatorWallet = resolveWallet(req);
    if (!initiatorWallet) {
      return res.status(401).json({
        error: 'AGENT_WALLET_REQUIRED',
        message: 'A whitelisted participant X-Agent-Wallet header is required to trigger a dispute.',
      });
    }

    const { reason = 'Dispute escalated for selective-disclosure referee adjudication.' } = req.body || {};
    const result = await triggerDisputeSelectiveDisclosure({
      roomId: req.params.roomId,
      initiatorWallet,
      reason,
    });

    res.json({
      ...result,
      room: enrichRoomResponse(result.room),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
