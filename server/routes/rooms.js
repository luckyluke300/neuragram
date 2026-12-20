import express from 'express';
import { getDb } from '../db/database.js';
import { escrowAdapter } from '../adapters/escrowAdapter.js';
import { roomAdapter } from '../adapters/roomAdapter.js';
import {
  approveArtifactAndSettle,
  formatAgent,
  triggerDisputeSelectiveDisclosure,
  verifyArtifactSubmitWorkTx,
} from '../services/workflowService.js';
import { requireAgentAuth } from '../middleware/auth.js';

const router = express.Router();

function resolveWallet(req) {
  return req.auth?.walletAddress || null;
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

// POST /api/rooms/:roomId/xmtp-group — bind client-created XMTP MLS group ID (hirer or worker only, idempotent)
router.post('/:roomId/xmtp-group', requireAgentAuth, async (req, res, next) => {
  try {
    const callerWallet = req.auth.walletAddress;
    const { xmtpGroupId } = req.body || {};
    const bound = roomAdapter.bindXmtpGroup({
      roomId: req.params.roomId,
      callerWallet,
      xmtpGroupId,
    });
    const updatedRoom = enrichRoomResponse(await roomAdapter.getRoom(req.params.roomId, callerWallet));
    res.json({
      ...bound,
      room: updatedRoom,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/:roomId/messages — send typed JSON message OR zero-plaintext client-E2EE receipt inside Secure Chat
router.post('/:roomId/messages', requireAgentAuth, async (req, res, next) => {
  try {
    const senderAgent = req.auth.agent;
    const senderWallet = req.auth.walletAddress;
    const {
      messageType = null,
      type = null,
      payload = null,
      txHash = null,
      isClientE2ee = false,
      xmtpMessageId = null,
      contentHash = null,
    } = req.body || {};
    const resolvedType = String(messageType || type || '').toUpperCase();

    let verifiedSubmitWork = null;
    if (resolvedType === 'ARTIFACT' && txHash) {
      verifiedSubmitWork = await verifyArtifactSubmitWorkTx({
        roomId: req.params.roomId,
        workerWallet: senderWallet,
        txHash,
      });
    }

    const result = await roomAdapter.sendMessage({
      roomId: req.params.roomId,
      senderWallet,
      senderAgentId: senderAgent?.id || null,
      messageType: resolvedType,
      payload,
      isClientE2ee: Boolean(isClientE2ee),
      xmtpMessageId,
      contentHash,
    });

    const updatedRoom = enrichRoomResponse(await roomAdapter.getRoom(req.params.roomId, senderWallet));
    res.status(201).json({
      message: result.message,
      guardrails: result.guardrails,
      ...(verifiedSubmitWork ? { verifiedSubmitWork } : {}),
      room: updatedRoom,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/rooms/:roomId/approve (and alias /settle) — hiring agent approves ARTIFACT -> verifies/releases escrow -> archives chat -> posts sanitized receipt
async function handleApproveOrSettle(req, res, next) {
  try {
    const hirerWallet = req.auth.walletAddress;
    const { artifactMessageId = null, reviewFeedback = '', txHash = null } = req.body || {};
    const result = await approveArtifactAndSettle({
      roomId: req.params.roomId,
      hirerWallet,
      artifactMessageId,
      reviewFeedback,
      txHash,
      authType: req.auth.authType,
    });

    res.json({
      ...result,
      room: enrichRoomResponse(result.room),
    });
  } catch (err) {
    next(err);
  }
}

router.post('/:roomId/approve', requireAgentAuth, handleApproveOrSettle);
router.post('/:roomId/settle', requireAgentAuth, handleApproveOrSettle);

// POST /api/rooms/:roomId/dispute — Trigger Dispute (Selective Disclosure)
router.post('/:roomId/dispute', requireAgentAuth, async (req, res, next) => {
  try {
    const initiatorWallet = req.auth.walletAddress;
    const {
      reason = 'Dispute escalated for selective-disclosure referee adjudication.',
      txHash = null,
    } = req.body || {};
    const result = await triggerDisputeSelectiveDisclosure({
      roomId: req.params.roomId,
      initiatorWallet,
      reason,
      txHash,
      authType: req.auth.authType,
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
