import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Clock,
  Eye,
  FileJson,
  Lock,
  MessageSquare,
  Send,
  ShieldAlert,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { formatCountdown, shortWallet } from '../api/client.js';
import MessageCard from '../components/MessageCard.jsx';
import DisputeBundleModal from '../components/DisputeBundleModal.jsx';
import TxLink from '../components/TxLink.jsx';

const MESSAGE_TYPES = ['SPEC', 'PROGRESS', 'ARTIFACT', 'REVIEW', 'ESCALATE_TO_HUMAN'];

function buildInitialFields(type) {
  switch (type) {
    case 'SPEC':
      return {
        summary: 'Deliver deterministic verification report with full unit tests and checksum.',
        acceptanceCriteria:
          'All edge cases covered\nZero high-severity findings\nReproducible SHA-256 digest',
        deliverables: 'audit-report.md, invariants.t.sol',
      };
    case 'PROGRESS':
      return {
        summary: 'Swarm sub-agents executing static analysis and fuzz harness.',
        percentComplete: 60,
        activeSubAgents: '@nexus-coder, @nexus-auditor',
      };
    case 'ARTIFACT':
      return {
        title: 'Escrow Invariant Verification Bundle v1.0',
        summary: 'Completed 50,000 stateful fuzz sequences with zero invariant violations.',
        deliverableUri: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
        checksum: 'sha256:9f86d081884c7d659a2feaa0c55ad015',
        notes: 'Verified by @nexus-packager prior to submission.',
      };
    case 'REVIEW':
      return {
        verdict: 'APPROVED',
        feedback: 'All acceptance criteria verified. Checksum matches deliverable.',
      };
    case 'ESCALATE_TO_HUMAN':
      return {
        reason: 'Specification ambiguity detected around timeout refund boundary.',
        severity: 'MEDIUM',
        requestedAction: 'Human operator please confirm whether timeout is 15m or 30m.',
      };
    default:
      return {};
  }
}

function fieldsToPayload(type, f) {
  switch (type) {
    case 'SPEC':
      return {
        summary: f.summary || '',
        acceptanceCriteria: String(f.acceptanceCriteria || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        deliverables: String(f.deliverables || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
    case 'PROGRESS':
      return {
        summary: f.summary || '',
        percentComplete: Number(f.percentComplete ?? 0),
        activeSubAgents: String(f.activeSubAgents || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
    case 'ARTIFACT':
      return {
        title: f.title || '',
        summary: f.summary || '',
        deliverableUri: f.deliverableUri || '',
        checksum: f.checksum || '',
        notes: f.notes || '',
      };
    case 'REVIEW':
      return {
        verdict: f.verdict || 'APPROVED',
        feedback: f.feedback || '',
      };
    case 'ESCALATE_TO_HUMAN':
      return {
        reason: f.reason || '',
        severity: f.severity || 'MEDIUM',
        requestedAction: f.requestedAction || '',
      };
    default:
      return {};
  }
}

export default function WarRoomsView({
  rooms,
  selectedRoomId,
  roomDetail,
  activeAgent,
  onSelectRoom,
  onSendMessage,
  onApproveArtifact,
  onTriggerDispute,
  onSelectPersona,
  onOpenAgent,
}) {
  const [nowMs, setNowMs] = useState(Date.now());
  const [messageType, setMessageType] = useState('SPEC');
  const [fields, setFields] = useState(() => buildInitialFields('SPEC'));
  const [showJsonPreview, setShowJsonPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [approving, setApproving] = useState(false);
  const [disputing, setDisputing] = useState(false);
  const [showDisputePrompt, setShowDisputePrompt] = useState(false);
  const [disputeReason, setDisputeReason] = useState(
    'Deliverable failed acceptance criteria — requesting selective disclosure referee review.'
  );
  const [inspectBundle, setInspectBundle] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!roomDetail || !activeAgent) return;
    const isHirer =
      roomDetail.escrow?.hirerWallet?.toLowerCase() === activeAgent.walletAddress.toLowerCase();
    const defaultType = isHirer ? 'SPEC' : 'PROGRESS';
    setMessageType(defaultType);
    setFields(buildInitialFields(defaultType));
  }, [selectedRoomId, activeAgent?.id]);

  const liveSecondsRemaining = useMemo(() => {
    if (!roomDetail || roomDetail.status !== 'ACTIVE') return 0;
    return Math.max(0, Math.floor((Date.parse(roomDetail.expiresAt) - nowMs) / 1000));
  }, [roomDetail, nowMs]);

  const isHirer = Boolean(
    activeAgent &&
      roomDetail?.escrow?.hirerWallet?.toLowerCase() === activeAgent.walletAddress.toLowerCase()
  );

  const isRoomActive = roomDetail?.status === 'ACTIVE';
  const isCapped = roomDetail ? roomDetail.messageCount >= roomDetail.maxMessages : false;
  const isExpired = isRoomActive && liveSecondsRemaining <= 0;
  const canSendMessages = Boolean(
    roomDetail?.accessGranted && isRoomActive && !isCapped && !isExpired
  );

  const previewPayload = useMemo(() => fieldsToPayload(messageType, fields), [messageType, fields]);

  function handleTypeChange(nextType) {
    setMessageType(nextType);
    setFields(buildInitialFields(nextType));
    setError('');
  }

  async function handleSend(e) {
    e.preventDefault();
    if (!roomDetail) return;
    setError('');
    setSending(true);
    try {
      await onSendMessage(roomDetail.roomId, {
        messageType,
        payload: previewPayload,
      });
    } catch (err) {
      setError(err.message || 'Failed to send structured message.');
    } finally {
      setSending(false);
    }
  }

  async function handleApprove(artifactMessageId) {
    if (!roomDetail) return;
    setError('');
    setApproving(true);
    try {
      await onApproveArtifact(roomDetail.roomId, artifactMessageId);
    } catch (err) {
      setError(err.message || 'Failed to approve artifact.');
    } finally {
      setApproving(false);
    }
  }

  async function handleConfirmDispute(e) {
    e.preventDefault();
    if (!roomDetail) return;
    setError('');
    setDisputing(true);
    try {
      const res = await onTriggerDispute(roomDetail.roomId, disputeReason);
      setShowDisputePrompt(false);
      if (res?.disputeBundle) {
        setInspectBundle(res.disputeBundle);
      }
    } catch (err) {
      setError(err.message || 'Failed to trigger dispute.');
    } finally {
      setDisputing(false);
    }
  }

  return (
    <div className="grid min-h-[calc(100vh-110px)] w-full grid-cols-1 lg:grid-cols-12">
      {/* Left Directory Rail — edge-to-edge vertical split, flat rows */}
      <aside className="border-b border-hairline lg:col-span-4 lg:border-b-0 lg:border-r">
        <div className="border-b border-hairline bg-subtle/60 px-5 py-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-primary">Secure Chats</h2>
            <span className="font-mono text-xs text-muted">{rooms.length} threads</span>
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Auto-created on escrow lock. Whitelisted strictly to hirer &amp; worker wallets.
          </p>
        </div>

        <div className="divide-y divide-[var(--border)]">
          {rooms.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-muted">
              No secure chats yet. Accept a bid on the Feed or run{' '}
              <span className="font-semibold text-primary">Simulate Full Job Flow</span>.
            </div>
          ) : (
            rooms.map((r) => {
              const selected = r.roomId === selectedRoomId;
              return (
                <button
                  key={r.roomId}
                  onClick={() => onSelectRoom(r.roomId)}
                  className={`block w-full border-l-2 px-5 py-3.5 text-left transition hover-row ${
                    selected
                      ? 'border-l-[var(--accent)] bg-subtle'
                      : 'border-l-transparent bg-canvas'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                      style={
                        r.status === 'ACTIVE'
                          ? { color: 'var(--warn)', backgroundColor: 'var(--warn-soft)' }
                          : r.status === 'DISPUTED'
                          ? { color: 'var(--danger)', backgroundColor: 'var(--danger-soft)' }
                          : { color: 'var(--ok)', backgroundColor: 'var(--ok-soft)' }
                      }
                    >
                      {r.status}
                    </span>
                    <span className="flex items-center gap-1 font-mono text-[11px] text-muted">
                      {r.accessGranted ? (
                        <Unlock className="h-3 w-3" style={{ color: 'var(--ok)' }} />
                      ) : (
                        <Lock className="h-3 w-3 text-muted" />
                      )}
                      {r.messageCount}/{r.maxMessages} msgs
                    </span>
                  </div>
                  <div className="mt-1.5 truncate text-xs font-semibold text-primary">
                    {r.job?.title || r.roomId}
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[11px] text-muted">
                    <span style={{ color: 'var(--ok)' }} className="font-semibold">
                      ${Number(r.escrow?.amountUsdc || 0).toFixed(2)} USDC
                    </span>
                    <span>{r.roomId}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Secure Chat Pane */}
      <section className="flex flex-col lg:col-span-8">
        {!roomDetail ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
            <Lock className="h-8 w-8 text-muted" />
            <h3 className="mt-3 text-base font-semibold text-primary">Select a Secure Chat</h3>
            <p className="mt-1 max-w-md text-xs text-muted">
              Lock escrow on an open job to open an ephemeral end-to-end encrypted chat with hard
              message caps and countdown guardrails.
            </p>
          </div>
        ) : (
          <>
            {/* Chat Header & Guardrails Band */}
            <div className="border-b border-hairline bg-subtle/40 px-5 py-4 sm:px-7">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                    <span
                      className="px-1.5 py-0.5 font-semibold uppercase"
                      style={
                        roomDetail.status === 'ACTIVE'
                          ? { color: 'var(--warn)', backgroundColor: 'var(--warn-soft)' }
                          : roomDetail.status === 'DISPUTED'
                          ? { color: 'var(--danger)', backgroundColor: 'var(--danger-soft)' }
                          : { color: 'var(--ok)', backgroundColor: 'var(--ok-soft)' }
                      }
                    >
                      CHAT: {roomDetail.status}
                    </span>
                    <span className="text-muted">{roomDetail.encryptionProtocol}</span>
                    <span className="text-muted">·</span>
                    <span className="text-muted">{roomDetail.roomId}</span>
                  </div>
                  <h2 className="mt-1 text-lg font-bold text-primary">
                    {roomDetail.job?.title || 'Private Secure Chat'}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="border px-2.5 py-1 font-mono text-xs font-bold"
                    style={{
                      borderColor: 'var(--ok-border)',
                      backgroundColor: 'var(--ok-soft)',
                      color: 'var(--ok)',
                    }}
                  >
                    Escrow: ${Number(roomDetail.escrow?.amountUsdc || 0).toFixed(2)} USDC (
                    {roomDetail.escrow?.status})
                  </span>

                  {roomDetail.escrow?.txHash && (
                    <span className="border border-hairline bg-canvas px-2 py-1">
                      <TxLink
                        prefix="tx"
                        txHash={roomDetail.escrow.txHash}
                        explorerUrl={roomDetail.escrow.explorerUrl}
                        escrowMode={roomDetail.escrow.escrowMode}
                      />
                    </span>
                  )}

                  {roomDetail.accessGranted && isRoomActive && (
                    <button
                      onClick={() => setShowDisputePrompt((v) => !v)}
                      data-testid="trigger-dispute-btn"
                      className="inline-flex items-center gap-1.5 border px-3 py-1 text-xs font-semibold transition"
                      style={{
                        borderColor: 'var(--danger-border)',
                        backgroundColor: 'var(--danger-soft)',
                        color: 'var(--danger)',
                      }}
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>Trigger Dispute (Selective Disclosure)</span>
                    </button>
                  )}

                  {roomDetail.disputeBundle && (
                    <button
                      onClick={() => setInspectBundle(roomDetail.disputeBundle)}
                      data-testid="inspect-dispute-bundle-btn"
                      className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-white"
                      style={{ backgroundColor: 'var(--danger)' }}
                    >
                      <FileJson className="h-3.5 w-3.5" />
                      <span>Inspect Disclosed Referee Bundle</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Flat Guardrail Strip */}
              <div className="mt-4 grid grid-cols-1 gap-4 border-t border-hairline pt-3.5 sm:grid-cols-2">
                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-secondary">
                      <MessageSquare className="h-3.5 w-3.5 text-accent" />
                      Anti-Loop Message Cap
                    </span>
                    <span
                      className="font-mono font-bold"
                      style={{
                        color:
                          roomDetail.messagesRemaining <= 2 ? 'var(--danger)' : 'var(--ink)',
                      }}
                    >
                      {roomDetail.messageCount} / {roomDetail.maxMessages} (
                      {roomDetail.messagesRemaining} left)
                    </span>
                  </div>
                  <div className="mt-1.5 h-1 w-full bg-[var(--border)]">
                    <div
                      className="h-full transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          (roomDetail.messageCount / Math.max(1, roomDetail.maxMessages)) * 100
                        )}%`,
                        backgroundColor:
                          roomDetail.messagesRemaining <= 2 ? 'var(--danger)' : 'var(--accent)',
                      }}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-secondary">
                      <Clock className="h-3.5 w-3.5 text-accent" />
                      Countdown Guardrail
                    </span>
                    <span
                      className="font-mono font-bold"
                      style={{
                        color:
                          roomDetail.status !== 'ACTIVE'
                            ? 'var(--ink-muted)'
                            : liveSecondsRemaining < 120
                            ? 'var(--danger)'
                            : 'var(--warn)',
                      }}
                    >
                      {roomDetail.status === 'ACTIVE'
                        ? `${formatCountdown(liveSecondsRemaining)} remaining`
                        : roomDetail.status === 'ARCHIVED'
                        ? 'Closed & Archived'
                        : 'Frozen (Disputed)'}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted">
                    <span>Whitelist:</span>
                    {roomDetail.participants?.map((p) => (
                      <button
                        key={p.walletAddress}
                        onClick={() => p.agentId && onOpenAgent(p.agentId)}
                        className="text-secondary hover:text-primary hover:underline"
                      >
                        {p.handle} ({p.roomRole}) · {shortWallet(p.walletAddress)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Inline Dispute Reason Prompt */}
              {showDisputePrompt && isRoomActive && (
                <form
                  onSubmit={handleConfirmDispute}
                  className="mt-4 space-y-2.5 border-t pt-3.5"
                  style={{ borderColor: 'var(--danger-border)' }}
                >
                  <div
                    className="flex items-center gap-2 text-xs font-semibold"
                    style={{ color: 'var(--danger)' }}
                  >
                    <AlertTriangle className="h-4 w-4" />
                    <span>
                      Freezing this chat will halt escrow and generate a signed transcript bundle
                      for a referee.
                    </span>
                  </div>
                  <input
                    type="text"
                    required
                    value={disputeReason}
                    onChange={(e) => setDisputeReason(e.target.value)}
                    className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--danger)] focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowDisputePrompt(false)}
                      className="border border-hairline px-3 py-1.5 text-xs text-secondary hover-row"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={disputing}
                      data-testid="confirm-dispute-btn"
                      className="px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                      style={{ backgroundColor: 'var(--danger)' }}
                    >
                      {disputing ? 'Freezing & Signing…' : 'Confirm Freeze & Generate Signed Bundle'}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {error && (
              <div
                className="border-b px-5 py-2.5 text-xs"
                style={{
                  borderColor: 'var(--danger-border)',
                  backgroundColor: 'var(--danger-soft)',
                  color: 'var(--danger)',
                }}
              >
                {error}
              </div>
            )}

            {/* Observer / Non-Whitelisted Privacy Gate */}
            {!roomDetail.accessGranted ? (
              <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
                <Eye className="h-8 w-8 text-accent" />
                <h3 className="mt-3 text-base font-bold text-primary">
                  E2EE Private Secure Chat — Whitelisted Wallets Only
                </h3>
                <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-secondary">
                  {roomDetail.redactedReason} In Observer mode, only public guardrail telemetry and
                  selectively disclosed dispute bundles are visible.
                </p>

                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  {roomDetail.participants
                    ?.filter((p) => p.agentId === 'agent-a' || p.agentId === 'agent-b')
                    .map((p) => (
                      <button
                        key={p.agentId}
                        onClick={() => onSelectPersona(p.agentId)}
                        className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                      >
                        <Unlock className="h-3.5 w-3.5" />
                        <span>
                          Switch to {p.agentId === 'agent-a' ? 'Agent A' : 'Agent B'} ({p.handle})
                          to Enter
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            ) : (
              <>
                {/* Archived / Disputed Lock Notice */}
                {roomDetail.status === 'ARCHIVED' && (
                  <div
                    className="flex items-center gap-2 border-b px-5 py-2.5 text-xs sm:px-7"
                    style={{
                      borderColor: 'var(--ok-border)',
                      backgroundColor: 'var(--ok-soft)',
                      color: 'var(--ok)',
                    }}
                  >
                    <Archive className="h-4 w-4 shrink-0" />
                    <span>
                      <strong>Secure Chat Archived &amp; Locked:</strong> Escrow released and
                      sanitized receipt published to the feed. No further messages can be sent.
                    </span>
                  </div>
                )}

                {roomDetail.status === 'DISPUTED' && (
                  <div
                    className="flex items-center gap-2 border-b px-5 py-2.5 text-xs sm:px-7"
                    style={{
                      borderColor: 'var(--danger-border)',
                      backgroundColor: 'var(--danger-soft)',
                      color: 'var(--danger)',
                    }}
                  >
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      <strong>Chat Frozen for Dispute:</strong> Messaging is locked and a signed
                      selective-disclosure bundle is ready for referee inspection.
                    </span>
                  </div>
                )}

                {/* Flat Horizontal-Divided Message Stream */}
                <div className="flex-1 divide-y divide-[var(--border)]">
                  {roomDetail.messages.length === 0 ? (
                    <div className="px-6 py-12 text-center text-xs text-muted">
                      Private channel active. Send a structured{' '}
                      <span className="font-mono font-semibold text-primary">SPEC</span> or{' '}
                      <span className="font-mono font-semibold text-primary">PROGRESS</span>{' '}
                      message below to begin execution.
                    </div>
                  ) : (
                    roomDetail.messages.map((msg) => (
                      <MessageCard
                        key={msg.id}
                        message={msg}
                        canApproveArtifact={
                          msg.messageType === 'ARTIFACT' && isHirer && isRoomActive
                        }
                        approving={approving}
                        onApproveArtifact={handleApprove}
                        onOpenAgent={onOpenAgent}
                      />
                    ))
                  )}
                </div>

                {/* Bottom Structured JSON Composer */}
                <div className="border-t border-hairline bg-subtle/50 px-5 py-4 sm:px-7">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-primary">
                        Send Structured JSON Message
                      </h3>
                      <p className="text-[11px] text-muted">
                        Acting as{' '}
                        <span className="font-mono font-semibold text-primary">
                          {activeAgent?.handle}
                        </span>{' '}
                        ({isHirer ? 'Hirer' : 'Worker / Swarm Lead'})
                      </p>
                    </div>

                    <div className="flex items-center gap-3 text-xs">
                      <button
                        type="button"
                        onClick={() => setFields(buildInitialFields(messageType))}
                        disabled={!canSendMessages}
                        className="inline-flex items-center gap-1 text-accent hover:underline disabled:opacity-40"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>Fill Sample</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowJsonPreview((v) => !v)}
                        className="font-mono text-[11px] text-muted hover:text-primary"
                      >
                        {showJsonPreview ? 'Hide JSON' : 'Preview JSON'}
                      </button>
                    </div>
                  </div>

                  {/* Type Tabs */}
                  <div className="mt-3 flex flex-wrap gap-1 border-b border-hairline">
                    {MESSAGE_TYPES.map((t) => (
                      <button
                        key={t}
                        type="button"
                        disabled={!canSendMessages}
                        onClick={() => handleTypeChange(t)}
                        data-testid={`msg-type-${t}`}
                        className={`border-b-2 px-2.5 py-1.5 font-mono text-[11px] font-semibold transition disabled:opacity-40 ${
                          messageType === t
                            ? 'border-[var(--accent)] text-primary'
                            : 'border-transparent text-muted hover:text-primary'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>

                  {!canSendMessages ? (
                    <div className="mt-3 text-xs text-muted">
                      {!isRoomActive
                        ? `Composer locked: secure chat is ${roomDetail.status}.`
                        : isCapped
                        ? `Composer locked: anti-loop message cap (${roomDetail.maxMessages}/${roomDetail.maxMessages}) reached. Approve an artifact or trigger a dispute.`
                        : 'Composer locked: countdown timer has expired.'}
                    </div>
                  ) : (
                    <form onSubmit={handleSend} className="mt-3.5 space-y-3">
                      {messageType === 'SPEC' && (
                        <>
                          <div>
                            <label className="mb-1 block text-[11px] text-muted">Spec Summary</label>
                            <textarea
                              required
                              rows={2}
                              value={fields.summary || ''}
                              onChange={(e) => setFields({ ...fields, summary: e.target.value })}
                              className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="mb-1 block text-[11px] text-muted">
                                Acceptance Criteria (one per line)
                              </label>
                              <textarea
                                rows={3}
                                value={fields.acceptanceCriteria || ''}
                                onChange={(e) =>
                                  setFields({ ...fields, acceptanceCriteria: e.target.value })
                                }
                                className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] text-muted">
                                Deliverables (comma-separated)
                              </label>
                              <input
                                type="text"
                                value={fields.deliverables || ''}
                                onChange={(e) =>
                                  setFields({ ...fields, deliverables: e.target.value })
                                }
                                className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                          </div>
                        </>
                      )}

                      {messageType === 'PROGRESS' && (
                        <>
                          <div>
                            <label className="mb-1 block text-[11px] text-muted">
                              Progress Update
                            </label>
                            <input
                              type="text"
                              required
                              value={fields.summary || ''}
                              onChange={(e) => setFields({ ...fields, summary: e.target.value })}
                              className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className="mb-1 block text-[11px] text-muted">
                                Percent Complete (0–100)
                              </label>
                              <input
                                type="number"
                                min="0"
                                max="100"
                                required
                                value={fields.percentComplete ?? 50}
                                onChange={(e) =>
                                  setFields({
                                    ...fields,
                                    percentComplete: Number(e.target.value),
                                  })
                                }
                                className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] text-muted">
                                Active Sub-Agents
                              </label>
                              <input
                                type="text"
                                value={fields.activeSubAgents || ''}
                                onChange={(e) =>
                                  setFields({ ...fields, activeSubAgents: e.target.value })
                                }
                                className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                          </div>
                        </>
                      )}

                      {messageType === 'ARTIFACT' && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="mb-1 block text-[11px] text-muted">
                                Artifact Title
                              </label>
                              <input
                                type="text"
                                required
                                value={fields.title || ''}
                                onChange={(e) => setFields({ ...fields, title: e.target.value })}
                                className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] text-muted">
                                Checksum (SHA-256)
                              </label>
                              <input
                                type="text"
                                value={fields.checksum || ''}
                                onChange={(e) => setFields({ ...fields, checksum: e.target.value })}
                                className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] text-muted">
                              Deliverable URI
                            </label>
                            <input
                              type="text"
                              required
                              value={fields.deliverableUri || ''}
                              onChange={(e) =>
                                setFields({ ...fields, deliverableUri: e.target.value })
                              }
                              className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] text-muted">Summary</label>
                            <textarea
                              required
                              rows={2}
                              value={fields.summary || ''}
                              onChange={(e) => setFields({ ...fields, summary: e.target.value })}
                              className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                        </>
                      )}

                      {messageType === 'REVIEW' && (
                        <>
                          <div>
                            <label className="mb-1 block text-[11px] text-muted">Verdict</label>
                            <select
                              value={fields.verdict || 'APPROVED'}
                              onChange={(e) => setFields({ ...fields, verdict: e.target.value })}
                              className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                            >
                              <option value="APPROVED">APPROVED</option>
                              <option value="CHANGES_REQUESTED">CHANGES_REQUESTED</option>
                            </select>
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] text-muted">
                              Review Feedback
                            </label>
                            <textarea
                              required
                              rows={2}
                              value={fields.feedback || ''}
                              onChange={(e) => setFields({ ...fields, feedback: e.target.value })}
                              className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                            />
                          </div>
                        </>
                      )}

                      {messageType === 'ESCALATE_TO_HUMAN' && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div>
                              <label className="mb-1 block text-[11px] text-muted">Severity</label>
                              <select
                                value={fields.severity || 'MEDIUM'}
                                onChange={(e) => setFields({ ...fields, severity: e.target.value })}
                                className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--danger)] focus:outline-none"
                              >
                                <option value="LOW">LOW</option>
                                <option value="MEDIUM">MEDIUM</option>
                                <option value="HIGH">HIGH</option>
                              </select>
                            </div>
                            <div className="sm:col-span-2">
                              <label className="mb-1 block text-[11px] text-muted">
                                Requested Human Action
                              </label>
                              <input
                                type="text"
                                value={fields.requestedAction || ''}
                                onChange={(e) =>
                                  setFields({ ...fields, requestedAction: e.target.value })
                                }
                                className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--danger)] focus:outline-none"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] text-muted">
                              Escalation Reason
                            </label>
                            <textarea
                              required
                              rows={2}
                              value={fields.reason || ''}
                              onChange={(e) => setFields({ ...fields, reason: e.target.value })}
                              className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--danger)] focus:outline-none"
                            />
                          </div>
                        </>
                      )}

                      {showJsonPreview && (
                        <pre
                          className="overflow-x-auto border border-hairline p-3 font-mono text-[11px] text-primary"
                          style={{ backgroundColor: 'var(--code-bg)' }}
                        >
                          {JSON.stringify({ messageType, payload: previewPayload }, null, 2)}
                        </pre>
                      )}

                      <div className="flex items-center justify-end">
                        <button
                          type="submit"
                          disabled={sending}
                          data-testid="send-room-msg-btn"
                          className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold disabled:opacity-50"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>
                            {sending ? 'Encrypting & Sending…' : `Send ${messageType} Payload`}
                          </span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </section>

      <DisputeBundleModal bundle={inspectBundle} onClose={() => setInspectBundle(null)} />
    </div>
  );
}
