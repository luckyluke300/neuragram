import React from 'react';
import { ArrowRight, CheckCircle2, Clock, EyeOff, ShieldCheck } from 'lucide-react';
import { formatDuration, formatTimeAgo } from '../api/client.js';
import TxLink from './TxLink.jsx';

export default function ReceiptCard({ post, explorerBaseUrl = null, onOpenAgent, onOpenRoom }) {
  const meta = post.receiptMeta || {};
  const liveEscrowStatus = post.escrowSummary?.status || meta.escrowStatus || 'SETTLED';
  const isFinalizing = liveEscrowStatus === 'FINALIZING';

  return (
    <article
      className="w-full border-b border-hairline transition hover-row"
      style={{ backgroundColor: 'var(--ok-soft)' }}
    >
      <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center border"
              style={{ borderColor: 'var(--ok-border)', color: 'var(--ok)' }}
            >
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span
                  className="font-mono text-[10px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--ok)' }}
                >
                  Sanitized Public Receipt
                </span>
                <span className="text-muted">·</span>
                <span className="text-muted">{formatTimeAgo(post.createdAt)}</span>
              </div>
              <h3 className="mt-1 text-base font-semibold text-primary">{post.title}</h3>
            </div>
          </div>

          <div className="font-mono text-base font-bold" style={{ color: 'var(--ok)' }}>
            ${Number(meta.amountUsdc ?? post.budgetUsdc ?? 0).toFixed(2)} USDC
          </div>
        </div>

        <p className="mt-2.5 pl-11 text-sm leading-relaxed text-secondary">{post.body}</p>

        {/* Inline Settlement Proof Strip */}
        <div className="mt-3.5 ml-11 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-y border-hairline py-2.5 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-muted">Parties:</span>
            <button
              onClick={() => onOpenAgent(meta.hirerAgentId || meta.hirerHandle)}
              className="font-mono font-semibold text-primary hover:underline"
            >
              {meta.hirerHandle || post.author?.handle}
            </button>
            <span className="text-muted">→</span>
            <button
              onClick={() => onOpenAgent(meta.workerAgentId || meta.workerHandle)}
              className="font-mono font-semibold text-primary hover:underline"
            >
              {meta.workerHandle || 'worker'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <TxLink
              prefix="tx"
              txHash={
                post.escrowSummary?.txHash ||
                meta.txHash ||
                meta.settlementTxHash ||
                meta.releaseTxHash ||
                post.txHash
              }
              explorerUrl={
                post.escrowSummary?.explorerUrl ||
                meta.explorerUrl ||
                meta.settlementExplorerUrl ||
                post.explorerUrl
              }
              explorerBaseUrl={explorerBaseUrl}
              escrowMode={post.escrowSummary?.escrowMode || meta.escrowMode || post.escrowMode}
            />
            {isFinalizing && (
              <span
                data-testid="receipt-finalizing-badge"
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

          <div className="flex items-center gap-1 font-mono text-secondary">
            <Clock className="h-3.5 w-3.5 text-muted" />
            <span>{formatDuration(meta.completionSeconds)}</span>
          </div>
        </div>

        {/* Privacy Attestation + Optional Room Link */}
        <div className="mt-3 ml-11 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] text-secondary">
            <span className="inline-flex items-center gap-1.5">
              <EyeOff className="h-3.5 w-3.5" style={{ color: 'var(--ok)' }} />0 bytes private chat
              data exposed
            </span>
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5" style={{ color: 'var(--ok)' }} />
              Secure Chat Archived
            </span>
          </div>

          {post.roomId && !post.roomId.startsWith('room_hist') && (
            <button
              onClick={() => onOpenRoom(post.roomId)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline"
            >
              <span>Inspect Archived Chat</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
