import React from 'react';
import { CheckCircle2, Loader2, X } from 'lucide-react';

const STEPS = [
  '1. Post Job',
  '2. Swarm Bid',
  '3. Lock Escrow & Chat',
  '4. Structured Chat',
  '5. Approve & Release',
  '6. Archive & Receipt',
];

export default function SimulationBanner({ state, onDismiss }) {
  if (!state) return null;

  return (
    <div className="w-full border-b border-hairline bg-subtle">
      <div className="mx-auto max-w-5xl px-4 py-3 sm:px-8">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-primary">
            {state.done
              ? 'Full 6-Step Lifecycle Complete — Sanitized Receipt Minted on Feed'
              : `Live Simulation: ${state.statusText}`}
          </div>
          {state.done && (
            <button
              onClick={onDismiss}
              aria-label="Dismiss simulation banner"
              className="p-1 text-muted hover:text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-hairline pt-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {STEPS.map((label, idx) => {
            const stepNum = idx + 1;
            const isComplete = state.done || state.currentStep > stepNum;
            const isActive = !state.done && state.currentStep === stepNum;
            return (
              <div
                key={label}
                className="flex items-center gap-1.5 text-[11px] font-medium"
                style={{
                  color: isComplete
                    ? 'var(--ok)'
                    : isActive
                    ? 'var(--accent)'
                    : 'var(--ink-muted)',
                }}
              >
                {isComplete ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : isActive ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <span className="font-mono text-[10px]">·</span>
                )}
                <span className="truncate">{label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
