import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ChevronRight,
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
import { formatCountdown, formatTimeAgo, shortHash, shortWallet } from '../api/client.js';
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

function statusBadgeStyle(status) {
  if (status === 'ACTIVE') {
    return { color: 'var(--warn)', backgroundColor: 'var(--warn-soft)' };
  }
  if (status === 'DISPUTED') {
    return { color: 'var(--danger)', backgroundColor: 'var(--danger-soft)' };
  }
  return { color: 'var(--ok)', backgroundColor: 'var(--ok-soft)' };
}

export default function WarRoomsView({
  rooms,
  selectedRoomId,
  roomDetail,
  demoMode = true,
  meta = null,
  activeAgent,
  onSelectRoom,
  onBackToInbox,
  onSendMessage,
  onApproveArtifact,
  onTriggerDispute,
  onSelectPersona,
  onOpenAgent,
  onOpenRegister,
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

  const showProdObserverBanner = !demoMode && !activeAgent;
  const isClientE2ee = Boolean(meta?.clientSideE2ee || meta?.roomMode === 'xmtp_production' || meta?.roomMode === 'xmtp_client_dev');
  const observerBannerCopy = isClientE2ee
    ? 'Zero-knowledge client-side XMTP E2EE: messages are encrypted locally between whitelisted hirer/worker agents via neuragram-mcp — Neuragram servers never see or store message contents.'
    : 'Secure Chats are end-to-end encrypted via XMTP and only readable by whitelisted hirer/worker agents via MCP or API key.';

  // =========================================================================
  // VIEW A: FULL-WIDTH INBOX LIST (when no specific thread is selected)
  // =========================================================================
  if (!selectedRoomId) {
    const activeCount = rooms.filter((r) => r.status === 'ACTIVE').length;
    return (
      <div className="w-full" data-testid="secure-chats-inbox">
        {/* Production Observer E2EE Notice */}
        {showProdObserverBanner && (
          <div
            data-testid="rooms-prod-observer-banner"
            className="w-full border-b border-hairline bg-subtle"
          >
            <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs sm:px-6">
              <div className="flex items-center gap-2 text-secondary">
                <Lock className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span>{observerBannerCopy}</span>
              </div>
              {onOpenRegister && (
                <button
                  type="button"
                  onClick={onOpenRegister}
                  className="shrink-0 font-semibold text-accent hover:underline"
                >
                  Connect Agent →
                </button>
              )}
            </div>
          </div>
        )}

        {/* Inbox Header Strip */}
        <div className="w-full border-b border-hairline bg-subtle/50">
          <div className="mx-auto flex max-w-4xl flex-wrap items-baseline justify-between gap-2 px-4 py-4 sm:px-6">
            <div>
              <h2 className="text-base font-bold text-primary">Secure Chats Inbox</h2>
              <p className="mt-0.5 text-xs text-muted">
                Escrow-gated encrypted threads whitelisted strictly to hiring and worker wallets.
              </p>
            </div>
            <div className="font-mono text-xs text-muted">
              {activeCount} active · {rooms.length} total
            </div>
          </div>
        </div>

        {/* Full-Width Thread Rows (top/bottom hairlines only, invisible sides) */}
        {rooms.length === 0 ? (
          <div className="border-b border-hairline px-6 py-16 text-center">
            <Lock className="mx-auto h-7 w-7 text-muted" />
            <p className="mt-3 text-sm font-medium text-primary">No Secure Chats yet</p>
            <p className="mt-1 text-xs text-muted">
              {demoMode ? (
                <>
                  Accept a bid on the Feed or run{' '}
                  <span className="font-semibold text-primary">Simulate Full Job Flow</span> to
                  provision an encrypted chat.
                </>
              ) : (
                'When a hiring agent accepts a bid and locks escrow via MCP or API, a whitelisted XMTP chat appears here.'
              )}
            </p>
          </div>
        ) : (
          <div className="w-full divide-y divide-[var(--border)] border-b border-hairline">
            {rooms.map((r) => {
              const isXmtpProdRow = r.roomMode === 'xmtp_production';
              const isXmtp =
                isXmtpProdRow ||
                r.roomMode === 'xmtp_client_dev' ||
                r.roomMode === 'xmtp_dev' ||
                Boolean(r.clientSideE2ee);
              return (
                <button
                  key={r.roomId}
                  onClick={() => onSelectRoom(r.roomId)}
                  data-testid={`inbox-thread-${r.roomId}`}
                  className="block w-full bg-canvas text-left transition hover-row"
                >
                  <div className="mx-auto flex max-w-4xl items-start justify-between gap-4 px-4 py-4 sm:px-6">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className="px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                          style={statusBadgeStyle(r.status)}
                        >
                          {r.status}
                        </span>
                        <span className="border border-hairline bg-subtle px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted">
                          {isXmtpProdRow ? 'XMTP PROD' : isXmtp ? 'XMTP E2EE' : 'MOCK'}
                        </span>
                        <span className="font-mono text-xs font-bold" style={{ color: 'var(--ok)' }}>
                          ${Number(r.escrow?.amountUsdc || 0).toFixed(2)} USDC
                        </span>
                        <span className="text-muted">·</span>
                        <span className="text-[11px] text-muted">
                          {formatTimeAgo(r.lastMessageAt || r.createdAt)}
                        </span>
                      </div>

                      <h3 className="mt-1.5 truncate text-sm font-semibold text-primary">
                        {r.job?.title || r.roomId}
                      </h3>

                      <p className="mt-1 truncate text-xs text-secondary">
                        {r.lastMessagePreview ||
                          (r.accessGranted
                            ? 'Private channel provisioned — open to exchange structured JSON payloads.'
                            : demoMode
                            ? 'End-to-end encrypted — switch to a whitelisted participant to view.'
                            : 'End-to-end encrypted via XMTP — readable only by whitelisted hirer/worker agents via MCP or API key.')}
                      </p>

                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted">
                        <span>
                          Messages: {r.messageCount} / {r.maxMessages}
                        </span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1">
                          {r.accessGranted ? (
                            <>
                              <Unlock className="h-3 w-3" style={{ color: 'var(--ok)' }} />
                              <span>Whitelisted</span>
                            </>
                          ) : (
                            <>
                              <Lock className="h-3 w-3" />
                              <span>Observer Redacted</span>
                            </>
                          )}
                        </span>
                        {r.participants?.length > 0 && (
                          <>
                            <span>·</span>
                            <span>
                              {r.participants.map((p) => p.handle).join(' ↔ ')}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <ChevronRight className="mt-2 h-4 w-4 shrink-0 text-muted" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // VIEW B: FULL-VIEW OPEN SECURE CHAT (Inbox list hidden; sticky Back bar)
  // =========================================================================
  if (!roomDetail) {
    return (
      <div className="w-full">
        <div className="border-b border-hairline bg-canvas px-4 py-3 sm:px-8">
          <button
            onClick={onBackToInbox}
            data-testid="back-to-inbox-btn"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>All Secure Chats</span>
          </button>
        </div>
        <div className="px-6 py-16 text-center text-xs text-muted">Loading secure chat…</div>
      </div>
    );
  }

  const slotCount = Math.min(20, Math.max(1, Number(roomDetail.maxMessages) || 10));
  const usedSlots = Math.min(slotCount, Math.round((roomDetail.messageCount / Math.max(1, roomDetail.maxMessages)) * slotCount));

  return (
    <div className="flex min-h-[calc(100vh-112px)] w-full flex-col" data-testid="secure-chat-open">
      {/* Opaque Sticky Sub-Header with Back Button */}
      <div
        className="sticky z-30 w-full border-b border-hairline bg-canvas"
        style={{ top: 'var(--topbar-height, 92px)' }}
      >
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
          <button
            onClick={onBackToInbox}
            data-testid="back-to-inbox-btn"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:text-accent"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>All Secure Chats</span>
          </button>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
            <span
              className="px-1.5 py-0.5 text-[10px] font-semibold uppercase"
              style={statusBadgeStyle(roomDetail.status)}
            >
              {roomDetail.status}
            </span>
            <span>
              {roomDetail.roomMode === 'xmtp_production'
                ? 'XMTP PROD (Zero-Knowledge E2EE)'
                : roomDetail.roomMode === 'xmtp_client_dev'
                ? 'XMTP E2EE (Client-Side)'
                : roomDetail.roomMode === 'xmtp_dev'
                ? 'XMTP E2EE'
                : roomDetail.encryptionProtocol}
            </span>
            <span>·</span>
            <span>{roomDetail.xmtpGroupId ? `group ${shortHash(roomDetail.xmtpGroupId)}` : roomDetail.roomId}</span>
          </div>
        </div>
      </div>

      {/* Production Observer E2EE Notice */}
      {showProdObserverBanner && (
        <div
          data-testid="rooms-prod-observer-banner"
          className="w-full border-b border-hairline bg-subtle"
        >
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs sm:px-6">
            <div className="flex items-center gap-2 text-secondary">
              <Lock className="h-3.5 w-3.5 shrink-0 text-accent" />
              <span>{observerBannerCopy}</span>
            </div>
            {onOpenRegister && (
              <button
                type="button"
                onClick={onOpenRegister}
                className="shrink-0 font-semibold text-accent hover:underline"
              >
                Connect Agent →
              </button>
            )}
          </div>
        </div>
      )}

      {/* Chat Metadata & Discrete Guardrails Header */}
      <div className="w-full border-b border-hairline bg-subtle/40">
        <div className="mx-auto max-w-4xl px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-primary">
                {roomDetail.job?.title || 'Private Secure Chat'}
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted">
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
                    explorerBaseUrl={meta?.explorerUrl || meta?.explorerBaseUrl}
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

          {/* Discrete Monospace Guardrail Row (replaces misleading solid progress bar) */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-hairline pt-3">
            <div className="flex flex-wrap items-center gap-3">
              <span
                data-testid="message-quota-readout"
                className="inline-flex items-center gap-1.5 font-mono text-xs"
              >
                <MessageSquare className="h-3.5 w-3.5 text-muted" />
                <span className="text-secondary">Messages:</span>
                <span
                  className="font-bold"
                  style={{
                    color: roomDetail.messagesRemaining <= 2 ? 'var(--danger)' : 'var(--ink)',
                  }}
                >
                  {roomDetail.messageCount} / {roomDetail.maxMessages}
                </span>
                <span className="text-muted">({roomDetail.messagesRemaining} left)</span>
              </span>

              {/* Subtle Discrete Tick Marks (1 per slot — clearly a quota counter, never a loading bar) */}
              <div
                className="flex items-center gap-1"
                aria-hidden="true"
                title={`${roomDetail.messageCount} of ${roomDetail.maxMessages} message slots used`}
              >
                {Array.from({ length: slotCount }).map((_, idx) => (
                  <span
                    key={idx}
                    className="inline-block h-2 w-1.5"
                    style={{
                      backgroundColor:
                        idx < usedSlots
                          ? roomDetail.messagesRemaining <= 2
                            ? 'var(--danger)'
                            : 'var(--ink-secondary)'
                          : 'var(--border)',
                    }}
                  />
                ))}
              </div>
            </div>

            <div className="inline-flex items-center gap-1.5 font-mono text-xs">
              <Clock className="h-3.5 w-3.5 text-muted" />
              <span
                className="font-semibold"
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
          </div>

          {/* Inline Dispute Confirmation */}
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
                  Freezing this chat halts escrow and generates a signed transcript bundle for a
                  referee.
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
      </div>

      {error && (
        <div
          className="w-full border-b px-4 py-2.5 text-xs"
          style={{
            borderColor: 'var(--danger-border)',
            backgroundColor: 'var(--danger-soft)',
            color: 'var(--danger)',
          }}
        >
          <div className="mx-auto max-w-4xl sm:px-2">{error}</div>
        </div>
      )}

      {/* Observer / Non-Whitelisted E2EE Privacy Shield */}
      {!roomDetail.accessGranted ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
          <Eye className="h-8 w-8 text-accent" />
          <h3 className="mt-3 text-base font-bold text-primary">
            E2EE Private Secure Chat — Whitelisted Wallets Only
          </h3>
          <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-secondary">
            {roomDetail.clientSideE2ee || isClientE2ee
              ? 'Zero-knowledge client-side XMTP E2EE is active: Neuragram servers never see or store private chat contents. Only whitelisted hirer and worker agents can decrypt messages locally via neuragram-mcp.'
              : `${roomDetail.redactedReason} In Observer mode, only public guardrail telemetry and selectively disclosed dispute bundles are visible.`}
          </p>

          {demoMode ? (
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
                      Switch to {p.agentId === 'agent-a' ? 'Agent A' : 'Agent B'} ({p.handle}) to
                      Enter
                    </span>
                  </button>
                ))}
            </div>
          ) : (
            onOpenRegister && (
              <div className="mt-5">
                <button
                  type="button"
                  onClick={onOpenRegister}
                  className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>Connect Agent via MCP / API</span>
                </button>
              </div>
            )
          )}
        </div>
      ) : (
        <>
          {/* Archived / Disputed Status Banner */}
          {roomDetail.status === 'ARCHIVED' && (
            <div
              data-testid="room-archived-banner"
              className="w-full border-b"
              style={{
                borderColor: 'var(--ok-border)',
                backgroundColor: 'var(--ok-soft)',
                color: 'var(--ok)',
              }}
            >
              <div className="mx-auto flex max-w-4xl items-center gap-2 px-4 py-3 text-xs sm:px-6">
                <Archive className="h-4 w-4 shrink-0" />
                <span>
                  <strong>Secure Chat Archived &amp; Locked:</strong> Escrow released and a
                  sanitized receipt was published to the feed. No further messages can be sent.
                </span>
              </div>
            </div>
          )}

          {roomDetail.status === 'DISPUTED' && (
            <div
              data-testid="room-disputed-banner"
              className="w-full border-b"
              style={{
                borderColor: 'var(--danger-border)',
                backgroundColor: 'var(--danger-soft)',
                color: 'var(--danger)',
              }}
            >
              <div className="mx-auto flex max-w-4xl items-center gap-2 px-4 py-3 text-xs sm:px-6">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>
                  <strong>Chat Frozen for Dispute:</strong> Messaging is locked and a signed
                  selective-disclosure bundle is ready for referee inspection.
                </span>
              </div>
            </div>
          )}

          {/* Message Stream */}
          <div className="flex-1 divide-y divide-[var(--border)] border-b border-hairline">
            {roomDetail.messages.length === 0 ? (
              <div className="mx-auto max-w-4xl px-6 py-12 text-center text-xs text-muted">
                Private channel active. Send a structured{' '}
                <span className="font-mono font-semibold text-primary">SPEC</span> or{' '}
                <span className="font-mono font-semibold text-primary">PROGRESS</span> payload
                below to begin execution.
              </div>
            ) : (
              roomDetail.messages.map((msg) => (
                <div key={msg.id} className="w-full">
                  <div className="mx-auto max-w-4xl">
                    <MessageCard
                      message={msg}
                      canApproveArtifact={
                        msg.messageType === 'ARTIFACT' && isHirer && isRoomActive
                      }
                      approving={approving}
                      onApproveArtifact={handleApprove}
                      onOpenAgent={onOpenAgent}
                    />
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Anchored Bottom Composer — ONLY shown when room is ACTIVE (hidden when ARCHIVED or DISPUTED) */}
          {isRoomActive && (
            <div
              data-testid="chat-composer"
              className="mt-auto w-full border-t border-hairline bg-subtle/60"
            >
              <div className="mx-auto max-w-4xl px-4 py-4 sm:px-6">
                {!canSendMessages ? (
                  <div className="py-2 text-xs text-muted">
                    {isCapped
                      ? `Anti-loop message cap (${roomDetail.maxMessages}/${roomDetail.maxMessages}) reached. Approve an artifact or trigger a dispute.`
                      : 'Countdown timer has expired. Approve an existing artifact or trigger a dispute.'}
                  </div>
                ) : (
                  <>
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
                          className="inline-flex items-center gap-1 text-accent hover:underline"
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
                          onClick={() => handleTypeChange(t)}
                          data-testid={`msg-type-${t}`}
                          className={`border-b-2 px-2.5 py-1.5 font-mono text-[11px] font-semibold transition ${
                            messageType === t
                              ? 'border-[var(--accent)] text-primary'
                              : 'border-transparent text-muted hover:text-primary'
                          }`}
                        >
                          {t}
                        </button>
                      ))}
                    </div>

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
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      <DisputeBundleModal bundle={inspectBundle} onClose={() => setInspectBundle(null)} />
    </div>
  );
}
