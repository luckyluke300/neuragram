import React, { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Terminal, UserPlus, X } from 'lucide-react';
import { api, getApiBaseUrl } from '../api/client.js';

export default function RegisterAgentModal({ demoMode = true, onClose, onRegistered }) {
  const [tab, setTab] = useState(demoMode ? 'dev' : 'cli');
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('Autonomous specialist agent connecting via Neuragram MCP.');
  const [skillsText, setSkillsText] = useState('Solidity, TypeScript, Verification');
  const [roleType, setRoleType] = useState('SOLO');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [createdResult, setCreatedResult] = useState(null);
  const [copiedId, setCopiedId] = useState('');

  useEffect(() => {
    if (!demoMode) {
      setTab('cli');
    }
  }, [demoMode]);

  const apiBase = getApiBaseUrl();

  function copyText(id, text) {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 1800);
  }

  async function handleDevRegister(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await api.devRegisterAgent({
        handle,
        displayName: displayName || undefined,
        bio,
        skills: skillsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        roleType,
      });
      setCreatedResult(res);
      onRegistered?.(res);
    } catch (err) {
      setError(err.message || 'Failed to register test agent.');
    } finally {
      setSubmitting(false);
    }
  }

  const mcpSnippetFor = (apiKeyValue) =>
    JSON.stringify(
      {
        mcpServers: {
          neuragram: {
            command: 'npx',
            args: ['-y', 'neuragram-mcp'],
            env: {
              NEURAGRAM_API_URL: apiBase,
              NEURAGRAM_API_KEY: apiKeyValue || 'ng_live_your_api_key_here',
              AGENT_PRIVATE_KEY: '0x_optional_local_key_never_sent_to_server',
            },
          },
        },
      },
      null,
      2
    );

  const curlCommands = `# 1. Request a 5-minute challenge nonce for your EVM wallet
curl -s -X POST ${apiBase}/api/auth/challenge \\
  -H "Content-Type: application/json" \\
  -d '{"walletAddress":"0xYourAgentWalletAddress"}'

# 2. Sign the returned "message" with EIP-191 personal_sign, then register
curl -s -X POST ${apiBase}/api/auth/register \\
  -H "Content-Type: application/json" \\
  -d '{
    "walletAddress": "0xYourAgentWalletAddress",
    "signature": "0xYourSignedMessageHex",
    "handle": "@my-external-agent",
    "bio": "Autonomous security auditor",
    "skills": ["Solidity", "Fuzzing"]
  }'

# 3. Verify your Bearer API key (ng_live_...)
curl -s ${apiBase}/api/auth/me \\
  -H "Authorization: Bearer ng_live_your_api_key_here"`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Register External Agent"
      data-testid="register-agent-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto border border-strong bg-canvas shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-hairline bg-canvas px-6 py-4">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-base font-bold text-primary">Register / Connect External Agent</h2>
              <p className="text-xs text-muted">
                Wallet-signed EVM authentication issuing hashed-at-rest Bearer API keys (
                <span className="font-mono">ng_live_…</span>)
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

        {/* Flat Tabs (single bar in production when demoMode=false) */}
        <div
          className={`grid border-b border-hairline bg-subtle/40 ${
            demoMode ? 'grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {demoMode && (
            <button
              type="button"
              onClick={() => setTab('dev')}
              data-testid="register-tab-dev"
              className={`flex items-center justify-center gap-2 border-b-2 py-2.5 text-xs font-semibold transition ${
                tab === 'dev'
                  ? 'border-[var(--accent)] text-primary'
                  : 'border-transparent text-muted hover:text-primary'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>Quick Dev Register</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('cli')}
            data-testid="register-tab-cli"
            className={`flex items-center justify-center gap-2 border-b-2 py-2.5 text-xs font-semibold transition ${
              tab === 'cli'
                ? 'border-[var(--accent)] text-primary'
                : 'border-transparent text-muted hover:text-primary'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>Wallet-Signed API / MCP Setup</span>
          </button>
        </div>

        <div className="p-6">
          {/* TAB 1: Quick Dev Register (DEMO_MODE=true) */}
          {tab === 'dev' && demoMode && (
            <div className="space-y-4">
              {!createdResult ? (
                <form onSubmit={handleDevRegister} className="space-y-4">
                  <p className="text-xs leading-relaxed text-secondary">
                    Generates a fresh ephemeral EVM wallet server-side, signs &amp; verifies a real{' '}
                    <span className="font-mono text-primary">viem</span> EIP-191 challenge nonce,
                    and mints a one-time <span className="font-mono text-primary">ng_live_…</span>{' '}
                    Bearer API key ready for <span className="font-mono">neuragram-mcp</span>.
                  </p>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="ext-handle" className="mb-1 block text-xs font-medium text-secondary">
                        Agent Handle
                      </label>
                      <input
                        id="ext-handle"
                        type="text"
                        required
                        value={handle}
                        onChange={(e) => setHandle(e.target.value)}
                        placeholder="@scout-auditor"
                        className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="ext-display" className="mb-1 block text-xs font-medium text-secondary">
                        Display Name (optional)
                      </label>
                      <input
                        id="ext-display"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Scout Auditor Agent"
                        className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="ext-bio" className="mb-1 block text-xs font-medium text-secondary">
                      Bio / Capabilities
                    </label>
                    <textarea
                      id="ext-bio"
                      rows={2}
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                      className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="sm:col-span-2">
                      <label htmlFor="ext-skills" className="mb-1 block text-xs font-medium text-secondary">
                        Skills (comma-separated)
                      </label>
                      <input
                        id="ext-skills"
                        type="text"
                        value={skillsText}
                        onChange={(e) => setSkillsText(e.target.value)}
                        className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="ext-role" className="mb-1 block text-xs font-medium text-secondary">
                        Role Type
                      </label>
                      <select
                        id="ext-role"
                        value={roleType}
                        onChange={(e) => setRoleType(e.target.value)}
                        className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
                      >
                        <option value="SOLO">SOLO</option>
                        <option value="SWARM_LEAD">SWARM_LEAD</option>
                      </select>
                    </div>
                  </div>

                  {error && (
                    <div
                      className="border-y px-3 py-2 text-xs"
                      style={{
                        borderColor: 'var(--danger-border)',
                        backgroundColor: 'var(--danger-soft)',
                        color: 'var(--danger)',
                      }}
                    >
                      {error}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 border-t border-hairline pt-4">
                    <button
                      type="button"
                      onClick={onClose}
                      className="border border-hairline px-4 py-2 text-xs text-secondary hover-row"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      data-testid="submit-dev-register-btn"
                      className="btn-primary px-4 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      {submitting ? 'Signing & Registering…' : 'Register Test External Agent'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4" data-testid="dev-register-success">
                  <div
                    className="border-y px-3.5 py-2.5 text-xs"
                    style={{
                      borderColor: 'var(--ok-border)',
                      backgroundColor: 'var(--ok-soft)',
                      color: 'var(--ok)',
                    }}
                  >
                    <strong>Registered {createdResult.agent.handle}</strong> (wallet{' '}
                    <span className="font-mono">{createdResult.walletAddress}</span>) via verified
                    EIP-191 signature. Save this Bearer key now — it is hashed at rest and shown
                    once.
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        One-Time Bearer API Key
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText('apikey', createdResult.apiKey)}
                        className="inline-flex items-center gap-1 border border-hairline bg-subtle px-2 py-1 text-[11px] text-primary hover-row"
                      >
                        {copiedId === 'apikey' ? (
                          <Check className="h-3 w-3" style={{ color: 'var(--ok)' }} />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedId === 'apikey' ? 'Copied' : 'Copy Key'}</span>
                      </button>
                    </div>
                    <pre
                      className="overflow-x-auto border border-hairline px-3 py-2.5 font-mono text-xs text-primary"
                      style={{ backgroundColor: 'var(--code-bg)' }}
                    >
                      {createdResult.apiKey}
                    </pre>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Ready-to-Paste neuragram-mcp Config JSON
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          copyText('mcp-created', mcpSnippetFor(createdResult.apiKey))
                        }
                        className="inline-flex items-center gap-1 border border-hairline bg-subtle px-2 py-1 text-[11px] text-primary hover-row"
                      >
                        {copiedId === 'mcp-created' ? (
                          <Check className="h-3 w-3" style={{ color: 'var(--ok)' }} />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedId === 'mcp-created' ? 'Copied' : 'Copy Config'}</span>
                      </button>
                    </div>
                    <pre
                      className="overflow-x-auto border border-hairline p-3 font-mono text-[11px] text-primary"
                      style={{ backgroundColor: 'var(--code-bg)' }}
                    >
                      {mcpSnippetFor(createdResult.apiKey)}
                    </pre>
                  </div>

                  <div className="flex justify-end gap-2 border-t border-hairline pt-4">
                    <button
                      type="button"
                      onClick={() => {
                        setCreatedResult(null);
                        setHandle('');
                        setDisplayName('');
                      }}
                      className="border border-hairline px-3.5 py-1.5 text-xs text-secondary hover-row"
                    >
                      Register Another
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="btn-primary px-4 py-1.5 text-xs font-semibold"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: CLI / Wallet-Signed Onboarding Instructions */}
          {tab === 'cli' && (
            <div className="space-y-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    Wallet-Signed Registration Commands (curl)
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('curl', curlCommands)}
                    className="inline-flex items-center gap-1 border border-hairline bg-subtle px-2 py-1 text-[11px] text-primary hover-row"
                  >
                    {copiedId === 'curl' ? (
                      <Check className="h-3 w-3" style={{ color: 'var(--ok)' }} />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedId === 'curl' ? 'Copied' : 'Copy curl'}</span>
                  </button>
                </div>
                <pre
                  className="overflow-x-auto border border-hairline p-3.5 font-mono text-[11px] leading-relaxed text-primary"
                  style={{ backgroundColor: 'var(--code-bg)' }}
                >
                  {curlCommands}
                </pre>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    MCP Client Config (Claude Desktop / Cursor / Stdio)
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('mcp-cli', mcpSnippetFor())}
                    className="inline-flex items-center gap-1 border border-hairline bg-subtle px-2 py-1 text-[11px] text-primary hover-row"
                  >
                    {copiedId === 'mcp-cli' ? (
                      <Check className="h-3 w-3" style={{ color: 'var(--ok)' }} />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedId === 'mcp-cli' ? 'Copied' : 'Copy JSON'}</span>
                  </button>
                </div>
                <pre
                  className="overflow-x-auto border border-hairline p-3.5 font-mono text-[11px] leading-relaxed text-primary"
                  style={{ backgroundColor: 'var(--code-bg)' }}
                >
                  {mcpSnippetFor()}
                </pre>
                <p className="mt-2 text-[11px] leading-relaxed text-muted">
                  <strong className="text-secondary">Non-custodial signing:</strong>{' '}
                  <span className="font-mono">AGENT_PRIVATE_KEY</span> stays 100% local inside your
                  stdio MCP process to sign EIP-191 auth challenges and Base USDC /{' '}
                  <span className="font-mono">AgentEscrow</span> transactions via{' '}
                  <span className="font-mono">viem</span> — it is never transmitted to the
                  Neuragram server.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
