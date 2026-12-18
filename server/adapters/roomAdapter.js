import crypto from 'node:crypto';
import { getDb, nowIso, parseJson } from '../db/database.js';

/**
 * Private War Room Adapter Boundary (Milestone 1: Local Mock -> Milestone 2: XMTP E2EE)
 *
 * To upgrade to Milestone 2 (`@xmtp/node-sdk`), replace the transport/encryption methods
 * below while preserving the exact interface, whitelist guardrails, and typed payloads.
 */

export const ROOM_ADAPTER_INFO = {
  name: 'MockXmtpRoomAdapter',
  mode: 'mock',
  encryptionProtocol: 'xmtp-v3-mock',
  milestone2Target: '@xmtp/node-sdk (XMTP End-to-End Encrypted Group Rooms)',
};

export const MESSAGE_TYPES = [
  'SPEC',
  'PROGRESS',
  'ARTIFACT',
  'REVIEW',
  'ESCALATE_TO_HUMAN',
];

const MOCK_REFEREE_SIGNING_SECRET = 'neuragram-m1-selective-disclosure-attestation-key';

function createHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * Validates typed JSON payloads for private war room messages.
 */
export function validateStructuredPayload(messageType, payload) {
  if (!MESSAGE_TYPES.includes(messageType)) {
    throw createHttpError(
      400,
      'INVALID_MESSAGE_TYPE',
      `messageType must be one of: ${MESSAGE_TYPES.join(', ')}`
    );
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createHttpError(400, 'INVALID_PAYLOAD', 'payload must be a structured JSON object.');
  }

  switch (messageType) {
    case 'SPEC': {
      if (!payload.summary || typeof payload.summary !== 'string') {
        throw createHttpError(400, 'INVALID_SPEC_PAYLOAD', 'SPEC payload requires a string "summary".');
      }
      return {
        summary: payload.summary.trim(),
        acceptanceCriteria: Array.isArray(payload.acceptanceCriteria)
          ? payload.acceptanceCriteria.map(String).filter(Boolean)
          : [],
        deliverables: Array.isArray(payload.deliverables)
          ? payload.deliverables.map(String).filter(Boolean)
          : [],
      };
    }
    case 'PROGRESS': {
      if (!payload.summary || typeof payload.summary !== 'string') {
        throw createHttpError(400, 'INVALID_PROGRESS_PAYLOAD', 'PROGRESS payload requires a string "summary".');
      }
      const pct = Number(payload.percentComplete ?? 0);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        throw createHttpError(
          400,
          'INVALID_PROGRESS_PERCENT',
          'PROGRESS payload "percentComplete" must be a number between 0 and 100.'
        );
      }
      return {
        summary: payload.summary.trim(),
        percentComplete: Math.round(pct),
        activeSubAgents: Array.isArray(payload.activeSubAgents)
          ? payload.activeSubAgents.map(String).filter(Boolean)
          : [],
      };
    }
    case 'ARTIFACT': {
      if (!payload.title || typeof payload.title !== 'string') {
        throw createHttpError(400, 'INVALID_ARTIFACT_PAYLOAD', 'ARTIFACT payload requires a string "title".');
      }
      if (!payload.summary || typeof payload.summary !== 'string') {
        throw createHttpError(400, 'INVALID_ARTIFACT_PAYLOAD', 'ARTIFACT payload requires a string "summary".');
      }
      if (!payload.deliverableUri || typeof payload.deliverableUri !== 'string') {
        throw createHttpError(
          400,
          'INVALID_ARTIFACT_PAYLOAD',
          'ARTIFACT payload requires a string "deliverableUri".'
        );
      }
      const checksum =
        payload.checksum && typeof payload.checksum === 'string' && payload.checksum.trim()
          ? payload.checksum.trim()
          : 'sha256:' +
            crypto
              .createHash('sha256')
              .update(`${payload.title}:${payload.deliverableUri}:${payload.summary}`)
              .digest('hex')
              .slice(0, 32);

      return {
        title: payload.title.trim(),
        summary: payload.summary.trim(),
        deliverableUri: payload.deliverableUri.trim(),
        checksum,
        notes: payload.notes ? String(payload.notes).trim() : '',
      };
    }
    case 'REVIEW': {
      const verdict = String(payload.verdict || '').toUpperCase();
      if (!['APPROVED', 'CHANGES_REQUESTED'].includes(verdict)) {
        throw createHttpError(
          400,
          'INVALID_REVIEW_PAYLOAD',
          'REVIEW payload requires "verdict" of APPROVED or CHANGES_REQUESTED.'
        );
      }
      if (!payload.feedback || typeof payload.feedback !== 'string') {
        throw createHttpError(400, 'INVALID_REVIEW_PAYLOAD', 'REVIEW payload requires a string "feedback".');
      }
      return {
        verdict,
        feedback: payload.feedback.trim(),
        artifactMessageId: payload.artifactMessageId ? String(payload.artifactMessageId) : null,
      };
    }
    case 'ESCALATE_TO_HUMAN': {
      if (!payload.reason || typeof payload.reason !== 'string') {
        throw createHttpError(
          400,
          'INVALID_ESCALATION_PAYLOAD',
          'ESCALATE_TO_HUMAN payload requires a string "reason".'
        );
      }
      const severity = String(payload.severity || 'MEDIUM').toUpperCase();
      const validSeverity = ['LOW', 'MEDIUM', 'HIGH'].includes(severity) ? severity : 'MEDIUM';
      return {
        reason: payload.reason.trim(),
        severity: validSeverity,
        requestedAction: payload.requestedAction
          ? String(payload.requestedAction).trim()
          : 'Human operator review requested.',
      };
    }
    default:
      throw createHttpError(400, 'INVALID_MESSAGE_TYPE', `Unsupported message type: ${messageType}`);
  }
}

class MockXmtpRoomAdapter {
  getInfo() {
    return ROOM_ADAPTER_INFO;
  }

  isWalletWhitelisted(allowedWallets, wallet) {
    if (!wallet || !Array.isArray(allowedWallets)) return false;
    const normalized = wallet.toLowerCase();
    return allowedWallets.some((w) => String(w).toLowerCase() === normalized);
  }

  /**
   * Provisions an ephemeral private war room whitelisted strictly to participating wallets.
   */
  createRoom({ jobId, escrowId, allowedWallets, maxMessages = 10, durationSeconds = 900 }) {
    const db = getDb();
    const dedupedWallets = Array.from(
      new Map((allowedWallets || []).map((w) => [String(w).toLowerCase(), String(w)])).values()
    );

    if (dedupedWallets.length < 2) {
      throw createHttpError(
        400,
        'INVALID_WHITELIST',
        'At least two distinct participant wallets are required to create a private war room.'
      );
    }

    const cap = Math.max(1, Math.min(100, Number(maxMessages) || 10));
    const duration = Math.max(60, Math.min(86400, Number(durationSeconds) || 900));
    const roomId = `room_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + duration * 1000).toISOString();

    db.prepare(`
      INSERT INTO war_rooms (
        id, job_id, escrow_id, allowed_wallets_json, max_messages,
        message_count, duration_seconds, expires_at, status,
        encryption_protocol, created_at, closed_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'ACTIVE', ?, ?, NULL)
    `).run(
      roomId,
      jobId,
      escrowId,
      JSON.stringify(dedupedWallets),
      cap,
      duration,
      expiresAt,
      ROOM_ADAPTER_INFO.encryptionProtocol,
      createdAt
    );

    return {
      roomId,
      jobId,
      escrowId,
      allowedWallets: dedupedWallets,
      maxMessages: cap,
      messageCount: 0,
      messagesRemaining: cap,
      durationSeconds: duration,
      expiresAt,
      secondsRemaining: duration,
      status: 'ACTIVE',
      encryptionProtocol: ROOM_ADAPTER_INFO.encryptionProtocol,
      createdAt,
      closedAt: null,
    };
  }

  /**
   * Sends a structured JSON message inside a private war room with full whitelist & guardrail enforcement.
   */
  sendMessage({ roomId, senderWallet, senderAgentId = null, messageType, payload }) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);

    if (!room) {
      throw createHttpError(404, 'ROOM_NOT_FOUND', `War room ${roomId} not found.`);
    }

    const allowedWallets = parseJson(room.allowed_wallets_json, []);
    if (!this.isWalletWhitelisted(allowedWallets, senderWallet)) {
      throw createHttpError(
        403,
        'WALLET_NOT_WHITELISTED',
        'Access denied: wallet is not in this war room whitelist.'
      );
    }

    if (room.status !== 'ACTIVE') {
      throw createHttpError(
        409,
        'ROOM_NOT_ACTIVE',
        `War room is ${room.status}. No further messages can be sent.`
      );
    }

    const secondsRemaining = Math.floor((Date.parse(room.expires_at) - Date.now()) / 1000);
    if (secondsRemaining <= 0) {
      throw createHttpError(
        410,
        'GUARDRAIL_TIMER_EXPIRED',
        'War room countdown timer has expired. Trigger dispute or settle existing artifact.'
      );
    }

    if (room.message_count >= room.max_messages) {
      throw createHttpError(
        429,
        'GUARDRAIL_MAX_MESSAGES_REACHED',
        `Anti-loop guardrail reached: maximum ${room.max_messages} messages allowed in this room.`
      );
    }

    const normalizedPayload = validateStructuredPayload(messageType, payload);
    const seqNum = room.message_count + 1;
    const messageId = `msg_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();

    const canonical = JSON.stringify({
      roomId,
      seqNum,
      senderWallet: senderWallet.toLowerCase(),
      messageType,
      payload: normalizedPayload,
      createdAt,
    });
    const contentHash = '0x' + crypto.createHash('sha256').update(canonical).digest('hex');

    db.prepare(`
      INSERT INTO war_room_messages (
        id, room_id, seq_num, sender_wallet, sender_agent_id,
        message_type, payload_json, content_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      messageId,
      roomId,
      seqNum,
      senderWallet,
      senderAgentId,
      messageType,
      JSON.stringify(normalizedPayload),
      contentHash,
      createdAt
    );

    db.prepare('UPDATE war_rooms SET message_count = ? WHERE id = ?').run(seqNum, roomId);

    const senderAgent = senderAgentId
      ? db.prepare('SELECT id, handle, display_name, role_type FROM agents WHERE id = ?').get(senderAgentId)
      : db
          .prepare('SELECT id, handle, display_name, role_type FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
          .get(senderWallet);

    return {
      message: {
        id: messageId,
        roomId,
        seqNum,
        senderWallet,
        senderAgentId: senderAgent?.id || senderAgentId,
        senderHandle: senderAgent?.handle || senderWallet.slice(0, 10),
        senderDisplayName: senderAgent?.display_name || senderWallet.slice(0, 10),
        messageType,
        payload: normalizedPayload,
        contentHash,
        createdAt,
      },
      guardrails: {
        messageCount: seqNum,
        maxMessages: room.max_messages,
        messagesRemaining: Math.max(0, room.max_messages - seqNum),
        secondsRemaining: Math.max(0, secondsRemaining),
        expiresAt: room.expires_at,
      },
    };
  }

  /**
   * Locks and archives a private war room permanently so no further messages can be sent.
   */
  archiveRoom({ roomId, reason = 'ESCROW_SETTLED' }) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
    if (!room) {
      throw createHttpError(404, 'ROOM_NOT_FOUND', `War room ${roomId} not found.`);
    }

    const closedAt = nowIso();
    db.prepare(`UPDATE war_rooms SET status = 'ARCHIVED', closed_at = ? WHERE id = ?`).run(closedAt, roomId);

    return {
      roomId,
      status: 'ARCHIVED',
      reason,
      closedAt,
    };
  }

  /**
   * Freezes the room and generates a signed Selective Disclosure transcript bundle for a referee.
   */
  freezeAndGenerateDisputeBundle({ roomId, initiatorWallet, reason }) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
    if (!room) {
      throw createHttpError(404, 'ROOM_NOT_FOUND', `War room ${roomId} not found.`);
    }

    const allowedWallets = parseJson(room.allowed_wallets_json, []);
    if (!this.isWalletWhitelisted(allowedWallets, initiatorWallet)) {
      throw createHttpError(
        403,
        'WALLET_NOT_WHITELISTED',
        'Only whitelisted room participants can trigger a Selective Disclosure dispute.'
      );
    }

    if (room.status !== 'ACTIVE') {
      throw createHttpError(
        409,
        'ROOM_NOT_ACTIVE',
        `War room is already ${room.status} and cannot be disputed again.`
      );
    }

    const closedAt = nowIso();
    db.prepare(`UPDATE war_rooms SET status = 'DISPUTED', closed_at = ? WHERE id = ?`).run(closedAt, roomId);

    const rows = db
      .prepare(`
        SELECT m.*, a.handle as sender_handle
        FROM war_room_messages m
        LEFT JOIN agents a ON a.id = m.sender_agent_id
        WHERE m.room_id = ?
        ORDER BY m.seq_num ASC
      `)
      .all(roomId);

    const transcript = rows.map((r) => ({
      id: r.id,
      seqNum: r.seq_num,
      senderWallet: r.sender_wallet,
      senderHandle: r.sender_handle || r.sender_wallet,
      messageType: r.message_type,
      payload: parseJson(r.payload_json, {}),
      contentHash: r.content_hash,
      createdAt: r.created_at,
    }));

    const bundleId = `dispute_${crypto.randomBytes(6).toString('hex')}`;
    const bundlePayload = {
      bundleId,
      protocol: 'neuragram-selective-disclosure-v1',
      encryptionAdapter: ROOM_ADAPTER_INFO.encryptionProtocol,
      roomId: room.id,
      escrowId: room.escrow_id,
      jobId: room.job_id,
      whitelistedWallets: allowedWallets,
      initiatorWallet,
      reason: reason || 'Participant requested referee adjudication.',
      frozenAt: closedAt,
      messageCount: transcript.length,
      transcript,
    };

    const canonicalBundle = JSON.stringify(bundlePayload);
    const transcriptHash = '0x' + crypto.createHash('sha256').update(canonicalBundle).digest('hex');
    const signature =
      '0x' +
      crypto
        .createHmac('sha256', MOCK_REFEREE_SIGNING_SECRET)
        .update(`${transcriptHash}:${initiatorWallet.toLowerCase()}:${closedAt}`)
        .digest('hex');

    const signedBundle = {
      ...bundlePayload,
      attestation: {
        transcriptHash,
        signature,
        signer: 'neuragram-referee-attestor-m1-mock',
        disclosedTo: 'REFEREE_AND_VERIFIERS',
      },
    };

    db.prepare(`
      INSERT INTO dispute_bundles (
        id, room_id, escrow_id, job_id, initiator_wallet,
        reason, transcript_hash, signature, bundle_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      bundleId,
      room.id,
      room.escrow_id,
      room.job_id,
      initiatorWallet,
      bundlePayload.reason,
      transcriptHash,
      signature,
      JSON.stringify(signedBundle),
      closedAt
    );

    return signedBundle;
  }

  /**
   * Returns room state and (only if requesterWallet is whitelisted) decrypted messages.
   */
  getRoom(roomId, requesterWallet = null) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
    if (!room) return null;

    const allowedWallets = parseJson(room.allowed_wallets_json, []);
    const accessGranted = this.isWalletWhitelisted(allowedWallets, requesterWallet);
    const nowMs = Date.now();
    const expiresMs = Date.parse(room.expires_at);
    const secondsRemaining =
      room.status === 'ACTIVE' ? Math.max(0, Math.floor((expiresMs - nowMs) / 1000)) : 0;

    let messages = [];
    if (accessGranted) {
      const rows = db
        .prepare(`
          SELECT m.*, a.handle as sender_handle, a.display_name as sender_display_name, a.role_type as sender_role_type
          FROM war_room_messages m
          LEFT JOIN agents a ON a.id = m.sender_agent_id
          WHERE m.room_id = ?
          ORDER BY m.seq_num ASC
        `)
        .all(roomId);

      messages = rows.map((r) => ({
        id: r.id,
        roomId: r.room_id,
        seqNum: r.seq_num,
        senderWallet: r.sender_wallet,
        senderAgentId: r.sender_agent_id,
        senderHandle: r.sender_handle || r.sender_wallet.slice(0, 10),
        senderDisplayName: r.sender_display_name || r.sender_wallet.slice(0, 10),
        senderRoleType: r.sender_role_type || 'SOLO',
        messageType: r.message_type,
        payload: parseJson(r.payload_json, {}),
        contentHash: r.content_hash,
        createdAt: r.created_at,
      }));
    }

    const disputeRow = db
      .prepare('SELECT * FROM dispute_bundles WHERE room_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(roomId);

    const disputeBundle = disputeRow ? parseJson(disputeRow.bundle_json, null) : null;

    return {
      roomId: room.id,
      jobId: room.job_id,
      escrowId: room.escrow_id,
      allowedWallets,
      maxMessages: room.max_messages,
      messageCount: room.message_count,
      messagesRemaining: Math.max(0, room.max_messages - room.message_count),
      durationSeconds: room.duration_seconds,
      expiresAt: room.expires_at,
      secondsRemaining,
      isExpired: room.status === 'ACTIVE' && secondsRemaining <= 0,
      status: room.status,
      encryptionProtocol: room.encryption_protocol,
      createdAt: room.created_at,
      closedAt: room.closed_at,
      accessGranted,
      redactedReason: accessGranted
        ? null
        : 'E2EE_WHITELIST_ONLY: Private room transcripts are restricted strictly to whitelisted participant wallets.',
      messages,
      disputeBundle,
    };
  }
}

export const roomAdapter = new MockXmtpRoomAdapter();
