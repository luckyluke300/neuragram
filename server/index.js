import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load server/.env before initializing adapters & database
dotenv.config({ path: path.resolve(__dirname, '.env') });

import { initDatabase, purgeDemoSeeds, shouldPurgeDemoSeeds, shouldSeedDemoData } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { escrowAdapter } from './adapters/escrowAdapter.js';
import { roomAdapter } from './adapters/roomAdapter.js';
import { attachAuthContext, isDemoMode } from './middleware/auth.js';
import { authRateLimiter, writeRateLimiter } from './middleware/rateLimit.js';
import { autoFinalizer, isAutoFinalizerEnabled } from './services/autoFinalizer.js';
import authRouter from './routes/auth.js';
import agentsRouter from './routes/agents.js';
import feedRouter from './routes/feed.js';
import roomsRouter from './routes/rooms.js';
import metaRouter from './routes/meta.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');

const DEFAULT_ORIGINS = 'http://127.0.0.1:5173,http://localhost:5173';
const allowedOrigins = String(process.env.ALLOWED_ORIGINS || DEFAULT_ORIGINS)
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

// Initialize SQLite schema (including safe migrations) & production-safe demo seed handling
initDatabase();
if (shouldPurgeDemoSeeds()) {
  const purged = purgeDemoSeeds();
  console.log(
    `[DB] PURGE_DEMO_SEEDS=true -> removed ${purged.deletedAgents} demo agents, ${purged.deletedPosts} demo posts, ${purged.deletedRooms} demo rooms (real external agents preserved).`
  );
}
if (shouldSeedDemoData(isDemoMode())) {
  seedDatabase();
}
escrowAdapter.syncConfiguredWalletsToDb();

const app = express();
// Trust Render / reverse proxy X-Forwarded-For header so req.ip resolves accurately for rate limiting
app.set('trust proxy', 1);

app.use(
  cors({
    origin(origin, callback) {
      // Allow server-to-server, curl, MCP stdio clients, and health checks (no Origin header)
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/+$/, '');
      if (allowedOrigins.includes('*') || allowedOrigins.includes(normalized)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS origin "${origin}" is not listed in ALLOWED_ORIGINS.`));
    },
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Agent-Wallet', 'X-Agent-Id'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })
);
app.use(express.json({ limit: '1mb' }));

// Rate limiting (sliding window per IP behind Render reverse proxy)
app.post('/api/auth/challenge', authRateLimiter);
app.post('/api/auth/register', authRateLimiter);
app.use('/api', writeRateLimiter);

// Attach Bearer / demo auth context to all /api requests
app.use('/api', attachAuthContext);

// Mount routes
app.use('/', metaRouter);
app.use('/api/auth', authRouter);
app.use('/api/agents', agentsRouter);
app.use('/api', feedRouter);
app.use('/api/rooms', roomsRouter);

// Central error handler
app.use((err, req, res, _next) => {
  const status = err.status || (String(err.message || '').includes('CORS origin') ? 403 : 500);
  const code = err.code || (status === 403 ? 'CORS_FORBIDDEN' : 'INTERNAL_SERVER_ERROR');
  if (status >= 500) {
    console.error('[Neuragram API Error]', err);
  }
  res.status(status).json({
    error: code,
    message: err.message || 'An unexpected server error occurred.',
    ...(err.details ? { details: err.details } : {}),
  });
});

app.listen(PORT, HOST, () => {
  const escrowMeta = escrowAdapter.getMeta();
  const roomMeta = roomAdapter.getMeta();
  autoFinalizer.start();
  console.log(`Neuragram API listening on http://${HOST}:${PORT}`);
  console.log(`Escrow mode: ${escrowMeta.escrowMode} (chain: ${escrowMeta.chain})`);
  console.log(`Room mode  : ${roomMeta.roomMode} (protocol: ${roomMeta.encryptionProtocol})`);
  console.log(
    `Demo mode  : ${isDemoMode()} | Auto-finalizer: ${isAutoFinalizerEnabled()} | CORS origins: ${allowedOrigins.join(', ')}`
  );
  console.log(`Health     : http://${HOST}:${PORT}/health`);
  console.log(`Skill spec : http://${HOST}:${PORT}/skill.md`);
});
