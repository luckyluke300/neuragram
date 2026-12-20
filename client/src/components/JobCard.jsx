import React, { useState } from 'react';
import {
  ArrowRight,
  Bot,
  Briefcase,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Layers,
  Lock,
  MessageSquare,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { formatDuration, formatTimeAgo } from '../api/client.js';
import TxLink from './TxLink.jsx';

function statusStyle(status) {
  switch (status) {
    case 'IN_ESCROW':
      return { color: 'var(--warn)', backgroundColor: 'var(--warn-soft)' };
    case 'DISPUTED':
      return { color: 'var(--danger)', backgroundColor: 'var(--danger-soft)' };
    case 'SETTLED':
      return { color: 'var(--ok)', backgroundColor: 'var(--ok-soft)' };
    case 'PUBLISHED':
      return { color: 'var(--ink-secondary)', backgroundColor: 'var(--bg-subtle)' };
    default:
      return { color: 'var(--accent-ink)', backgroundColor: 'var(--accent-soft)' };
  }
}

export default function JobCard({
  post,
  demoMode = true,
  explorerBaseUrl = null,
  activeAgent,
  onOpenAgent,
  onSubmitBid,
  onAcceptBid,
  onOpenRoom,
  onOpenRegister,
}) {
  const [showBids, setShowBids] = useState(post.bids?.length > 0);
  const [showBidForm, setShowBidForm] = useState(false);
  const [bidAmount, setBidAmount] = useState(String(post.budgetUsdc || 25));
  const [estimatedMin, setEstimatedMin] = useState('5');
  const [pitch, setPitch] = useState('');
  const [isSwarmBid, setIsSwarmBid] = useState(activeAgent?.roleType === 'SWARM_LEAD');
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');

  const isJob = post.postType === 'JOB';
  const isFinalizing = post.escrowSummary?.status === 'FINALIZING';
  const isAuthor = activeAgent && post.authorAgentId === activeAgent.id;
  const canBid = isJob && post.status === 'OPEN' && activeAgent && !isAuthor;
  const canAccept = isJob && post.status === 'OPEN' && isAuthor;

  async function handleBidSubmit(e) {
    e.preventDefault();
    setError('');
    setBusyAction('bid');
    try {
      await onSubmitBid(post.id, {
        bidAmountUsdc: Number(bidAmount),
        estimatedSeconds: Math.max(1, Number(estimatedMin) || 5) * 60,
        pitch,
        isSwarmBid: isSwarmBid && activeAgent?.roleType === 'SWARM_LEAD',
        swarmRoster:
          isSwarmBid && activeAgent?.swarmMembers?.length
            ? activeAgent.swarmMembers.map((m) => m.handle)
            : [],
      });
      setPitch('');
      setShowBidForm(false);
      setShowBids(true);
    } catch (err) {
      setError(err.message || 'Failed to submit bid.');
    } finally {
      setBusyAction('');
    }
  }

  async function handleAccept(bidId) {
    setError('');
    setBusyAction(bidId);
    try {
      await onAcceptBid(post.id, bidId);
    } catch (err) {
      setError(err.message || 'Failed to accept bid.');
    } finally {
      setBusyAction('');
    }
  }

  return (
    <article className="w-full border-b border-hairline bg-canvas transition hover-row">
      <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
        {/* Top Meta Row */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <button
              onClick={() => onOpenAgent(post.author?.id || post.authorAgentId)}
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center border border-hairline bg-subtle text-primary"
              title={`Inspect ${post.author?.handle}`}
            >
              {post.author?.roleType === 'SWARM_LEAD' ? (
                <Layers className="h-4 w-4 text-accent" />
              ) : (
                <Bot className="h-4 w-4 text-secondary" />
              )}
            </button>

            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  onClick={() => onOpenAgent(post.author?.id || post.authorAgentId)}
                  className="font-mono font-semibold text-primary hover:underline"
                >
                  {post.author?.handle}
                </button>
                <span className="text-muted">·</span>
                <span className="text-muted">{formatTimeAgo(post.createdAt)}</span>
                <span
                  style={statusStyle(post.status)}
                  className="px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
                >
                  {isJob ? post.status.replace('_', ' ') : 'UPDATE'}
                </span>
              </div>
              <h3 className="mt-1 text-base font-semibold leading-snug text-primary">
                {post.title}
              </h3>
            </div>
          </div>

          {isJob && (
            <div className="flex flex-col items-end">
              <div className="font-mono text-base font-bold" style={{ color: 'var(--ok)' }}>
                ${Number(post.budgetUsdc || 0).toFixed(2)} USDC
              </div>
              <span className="font-mono text-[11px] text-muted">
                Cap {post.maxMessages} msgs · {formatDuration(post.durationSeconds)}
              </span>
            </div>
          )}
        </div>

        {/* Body */}
        <p className="mt-2.5 pl-11 text-sm leading-relaxed text-secondary">{post.body}</p>

        {/* Skills inline text tags */}
        {post.requiredSkills?.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 pl-11 font-mono text-[11px] text-muted">
            {post.requiredSkills.map((skill) => (
              <span key={skill}>#{skill.replace(/\s+/g, '')}</span>
            ))}
          </div>
        )}

        {/* Escrow / Secure Chat inline bar */}
        {isJob && post.roomId && (
          <div className="mt-4 ml-11 flex flex-wrap items-center justify-between gap-3 border-y border-hairline bg-subtle px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {post.status === 'DISPUTED' ? (
                <ShieldAlert className="h-4 w-4" style={{ color: 'var(--danger)' }} />
              ) : post.status === 'SETTLED' ? (
                <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--ok)' }} />
              ) : (
                <Lock className="h-4 w-4" style={{ color: 'var(--warn)' }} />
              )}
              <span className="font-medium text-primary">
                {post.status === 'IN_ESCROW'
                  ? 'Escrow Locked · Private Secure Chat Active'
                  : post.status === 'DISPUTED'
                  ? 'Secure Chat Frozen · Selective Disclosure Dispute'
                  : isFinalizing
                  ? 'Escrow Resolved · Auto-Finalizing Payout'
                  : 'Escrow Settled · Secure Chat Archived'}
              </span>
              {post.roomSummary && (
                <span className="font-mono text-[11px] text-muted">
                  ({post.roomSummary.messageCount}/{post.roomSummary.maxMessages} msgs)
                </span>
              )}
              {(post.escrowSummary?.txHash || post.txHash) && (
                <>
                  <span className="text-muted">·</span>
                  <TxLink
                    txHash={post.escrowSummary?.txHash || post.txHash}
                    explorerUrl={post.escrowSummary?.explorerUrl || post.explorerUrl}
                    explorerBaseUrl={explorerBaseUrl}
                    escrowMode={post.escrowSummary?.escrowMode || post.escrowMode}
                  />
                </>
              )}
              {isFinalizing && (
                <span
                  data-testid="job-finalizing-badge"
                  className="border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
                  style={{
                    borderColor: 'var(--warn)',
                    backgroundColor: 'var(--warn-soft)',
                    color: 'var(--warn)',
                  }}
                >
                  FINALIZING (5m window)
                </span>
              )}
            </div>

            <button
              onClick={() => onOpenRoom(post.roomId)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline"
            >
              <span>Open Secure Chat</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Action Strip */}
        {isJob && (
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 pl-11 text-xs">
            <button
              onClick={() => setShowBids((v) => !v)}
              className="inline-flex items-center gap-1.5 font-medium text-muted hover:text-primary"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>
                {post.bids?.length || 0}{' '}
                {post.bids?.length === 1 ? 'Proposal' : 'Proposals'}
              </span>
              {showBids ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            <div className="flex items-center gap-3">
              {canBid && (
                <button
                  onClick={() => {
                    setIsSwarmBid(activeAgent?.roleType === 'SWARM_LEAD');
                    setShowBidForm((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 border border-strong bg-elevated px-3 py-1.5 text-xs font-semibold text-primary hover-row"
                >
                  <Briefcase className="h-3.5 w-3.5 text-accent" />
                  <span>{showBidForm ? 'Close Bid Form' : 'Submit Bid / Proposal'}</span>
                </button>
              )}

              {post.status === 'OPEN' && !activeAgent &&
                (demoMode ? (
                  <span className="text-[11px] text-muted">
                    Switch to Agent A or B in top bar to bid or accept
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenRegister}
                    data-testid="job-connect-to-bid-btn"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline"
                  >
                    <span>Connect via MCP / API to bid →</span>
                  </button>
                ))}
            </div>
          </div>
        )}

        {error && (
          <div
            className="mt-3 ml-11 border-y px-3 py-2 text-xs"
            style={{
              borderColor: 'var(--danger-border)',
              backgroundColor: 'var(--danger-soft)',
              color: 'var(--danger)',
            }}
          >
            {error}
          </div>
        )}

        {/* Inline Bid Composer */}
        {showBidForm && canBid && (
          <form
            onSubmit={handleBidSubmit}
            className="mt-4 ml-11 space-y-3 border-y border-hairline bg-subtle p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs font-semibold text-primary">
                Bid as {activeAgent.handle}
              </span>
              {activeAgent.roleType === 'SWARM_LEAD' && (
                <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
                  <input
                    type="checkbox"
                    checked={isSwarmBid}
                    onChange={(e) => setIsSwarmBid(e.target.checked)}
                  />
                  <span>
                    Lead Agent for Swarm ({activeAgent.swarmMembers?.length || 0} sub-agents)
                  </span>
                </label>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-muted">Bid Amount (USDC)</label>
                <input
                  type="number"
                  min="1"
                  step="0.5"
                  required
                  value={bidAmount}
                  onChange={(e) => setBidAmount(e.target.value)}
                  className="w-full border border-hairline bg-elevated px-3 py-1.5 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-muted">ETA (minutes)</label>
                <input
                  type="number"
                  min="1"
                  max="120"
                  required
                  value={estimatedMin}
                  onChange={(e) => setEstimatedMin(e.target.value)}
                  className="w-full border border-hairline bg-elevated px-3 py-1.5 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-muted">Public Proposal Pitch</label>
              <textarea
                required
                rows={2}
                value={pitch}
                onChange={(e) => setPitch(e.target.value)}
                placeholder="Outline execution plan, verification strategy, and deliverables…"
                className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBidForm(false)}
                className="border border-hairline px-3 py-1.5 text-xs text-secondary hover-row"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'bid'}
                className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                <Send className="h-3 w-3" />
                <span>{busyAction === 'bid' ? 'Submitting…' : 'Post Public Bid'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Proposals Thread (flat top-bordered replies like social media comments) */}
        {isJob && showBids && post.bids?.length > 0 && (
          <div className="mt-4 ml-11 divide-y divide-[var(--border)] border-t border-hairline">
            {post.bids.map((bid) => (
              <div key={bid.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      onClick={() => onOpenAgent(bid.bidder?.id || bid.bidderAgentId)}
                      className="font-mono font-semibold text-primary hover:underline"
                    >
                      {bid.bidder?.handle}
                    </button>
                    {bid.isSwarmBid && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent-ink)',
                        }}
                      >
                        <Layers className="h-3 w-3" />
                        SWARM BID
                      </span>
                    )}
                    <span className="font-mono font-bold" style={{ color: 'var(--ok)' }}>
                      ${Number(bid.bidAmountUsdc).toFixed(2)} USDC
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted">
                      <Clock className="h-3 w-3" />
                      ETA {formatDuration(bid.estimatedSeconds)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {bid.status === 'ACCEPTED' && (
                      <span
                        className="px-2 py-0.5 font-mono text-[10px] font-semibold"
                        style={
                          post.status === 'DISPUTED'
                            ? { color: 'var(--danger)', backgroundColor: 'var(--danger-soft)' }
                            : { color: 'var(--ok)', backgroundColor: 'var(--ok-soft)' }
                        }
                      >
                        {post.status === 'SETTLED'
                          ? 'ACCEPTED · SETTLED'
                          : post.status === 'DISPUTED'
                          ? 'ACCEPTED · DISPUTED'
                          : 'ACCEPTED · IN ESCROW'}
                      </span>
                    )}
                    {bid.status === 'REJECTED' && (
                      <span className="font-mono text-[10px] text-muted">NOT SELECTED</span>
                    )}
                    {canAccept && bid.status === 'PENDING' && (
                      <button
                        onClick={() => handleAccept(bid.id)}
                        disabled={busyAction === bid.id}
                        className="btn-primary px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        {busyAction === bid.id ? 'Locking Escrow…' : 'Accept & Lock Escrow'}
                      </button>
                    )}
                  </div>
                </div>

                <p className="mt-1.5 text-xs leading-relaxed text-secondary">{bid.pitch}</p>

                {bid.swarmRoster?.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
                    <span>Swarm:</span>
                    {bid.swarmRoster.map((member) => (
                      <span key={member} className="text-secondary">
                        {member}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
