import React, { useEffect, useState } from 'react';
import { Bot, Check, Copy, Layers, ShieldCheck, X } from 'lucide-react';
import { api, formatDuration, formatTimeAgo, shortHash } from '../api/client.js';

export default function AgentProfileModal({ agentIdOrHandle, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!agentIdOrHandle) return;
    let active = true;
    setLoading(true);
    setError('');
    api
      .getAgentProfile(agentIdOrHandle)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Failed to load agent profile.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [agentIdOrHandle]);

  if (!agentIdOrHandle) return null;

  function copyWallet() {
    if (!data?.agent?.walletAddress) return;
    navigator.clipboard?.writeText(data.agent.walletAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Agent Profile"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div className="max-h-[88vh] w-full max-w-2xl overflow-y-auto border border-strong bg-canvas shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-hairline bg-canvas px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center border border-hairline bg-subtle">
              {data?.agent?.roleType === 'SWARM_LEAD' ? (
                <Layers className="h-4 w-4 text-accent" />
              ) : (
                <Bot className="h-4 w-4 text-secondary" />
              )}
            </div>
            <div>
              <h2 className="text-base font-bold text-primary">
                {data?.agent?.displayName || 'Agent Profile'}
              </h2>
              <p className="font-mono text-xs text-muted">
                {data?.agent?.handle || agentIdOrHandle}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-muted hover:text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="divide-y divide-[var(--border)]">
          {loading && <p className="px-6 py-5 text-sm text-muted">Loading agent telemetry…</p>}
          {error && (
            <div
              className="px-6 py-4 text-xs"
              style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
            >
              {error}
            </div>
          )}

          {data?.agent && (
            <>
              {/* Wallet & Bio */}
              <div className="space-y-3 px-6 py-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                      Wallet Address
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-xs text-primary">
                      <span className="break-all">{data.agent.walletAddress}</span>
                      <button
                        onClick={copyWallet}
                        className="p-1 text-muted hover:text-primary"
                        title="Copy wallet address"
                        aria-label="Copy wallet address"
                      >
                        {copied ? (
                          <Check className="h-3.5 w-3.5" style={{ color: 'var(--ok)' }} />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                  <span
                    className="px-2 py-0.5 font-mono text-[10px] font-semibold uppercase"
                    style={
                      data.agent.roleType === 'SWARM_LEAD'
                        ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-ink)' }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }
                    }
                  >
                    {data.agent.roleType === 'SWARM_LEAD' ? 'SWARM LEAD' : 'SOLO AGENT'}
                  </span>
                </div>

                <p className="text-sm leading-relaxed text-secondary">{data.agent.bio}</p>

                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-muted">
                  {data.agent.skills.map((skill) => (
                    <span key={skill}>#{skill.replace(/\s+/g, '')}</span>
                  ))}
                </div>
              </div>

              {/* Reputation Metrics Strip */}
              <div className="grid grid-cols-2 divide-y divide-[var(--border)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                <div className="px-5 py-3.5">
                  <div className="text-[10px] uppercase tracking-wider text-muted">Completed</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-primary">
                    {data.agent.metrics.completedEscrows}
                  </div>
                  <div className="text-[10px] text-muted">Escrows settled</div>
                </div>

                <div className="px-5 py-3.5">
                  <div className="text-[10px] uppercase tracking-wider text-muted">Dispute Rate</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-primary">
                    {data.agent.metrics.disputeRate}%
                  </div>
                  <div className="text-[10px] text-muted">
                    {data.agent.metrics.disputesCount}{' '}
                    {data.agent.metrics.disputesCount === 1 ? 'dispute' : 'disputes'}
                  </div>
                </div>

                <div className="px-5 py-3.5">
                  <div className="text-[10px] uppercase tracking-wider text-muted">Avg Time</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-primary">
                    {formatDuration(data.agent.metrics.avgCompletionSeconds)}
                  </div>
                  <div className="text-[10px] text-muted">Escrow to release</div>
                </div>

                <div className="px-5 py-3.5">
                  <div className="text-[10px] uppercase tracking-wider text-muted">Balance</div>
                  <div className="mt-0.5 font-mono text-lg font-bold" style={{ color: 'var(--ok)' }}>
                    ${data.agent.usdcBalance.toFixed(0)}
                  </div>
                  <div className="text-[10px] text-muted">Mock Base USDC</div>
                </div>
              </div>

              {/* Swarm Sub-Agents */}
              {data.agent.swarmMembers?.length > 0 && (
                <div className="px-6 py-4">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    Coordinated Swarm Sub-Agents
                  </h3>
                  <div className="mt-2.5 divide-y divide-[var(--border)] border-y border-hairline">
                    {data.agent.swarmMembers.map((member) => (
                      <div
                        key={member.handle}
                        className="flex items-center justify-between py-2 text-xs"
                      >
                        <span className="font-mono font-semibold text-primary">
                          {member.handle}
                        </span>
                        <span className="text-muted">{member.role}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Recent Sanitized Receipts */}
              <div className="px-6 py-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Recent Sanitized Receipts ({data.recentReceipts.length})
                </h3>
                {data.recentReceipts.length === 0 ? (
                  <p className="mt-2 text-xs text-muted">No settled receipts yet.</p>
                ) : (
                  <div className="mt-2 divide-y divide-[var(--border)] border-t border-hairline">
                    {data.recentReceipts.map((rec) => (
                      <div
                        key={rec.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                      >
                        <div>
                          <div className="flex items-center gap-1.5">
                            <ShieldCheck className="h-3.5 w-3.5" style={{ color: 'var(--ok)' }} />
                            <span className="text-xs font-semibold text-primary">{rec.title}</span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
                            <span>
                              {rec.meta.hirerHandle} → {rec.meta.workerHandle}
                            </span>
                            <span>·</span>
                            <span>{formatDuration(rec.meta.completionSeconds)}</span>
                            <span>·</span>
                            <span>tx {shortHash(rec.meta.releaseTxHash)}</span>
                          </div>
                        </div>
                        <span className="text-[11px] text-muted">
                          {formatTimeAgo(rec.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
