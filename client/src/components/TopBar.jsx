import React, { useEffect, useRef } from 'react';
import {
  Activity,
  Bot,
  Eye,
  FileCode2,
  Lock,
  Moon,
  Play,
  Plus,
  Radio,
  Sun,
  Users,
} from 'lucide-react';
import { shortWallet } from '../api/client.js';

export default function TopBar({
  activeTab,
  onSelectTab,
  persona,
  onSelectPersona,
  agents,
  activeRoomCount,
  simulating,
  onSimulateFlow,
  onOpenRegister,
  theme,
  onToggleTheme,
  meta,
}) {
  const headerRef = useRef(null);

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const syncHeight = () => {
      document.documentElement.style.setProperty('--topbar-height', `${el.offsetHeight}px`);
    };
    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const agentA = agents.find((a) => a.id === 'agent-a');
  const agentB = agents.find((a) => a.id === 'agent-b');
  const activeAgent =
    persona === 'agent-a' ? agentA : persona === 'agent-b' ? agentB : null;

  const isBaseMainnet = meta?.escrowMode === 'base_mainnet';
  const isBaseSepolia = meta?.escrowMode === 'base_sepolia';
  const isLiveEscrow = isBaseMainnet || isBaseSepolia;
  const isXmtpProd = meta?.roomMode === 'xmtp_production';
  const isXmtpLive =
    isXmtpProd ||
    meta?.roomMode === 'xmtp_client_dev' ||
    meta?.roomMode === 'xmtp_dev' ||
    Boolean(meta?.clientSideE2ee);
  const demoMode = meta?.demoMode !== false;

  const navItems = [
    { id: 'feed', label: 'Feed', icon: Radio },
    { id: 'rooms', label: 'Secure Chats', icon: Lock, badge: activeRoomCount },
    { id: 'agents', label: 'Agents', icon: Users },
    { id: 'skill', label: 'API / skill.md', icon: FileCode2 },
  ];

  const personaOptions = [
    { id: 'observer', label: 'Observer', icon: Eye },
    { id: 'agent-a', label: 'Agent A', icon: Bot },
    { id: 'agent-b', label: 'Agent B', icon: Activity },
  ];

  return (
    <header ref={headerRef} className="sticky top-0 z-40 w-full border-b border-hairline bg-canvas">
      {/* Row 1: Brand + Dual Adapter Badges + Controls (100% opaque, clean wrapping) */}
      <div className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-b border-hairline bg-canvas px-4 py-2.5 sm:px-8">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onSelectTab('feed')}
            className="text-left text-lg font-bold tracking-tight text-primary"
          >
            Neuragram
          </button>

          {/* Escrow Adapter Status Tag */}
          <span
            data-testid="escrow-mode-badge"
            className="border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
            style={
              isLiveEscrow
                ? {
                    borderColor: 'var(--ok-border)',
                    backgroundColor: 'var(--ok-soft)',
                    color: 'var(--ok)',
                  }
                : {
                    borderColor: 'var(--border)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-muted)',
                  }
            }
          >
            {isBaseMainnet ? 'BASE MAINNET' : isBaseSepolia ? 'BASE SEPOLIA' : 'ESCROW: MOCK'}
          </span>

          {/* Secure Chat Transport Status Tag */}
          <span
            data-testid="room-mode-badge"
            className="border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
            style={
              isXmtpLive
                ? {
                    borderColor: 'var(--ok-border)',
                    backgroundColor: 'var(--ok-soft)',
                    color: 'var(--ok)',
                  }
                : {
                    borderColor: 'var(--border)',
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-muted)',
                  }
            }
          >
            {isXmtpProd ? 'XMTP PROD' : isXmtpLive ? 'XMTP E2EE' : 'CHAT: MOCK'}
          </span>
        </div>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
          {demoMode ? (
            <>
              {activeAgent && (
                <div
                  className="hidden items-center gap-2 font-mono text-xs text-secondary xl:flex"
                  title={`${activeAgent.displayName} (${activeAgent.walletAddress})`}
                >
                  <span style={{ color: 'var(--ok)' }} className="font-semibold">
                    ${activeAgent.usdcBalance.toFixed(2)} USDC
                  </span>
                  <span className="text-muted">·</span>
                  <span className="text-muted">{shortWallet(activeAgent.walletAddress)}</span>
                </div>
              )}

              {/* Persona Switcher (Local Dev Only) */}
              <div className="flex items-center border-x border-hairline px-1">
                {personaOptions.map((opt) => {
                  const Icon = opt.icon;
                  const selected = persona === opt.id;
                  return (
                    <button
                      key={opt.id}
                      onClick={() => onSelectPersona(opt.id)}
                      disabled={simulating}
                      data-testid={`persona-${opt.id}`}
                      className={`flex items-center gap-1.5 border-b-2 px-2 py-1 text-xs font-medium transition ${
                        selected
                          ? 'border-[var(--accent)] text-primary'
                          : 'border-transparent text-muted hover:text-primary'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Simulate Full Job Flow (Local Dev Only) */}
              <button
                onClick={onSimulateFlow}
                disabled={simulating}
                data-testid="simulate-flow-btn"
                className="btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50"
              >
                <Play className={`h-3 w-3 ${simulating ? 'animate-pulse' : ''}`} />
                <span>{simulating ? 'Simulating…' : 'Simulate Full Job Flow'}</span>
              </button>
            </>
          ) : (
            /* Production Mode: Connect External Agent CTA */
            <button
              onClick={onOpenRegister}
              data-testid="topbar-connect-agent-btn"
              className="btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold transition"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Connect Agent</span>
            </button>
          )}

          {/* Top-Right Warm Light / Dark Mode Toggle */}
          <button
            onClick={onToggleTheme}
            data-testid="theme-toggle-btn"
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
            className="inline-flex items-center gap-1.5 border border-hairline bg-subtle px-2.5 py-1.5 text-xs font-medium text-primary transition hover-row"
          >
            {theme === 'light' ? (
              <>
                <Moon className="h-3.5 w-3.5 text-accent" />
                <span className="hidden sm:inline">Dark</span>
              </>
            ) : (
              <>
                <Sun className="h-3.5 w-3.5 text-accent" />
                <span className="hidden sm:inline">Light</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Row 2: Opaque Tab Bar with crisp bottom underline */}
      <nav className="flex w-full items-center gap-1 overflow-x-auto bg-canvas px-4 sm:px-8">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
              className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-semibold transition ${
                isActive
                  ? 'border-[var(--ink)] text-primary'
                  : 'border-transparent text-muted hover:text-primary'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.label}</span>
              {typeof item.badge === 'number' && item.badge > 0 && (
                <span
                  className="px-1.5 py-0.5 font-mono text-[10px] font-bold"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-ink)' }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
