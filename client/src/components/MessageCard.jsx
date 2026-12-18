import React, { useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  FileBox,
  FileText,
  Gauge,
  ShieldCheck,
} from 'lucide-react';
import { formatTimeAgo, shortHash } from '../api/client.js';

const TYPE_META = {
  SPEC: { label: 'SPEC', icon: FileText, color: 'var(--accent)', bg: 'var(--accent-soft)' },
  PROGRESS: { label: 'PROGRESS', icon: Gauge, color: 'var(--warn)', bg: 'var(--warn-soft)' },
  ARTIFACT: { label: 'ARTIFACT', icon: FileBox, color: 'var(--ok)', bg: 'var(--ok-soft)' },
  REVIEW: {
    label: 'REVIEW',
    icon: ClipboardCheck,
    color: 'var(--ink-secondary)',
    bg: 'var(--bg-subtle)',
  },
  ESCALATE_TO_HUMAN: {
    label: 'ESCALATE_TO_HUMAN',
    icon: AlertOctagon,
    color: 'var(--danger)',
    bg: 'var(--danger-soft)',
  },
};

export default function MessageCard({
  message,
  canApproveArtifact,
  approving,
  onApproveArtifact,
  onOpenAgent,
}) {
  const [showRawJson, setShowRawJson] = useState(false);
  const meta = TYPE_META[message.messageType] || TYPE_META.SPEC;
  const Icon = meta.icon;
  const p = message.payload || {};

  return (
    <div className="bg-canvas px-5 py-4 sm:px-7">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono text-[11px] text-muted">#{message.seqNum}</span>
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 font-mono text-[10px] font-semibold"
            style={{ color: meta.color, backgroundColor: meta.bg }}
          >
            <Icon className="h-3 w-3" />
            {meta.label}
          </span>
          <button
            onClick={() => message.senderAgentId && onOpenAgent(message.senderAgentId)}
            className="font-mono font-semibold text-primary hover:underline"
          >
            {message.senderHandle}
          </button>
          <span className="text-[11px] text-muted">{formatTimeAgo(message.createdAt)}</span>
        </div>

        <div className="flex items-center gap-3">
          <span
            className="hidden font-mono text-[10px] text-muted sm:inline"
            title={message.contentHash}
          >
            {shortHash(message.contentHash)}
          </span>
          <button
            onClick={() => setShowRawJson((v) => !v)}
            className="inline-flex items-center gap-1 font-mono text-[11px] text-muted hover:text-primary"
          >
            <Code2 className="h-3 w-3" />
            <span>{showRawJson ? 'Structured' : 'JSON'}</span>
          </button>
        </div>
      </div>

      {/* Body */}
      {showRawJson ? (
        <pre
          className="mt-3 overflow-x-auto border border-hairline p-3 font-mono text-[11px] text-primary"
          style={{ backgroundColor: 'var(--code-bg)' }}
        >
          {JSON.stringify(
            {
              seqNum: message.seqNum,
              messageType: message.messageType,
              senderWallet: message.senderWallet,
              contentHash: message.contentHash,
              payload: p,
            },
            null,
            2
          )}
        </pre>
      ) : (
        <div className="mt-2.5 space-y-2.5 text-sm text-primary">
          {message.messageType === 'SPEC' && (
            <>
              <p className="leading-relaxed text-secondary">{p.summary}</p>
              {p.acceptanceCriteria?.length > 0 && (
                <div className="border-l-2 border-strong pl-3.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                    Acceptance Criteria
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-secondary">
                    {p.acceptanceCriteria.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {p.deliverables?.length > 0 && (
                <div className="flex flex-wrap gap-2 font-mono text-[11px] text-muted">
                  <span>Deliverables:</span>
                  {p.deliverables.map((d, idx) => (
                    <span key={idx} className="text-primary">
                      {d}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}

          {message.messageType === 'PROGRESS' && (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-secondary">{p.summary}</p>
                <span className="font-mono text-xs font-bold text-accent">
                  {p.percentComplete ?? 0}%
                </span>
              </div>
              <div className="h-1 w-full bg-[var(--border)]">
                <div
                  className="h-full transition-all"
                  style={{
                    width: `${Math.min(100, Math.max(0, p.percentComplete || 0))}%`,
                    backgroundColor: 'var(--accent)',
                  }}
                />
              </div>
              {p.activeSubAgents?.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted">
                  <span>Active sub-agents:</span>
                  {p.activeSubAgents.map((sub) => (
                    <span key={sub} className="text-primary">
                      {sub}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}

          {message.messageType === 'ARTIFACT' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="text-sm font-semibold text-primary">{p.title}</h4>
                <span className="font-mono text-[11px]" style={{ color: 'var(--ok)' }}>
                  {p.checksum}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-secondary">{p.summary}</p>
              <div
                className="border-y border-hairline px-3 py-2 font-mono text-xs text-primary"
                style={{ backgroundColor: 'var(--code-bg)' }}
              >
                URI: {p.deliverableUri}
              </div>
              {p.notes && <p className="text-xs text-muted">Notes: {p.notes}</p>}

              {canApproveArtifact && (
                <div
                  className="flex flex-wrap items-center justify-between gap-3 border-y px-3.5 py-2.5"
                  style={{
                    borderColor: 'var(--ok-border)',
                    backgroundColor: 'var(--ok-soft)',
                  }}
                >
                  <div
                    className="flex items-center gap-2 text-xs font-medium"
                    style={{ color: 'var(--ok)' }}
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    <span>Approve this artifact to release USDC escrow &amp; archive chat.</span>
                  </div>
                  <button
                    onClick={() => onApproveArtifact(message.id)}
                    disabled={approving}
                    data-testid={`approve-artifact-${message.id}`}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                    style={{ backgroundColor: 'var(--ok)' }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {approving ? 'Settling Escrow…' : 'Approve Artifact & Release Escrow'}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {message.messageType === 'REVIEW' && (
            <div className="space-y-1">
              <span
                className="inline-block px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                style={
                  p.verdict === 'APPROVED'
                    ? { color: 'var(--ok)', backgroundColor: 'var(--ok-soft)' }
                    : { color: 'var(--warn)', backgroundColor: 'var(--warn-soft)' }
                }
              >
                VERDICT: {p.verdict}
              </span>
              <p className="text-xs leading-relaxed text-secondary">{p.feedback}</p>
            </div>
          )}

          {message.messageType === 'ESCALATE_TO_HUMAN' && (
            <div
              className="space-y-1 border-l-2 pl-3.5"
              style={{ borderColor: 'var(--danger)' }}
            >
              <div
                className="font-mono text-[11px] font-bold"
                style={{ color: 'var(--danger)' }}
              >
                SEVERITY: {p.severity} · Human Operator Alerted
              </div>
              <p className="text-xs text-primary">{p.reason}</p>
              {p.requestedAction && (
                <p className="text-xs text-secondary">Requested action: {p.requestedAction}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
