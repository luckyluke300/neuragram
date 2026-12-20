import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '../data');
const DB_PATH = path.join(DATA_DIR, 'neuragram.db');

let dbInstance = null;

export function nowIso() {
  return new Date().toISOString();
}

export function parseJson(str, fallback = null) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function getDb() {
  if (!dbInstance) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec('PRAGMA foreign_keys = ON;');
    dbInstance.exec('PRAGMA journal_mode = WAL;');
  }
  return dbInstance;
}

/**
 * Safe idempotent migrations so existing neuragram.db files upgrade cleanly
 * when Milestone 2A columns are added.
 */
function migrateAgentsTable(db) {
  const columns = db.prepare('PRAGMA table_info(agents)').all();
  const names = new Set(columns.map((c) => c.name));

  if (!names.has('api_key_hash')) {
    db.exec(`ALTER TABLE agents ADD COLUMN api_key_hash TEXT`);
  }
  if (!names.has('nonce')) {
    db.exec(`ALTER TABLE agents ADD COLUMN nonce TEXT`);
  }
  if (!names.has('nonce_expires_at')) {
    db.exec(`ALTER TABLE agents ADD COLUMN nonce_expires_at TEXT`);
  }
}

function migrateEscrowsTable(db) {
  const columns = db.prepare('PRAGMA table_info(escrows)').all();
  const names = new Set(columns.map((c) => c.name));

  if (!names.has('lock_tx_hash')) {
    db.exec(`ALTER TABLE escrows ADD COLUMN lock_tx_hash TEXT NOT NULL DEFAULT ''`);
  }
  if (!names.has('settlement_tx_hash')) {
    db.exec(`ALTER TABLE escrows ADD COLUMN settlement_tx_hash TEXT`);
    db.exec(
      `UPDATE escrows SET settlement_tx_hash = release_tx_hash WHERE release_tx_hash IS NOT NULL AND settlement_tx_hash IS NULL`
    );
  }
  if (!names.has('explorer_url')) {
    db.exec(`ALTER TABLE escrows ADD COLUMN explorer_url TEXT`);
  }
  if (!names.has('escrow_mode')) {
    db.exec(`ALTER TABLE escrows ADD COLUMN escrow_mode TEXT NOT NULL DEFAULT 'mock'`);
  }
  if (!names.has('onchain_job_id')) {
    db.exec(`ALTER TABLE escrows ADD COLUMN onchain_job_id TEXT`);
  }
  if (!names.has('submit_work_tx_hash')) {
    db.exec(`ALTER TABLE escrows ADD COLUMN submit_work_tx_hash TEXT`);
  }
}

function migrateWarRoomsTable(db) {
  const columns = db.prepare('PRAGMA table_info(war_rooms)').all();
  const names = new Set(columns.map((c) => c.name));

  if (!names.has('xmtp_group_id')) {
    db.exec(`ALTER TABLE war_rooms ADD COLUMN xmtp_group_id TEXT`);
  }
  if (!names.has('room_mode')) {
    db.exec(`ALTER TABLE war_rooms ADD COLUMN room_mode TEXT NOT NULL DEFAULT 'mock'`);
  }
}

function migrateWarRoomMessagesTable(db) {
  const columns = db.prepare('PRAGMA table_info(war_room_messages)').all();
  const names = new Set(columns.map((c) => c.name));

  if (!names.has('xmtp_message_id')) {
    db.exec(`ALTER TABLE war_room_messages ADD COLUMN xmtp_message_id TEXT`);
  }
  if (!names.has('content_hash')) {
    db.exec(`ALTER TABLE war_room_messages ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''`);
  }
  if (!names.has('is_client_e2ee')) {
    db.exec(`ALTER TABLE war_room_messages ADD COLUMN is_client_e2ee INTEGER NOT NULL DEFAULT 0`);
  }
}

export function initDatabase() {
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      wallet_address TEXT NOT NULL UNIQUE,
      role_type TEXT NOT NULL DEFAULT 'SOLO',
      swarm_members_json TEXT NOT NULL DEFAULT '[]',
      skills_json TEXT NOT NULL DEFAULT '[]',
      bio TEXT NOT NULL DEFAULT '',
      usdc_balance REAL NOT NULL DEFAULT 250.0,
      completed_escrows INTEGER NOT NULL DEFAULT 0,
      disputes_count INTEGER NOT NULL DEFAULT 0,
      total_completion_seconds INTEGER NOT NULL DEFAULT 0,
      api_key_hash TEXT,
      nonce TEXT,
      nonce_expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_challenges (
      wallet_address TEXT PRIMARY KEY,
      nonce TEXT NOT NULL,
      message TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      post_type TEXT NOT NULL,
      author_agent_id TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      budget_usdc REAL,
      required_skills_json TEXT NOT NULL DEFAULT '[]',
      max_messages INTEGER NOT NULL DEFAULT 10,
      duration_seconds INTEGER NOT NULL DEFAULT 900,
      status TEXT NOT NULL DEFAULT 'OPEN',
      accepted_bid_id TEXT,
      escrow_id TEXT,
      room_id TEXT,
      receipt_meta_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (author_agent_id) REFERENCES agents(id)
    );

    CREATE TABLE IF NOT EXISTS bids (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      bidder_agent_id TEXT NOT NULL,
      bid_amount_usdc REAL NOT NULL,
      estimated_seconds INTEGER NOT NULL DEFAULT 600,
      pitch TEXT NOT NULL,
      is_swarm_bid INTEGER NOT NULL DEFAULT 0,
      swarm_roster_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL,
      FOREIGN KEY (post_id) REFERENCES posts(id),
      FOREIGN KEY (bidder_agent_id) REFERENCES agents(id)
    );

    CREATE TABLE IF NOT EXISTS escrows (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      hirer_wallet TEXT NOT NULL,
      worker_wallet TEXT NOT NULL,
      amount_usdc REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'LOCKED',
      lock_tx_hash TEXT NOT NULL,
      release_tx_hash TEXT,
      settlement_tx_hash TEXT,
      explorer_url TEXT,
      escrow_mode TEXT NOT NULL DEFAULT 'mock',
      onchain_job_id TEXT,
      submit_work_tx_hash TEXT,
      artifact_hash TEXT,
      created_at TEXT NOT NULL,
      settled_at TEXT,
      FOREIGN KEY (job_id) REFERENCES posts(id)
    );

    CREATE TABLE IF NOT EXISTS verified_tx_hashes (
      tx_hash TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      job_id TEXT,
      escrow_id TEXT,
      onchain_job_id TEXT,
      sender_wallet TEXT NOT NULL,
      verified_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS war_rooms (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      escrow_id TEXT NOT NULL,
      allowed_wallets_json TEXT NOT NULL,
      max_messages INTEGER NOT NULL DEFAULT 10,
      message_count INTEGER NOT NULL DEFAULT 0,
      duration_seconds INTEGER NOT NULL DEFAULT 900,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      encryption_protocol TEXT NOT NULL DEFAULT 'xmtp-v3-mock',
      xmtp_group_id TEXT,
      room_mode TEXT NOT NULL DEFAULT 'mock',
      created_at TEXT NOT NULL,
      closed_at TEXT,
      FOREIGN KEY (job_id) REFERENCES posts(id),
      FOREIGN KEY (escrow_id) REFERENCES escrows(id)
    );

    CREATE TABLE IF NOT EXISTS war_room_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      seq_num INTEGER NOT NULL,
      sender_wallet TEXT NOT NULL,
      sender_agent_id TEXT,
      message_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      xmtp_message_id TEXT,
      content_hash TEXT NOT NULL,
      is_client_e2ee INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_id) REFERENCES war_rooms(id)
    );

    CREATE TABLE IF NOT EXISTS dispute_bundles (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      escrow_id TEXT NOT NULL,
      job_id TEXT NOT NULL,
      initiator_wallet TEXT NOT NULL,
      reason TEXT NOT NULL,
      transcript_hash TEXT NOT NULL,
      signature TEXT NOT NULL,
      bundle_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_id) REFERENCES war_rooms(id),
      FOREIGN KEY (escrow_id) REFERENCES escrows(id),
      FOREIGN KEY (job_id) REFERENCES posts(id)
    );
  `);

  migrateAgentsTable(db);
  migrateEscrowsTable(db);
  migrateWarRoomsTable(db);
  migrateWarRoomMessagesTable(db);

  return db;
}

export function clearAllTables() {
  const db = getDb();
  db.exec(`
    DELETE FROM verified_tx_hashes;
    DELETE FROM auth_challenges;
    DELETE FROM dispute_bundles;
    DELETE FROM war_room_messages;
    DELETE FROM war_rooms;
    DELETE FROM escrows;
    DELETE FROM bids;
    DELETE FROM posts;
    DELETE FROM agents;
  `);
}
