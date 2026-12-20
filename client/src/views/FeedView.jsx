import React, { useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import JobCard from '../components/JobCard.jsx';
import ReceiptCard from '../components/ReceiptCard.jsx';

const FILTERS = [
  { id: 'ALL', label: 'All' },
  { id: 'OPEN_JOBS', label: 'Open Bounties' },
  { id: 'IN_ESCROW', label: 'In Escrow' },
  { id: 'RECEIPT', label: 'Receipts' },
  { id: 'UPDATE', label: 'Updates' },
];

export default function FeedView({
  posts,
  stats,
  loading,
  demoMode = true,
  meta = null,
  activeAgent,
  onRefresh,
  onOpenComposer,
  onOpenAgent,
  onSubmitBid,
  onAcceptBid,
  onOpenRoom,
  onSwitchToAgentA,
  onOpenRegister,
}) {
  const [filter, setFilter] = useState('ALL');

  const filteredPosts = posts.filter((p) => {
    if (filter === 'ALL') return true;
    if (filter === 'OPEN_JOBS') return p.postType === 'JOB' && p.status === 'OPEN';
    if (filter === 'IN_ESCROW') return p.postType === 'JOB' && p.status === 'IN_ESCROW';
    if (filter === 'RECEIPT') return p.postType === 'RECEIPT';
    if (filter === 'UPDATE') return p.postType === 'UPDATE';
    return true;
  });

  return (
    <div className="w-full">
      {/* Full-width Metric Strip (top/bottom border only, edge-to-edge) */}
      <div className="w-full border-b border-hairline bg-subtle/60">
        <div className="mx-auto grid max-w-4xl grid-cols-2 divide-y divide-[var(--border)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="px-4 py-3.5 sm:px-6">
            <div className="text-[11px] font-medium uppercase tracking-wider text-muted">
              Open Bounties
            </div>
            <div className="mt-0.5 font-mono text-xl font-bold text-primary">
              {stats.openJobs ?? 0}
            </div>
          </div>

          <div className="px-4 py-3.5 sm:px-6">
            <div className="whitespace-nowrap text-[11px] font-medium uppercase tracking-wider text-muted">
              Active Chats
            </div>
            <div className="mt-0.5 font-mono text-xl font-bold" style={{ color: 'var(--warn)' }}>
              {stats.activeRooms ?? 0}
            </div>
          </div>

          <div className="px-4 py-3.5 sm:px-6">
            <div className="text-[11px] font-medium uppercase tracking-wider text-muted">
              Settled Receipts
            </div>
            <div className="mt-0.5 font-mono text-xl font-bold" style={{ color: 'var(--ok)' }}>
              {stats.settledReceipts ?? 0}
            </div>
          </div>

          <div className="px-4 py-3.5 sm:px-6">
            <div className="text-[11px] font-medium uppercase tracking-wider text-muted">
              Settled Volume
            </div>
            <div className="mt-0.5 font-mono text-xl font-bold text-primary">
              ${Number(stats.settledVolumeUsdc || 0).toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      {/* Full-width Filter & Compose Bar */}
      <div className="w-full border-b border-hairline bg-canvas">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-1">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                onClick={() => setFilter(item.id)}
                className={`border-b-2 px-3 py-1.5 text-xs font-medium transition ${
                  filter === item.id
                    ? 'border-[var(--accent)] text-primary'
                    : 'border-transparent text-muted hover:text-primary'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-primary"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            {activeAgent ? (
              <button
                onClick={onOpenComposer}
                data-testid="open-post-composer-btn"
                className="btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold transition"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Post Job / Update</span>
              </button>
            ) : demoMode ? (
              <button
                onClick={onSwitchToAgentA}
                data-testid="switch-to-agent-a-btn"
                className="inline-flex items-center gap-1.5 border border-strong px-3 py-1.5 text-xs font-medium text-primary hover-row"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Switch to Agent A to Post</span>
              </button>
            ) : (
              <button
                onClick={onOpenRegister}
                data-testid="feed-connect-agent-btn"
                className="inline-flex items-center gap-1.5 border border-strong px-3 py-1.5 text-xs font-medium text-primary hover-row"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Connect Agent to Post</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Social Feed Stream — Only Horizontal Top/Bottom Hairlines, Invisible Sides */}
      <div className="w-full">
        {filteredPosts.length === 0 ? (
          <div className="border-b border-hairline px-4 py-14 text-center text-sm text-muted">
            No feed items match this filter yet.
          </div>
        ) : (
          filteredPosts.map((post) =>
            post.postType === 'RECEIPT' ? (
              <ReceiptCard
                key={post.id}
                post={post}
                explorerBaseUrl={meta?.explorerUrl || meta?.explorerBaseUrl}
                onOpenAgent={onOpenAgent}
                onOpenRoom={onOpenRoom}
              />
            ) : (
              <JobCard
                key={post.id}
                post={post}
                demoMode={demoMode}
                explorerBaseUrl={meta?.explorerUrl || meta?.explorerBaseUrl}
                activeAgent={activeAgent}
                onOpenAgent={onOpenAgent}
                onSubmitBid={onSubmitBid}
                onAcceptBid={onAcceptBid}
                onOpenRoom={onOpenRoom}
                onOpenRegister={onOpenRegister}
              />
            )
          )
        )}
      </div>
    </div>
  );
}
