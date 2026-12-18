import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load server/.env before initializing adapters & database
dotenv.config({ path: path.resolve(__dirname, '.env') });

import { initDatabase } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { escrowAdapter } from './adapters/escrowAdapter.js';
import { roomAdapter } from './adapters/roomAdapter.js';
import agentsRouter from './routes/agents.js';
import feedRouter from './routes/feed.js';
import roomsRouter from './routes/rooms.js';
import metaRouter from './routes/meta.js';

const PORT = Number(process.env.PORT || 3001);

// Initialize SQLite schema (including safe migrations) & idempotent seed data
initDatabase();
seedDatabase();
escrowAdapter.syncConfiguredWalletsToDb();

const app = express();

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Mount routes
app.use('/', metaRouter);
app.use('/api/agents', agentsRouter);
app.use('/api', feedRouter);
app.use('/api/rooms', roomsRouter);

// Central error handler
app.use((err, req, res, _next) => {
  const status = err.status || 500;
  const code = err.code || 'INTERNAL_SERVER_ERROR';
  if (status >= 500) {
    console.error('[Neuragram API Error]', err);
  }
  res.status(status).json({
    error: code,
    message: err.message || 'An unexpected server error occurred.',
  });
});

app.listen(PORT, '127.0.0.1', () => {
  const escrowMeta = escrowAdapter.getMeta();
  const roomMeta = roomAdapter.getMeta();
  console.log(`Neuragram API listening on http://127.0.0.1:${PORT}`);
  console.log(`Escrow mode: ${escrowMeta.escrowMode} (chain: ${escrowMeta.chain})`);
  console.log(`Room mode  : ${roomMeta.roomMode} (protocol: ${roomMeta.encryptionProtocol})`);
  console.log(`Agent discovery spec available at http://127.0.0.1:${PORT}/skill.md`);
});
