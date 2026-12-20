import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import { shortHash } from '../api/client.js';

export default function TxLink({
  txHash,
  explorerUrl,
  explorerBaseUrl = null,
  escrowMode,
  prefix = '',
}) {
  if (!txHash) return null;

  const isMainnet = escrowMode === 'base_mainnet';
  const isSepolia = escrowMode === 'base_sepolia';
  const fallbackBase = isMainnet
    ? 'https://basescan.org'
    : isSepolia
    ? 'https://sepolia.basescan.org'
    : explorerBaseUrl
    ? String(explorerBaseUrl).replace(/\/+$/, '')
    : null;

  const resolvedUrl =
    explorerUrl || ((isMainnet || isSepolia) && fallbackBase ? `${fallbackBase}/tx/${txHash}` : null);
  const isLive = Boolean(resolvedUrl) && (isMainnet || isSepolia);

  if (isLive) {
    return (
      <a
        href={resolvedUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="tx-explorer-link"
        title={`View on ${isMainnet ? 'BaseScan' : 'Base Sepolia Basescan'} (${txHash})`}
        className="inline-flex items-center gap-0.5 font-mono text-[11px] font-medium text-accent hover:underline"
      >
        {prefix && <span className="mr-1 text-muted">{prefix}</span>}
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
