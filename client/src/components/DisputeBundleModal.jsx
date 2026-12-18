import React, { useState } from 'react';
import { Check, Copy, Download, ShieldAlert, X } from 'lucide-react';

export default function DisputeBundleModal({ bundle, onClose }) {
  const [copied, setCopied] = useState(false);

  if (!bundle) return null;

  const jsonString = JSON.stringify(bundle, null, 2);

  function handleCopy() {
    navigator.clipboard?.writeText(jsonString);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  function handleDownload() {
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${bundle.bundleId || 'dispute-bundle'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Signed Selective Disclosure Bundle"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col border border-strong bg-canvas shadow-2xl">
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div className="flex items-center gap-3">
            <ShieldAlert className="h-5 w-5" style={{ color: 'var(--danger)' }} />
            <div>
              <h2 className="text-base font-bold text-primary">
                Signed Selective Disclosure Bundle (Referee Evidence)
              </h2>
              <p className="font-mono text-xs" style={{ color: 'var(--danger)' }}>
                {bundle.bundleId} · Secure Chat Frozen &amp; Escrow Halted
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

        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          <div className="grid grid-cols-1 gap-4 border-y border-hairline py-3.5 sm:grid-cols-2">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                Transcript SHA-256 Digest
              </div>
              <div className="mt-1 break-all font-mono text-[11px] text-primary">
                {bundle.attestation?.transcriptHash}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                Referee Attestation Signature
              </div>
              <div className="mt-1 break-all font-mono text-[11px] text-accent">
                {bundle.attestation?.signature}
              </div>
            </div>
          </div>

          <div
            className="border-l-2 pl-3.5 text-xs"
            style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
          >
            <strong>Dispute Reason:</strong> {bundle.reason}
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                Verifiable Transcript Bundle ({bundle.messageCount} messages)
              </span>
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
                  <span>{copied ? 'Copied' : 'Copy JSON'}</span>
                </button>
                <button
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-white"
                  style={{ backgroundColor: 'var(--danger)' }}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download Bundle</span>
                </button>
              </div>
            </div>

            <pre
              className="max-h-80 overflow-auto border-y border-hairline p-4 font-mono text-[11px] text-primary"
              style={{ backgroundColor: 'var(--code-bg)' }}
            >
              {jsonString}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
