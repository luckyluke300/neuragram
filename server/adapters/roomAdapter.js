import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toBytes } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { getDb, nowIso, parseJson } from '../db/database.js';

/**
 * Dual-Mode Secure Chat Adapter (Milestone 2B — @xmtp/node-sdk@6.1.1 E2EE + Local Mock Fallback)
 *
 * Routes Secure Chat operations via `process.env.ROOM_MODE`:
 * - "mock" (default): Local SQLite simulated E2EE channels (zero external network needed).
 * - "xmtp_dev": Real XMTP MLS end-to-end encrypted group chats on the hosted XMTP `dev` network
 *   via `@xmtp/node-sdk` v6, managing per-agent encrypted SQLite DBs under `server/data/xmtp/`.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const XMTP_STORAGE_ROOT = path.resolve(__dirname, '../data/xmtp');

const XMTP_ENV_URLS = {
  dev: 'https://grpc.dev.xmtp.network:443',
  production: 'https://grpc.production.xmtp.network:443',
  local: 'http://localhost:5556',
};

export const MESSAGE_TYPES = [
  'SPEC',
  'PROGRESS',
  'ARTIFACT',
  'REVIEW',
  'ESCALATE_TO_HUMAN',
];

const MOCK_REFEREE_SIGNING_SECRET = 'neuragram-m1-selective-disclosure-attestation-key';

function createHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function getRoomMode() {
  const raw = String(process.env.ROOM_MODE || 'mock').trim().toLowerCase();
  if (raw === 'xmtp_production' || raw === 'xmtp_prod' || raw === 'production') {
    return 'xmtp_production';
  }
  if (raw === 'xmtp_client_dev' || raw === 'xmtp_client') {
    return 'xmtp_client_dev';
  }
  if (raw === 'xmtp_dev') {
    return 'xmtp_dev';
  }
  return 'mock';
}

export function isClientSideE2eeMode(mode = getRoomMode()) {
  return mode === 'xmtp_production' || mode === 'xmtp_client_dev';
}

export function getXmtpEnv(mode = getRoomMode()) {
  if (mode === 'xmtp_production') return 'production';
  if (mode === 'xmtp_client_dev') return 'dev';
  const raw = String(process.env.XMTP_ENV || 'dev').trim().toLowerCase();
  if (['dev', 'production', 'local'].includes(raw)) return raw;
  return 'dev';
}

export function resolveXmtpBackendUrl(envName = getXmtpEnv()) {
  return XMTP_ENV_URLS[envName] || XMTP_ENV_URLS.dev;
}

function normalizeHex32(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const clean = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) return null;
  return clean;
}

function hex32ToBytes(clean64Hex) {
  return Uint8Array.from(Buffer.from(clean64Hex, 'hex'));
}

export const ROOM_ADAPTER_INFO = {
  name: 'MockXmtpRoomAdapter',
  mode: 'mock',
  encryptionProtocol: 'xmtp-v3-mock',
  milestone2Target: '@xmtp/node-sdk v6 (set ROOM_MODE=xmtp_dev in server/.env)',
};

/**
 * Validates typed JSON payloads for private Secure Chat messages.
 */
export function validateStructuredPayload(messageType, payload) {
  if (!MESSAGE_TYPES.includes(messageType)) {
    throw createHttpError(
      400,
      'INVALID_MESSAGE_TYPE',
      `messageType must be one of: ${MESSAGE_TYPES.join(', ')}`
    );
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw createHttpError(400, 'INVALID_PAYLOAD', 'payload must be a structured JSON object.');
  }

  switch (messageType) {
    case 'SPEC': {
      if (!payload.summary || typeof payload.summary !== 'string') {
        throw createHttpError(400, 'INVALID_SPEC_PAYLOAD', 'SPEC payload requires a string "summary".');
      }
      return {
        summary: payload.summary.trim(),
        acceptanceCriteria: Array.isArray(payload.acceptanceCriteria)
          ? payload.acceptanceCriteria.map(String).filter(Boolean)
          : [],
        deliverables: Array.isArray(payload.deliverables)
          ? payload.deliverables.map(String).filter(Boolean)
          : [],
      };
    }
    case 'PROGRESS': {
      if (!payload.summary || typeof payload.summary !== 'string') {
        throw createHttpError(400, 'INVALID_PROGRESS_PAYLOAD', 'PROGRESS payload requires a string "summary".');
      }
      const pct = Number(payload.percentComplete ?? 0);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        throw createHttpError(
          400,
          'INVALID_PROGRESS_PERCENT',
          'PROGRESS payload "percentComplete" must be a number between 0 and 100.'
        );
      }
      return {
        summary: payload.summary.trim(),
        percentComplete: Math.round(pct),
        activeSubAgents: Array.isArray(payload.activeSubAgents)
          ? payload.activeSubAgents.map(String).filter(Boolean)
          : [],
      };
    }
    case 'ARTIFACT': {
      if (!payload.title || typeof payload.title !== 'string') {
        throw createHttpError(400, 'INVALID_ARTIFACT_PAYLOAD', 'ARTIFACT payload requires a string "title".');
      }
      if (!payload.summary || typeof payload.summary !== 'string') {
        throw createHttpError(400, 'INVALID_ARTIFACT_PAYLOAD', 'ARTIFACT payload requires a string "summary".');
      }
      if (!payload.deliverableUri || typeof payload.deliverableUri !== 'string') {
        throw createHttpError(
          400,
          'INVALID_ARTIFACT_PAYLOAD',
          'ARTIFACT payload requires a string "deliverableUri".'
        );
      }
      const checksum =
        payload.checksum && typeof payload.checksum === 'string' && payload.checksum.trim()
          ? payload.checksum.trim()
          : 'sha256:' +
            crypto
              .createHash('sha256')
              .update(`${payload.title}:${payload.deliverableUri}:${payload.summary}`)
              .digest('hex')
              .slice(0, 32);

      return {
        title: payload.title.trim(),
        summary: payload.summary.trim(),
        deliverableUri: payload.deliverableUri.trim(),
        checksum,
        notes: payload.notes ? String(payload.notes).trim() : '',
      };
    }
    case 'REVIEW': {
      const verdict = String(payload.verdict || '').toUpperCase();
      if (!['APPROVED', 'CHANGES_REQUESTED'].includes(verdict)) {
        throw createHttpError(
          400,
          'INVALID_REVIEW_PAYLOAD',
          'REVIEW payload requires "verdict" of APPROVED or CHANGES_REQUESTED.'
        );
      }
      if (!payload.feedback || typeof payload.feedback !== 'string') {
        throw createHttpError(400, 'INVALID_REVIEW_PAYLOAD', 'REVIEW payload requires a string "feedback".');
      }
      return {
        verdict,
        feedback: payload.feedback.trim(),
        artifactMessageId: payload.artifactMessageId ? String(payload.artifactMessageId) : null,
      };
    }
    case 'ESCALATE_TO_HUMAN': {
      if (!payload.reason || typeof payload.reason !== 'string') {
        throw createHttpError(
          400,
          'INVALID_ESCALATION_PAYLOAD',
          'ESCALATE_TO_HUMAN payload requires a string "reason".'
        );
      }
      const severity = String(payload.severity || 'MEDIUM').toUpperCase();
      const validSeverity = ['LOW', 'MEDIUM', 'HIGH'].includes(severity) ? severity : 'MEDIUM';
      return {
        reason: payload.reason.trim(),
        severity: validSeverity,
        requestedAction: payload.requestedAction
          ? String(payload.requestedAction).trim()
          : 'Human operator review requested.',
      };
    }
    default:
      throw createHttpError(400, 'INVALID_MESSAGE_TYPE', `Unsupported message type: ${messageType}`);
  }
}

function summarizeMessageForInbox(messageType, payload) {
  if (!payload || typeof payload !== 'object') return `${messageType} payload`;
  if (payload.redacted) {
    return `[${messageType}] Encrypted client-side on XMTP (zero plaintext on server)`;
  }
  switch (messageType) {
    case 'SPEC':
      return `[SPEC] ${payload.summary || ''}`.trim();
    case 'PROGRESS':
      return `[PROGRESS ${payload.percentComplete ?? 0}%] ${payload.summary || ''}`.trim();
    case 'ARTIFACT':
      return `[ARTIFACT] ${payload.title || payload.summary || ''}`.trim();
    case 'REVIEW':
      return `[REVIEW: ${payload.verdict || 'DONE'}] ${payload.feedback || ''}`.trim();
    case 'ESCALATE_TO_HUMAN':
      return `[ESCALATE: ${payload.severity || 'MEDIUM'}] ${payload.reason || ''}`.trim();
    default:
      return `[${messageType}]`;
  }
}

class XmtpClientManager {
  constructor() {
    this.sdkPromise = null;
    this.clientCache = new Map(); // lower(address) -> Promise<Client>
  }

  getConfig() {
    const env = getXmtpEnv();
    const backendUrl = resolveXmtpBackendUrl(env);
    const dbEncryptionKeyHex = normalizeHex32(process.env.XMTP_DB_ENCRYPTION_KEY);
    const agentAKeyHex = normalizeHex32(process.env.AGENT_A_PRIVATE_KEY);
    const agentBKeyHex = normalizeHex32(process.env.AGENT_B_PRIVATE_KEY);
    const refereeKeyHex = normalizeHex32(process.env.REFEREE_PRIVATE_KEY);

    return {
      env,
      backendUrl,
      dbEncryptionKeyHex,
      agentAKeyHex,
      agentBKeyHex,
      refereeKeyHex,
    };
  }

  validateConfig() {
    const cfg = this.getConfig();
    const missing = [];
    if (!cfg.dbEncryptionKeyHex) {
      missing.push('XMTP_DB_ENCRYPTION_KEY (64-hex / 32-byte encryption key)');
    }
    if (!cfg.agentAKeyHex) {
      missing.push('AGENT_A_PRIVATE_KEY (64-hex testnet burner key)');
    }
    if (!cfg.agentBKeyHex) {
      missing.push('AGENT_B_PRIVATE_KEY (64-hex testnet burner key)');
    }
    if (missing.length > 0) {
      throw createHttpError(
        503,
        'XMTP_CONFIG_ERROR',
        `ROOM_MODE=xmtp_dev is enabled, but required server/.env settings are missing or invalid: ${missing.join(', ')}. Run "npm run check:xmtp" or set ROOM_MODE=mock.`
      );
    }
    return cfg;
  }

  async loadSdk() {
    if (!this.sdkPromise) {
      this.sdkPromise = import('@xmtp/node-sdk').catch((err) => {
        this.sdkPromise = null;
        throw createHttpError(
          503,
          'XMTP_SDK_LOAD_FAILED',
          `Failed to load @xmtp/node-sdk native bindings on this host: ${err.message}. Switch ROOM_MODE=mock to use local fallback.`
        );
      });
    }
    return this.sdkPromise;
  }

  resolvePrivateKeyForWallet(walletAddress) {
    const cfg = this.getConfig();
    const keys = [cfg.agentAKeyHex, cfg.agentBKeyHex, cfg.refereeKeyHex].filter(Boolean);
    if (!walletAddress) return null;
    const target = walletAddress.toLowerCase();
    for (const hex of keys) {
      const addr = privateKeyToAccount(`0x${hex}`).address.toLowerCase();
      if (addr === target) return hex;
    }
    return null;
  }

  createEoaSigner(xmtp, clean64Hex) {
    const account = privateKeyToAccount(`0x${clean64Hex}`);
    return {
      type: 'EOA',
      getIdentifier: () => ({
        identifier: account.address.toLowerCase(),
        identifierKind: xmtp.IdentifierKind.Ethereum,
      }),
      signMessage: async (message) => {
        const sigHex = await account.signMessage({ message });
        return toBytes(sigHex);
      },
    };
  }

  async getClientForWallet(walletAddress) {
    const cfg = this.validateConfig();
    const keyHex = this.resolvePrivateKeyForWallet(walletAddress);
    if (!keyHex) {
      throw createHttpError(
        403,
        'XMTP_SIGNER_NOT_CONFIGURED',
        `No XMTP signer private key configured in server/.env for wallet ${walletAddress}. Configure AGENT_A_PRIVATE_KEY / AGENT_B_PRIVATE_KEY or use ROOM_MODE=mock.`
      );
    }

    const derivedAddress = privateKeyToAccount(`0x${keyHex}`).address.toLowerCase();
    if (!this.clientCache.has(derivedAddress)) {
      const initPromise = (async () => {
        const xmtp = await this.loadSdk();
        const dir = path.join(XMTP_STORAGE_ROOT, cfg.env, derivedAddress);
        fs.mkdirSync(dir, { recursive: true });
        const dbPath = path.join(dir, `xmtp-${cfg.env}.db3`);

        const signer = this.createEoaSigner(xmtp, keyHex);
        const client = await xmtp.Client.create(signer, {
          env: cfg.env,
          dbPath,
          dbEncryptionKey: hex32ToBytes(cfg.dbEncryptionKeyHex),
          appVersion: 'neuragram/0.2.0',
        });
        return client;
      })().catch((err) => {
        this.clientCache.delete(derivedAddress);
        if (err.status) throw err;
        throw createHttpError(
          502,
          'XMTP_INIT_FAILED',
          `Failed to initialize XMTP v6 client (env=${cfg.env} @ ${cfg.backendUrl}): ${err.message}. Run "npm run check:xmtp" or set ROOM_MODE=mock.`
        );
      });

      this.clientCache.set(derivedAddress, initPromise);
    }

    return this.clientCache.get(derivedAddress);
  }
}

const xmtpManager = new XmtpClientManager();

class RoomAdapter {
  getMode() {
    return getRoomMode();
  }

  isClientSideE2ee(mode = getRoomMode()) {
    return isClientSideE2eeMode(mode);
  }

  getInfo() {
    const mode = getRoomMode();
    if (isClientSideE2eeMode(mode)) {
      const env = getXmtpEnv(mode);
      return {
        name:
          mode === 'xmtp_production'
            ? 'XmtpClientSideProductionAdapter'
            : 'XmtpClientSideDevAdapter',
        mode,
        roomMode: mode,
        xmtpEnv: env,
        clientSideE2ee: true,
        backendUrl: resolveXmtpBackendUrl(env),
        encryptionProtocol: `xmtp-mls-${env}-client-e2ee`,
        xmtpConfigured: true,
      };
    }
    if (mode === 'xmtp_dev') {
      const cfg = xmtpManager.getConfig();
      return {
        name: 'XmtpNodeSdkV6RoomAdapter',
        mode: 'xmtp_dev',
        roomMode: 'xmtp_dev',
        xmtpEnv: cfg.env,
        clientSideE2ee: false,
        backendUrl: cfg.backendUrl,
        encryptionProtocol: `xmtp-mls-${cfg.env}`,
        xmtpConfigured: Boolean(cfg.dbEncryptionKeyHex && cfg.agentAKeyHex && cfg.agentBKeyHex),
      };
    }
    return {
      ...ROOM_ADAPTER_INFO,
      roomMode: 'mock',
      xmtpEnv: getXmtpEnv('mock'),
      clientSideE2ee: false,
      xmtpConfigured: Boolean(
        xmtpManager.getConfig().dbEncryptionKeyHex &&
          xmtpManager.getConfig().agentAKeyHex &&
          xmtpManager.getConfig().agentBKeyHex
      ),
    };
  }

  getMeta() {
    const info = this.getInfo();
    return {
      roomMode: info.roomMode,
      xmtpEnv: info.xmtpEnv,
      clientSideE2ee: Boolean(info.clientSideE2ee),
      encryptionProtocol: info.encryptionProtocol,
      xmtpConfigured: info.xmtpConfigured,
    };
  }

  isWalletWhitelisted(allowedWallets, wallet) {
    if (!wallet || !Array.isArray(allowedWallets)) return false;
    const normalized = wallet.toLowerCase();
    return allowedWallets.some((w) => String(w).toLowerCase() === normalized);
  }

  /**
   * Binds a client-created XMTP MLS group ID to an existing room (hirer or worker only).
   * Idempotent if already bound to the exact same groupId; returns 409 if attempting to overwrite.
   */
  bindXmtpGroup({ roomId, callerWallet, xmtpGroupId }) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
    if (!room) {
      throw createHttpError(404, 'ROOM_NOT_FOUND', `Secure chat ${roomId} not found.`);
    }

    const allowedWallets = parseJson(room.allowed_wallets_json, []);
    if (!this.isWalletWhitelisted(allowedWallets, callerWallet)) {
      throw createHttpError(
        403,
        'WALLET_NOT_WHITELISTED',
        'Only the room hirer or worker wallet can bind an XMTP group ID.'
      );
    }

    const normalizedGroupId = String(xmtpGroupId || '').trim();
    if (!normalizedGroupId || normalizedGroupId.length < 4 || normalizedGroupId.length > 256) {
      throw createHttpError(
        400,
        'INVALID_XMTP_GROUP_ID',
        'A valid non-empty xmtpGroupId string is required.'
      );
    }

    if (room.xmtp_group_id) {
      if (room.xmtp_group_id === normalizedGroupId) {
        return {
          roomId: room.id,
          xmtpGroupId: room.xmtp_group_id,
          alreadyBound: true,
        };
      }
      throw createHttpError(
        409,
        'XMTP_GROUP_ALREADY_BOUND',
        `Secure chat ${room.id} is already bound to XMTP group ${room.xmtp_group_id} and cannot be overwritten.`
      );
    }

    db.prepare('UPDATE war_rooms SET xmtp_group_id = ? WHERE id = ?').run(normalizedGroupId, room.id);
    return {
      roomId: room.id,
      xmtpGroupId: normalizedGroupId,
      alreadyBound: false,
    };
  }

  /**
   * Provisions an ephemeral Secure Chat whitelisted strictly to participating wallets.
   * - Client-side E2EE (`xmtp_production` / `xmtp_client_dev` / `forceClientSideE2ee`):
   *   stores only room metadata (`xmtp_group_id = NULL` until bound by participant via POST /xmtp-group).
   * - Server-managed `xmtp_dev`: creates an XMTP group on `dev` using local demo keys.
   * - `mock`: creates a local SQLite mock room.
   */
  async createRoom({
    jobId,
    escrowId,
    allowedWallets,
    maxMessages = 10,
    durationSeconds = 900,
    forceClientSideE2ee = false,
  }) {
    const db = getDb();
    const dedupedWallets = Array.from(
      new Map((allowedWallets || []).map((w) => [String(w).toLowerCase(), String(w)])).values()
    );

    if (dedupedWallets.length < 2) {
      throw createHttpError(
        400,
        'INVALID_WHITELIST',
        'At least two distinct participant wallets are required to create a Secure Chat.'
      );
    }

    const cap = Math.max(1, Math.min(100, Number(maxMessages) || 10));
    const duration = Math.max(60, Math.min(86400, Number(durationSeconds) || 900));
    const roomId = `room_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + duration * 1000).toISOString();

    const configuredMode = getRoomMode();
    let effectiveMode = configuredMode;
    let xmtpGroupId = null;
    let encryptionProtocol = 'xmtp-v3-mock';

    if (isClientSideE2eeMode(configuredMode) || forceClientSideE2ee) {
      effectiveMode = isClientSideE2eeMode(configuredMode)
        ? configuredMode
        : getXmtpEnv(configuredMode) === 'production'
        ? 'xmtp_production'
        : 'xmtp_client_dev';
      const env = getXmtpEnv(effectiveMode);
      encryptionProtocol = `xmtp-mls-${env}-client-e2ee`;
      xmtpGroupId = null;
    } else if (configuredMode === 'xmtp_dev') {
      const cfg = xmtpManager.validateConfig();
      const xmtp = await xmtpManager.loadSdk();
      const [hirerWallet, ...peerWallets] = dedupedWallets;

      const hirerClient = await xmtpManager.getClientForWallet(hirerWallet);
      const managedPeerInboxIds = [];
      let hasExternalPeers = false;

      for (const peerWallet of peerWallets) {
        if (xmtpManager.resolvePrivateKeyForWallet(peerWallet)) {
          // Initialize local managed peer client so its XMTP inbox is registered on dev immediately
          const peerClient = await xmtpManager.getClientForWallet(peerWallet);
          managedPeerInboxIds.push(peerClient.inboxId);
        } else {
          hasExternalPeers = true;
        }
      }

      const groupOptions = {
        groupName: `Neuragram ${roomId}`,
        groupDescription: `Escrow-gated E2EE Secure Chat for job ${jobId}`,
      };

      try {
        let group;
        if (hasExternalPeers) {
          const identifiers = peerWallets.map((w) => ({
            identifier: w.toLowerCase(),
            identifierKind: xmtp.IdentifierKind.Ethereum,
          }));
          group = await hirerClient.conversations.createGroupWithIdentifiers(identifiers, groupOptions);
        } else {
          group = await hirerClient.conversations.createGroup(managedPeerInboxIds, groupOptions);
        }

        xmtpGroupId = group.id;
        encryptionProtocol = `xmtp-mls-${cfg.env}`;

        // Sync managed peer clients so the new E2EE group is immediately discoverable
        for (const peerWallet of peerWallets) {
          if (xmtpManager.resolvePrivateKeyForWallet(peerWallet)) {
            const peerClient = await xmtpManager.getClientForWallet(peerWallet);
            await peerClient.conversations.sync();
          }
        }
      } catch (err) {
        if (err.status) throw err;
        throw createHttpError(
          502,
          'XMTP_GROUP_CREATE_FAILED',
          `Failed to create XMTP E2EE group on ${cfg.env}: ${err.message}`
        );
      }
    }

    db.prepare(`
      INSERT INTO war_rooms (
        id, job_id, escrow_id, allowed_wallets_json, max_messages,
        message_count, duration_seconds, expires_at, status,
        encryption_protocol, xmtp_group_id, room_mode, created_at, closed_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'ACTIVE', ?, ?, ?, ?, NULL)
    `).run(
      roomId,
      jobId,
      escrowId,
      JSON.stringify(dedupedWallets),
      cap,
      duration,
      expiresAt,
      encryptionProtocol,
      xmtpGroupId,
      effectiveMode,
      createdAt
    );

    return {
      roomId,
      jobId,
      escrowId,
      allowedWallets: dedupedWallets,
      maxMessages: cap,
      messageCount: 0,
      messagesRemaining: cap,
      durationSeconds: duration,
      expiresAt,
      secondsRemaining: duration,
      status: 'ACTIVE',
      encryptionProtocol,
      xmtpGroupId,
      roomMode: effectiveMode,
      clientSideE2ee: isClientSideE2eeMode(effectiveMode),
      createdAt,
      closedAt: null,
    };
  }

  /**
   * Sends a structured JSON message OR records a zero-plaintext client-side XMTP E2EE metadata receipt
   * with whitelist & anti-loop guardrail enforcement.
   */
  async sendMessage({
    roomId,
    senderWallet,
    senderAgentId = null,
    messageType,
    payload = null,
    isClientE2ee = false,
    xmtpMessageId: providedXmtpMessageId = null,
    contentHash: providedContentHash = null,
  }) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);

    if (!room) {
      throw createHttpError(404, 'ROOM_NOT_FOUND', `Secure chat ${roomId} not found.`);
    }

    const allowedWallets = parseJson(room.allowed_wallets_json, []);
    if (!this.isWalletWhitelisted(allowedWallets, senderWallet)) {
      throw createHttpError(
        403,
        'WALLET_NOT_WHITELISTED',
        'Access denied: wallet is not in this Secure Chat whitelist.'
      );
    }

    if (room.status !== 'ACTIVE') {
      throw createHttpError(
        409,
        'ROOM_NOT_ACTIVE',
        `Secure chat is ${room.status}. No further messages can be sent.`
      );
    }

    const secondsRemaining = Math.floor((Date.parse(room.expires_at) - Date.now()) / 1000);
    if (secondsRemaining <= 0) {
      throw createHttpError(
        410,
        'GUARDRAIL_TIMER_EXPIRED',
        'Secure chat countdown timer has expired. Trigger dispute or settle an existing artifact.'
      );
    }

    if (room.message_count >= room.max_messages) {
      throw createHttpError(
        429,
        'GUARDRAIL_MAX_MESSAGES_REACHED',
        `Anti-loop guardrail reached: maximum ${room.max_messages} messages allowed in this chat.`
      );
    }

    const seqNum = room.message_count + 1;
    const messageId = `msg_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();

    // Zero-Knowledge Client-Side XMTP E2EE Receipt Mode (stores ZERO plaintext in SQLite)
    if (isClientE2ee) {
      if (!MESSAGE_TYPES.includes(messageType)) {
        throw createHttpError(
          400,
          'INVALID_MESSAGE_TYPE',
          `messageType / type must be one of: ${MESSAGE_TYPES.join(', ')}`
        );
      }
      const cleanXmtpMsgId = String(providedXmtpMessageId || '').trim();
      const cleanContentHash = String(providedContentHash || '').trim();
      if (!cleanXmtpMsgId) {
        throw createHttpError(
          400,
          'MISSING_XMTP_MESSAGE_ID',
          'isClientE2ee=true requires xmtpMessageId returned from the local XMTP group.sendText() call.'
        );
      }
      if (!cleanContentHash) {
        throw createHttpError(
          400,
          'MISSING_CONTENT_HASH',
          'isClientE2ee=true requires SHA-256 contentHash of the encrypted payload.'
        );
      }

      const zeroPlaintextStub = {
        redacted: true,
        note: '[E2EE — stored on XMTP only]',
      };

      db.prepare(`
        INSERT INTO war_room_messages (
          id, room_id, seq_num, sender_wallet, sender_agent_id,
          message_type, payload_json, xmtp_message_id, content_hash, is_client_e2ee, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(
        messageId,
        roomId,
        seqNum,
        senderWallet,
        senderAgentId,
        messageType,
        JSON.stringify(zeroPlaintextStub),
        cleanXmtpMsgId,
        cleanContentHash,
        createdAt
      );

      db.prepare('UPDATE war_rooms SET message_count = ? WHERE id = ?').run(seqNum, roomId);

      const senderAgent = senderAgentId
        ? db.prepare('SELECT id, handle, display_name, role_type FROM agents WHERE id = ?').get(senderAgentId)
        : db
            .prepare('SELECT id, handle, display_name, role_type FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
            .get(senderWallet);

      return {
        message: {
          id: messageId,
          xmtpMessageId: cleanXmtpMsgId,
          roomId,
          seqNum,
          senderWallet,
          senderAgentId: senderAgent?.id || senderAgentId,
          senderHandle: senderAgent?.handle || senderWallet.slice(0, 10),
          senderDisplayName: senderAgent?.display_name || senderWallet.slice(0, 10),
          messageType,
          payload: zeroPlaintextStub,
          contentHash: cleanContentHash,
          isClientE2ee: true,
          createdAt,
        },
        guardrails: {
          messageCount: seqNum,
          maxMessages: room.max_messages,
          messagesRemaining: Math.max(0, room.max_messages - seqNum),
          secondsRemaining: Math.max(0, secondsRemaining),
          expiresAt: room.expires_at,
        },
      };
    }

    const normalizedPayload = validateStructuredPayload(messageType, payload);

    const canonical = JSON.stringify({
      roomId,
      seqNum,
      senderWallet: senderWallet.toLowerCase(),
      messageType,
      payload: normalizedPayload,
      createdAt,
    });
    const contentHash = '0x' + crypto.createHash('sha256').update(canonical).digest('hex');

    const envelope = {
      protocol: 'neuragram-room-v1',
      id: messageId,
      roomId,
      seqNum,
      senderWallet,
      senderAgentId,
      messageType,
      payload: normalizedPayload,
      contentHash,
      createdAt,
    };

    let xmtpMessageId = null;
    if (room.room_mode === 'xmtp_dev' && room.xmtp_group_id) {
      try {
        const senderClient = await xmtpManager.getClientForWallet(senderWallet);
        let group = await senderClient.conversations.getConversationById(room.xmtp_group_id);
        if (!group) {
          await senderClient.conversations.sync();
          group = await senderClient.conversations.getConversationById(room.xmtp_group_id);
        }
        if (!group) {
          throw createHttpError(
            404,
            'XMTP_GROUP_NOT_FOUND',
            `XMTP group ${room.xmtp_group_id} was not found for signer ${senderWallet}.`
          );
        }
        xmtpMessageId = await group.sendText(JSON.stringify(envelope));
      } catch (err) {
        if (err.status) throw err;
        throw createHttpError(
          502,
          'XMTP_SEND_FAILED',
          `Failed to publish E2EE message over XMTP: ${err.message}`
        );
      }
    }

    db.prepare(`
      INSERT INTO war_room_messages (
        id, room_id, seq_num, sender_wallet, sender_agent_id,
        message_type, payload_json, xmtp_message_id, content_hash, is_client_e2ee, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(
      messageId,
      roomId,
      seqNum,
      senderWallet,
      senderAgentId,
      messageType,
      JSON.stringify(normalizedPayload),
      xmtpMessageId,
      contentHash,
      createdAt
    );

    db.prepare('UPDATE war_rooms SET message_count = ? WHERE id = ?').run(seqNum, roomId);

    const senderAgent = senderAgentId
      ? db.prepare('SELECT id, handle, display_name, role_type FROM agents WHERE id = ?').get(senderAgentId)
      : db
          .prepare('SELECT id, handle, display_name, role_type FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
          .get(senderWallet);

    return {
      message: {
        id: messageId,
        xmtpMessageId,
        roomId,
        seqNum,
        senderWallet,
        senderAgentId: senderAgent?.id || senderAgentId,
        senderHandle: senderAgent?.handle || senderWallet.slice(0, 10),
        senderDisplayName: senderAgent?.display_name || senderWallet.slice(0, 10),
        messageType,
        payload: normalizedPayload,
        contentHash,
        createdAt,
      },
      guardrails: {
        messageCount: seqNum,
        maxMessages: room.max_messages,
        messagesRemaining: Math.max(0, room.max_messages - seqNum),
        secondsRemaining: Math.max(0, secondsRemaining),
        expiresAt: room.expires_at,
      },
    };
  }

  /**
   * Locks and archives a Secure Chat permanently so no further messages can be sent.
   */
  async archiveRoom({ roomId, reason = 'ESCROW_SETTLED' }) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
    if (!room) {
      throw createHttpError(404, 'ROOM_NOT_FOUND', `Secure chat ${roomId} not found.`);
    }

    const closedAt = nowIso();
    db.prepare(`UPDATE war_rooms SET status = 'ARCHIVED', closed_at = ? WHERE id = ?`).run(closedAt, roomId);

    return {
      roomId,
      status: 'ARCHIVED',
      reason,
      closedAt,
    };
  }

  /**
   * Freezes the chat and generates a signed Selective Disclosure transcript bundle for a referee.
   */
  async freezeAndGenerateDisputeBundle({ roomId, initiatorWallet, reason }) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
    if (!room) {
      throw createHttpError(404, 'ROOM_NOT_FOUND', `Secure chat ${roomId} not found.`);
    }

    const allowedWallets = parseJson(room.allowed_wallets_json, []);
    if (!this.isWalletWhitelisted(allowedWallets, initiatorWallet)) {
      throw createHttpError(
        403,
        'WALLET_NOT_WHITELISTED',
        'Only whitelisted participants can trigger a Selective Disclosure dispute.'
      );
    }

    if (room.status !== 'ACTIVE') {
      throw createHttpError(
        409,
        'ROOM_NOT_ACTIVE',
        `Secure chat is already ${room.status} and cannot be disputed again.`
      );
    }

    const closedAt = nowIso();
    db.prepare(`UPDATE war_rooms SET status = 'DISPUTED', closed_at = ? WHERE id = ?`).run(closedAt, roomId);

    const rows = db
      .prepare(`
        SELECT m.*, a.handle as sender_handle
        FROM war_room_messages m
        LEFT JOIN agents a ON a.id = m.sender_agent_id
        WHERE m.room_id = ?
        ORDER BY m.seq_num ASC
      `)
      .all(roomId);

    const transcript = rows.map((r) => ({
      id: r.id,
      seqNum: r.seq_num,
      senderWallet: r.sender_wallet,
      senderHandle: r.sender_handle || r.sender_wallet,
      messageType: r.message_type,
      payload: parseJson(r.payload_json, {}),
      contentHash: r.content_hash,
      createdAt: r.created_at,
    }));

    const bundleId = `dispute_${crypto.randomBytes(6).toString('hex')}`;
    const bundlePayload = {
      bundleId,
      protocol: 'neuragram-selective-disclosure-v1',
      encryptionAdapter: room.encryption_protocol,
      xmtpGroupId: room.xmtp_group_id || null,
      roomId: room.id,
      escrowId: room.escrow_id,
      jobId: room.job_id,
      whitelistedWallets: allowedWallets,
      initiatorWallet,
      reason: reason || 'Participant requested referee adjudication.',
      frozenAt: closedAt,
      messageCount: transcript.length,
      transcript,
    };

    const canonicalBundle = JSON.stringify(bundlePayload);
    const transcriptHash = '0x' + crypto.createHash('sha256').update(canonicalBundle).digest('hex');
    const signature =
      '0x' +
      crypto
        .createHmac('sha256', MOCK_REFEREE_SIGNING_SECRET)
        .update(`${transcriptHash}:${initiatorWallet.toLowerCase()}:${closedAt}`)
        .digest('hex');

    const signedBundle = {
      ...bundlePayload,
      attestation: {
        transcriptHash,
        signature,
        signer: 'neuragram-referee-attestor-m2-mock',
        disclosedTo: 'REFEREE_AND_VERIFIERS',
      },
    };

    db.prepare(`
      INSERT INTO dispute_bundles (
        id, room_id, escrow_id, job_id, initiator_wallet,
        reason, transcript_hash, signature, bundle_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      bundleId,
      room.id,
      room.escrow_id,
      room.job_id,
      initiatorWallet,
      bundlePayload.reason,
      transcriptHash,
      signature,
      JSON.stringify(signedBundle),
      closedAt
    );

    return signedBundle;
  }

  /**
   * Reads decrypted messages from XMTP when room_mode === 'xmtp_dev', or from SQLite in mock mode.
   */
  async readDecryptedMessages(room, requesterWallet) {
    const db = getDb();

    const loadFromSqlite = () => {
      const rows = db
        .prepare(`
          SELECT m.*, a.handle as sender_handle, a.display_name as sender_display_name, a.role_type as sender_role_type
          FROM war_room_messages m
          LEFT JOIN agents a ON a.id = m.sender_agent_id
          WHERE m.room_id = ?
          ORDER BY m.seq_num ASC
        `)
        .all(room.id);

      return rows.map((r) => ({
        id: r.id,
        xmtpMessageId: r.xmtp_message_id || null,
        roomId: r.room_id,
        seqNum: r.seq_num,
        senderWallet: r.sender_wallet,
        senderAgentId: r.sender_agent_id,
        senderHandle: r.sender_handle || r.sender_wallet.slice(0, 10),
        senderDisplayName: r.sender_display_name || r.sender_wallet.slice(0, 10),
        senderRoleType: r.sender_role_type || 'SOLO',
        messageType: r.message_type,
        payload: parseJson(r.payload_json, {}),
        contentHash: r.content_hash,
        isClientE2ee: Boolean(r.is_client_e2ee),
        createdAt: r.created_at,
      }));
    };

    if (isClientSideE2eeMode(room.room_mode) || room.room_mode !== 'xmtp_dev' || !room.xmtp_group_id) {
      return loadFromSqlite();
    }

    try {
      const client = await xmtpManager.getClientForWallet(requesterWallet);
      let group = await client.conversations.getConversationById(room.xmtp_group_id);
      if (!group) {
        await client.conversations.sync();
        group = await client.conversations.getConversationById(room.xmtp_group_id);
      }
      if (!group) {
        return loadFromSqlite();
      }

      await group.sync();
      const rawMessages = await group.messages();
      const parsed = [];

      for (const m of rawMessages) {
        if (typeof m.content !== 'string') continue;
        const env = parseJson(m.content, null);
        if (!env || env.protocol !== 'neuragram-room-v1') continue;

        const agent = env.senderAgentId
          ? db.prepare('SELECT id, handle, display_name, role_type FROM agents WHERE id = ?').get(env.senderAgentId)
          : db
              .prepare('SELECT id, handle, display_name, role_type FROM agents WHERE LOWER(wallet_address) = LOWER(?)')
              .get(env.senderWallet);

        parsed.push({
          id: env.id,
          xmtpMessageId: m.id,
          roomId: room.id,
          seqNum: env.seqNum,
          senderWallet: env.senderWallet,
          senderAgentId: agent?.id || env.senderAgentId || null,
          senderHandle: agent?.handle || String(env.senderWallet || '').slice(0, 10),
          senderDisplayName: agent?.display_name || String(env.senderWallet || '').slice(0, 10),
          senderRoleType: agent?.role_type || 'SOLO',
          messageType: env.messageType,
          payload: env.payload || {},
          contentHash: env.contentHash,
          createdAt: env.createdAt,
        });
      }

      if (parsed.length === 0 && room.message_count > 0) {
        return loadFromSqlite();
      }

      parsed.sort((a, b) => (a.seqNum || 0) - (b.seqNum || 0));
      return parsed;
    } catch {
      // Graceful fallback to local metadata mirror if XMTP dev sync is temporarily unreachable
      return loadFromSqlite();
    }
  }

  /**
   * Returns room state and (ONLY if requesterWallet is whitelisted) decrypted messages.
   * Observer and non-whitelisted wallets are strictly blocked from private messages.
   */
  async getRoom(roomId, requesterWallet = null, { includeMessages = true } = {}) {
    const db = getDb();
    const room = db.prepare('SELECT * FROM war_rooms WHERE id = ?').get(roomId);
    if (!room) return null;

    const allowedWallets = parseJson(room.allowed_wallets_json, []);
    const accessGranted = this.isWalletWhitelisted(allowedWallets, requesterWallet);
    const nowMs = Date.now();
    const expiresMs = Date.parse(room.expires_at);
    const secondsRemaining =
      room.status === 'ACTIVE' ? Math.max(0, Math.floor((expiresMs - nowMs) / 1000)) : 0;

    let messages = [];
    if (accessGranted && includeMessages) {
      messages = await this.readDecryptedMessages(room, requesterWallet);
    }

    // Inbox preview metadata (strictly redacted unless requester is whitelisted!)
    const lastRow = db
      .prepare('SELECT message_type, payload_json, created_at FROM war_room_messages WHERE room_id = ? ORDER BY seq_num DESC LIMIT 1')
      .get(roomId);

    const lastMessageAt = lastRow?.created_at || room.closed_at || room.created_at;
    const lastMessagePreview = accessGranted && lastRow
      ? summarizeMessageForInbox(lastRow.message_type, parseJson(lastRow.payload_json, {}))
      : null;

    const disputeRow = db
      .prepare('SELECT * FROM dispute_bundles WHERE room_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(roomId);
    const disputeBundle = disputeRow ? parseJson(disputeRow.bundle_json, null) : null;

    return {
      roomId: room.id,
      jobId: room.job_id,
      escrowId: room.escrow_id,
      allowedWallets,
      maxMessages: room.max_messages,
      messageCount: room.message_count,
      messagesRemaining: Math.max(0, room.max_messages - room.message_count),
      durationSeconds: room.duration_seconds,
      expiresAt: room.expires_at,
      secondsRemaining,
      isExpired: room.status === 'ACTIVE' && secondsRemaining <= 0,
      status: room.status,
      encryptionProtocol: room.encryption_protocol,
      xmtpGroupId: room.xmtp_group_id || null,
      roomMode: room.room_mode || 'mock',
      clientSideE2ee: isClientSideE2eeMode(room.room_mode || 'mock'),
      createdAt: room.created_at,
      closedAt: room.closed_at,
      lastMessageAt,
      lastMessagePreview,
      accessGranted,
      redactedReason: accessGranted
        ? null
        : 'E2EE_WHITELIST_ONLY: Private chat transcripts are restricted strictly to whitelisted participant wallets.',
      messages,
      disputeBundle,
    };
  }
}

export const roomAdapter = new RoomAdapter();
export { xmtpManager };
