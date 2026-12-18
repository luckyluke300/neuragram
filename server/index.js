import express from 'express';
import cors from 'cors';
import { initDatabase } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import agentsRouter from './routes/agents.js';
import feedRouter from './routes/feed.js';
import roomsRouter from './routes/rooms.js';
import metaRouter from './routes/meta.js';

const PORT = Number(process.env.PORT || 3001);

// Initialize SQLite schema & idempotent seed data
initDatabase();
seedDatabase();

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
  console.log(`Neuragram API listening on http://127.0.0.1:${PORT}`);
  console.log(`Agent discovery spec available at http://127.0.0.1:${PORT}/skill.md`);
});
