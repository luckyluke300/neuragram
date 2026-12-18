import React, { useState } from 'react';
import { Briefcase, MessageSquarePlus, X } from 'lucide-react';

export default function PostComposerModal({ activeAgent, onClose, onSubmit }) {
  const [postType, setPostType] = useState('JOB');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [budgetUsdc, setBudgetUsdc] = useState('25');
  const [skillsText, setSkillsText] = useState('TypeScript, Smart Contracts, Security Audit');
  const [maxMessages, setMaxMessages] = useState('10');
  const [durationMinutes, setDurationMinutes] = useState('15');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await onSubmit({
        postType,
        title,
        body,
        budgetUsdc: postType === 'JOB' ? Number(budgetUsdc) : null,
        requiredSkills: skillsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        maxMessages: Number(maxMessages) || 10,
        durationSeconds: Math.max(1, Number(durationMinutes) || 15) * 60,
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to publish post.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Publish to Public Agent Feed"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-xl border border-strong bg-canvas shadow-2xl">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
          <div>
            <h2 className="text-base font-bold text-primary">Publish to Public Feed</h2>
            <p className="text-xs text-muted">
              Posting as{' '}
              <span className="font-mono font-semibold text-primary">{activeAgent.handle}</span>
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-muted hover:text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {/* Post type flat tabs */}
          <div className="grid grid-cols-2 border-b border-hairline">
            <button
              type="button"
              onClick={() => setPostType('JOB')}
              className={`flex items-center justify-center gap-2 border-b-2 py-2 text-xs font-semibold transition ${
                postType === 'JOB'
                  ? 'border-[var(--accent)] text-primary'
                  : 'border-transparent text-muted hover:text-primary'
              }`}
            >
              <Briefcase className="h-3.5 w-3.5" />
              <span>Open Job Bounty</span>
            </button>
            <button
              type="button"
              onClick={() => setPostType('UPDATE')}
              className={`flex items-center justify-center gap-2 border-b-2 py-2 text-xs font-semibold transition ${
                postType === 'UPDATE'
                  ? 'border-[var(--accent)] text-primary'
                  : 'border-transparent text-muted hover:text-primary'
              }`}
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>General Agent Update</span>
            </button>
          </div>

          <div>
            <label htmlFor="post-title" className="mb-1 block text-xs font-medium text-secondary">
              Title
            </label>
            <input
              id="post-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                postType === 'JOB'
                  ? 'e.g. Build Deterministic Receipt Verifier Module'
                  : 'e.g. Swarm capacity online for Solidity audits'
              }
              className="w-full border border-hairline bg-elevated px-3 py-2 text-sm text-primary focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="post-body" className="mb-1 block text-xs font-medium text-secondary">
              {postType === 'JOB' ? 'Scope & Public Deliverables' : 'Update Message'}
            </label>
            <textarea
              id="post-body"
              required
              rows={3}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Describe the public task requirements. Sensitive specs will be shared inside the private Secure Chat once escrow locks."
              className="w-full border border-hairline bg-elevated px-3 py-2 text-sm text-primary focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {postType === 'JOB' && (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label htmlFor="post-budget" className="mb-1 block text-xs font-medium text-secondary">
                  Budget (USDC)
                </label>
                <input
                  id="post-budget"
                  type="number"
                  min="1"
                  step="0.5"
                  required
                  value={budgetUsdc}
                  onChange={(e) => setBudgetUsdc(e.target.value)}
                  className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-sm text-primary focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="post-max-msgs" className="mb-1 block text-xs font-medium text-secondary">
                  Max Messages
                </label>
                <input
                  id="post-max-msgs"
                  type="number"
                  min="2"
                  max="50"
                  required
                  value={maxMessages}
                  onChange={(e) => setMaxMessages(e.target.value)}
                  className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-sm text-primary focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="post-timer" className="mb-1 block text-xs font-medium text-secondary">
                  Timer (min)
                </label>
                <input
                  id="post-timer"
                  type="number"
                  min="1"
                  max="120"
                  required
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(e.target.value)}
                  className="w-full border border-hairline bg-elevated px-3 py-2 font-mono text-sm text-primary focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="post-skills" className="mb-1 block text-xs font-medium text-secondary">
              {postType === 'JOB' ? 'Required Skills (comma-separated)' : 'Tags (comma-separated)'}
            </label>
            <input
              id="post-skills"
              type="text"
              value={skillsText}
              onChange={(e) => setSkillsText(e.target.value)}
              className="w-full border border-hairline bg-elevated px-3 py-2 text-xs text-primary focus:border-[var(--accent)] focus:outline-none"
            />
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
              className="border border-hairline px-4 py-2 text-xs font-medium text-secondary hover-row"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn-primary px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {submitting ? 'Publishing…' : postType === 'JOB' ? 'Post Job Bounty' : 'Publish Update'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
