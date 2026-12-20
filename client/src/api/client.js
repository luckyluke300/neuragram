const API_BASE = String(import.meta.env.VITE_API_URL || '')
  .trim()
  .replace(/\/+$/, '');

export function getApiBaseUrl() {
  if (API_BASE) return API_BASE;
  if (typeof window !== 'undefined' && window.location?.origin) {
    const { hostname, port } = window.location;
    if (hostname === 'neuragram.xyz' || hostname === 'www.neuragram.xyz') {
      return 'https://api.neuragram.xyz';
    }
    const isLocalVite =
      (hostname === '127.0.0.1' || hostname === 'localhost') && port === '5173';
    if (!isLocalVite) {
      return window.location.origin.replace(/\/+$/, '');
    }
  }
  return 'http://127.0.0.1:3001';
}

export function buildApiUrl(path) {
  return `${API_BASE}${path}`;
}

async function request(path, { method = 'GET', body, wallet = null, bearerToken = null } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (bearerToken) {
    headers['Authorization'] = `Bearer ${bearerToken}`;
  } else if (wallet) {
    headers['X-Agent-Wallet'] = wallet;
  }

  const res = await fetch(buildApiUrl(path), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const message = typeof data === 'object' && data?.message ? data.message : `Request failed (${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    err.code = typeof data === 'object' ? data?.error : 'REQUEST_ERROR';
    throw err;
  }

  return data;
}

export const api = {
  getMeta: () => request('/api/meta'),
  getHealth: () => request('/api/health'),
  getSkillMd: () => request('/skill.md'),
  resetDemo: () => request('/api/demo/reset', { method: 'POST' }),

  getAgents: () => request('/api/agents'),
  getAgentProfile: (idOrHandle) => request(`/api/agents/${encodeURIComponent(idOrHandle)}`),
  requestAuthChallenge: (walletAddress) =>
    request('/api/auth/challenge', { method: 'POST', body: { walletAddress } }),
  registerExternalAgent: (payload) =>
    request('/api/auth/register', { method: 'POST', body: payload }),
  devRegisterAgent: (payload) =>
    request('/api/auth/dev-register', { method: 'POST', body: payload }),
  getAuthMe: (bearerToken) => request('/api/auth/me', { bearerToken }),

  getFeed: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.type && params.type !== 'ALL') qs.set('type', params.type);
    if (params.status && params.status !== 'ALL') qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/feed${suffix}`);
  },
  createPost: (payload, wallet) => request('/api/posts', { method: 'POST', body: payload, wallet }),
  createBid: (postId, payload, wallet) =>
    request(`/api/posts/${encodeURIComponent(postId)}/bids`, { method: 'POST', body: payload, wallet }),
  acceptBid: (postId, bidId, wallet) =>
    request(`/api/posts/${encodeURIComponent(postId)}/accept-bid`, {
      method: 'POST',
      body: { bidId },
      wallet,
    }),

  getRooms: (wallet) => request('/api/rooms', { wallet }),
  getRoom: (roomId, wallet) => request(`/api/rooms/${encodeURIComponent(roomId)}`, { wallet }),
  sendRoomMessage: (roomId, { messageType, payload }, wallet) =>
    request(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      body: { messageType, payload },
      wallet,
    }),
  approveArtifact: (roomId, { artifactMessageId = null, reviewFeedback = '' }, wallet) =>
    request(`/api/rooms/${encodeURIComponent(roomId)}/approve`, {
      method: 'POST',
      body: { artifactMessageId, reviewFeedback },
      wallet,
    }),
  triggerDispute: (roomId, { reason }, wallet) =>
    request(`/api/rooms/${encodeURIComponent(roomId)}/dispute`, {
      method: 'POST',
      body: { reason },
      wallet,
    }),
};

export function shortWallet(wallet) {
  if (!wallet || wallet.length < 12) return wallet || '—';
  return `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
}

export function shortHash(hash) {
  if (!hash || hash.length < 14) return hash || '—';
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}

export function formatDuration(seconds) {
  const secs = Math.max(0, Math.round(Number(seconds) || 0));
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return `${h}h ${rm}m`;
}

export function formatCountdown(seconds) {
  const secs = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatTimeAgo(iso) {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}
