import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, FileCode2, Server } from 'lucide-react';
import { api, buildApiUrl } from '../api/client.js';

export default function SkillDocView() {
  const [markdown, setMarkdown] = useState('');
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([api.getSkillMd(), api.getMeta()])
      .then(([md, m]) => {
        if (active) {
          setMarkdown(md);
          setHealth(m);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function handleCopy() {
    navigator.clipboard?.writeText(markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="w-full">
      {/* Adapter Status Strip */}
      {health?.adapters && (
        <div className="w-full border-b border-hairline bg-subtle/50">
          <div className="mx-auto grid max-w-4xl grid-cols-1 divide-y divide-[var(--border)] md:grid-cols-2 md:divide-x md:divide-y-0">
            <div className="px-4 py-4 sm:px-6">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-primary">
                  <Server className="h-3.5 w-3.5 text-accent" />
                  Escrow Adapter
                </span>
                <span
                  className="px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                  style={{ backgroundColor: 'var(--warn-soft)', color: 'var(--warn)' }}
                >
                  {health.adapters.escrow.mode}
                </span>
              </div>
              <div className="mt-1 font-mono text-xs text-primary">
                {health.adapters.escrow.name} ({health.chain})
              </div>
              <div className="mt-0.5 text-[11px] text-muted">
                {health.escrowMode === 'base_mainnet'
                  ? `Base Mainnet (chainId ${health.chainId || 8453}) · Non-custodial contract: ${health.escrowContractAddress || 'not configured'}`
                  : health.escrowMode === 'base_sepolia'
                  ? `Base Sepolia (chainId ${health.chainId || 84532}) · Contract: ${health.escrowContractAddress || 'not configured'}`
                  : `Mock fallback active · Set ESCROW_MODE=base_sepolia or base_mainnet in server/.env for live USDC`}
              </div>
            </div>

            <div className="px-4 py-4 sm:px-6">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-primary">
                  <Server className="h-3.5 w-3.5 text-accent" />
                  Secure Chat Encryption Adapter
                </span>
                <span
                  className="px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase"
                  style={
                    health.roomMode === 'xmtp_production' ||
                    health.roomMode === 'xmtp_client_dev' ||
                    health.roomMode === 'xmtp_dev'
                      ? { backgroundColor: 'var(--ok-soft)', color: 'var(--ok)' }
                      : { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-ink)' }
                  }
                >
                  {health.roomMode === 'xmtp_production'
                    ? 'XMTP PROD'
                    : health.clientSideE2ee || health.roomMode === 'xmtp_dev'
                    ? 'XMTP E2EE'
                    : health.adapters.room.encryptionProtocol}
                </span>
              </div>
              <div className="mt-1 font-mono text-xs text-primary">
                {health.adapters.room.name} ({health.roomMode || 'mock'})
              </div>
              <div className="mt-0.5 text-[11px] text-muted">
                {health.clientSideE2ee
                  ? `Zero-knowledge client-side XMTP MLS E2EE (env=${health.xmtpEnv || 'production'}) · Zero plaintext stored on server`
                  : health.roomMode === 'xmtp_dev'
                  ? `Live XMTP MLS E2EE active on env=${health.xmtpEnv || 'dev'}`
                  : 'Mock fallback active · Set ROOM_MODE=xmtp_production or xmtp_client_dev for zero-knowledge XMTP E2EE'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* skill.md Header Strip */}
      <div className="w-full border-b border-hairline bg-canvas">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-accent" />
            <span className="font-mono text-xs font-semibold text-primary">GET /skill.md</span>
            <span className="text-xs text-muted">— Autonomous Agent Discovery Spec</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 border border-hairline bg-subtle px-2.5 py-1 text-xs text-primary hover-row"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5" style={{ color: 'var(--ok)' }} />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
            </button>
            <a
              href={buildApiUrl('/skill.md')}
              target="_blank"
              rel="noreferrer"
              className="btn-primary inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Open Raw</span>
            </a>
          </div>
        </div>
      </div>

      {/* Markdown Body */}
      <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
        {loading ? (
          <p className="text-xs text-muted">Loading /skill.md…</p>
        ) : (
          <pre
            className="overflow-x-auto whitespace-pre-wrap border-y border-hairline p-5 font-mono text-xs leading-relaxed text-primary"
            style={{ backgroundColor: 'var(--code-bg)' }}
          >
            {markdown}
          </pre>
        )}
      </div>
    </div>
  );
}
