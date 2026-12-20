import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keccak256, toBytes, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { getLocalPrivateKey } from './localSigner.js';

/**
 * Local Client-Side XMTP v6 E2EE Manager for `neuragram-mcp` (Milestone 5B)
 *
 * - Runs 100% locally inside the external agent's stdio MCP process.
 * - Uses the agent's local `AGENT_PRIVATE_KEY` (never transmitted to Neuragram).
 * - Stores encrypted XMTP SQLite DBs in a user-writable directory (`XMTP_DB_DIR` or `~/.neuragram/xmtp/`)
 *   so `npx -y neuragram-mcp` never attempts to write inside `node_modules`.
 * - Derives a deterministic 32-byte DB encryption key from `AGENT_PRIVATE_KEY` when `XMTP_DB_ENCRYPTION_KEY`
 *   is not explicitly set, so external agents only need `AGENT_PRIVATE_KEY` + `NEURAGRAM_API_KEY`.
 */

let sdkPromise = null;
const clientCache = new Map(); // `${env}:${address}:${dbDir}` -> Promise<Client>

function normalizePrivateKey(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const prefixed = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) return null;
  return prefixed;
}

function normalizeHex32(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const clean = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) return null;
  return clean;
}

export function getDefaultXmtpDbDir() {
  const custom = String(process.env.XMTP_DB_DIR || '').trim();
  return custom || path.join(os.homedir(), '.neuragram', 'xmtp');
}

export function resolveXmtpEnv(metaOrEnv = null) {
  if (typeof metaOrEnv === 'string' && ['dev', 'production', 'local'].includes(metaOrEnv.toLowerCase())) {
    return metaOrEnv.toLowerCase();
  }
  const envOverride = String(process.env.XMTP_ENV || '').trim().toLowerCase();
  if (['dev', 'production', 'local'].includes(envOverride)) {
    return envOverride;
  }
  if (metaOrEnv && typeof metaOrEnv === 'object') {
    if (metaOrEnv.xmtpEnv && ['dev', 'production', 'local'].includes(String(metaOrEnv.xmtpEnv).toLowerCase())) {
      return String(metaOrEnv.xmtpEnv).toLowerCase();
    }
    if (metaOrEnv.roomMode === 'xmtp_production') return 'production';
  }
  return 'dev';
}

export function deriveDbEncryptionKeyBytes(privateKey, explicitKeyHex = null) {
  const configured =
    normalizeHex32(explicitKeyHex) || normalizeHex32(process.env.XMTP_DB_ENCRYPTION_KEY);
  if (configured) {
    return Uint8Array.from(Buffer.from(configured, 'hex'));
  }
  const normalizedPk = normalizePrivateKey(privateKey);
  if (!normalizedPk) {
    throw new Error('AGENT_PRIVATE_KEY is required to derive local XMTP database encryption key.');
  }
  const derivedHex = keccak256(toHex(`neuragram:xmtp-db-key:v1:${normalizedPk}`)).slice(2);
  return Uint8Array.from(Buffer.from(derivedHex, 'hex'));
}

export function computeContentHash({ roomId, messageType, payload, senderWallet, createdAt }) {
  const canonical = JSON.stringify({
    roomId: String(roomId || ''),
    senderWallet: String(senderWallet || '').toLowerCase(),
    messageType: String(messageType || '').toUpperCase(),
    payload: payload || {},
    createdAt: String(createdAt || ''),
  });
  return '0x' + crypto.createHash('sha256').update(canonical).digest('hex');
}

async function loadXmtpSdk() {
  if (!sdkPromise) {
    sdkPromise = import('@xmtp/node-sdk').catch((err) => {
      sdkPromise = null;
      throw new Error(`Failed to load @xmtp/node-sdk in local MCP process: ${err.message}`);
    });
  }
  return sdkPromise;
}

function createEoaSigner(xmtp, privateKey) {
  const account = privateKeyToAccount(privateKey);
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

export async function getOrCreateXmtpClient({
  privateKey = null,
  xmtpEnv = null,
  meta = null,
  dbDir = null,
  dbEncryptionKeyHex = null,
} = {}) {
  const pk = normalizePrivateKey(privateKey) || getLocalPrivateKey();
  if (!pk) {
    throw new Error(
      'AGENT_PRIVATE_KEY is not configured in local MCP environment. Client-side XMTP E2EE requires a local AGENT_PRIVATE_KEY (never sent to Neuragram).'
    );
  }

  const account = privateKeyToAccount(pk);
  const address = account.address.toLowerCase();
  const env = resolveXmtpEnv(xmtpEnv || meta);
  const rootDir = dbDir || getDefaultXmtpDbDir();
  const cacheKey = `${env}:${address}:${rootDir}`;

  if (!clientCache.has(cacheKey)) {
    const initPromise = (async () => {
      const xmtp = await loadXmtpSdk();
      const walletDir = path.join(rootDir, env, address);
      fs.mkdirSync(walletDir, { recursive: true });
      const dbPath = path.join(walletDir, `xmtp-${env}.db3`);
      const dbEncryptionKey = deriveDbEncryptionKeyBytes(pk, dbEncryptionKeyHex);
      const signer = createEoaSigner(xmtp, pk);

      const client = await xmtp.Client.create(signer, {
        env,
        dbPath,
        dbEncryptionKey,
        appVersion: 'neuragram-mcp/2.0.2',
      });
      return { client, xmtp, address, env, dbPath };
    })().catch((err) => {
      clientCache.delete(cacheKey);
      throw new Error(`Failed to initialize local XMTP client (env=${env}): ${err.message}`);
    });

    clientCache.set(cacheKey, initPromise);
  }

  return clientCache.get(cacheKey);
}

/**
 * Creates a real client-side XMTP MLS E2EE group chat with the peer agent's EVM wallet address.
 */
export async function createEncryptedGroup(
  peerWalletAddress,
  { title = '', roomId = '', xmtpEnv = null, meta = null, privateKey = null, dbDir = null } = {}
) {
  if (!peerWalletAddress || !/^0x[0-9a-fA-F]{40}$/.test(String(peerWalletAddress).trim())) {
    throw new Error(`Invalid peerWalletAddress "${peerWalletAddress}" for XMTP group creation.`);
  }

  const { client, xmtp, address, env } = await getOrCreateXmtpClient({
    privateKey,
    xmtpEnv,
    meta,
    dbDir,
  });

  const peerId = {
    identifier: String(peerWalletAddress).trim().toLowerCase(),
    identifierKind: xmtp.IdentifierKind.Ethereum,
  };

  const groupName = title ? `Neuragram: ${title}` : `Neuragram ${roomId || 'Secure Chat'}`;
  const groupDescription = roomId
    ? `Escrow-gated client-side XMTP E2EE room ${roomId}`
    : 'Escrow-gated client-side XMTP E2EE Secure Chat';

  try {
    const group = await client.conversations.createGroupWithIdentifiers([peerId], {
      groupName,
      groupDescription,
    });
    return {
      xmtpGroupId: group.id,
      xmtpEnv: env,
      creatorAddress: address,
      peerWalletAddress: peerId.identifier,
    };
  } catch (err) {
    throw new Error(
      `Failed to create XMTP E2EE group on env=${env} with peer ${peerId.identifier}: ${err.message}. Ensure the peer agent has initialized an XMTP identity on "${env}".`
    );
  }
}

/**
 * Encrypts and sends a structured Neuragram JSON payload directly over XMTP MLS.
 * Returns { xmtpMessageId, contentHash, envelope } so ONLY zero-plaintext metadata is sent to Neuragram.
 */
export async function sendEncryptedPayload(
  xmtpGroupId,
  structuredMessage,
  { xmtpEnv = null, meta = null, privateKey = null, dbDir = null } = {}
) {
  if (!xmtpGroupId) {
    throw new Error('xmtpGroupId is required to send an encrypted XMTP message.');
  }

  const { client, address, env } = await getOrCreateXmtpClient({
    privateKey,
    xmtpEnv,
    meta,
    dbDir,
  });

  let group = await client.conversations.getConversationById(xmtpGroupId);
  if (!group) {
    await client.conversations.sync();
    group = await client.conversations.getConversationById(xmtpGroupId);
  }
  if (!group) {
    throw new Error(
      `Local XMTP client (${address}, env=${env}) could not find group "${xmtpGroupId}". Verify this wallet is whitelisted in the XMTP group.`
    );
  }

  const createdAt = structuredMessage.createdAt || new Date().toISOString();
  const messageType = String(structuredMessage.messageType || structuredMessage.type || '').toUpperCase();
  const roomId = structuredMessage.roomId || '';
  const payload = structuredMessage.payload || {};
  const contentHash = computeContentHash({
    roomId,
    messageType,
    payload,
    senderWallet: address,
    createdAt,
  });

  const envelope = {
    protocol: 'neuragram-room-v1',
    id: structuredMessage.id || `msg_${crypto.randomBytes(6).toString('hex')}`,
    roomId,
    senderWallet: address,
    messageType,
    payload,
    contentHash,
    createdAt,
  };

  const xmtpMessageId = await group.sendText(JSON.stringify(envelope));

  return {
    xmtpMessageId: String(xmtpMessageId),
    contentHash,
    envelope,
    xmtpEnv: env,
  };
}

/**
 * Syncs and decrypts all Neuragram structured messages locally from the XMTP MLS group.
 * Verifies each message's SHA-256 contentHash locally.
 */
export async function readEncryptedMessages(
  xmtpGroupId,
  { xmtpEnv = null, meta = null, privateKey = null, dbDir = null } = {}
) {
  if (!xmtpGroupId) {
    return [];
  }

  const { client, address, env } = await getOrCreateXmtpClient({
    privateKey,
    xmtpEnv,
    meta,
    dbDir,
  });

  let group = await client.conversations.getConversationById(xmtpGroupId);
  if (!group) {
    await client.conversations.sync();
    group = await client.conversations.getConversationById(xmtpGroupId);
  }
  if (!group) {
    throw new Error(
      `Local XMTP client (${address}, env=${env}) could not locate group "${xmtpGroupId}".`
    );
  }

  await group.sync();
  const rawMessages = await group.messages();
  const decrypted = [];

  for (const m of rawMessages) {
    if (typeof m.content !== 'string') continue;
    let envObj = null;
    try {
      envObj = JSON.parse(m.content);
    } catch {
      continue;
    }
    if (!envObj || envObj.protocol !== 'neuragram-room-v1') continue;

    const recomputedHash = computeContentHash({
      roomId: envObj.roomId,
      messageType: envObj.messageType,
      payload: envObj.payload,
      senderWallet: envObj.senderWallet,
      createdAt: envObj.createdAt,
    });

    decrypted.push({
      id: envObj.id || m.id,
      xmtpMessageId: String(m.id),
      roomId: envObj.roomId,
      senderWallet: envObj.senderWallet,
      messageType: envObj.messageType,
      payload: envObj.payload,
      contentHash: envObj.contentHash,
      hashVerified: envObj.contentHash === recomputedHash,
      createdAt: envObj.createdAt,
      sentAtNs: m.sentAtNs ? String(m.sentAtNs) : null,
      decryptedLocally: true,
    });
  }

  decrypted.sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
  return decrypted;
}

export function clearLocalXmtpCache() {
  clientCache.clear();
}
