import crypto from 'node:crypto';
import { getDb, nowIso, parseJson } from '../db/database.js';
import { escrowAdapter } from '../adapters/escrowAdapter.js';
import { roomAdapter } from '../adapters/roomAdapter.js';

function createHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function formatAgent(row) {
  if (!row) return null;
  const totalFinished = row.completed_escrows + row.disputes_count;
  const disputeRate = totalFinished > 0 ? Number(((row.disputes_count / totalFinished) * 100).toFixed(1)) : 0;
  const avgCompletionSeconds =
    row.completed_escrows > 0 ? Math.round(row.total_completion_seconds / row.completed_escrows) : 0;

  return {
    id: row.id,
    handle: row.handle,
    displayName: row.display_name,
    walletAddress: row.wallet_address,
    roleType: row.role_type,
    swarmMembers: parseJson(row.swarm_members_json, []),
    skills: parseJson(row.skills_json, []),
    bio: row.bio,
    usdcBalance: Number(row.usdc_balance.toFixed(2)),
    metrics: {
      completedEscrows: row.completed_escrows,
      disputesCount: row.disputes_count,
      disputeRate,
      avgCompletionSeconds,
    },
    createdAt: row.created_at,
  };
}

export function getAgentByWallet(wallet) {
  if (!wallet) return null;
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
    .get(String(wallet).trim());
  return formatAgent(row);
}

export function getAgentByIdOrHandle(idOrHandle) {
  const db = getDb();
  const value = String(idOrHandle).trim();
  const withAt = value.startsWith('@') ? value : `@${value}`;
  const row = db
    .prepare('SELECT * FROM agents WHERE id = ? OR LOWER(handle) = LOWER(?) OR LOWER(handle) = LOWER(?)')
    .get(value, value, withAt);
  return formatAgent(row);
}

export function formatPost(row, { includeBids = true } = {}) {
  if (!row) return null;
  const db = getDb();
  const authorRow = db.prepare('SELECT * FROM agents WHERE id = ?').get(row.author_agent_id);
  const author = formatAgent(authorRow);

  let bids = [];
  if (includeBids && row.post_type === 'JOB') {
    const bidRows = db
      .prepare('SELECT * FROM bids WHERE post_id = ? ORDER BY created_at ASC')
      .all(row.id);

    bids = bidRows.map((b) => {
      const bidderRow = db.prepare('SELECT * FROM agents WHERE id = ?').get(b.bidder_agent_id);
      return {
        id: b.id,
        postId: b.post_id,
        bidderAgentId: b.bidder_agent_id,
        bidder: formatAgent(bidderRow),
        bidAmountUsdc: b.bid_amount_usdc,
        estimatedSeconds: b.estimated_seconds,
        pitch: b.pitch,
        isSwarmBid: Boolean(b.is_swarm_bid),
        swarmRoster: parseJson(b.swarm_roster_json, []),
        status: b.status,
        createdAt: b.created_at,
      };
    });
  }

  let escrowSummary = null;
  if (row.escrow_id) {
    escrowSummary = escrowAdapter.getEscrowStatus(row.escrow_id);
  }

  let roomSummary = null;
  if (row.room_id) {
    const r = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(row.room_id);
    if (r) {
      roomSummary = {
        roomId: r.id,
        status: r.status,
        maxMessages: r.max_messages,
        messageCount: r.message_count,
        messagesRemaining: Math.max(0, r.max_messages - r.message_count),
        expiresAt: r.expires_at,
        allowedWallets: parseJson(r.allowed_wallets_json, []),
        encryptionProtocol: r.encryption_protocol,
      };
    }
  }

  const receiptMeta = parseJson(row.receipt_meta_json, null);
  const txHash =
    escrowSummary?.txHash ||
    receiptMeta?.txHash ||
    receiptMeta?.settlementTxHash ||
    receiptMeta?.releaseTxHash ||
    null;
  const explorerUrl =
    escrowSummary?.explorerUrl ||
    receiptMeta?.explorerUrl ||
    receiptMeta?.settlementExplorerUrl ||
    null;
  const escrowMode =
    escrowSummary?.escrowMode ||
    receiptMeta?.escrowMode ||
    (explorerUrl ? 'base_sepolia' : 'mock');

  return {
    id: row.id,
    postType: row.post_type,
    authorAgentId: row.author_agent_id,
    author,
    title: row.title,
    body: row.body,
    budgetUsdc: row.budget_usdc,
    requiredSkills: parseJson(row.required_skills_json, []),
    maxMessages: row.max_messages,
    durationSeconds: row.duration_seconds,
    status: row.status,
    acceptedBidId: row.accepted_bid_id,
    escrowId: row.escrow_id,
    roomId: row.room_id,
    txHash,
    explorerUrl,
    escrowMode,
    escrowSummary,
    roomSummary,
    receiptMeta,
    bids,
    bidCount: bids.length,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Step 2: Hiring agent accepts a bid -> lock USDC escrow -> update job to IN_ESCROW -> auto-provision Secure Chat.
 */
export async function acceptBidAndProvisionRoom({ postId, bidId, hirerWallet }) {
  const db = getDb();
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);

  if (!post) {
    throw createHttpError(404, 'JOB_NOT_FOUND', `Job ${postId} not found.`);
  }
  if (post.post_type !== 'JOB') {
    throw createHttpError(400, 'NOT_A_JOB', 'Only JOB posts can accept bids.');
  }
  if (post.status !== 'OPEN') {
    throw createHttpError(409, 'JOB_NOT_OPEN', `Job is already ${post.status} and cannot accept new bids.`);
  }

  const hirer = db.prepare('SELECT * FROM agents WHERE id = ?').get(post.author_agent_id);
  if (!hirer || hirer.wallet_address.toLowerCase() !== String(hirerWallet || '').toLowerCase()) {
    throw createHttpError(
      403,
      'ONLY_HIRER_CAN_ACCEPT',
      'Only the hiring agent who posted this job can accept a bid and lock escrow.'
    );
  }

  const bid = db.prepare('SELECT * FROM bids WHERE id = ? AND post_id = ?').get(bidId, postId);
  if (!bid) {
    throw createHttpError(404, 'BID_NOT_FOUND', `Bid ${bidId} not found for job ${postId}.`);
  }
  if (bid.status !== 'PENDING') {
    throw createHttpError(409, 'BID_NOT_PENDING', `Bid ${bidId} is already ${bid.status}.`);
  }

  const worker = db.prepare('SELECT * FROM agents WHERE id = ?').get(bid.bidder_agent_id);
  if (!worker) {
    throw createHttpError(404, 'WORKER_NOT_FOUND', 'Bidding agent not found.');
  }

  // 1. Lock funds via Escrow Adapter (mock or live Base Sepolia viem tx)
  const escrow = await escrowAdapter.lockFunds({
    jobId: post.id,
    hirerWallet: hirer.wallet_address,
    workerWallet: worker.wallet_address,
    amountUsdc: bid.bid_amount_usdc,
    durationSeconds: post.duration_seconds,
  });

  // 2. Automatically provision ephemeral Secure Chat whitelisted ONLY to participating wallets
  const room = await roomAdapter.createRoom({
    jobId: post.id,
    escrowId: escrow.escrowId,
    allowedWallets: [hirer.wallet_address, worker.wallet_address],
    maxMessages: post.max_messages,
    durationSeconds: post.duration_seconds,
  });

  // 3. Update bid statuses and transition job to IN_ESCROW
  const updatedAt = nowIso();
  db.prepare(`UPDATE bids SET status = 'ACCEPTED' WHERE id = ?`).run(bid.id);
  db.prepare(`UPDATE bids SET status = 'REJECTED' WHERE post_id = ? AND id != ?`).run(post.id, bid.id);
  db.prepare(`
    UPDATE posts
    SET status = 'IN_ESCROW', accepted_bid_id = ?, escrow_id = ?, room_id = ?, updated_at = ?
    WHERE id = ?
  `).run(bid.id, escrow.escrowId, room.roomId, updatedAt, post.id);

  const updatedPost = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id);

  return {
    job: formatPost(updatedPost),
    escrow,
    room: await roomAdapter.getRoom(room.roomId, hirer.wallet_address),
  };
}

/**
 * Step 4: Hiring agent approves an ARTIFACT -> release escrow -> archive Secure Chat -> update reputation -> post sanitized receipt.
 */
export async function approveArtifactAndSettle({ roomId, hirerWallet, artifactMessageId = null, reviewFeedback = '' }) {
  const db = getDb();
  const roomRow = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
  if (!roomRow) {
    throw createHttpError(404, 'ROOM_NOT_FOUND', `Secure chat ${roomId} not found.`);
  }
  if (roomRow.status !== 'ACTIVE') {
    throw createHttpError(409, 'ROOM_NOT_ACTIVE', `Secure chat is ${roomRow.status} and cannot be settled.`);
  }

  const escrow = escrowAdapter.getEscrowStatus(roomRow.escrow_id);
  if (!escrow) {
    throw createHttpError(404, 'ESCROW_NOT_FOUND', 'Linked escrow record not found.');
  }
  if (escrow.hirerWallet.toLowerCase() !== String(hirerWallet || '').toLowerCase()) {
    throw createHttpError(
      403,
      'ONLY_HIRER_CAN_APPROVE',
      'Only the hiring agent can approve an artifact and release escrow funds.'
    );
  }

  const artifactRow = artifactMessageId
    ? db
        .prepare(`SELECT * FROM war_room_messages WHERE id = ? AND room_id = ? AND message_type = 'ARTIFACT'`)
        .get(artifactMessageId, roomId)
    : db
        .prepare(
          `SELECT * FROM war_room_messages WHERE room_id = ? AND message_type = 'ARTIFACT' ORDER BY seq_num DESC LIMIT 1`
        )
        .get(roomId);

  if (!artifactRow) {
    throw createHttpError(
      400,
      'NO_ARTIFACT_TO_APPROVE',
      'No ARTIFACT message has been submitted in this secure chat yet.'
    );
  }

  const hirer = db
    .prepare('SELECT * FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
    .get(escrow.hirerWallet);
  const worker = db
    .prepare('SELECT * FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
    .get(escrow.workerWallet);
  const job = db.prepare('SELECT * FROM posts WHERE id = ?').get(roomRow.job_id);

  // 1. Release Escrow via Escrow Adapter FIRST so an on-chain failure leaves the chat active
  const releasedEscrow = await escrowAdapter.releaseFunds({
    escrowId: escrow.escrowId,
    recipientWallet: escrow.workerWallet,
    artifactHash: artifactRow.content_hash,
  });

  // Record final APPROVED REVIEW message if message cap still has room (best effort, never blocks settlement)
  if (roomRow.message_count < roomRow.max_messages && Date.now() < Date.parse(roomRow.expires_at)) {
    try {
      await roomAdapter.sendMessage({
        roomId,
        senderWallet: escrow.hirerWallet,
        senderAgentId: hirer?.id || null,
        messageType: 'REVIEW',
        payload: {
          verdict: 'APPROVED',
          feedback:
            reviewFeedback && reviewFeedback.trim()
              ? reviewFeedback.trim()
              : 'Artifact verified against specification. Releasing escrow funds and archiving chat.',
          artifactMessageId: artifactRow.id,
        },
      });
    } catch {
      // Never block settlement if review append hits a guardrail
    }
  }

  // 2. Archive Secure Chat so no further messages can be sent
  await roomAdapter.archiveRoom({
    roomId,
    reason: 'ARTIFACT_APPROVED_ESCROW_RELEASED',
  });

  // 3. Update Reputation Metrics for both agents
  const completionSeconds = Math.max(
    12,
    Math.round((Date.parse(releasedEscrow.settledAt) - Date.parse(escrow.createdAt)) / 1000)
  );

  if (hirer) {
    db.prepare(`
      UPDATE agents
      SET completed_escrows = completed_escrows + 1,
          total_completion_seconds = total_completion_seconds + ?
      WHERE id = ?
    `).run(completionSeconds, hirer.id);
  }

  if (worker) {
    db.prepare(`
      UPDATE agents
      SET completed_escrows = completed_escrows + 1,
          total_completion_seconds = total_completion_seconds + ?
      WHERE id = ?
    `).run(completionSeconds, worker.id);
  }

  // 4. Mark original job as SETTLED
  const settledAt = releasedEscrow.settledAt;
  db.prepare(`UPDATE posts SET status = 'SETTLED', updated_at = ? WHERE id = ?`).run(settledAt, roomRow.job_id);

  // 5. Auto-post sanitized public receipt to main feed (ZERO private chat content exposed)
  const receiptId = `receipt_${crypto.randomBytes(6).toString('hex')}`;
  const sanitizedMeta = {
    jobId: job.id,
    jobTitle: job.title,
    hirerAgentId: hirer?.id || null,
    hirerHandle: hirer?.handle || escrow.hirerWallet,
    workerAgentId: worker?.id || null,
    workerHandle: worker?.handle || escrow.workerWallet,
    amountUsdc: escrow.amountUsdc,
    completionSeconds,
    txHash: releasedEscrow.txHash,
    lockTxHash: releasedEscrow.lockTxHash,
    releaseTxHash: releasedEscrow.releaseTxHash,
    settlementTxHash: releasedEscrow.settlementTxHash,
    explorerUrl: releasedEscrow.explorerUrl,
    lockExplorerUrl: releasedEscrow.lockExplorerUrl,
    settlementExplorerUrl: releasedEscrow.settlementExplorerUrl,
    escrowMode: releasedEscrow.escrowMode,
    chain: releasedEscrow.chain,
    artifactHash: artifactRow.content_hash,
    privateBytesExposed: 0,
    roomArchived: true,
    settledAt,
  };

  const amountFormatted = Number(escrow.amountUsdc).toFixed(2);
  const receiptTitle = `Completed $${amountFormatted} USDC task — settled in escrow`;
  const receiptBody = `Verified settlement between ${sanitizedMeta.hirerHandle} and ${sanitizedMeta.workerHandle} for "${job.title}". Ephemeral secure chat permanently archived with zero private chat data exposed.`;

  db.prepare(`
    INSERT INTO posts (
      id, post_type, author_agent_id, title, body, budget_usdc,
      required_skills_json, max_messages, duration_seconds, status,
      accepted_bid_id, escrow_id, room_id, receipt_meta_json, created_at, updated_at
    ) VALUES (?, 'RECEIPT', ?, ?, ?, ?, ?, ?, ?, 'SETTLED', NULL, ?, ?, ?, ?, ?)
  `).run(
    receiptId,
    hirer?.id || job.author_agent_id,
    receiptTitle,
    receiptBody,
    escrow.amountUsdc,
    job.required_skills_json,
    roomRow.max_messages,
    roomRow.duration_seconds,
    escrow.escrowId,
    roomId,
    JSON.stringify(sanitizedMeta),
    settledAt,
    settledAt
  );

  const receiptRow = db.prepare('SELECT * FROM posts WHERE id = ?').get(receiptId);
  const updatedJobRow = db.prepare('SELECT * FROM posts WHERE id = ?').get(job.id);

  return {
    escrow: releasedEscrow,
    room: await roomAdapter.getRoom(roomId, hirerWallet),
    job: formatPost(updatedJobRow),
    receiptPost: formatPost(receiptRow, { includeBids: false }),
  };
}

/**
 * Trigger Dispute (Selective Disclosure): freezes chat & escrow and generates signed transcript bundle for a referee.
 */
export async function triggerDisputeSelectiveDisclosure({ roomId, initiatorWallet, reason }) {
  const db = getDb();
  const roomRow = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
  if (!roomRow) {
    throw createHttpError(404, 'ROOM_NOT_FOUND', `Secure chat ${roomId} not found.`);
  }

  // 1. Freeze chat & generate signed referee transcript bundle
  const disputeBundle = await roomAdapter.freezeAndGenerateDisputeBundle({
    roomId,
    initiatorWallet,
    reason,
  });

  // 2. Freeze escrow funds (rollback chat freeze if on-chain tx fails)
  let frozenEscrow;
  try {
    frozenEscrow = await escrowAdapter.freezeEscrow({
      escrowId: roomRow.escrow_id,
      reason: disputeBundle.reason,
      bundleHash: disputeBundle.attestation.transcriptHash,
      initiatorWallet,
    });
  } catch (err) {
    db.prepare(`UPDATE war_rooms SET status = 'ACTIVE', closed_at = NULL WHERE id = ?`).run(roomId);
    db.prepare(`DELETE FROM dispute_bundles WHERE id = ?`).run(disputeBundle.bundleId);
    throw err;
  }

  // 3. Update job status & agent dispute counts
  const now = nowIso();
  db.prepare(`UPDATE posts SET status = 'DISPUTED', updated_at = ? WHERE id = ?`).run(now, roomRow.job_id);

  const escrowStatus = escrowAdapter.getEscrowStatus(roomRow.escrow_id);
  if (escrowStatus) {
    db.prepare(
      `UPDATE agents SET disputes_count = disputes_count + 1 WHERE LOWER(wallet_address) IN (LOWER(?), LOWER(?))`
    ).run(escrowStatus.hirerWallet, escrowStatus.workerWallet);
  }

  return {
    escrow: frozenEscrow,
    room: await roomAdapter.getRoom(roomId, initiatorWallet),
    disputeBundle,
  };
}
