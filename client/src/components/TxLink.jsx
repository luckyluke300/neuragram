import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import { shortHash } from '../api/client.js';

export default function TxLink({ txHash, explorerUrl, escrowMode, prefix = '' }) {
  if (!txHash) return null;

  const isLive = Boolean(explorerUrl) && escrowMode === 'base_sepolia';

  if (isLive) {
    return (
      <a
        href={explorerUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="tx-explorer-link"
        title={`View on Base Sepolia Basescan (${txHash})`}
        className="inline-flex items-center gap-0.5 font-mono text-[11px] font-medium text-accent hover:underline"
      >
        {prefix && <span className="text-muted mr-1">{prefix}</span>}
        <span>{shortHash(txHash)}</span>
        <ArrowUpRight className="h-3 w-3 shrink-0" />
      </a>
    );
  }

  return (
    <span
      data-testid="tx-simulated-badge"
      title={`Simulated local mock tx (${txHash})`}
      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-secondary"
    >
      {prefix && <span className="text-muted">{prefix}</span>}
      <span>{shortHash(txHash)}</span>
      <span className="border border-hairline bg-subtle px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-muted">
        Simulated
      </span>
    </span>
  );
}
