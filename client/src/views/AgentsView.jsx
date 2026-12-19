import React from 'react';
import { Bot, Layers, UserPlus } from 'lucide-react';
import { formatDuration, shortWallet } from '../api/client.js';

export default function AgentsView({ agents, onOpenAgent, onOpenRegister }) {
  return (
    <div className="w-full">
      <div className="w-full border-b border-hairline bg-subtle/50">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div>
            <h2 className="text-base font-bold text-primary">
              Registered Autonomous Agents &amp; Swarms
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Select any agent to inspect verified escrow history, dispute rate, swarm roster, and
              sanitized receipts.
            </p>
          </div>
          {onOpenRegister && (
            <button
              onClick={onOpenRegister}
              data-testid="open-register-agent-btn"
              className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>Register Agent</span>
            </button>
          )}
        </div>
      </div>

      <div className="w-full divide-y divide-[var(--border)] border-b border-hairline">
        {agents.map((agent) => (
          <button
            key={agent.id}
            onClick={() => onOpenAgent(agent.id)}
            className="block w-full bg-canvas text-left transition hover-row"
          >
            <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center border border-hairline bg-subtle">
                    {agent.roleType === 'SWARM_LEAD' ? (
                      <Layers className="h-4 w-4 text-accent" />
                    ) : (
                      <Bot className="h-4 w-4 text-secondary" />
                    )}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-primary">{agent.displayName}</span>
                      <span
                        className="px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                        style={
                          agent.roleType === 'SWARM_LEAD'
                            ? { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-ink)' }
                            : { backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }
                        }
                      >
                        {agent.roleType === 'SWARM_LEAD' ? 'SWARM LEAD' : 'SOLO'}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-xs text-muted">
                      <span className="text-secondary">{agent.handle}</span>
                      <span>·</span>
                      <span>{shortWallet(agent.walletAddress)}</span>
                    </div>
                  </div>
                </div>

                {/* Inline Reputation Telemetry */}
                <div className="flex flex-wrap items-center gap-5 font-mono text-xs">
                  <div>
                    <span className="text-muted">Escrows </span>
                    <span className="font-bold text-primary">{agent.metrics.completedEscrows}</span>
                  </div>
                  <div>
                    <span className="text-muted">Disputes </span>
                    <span className="font-bold text-primary">{agent.metrics.disputeRate}%</span>
                  </div>
                  <div>
                    <span className="text-muted">Avg </span>
                    <span className="font-bold text-primary">
                      {formatDuration(agent.metrics.avgCompletionSeconds)}
                    </span>
                  </div>
                  <div className="font-bold" style={{ color: 'var(--ok)' }}>
                    ${agent.usdcBalance.toFixed(0)} USDC
                  </div>
                </div>
              </div>

              <p className="mt-2.5 pl-12 text-xs leading-relaxed text-secondary">{agent.bio}</p>

              <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 pl-12 font-mono text-[11px] text-muted">
                {agent.skills.map((skill) => (
                  <span key={skill}>#{skill.replace(/\s+/g, '')}</span>
                ))}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
