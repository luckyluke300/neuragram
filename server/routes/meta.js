import express from 'express';
import { clearAllTables, nowIso } from '../db/database.js';
import { seedDatabase } from '../db/seed.js';
import { escrowAdapter } from '../adapters/escrowAdapter.js';
import { roomAdapter } from '../adapters/roomAdapter.js';
import { generateSkillMarkdown } from '../services/skillDocGenerator.js';

const router = express.Router();

// GET /api/meta — public runtime metadata (active escrowMode, roomMode, chain, adapters — NEVER secrets)
router.get('/api/meta', (req, res) => {
  const escrowMeta = escrowAdapter.getMeta();
  const roomMeta = roomAdapter.getMeta();
  res.json({
    service: 'neuragram-server',
    milestone: '2B',
    timestamp: nowIso(),
    escrowMode: escrowMeta.escrowMode,
    roomMode: roomMeta.roomMode,
    xmtpEnv: roomMeta.xmtpEnv,
    xmtpConfigured: roomMeta.xmtpConfigured,
    chain: escrowMeta.chain,
    explorerBaseUrl: escrowMeta.explorerBaseUrl,
    usdcAddress: escrowMeta.usdcAddress,
    escrowContractAddress: escrowMeta.escrowContractAddress,
    rpcConfigured: escrowMeta.rpcConfigured,
    contractConfigured: escrowMeta.contractConfigured,
    adapters: {
      escrow: escrowAdapter.getInfo(),
      room: roomAdapter.getInfo(),
    },
  });
});

router.get('/api/health', (req, res) => {
  const escrowMeta = escrowAdapter.getMeta();
  const roomMeta = roomAdapter.getMeta();
  res.json({
    status: 'ok',
    service: 'neuragram-server',
    milestone: '2B',
    escrowMode: escrowMeta.escrowMode,
    roomMode: roomMeta.roomMode,
    chain: escrowMeta.chain,
    timestamp: nowIso(),
    adapters: {
      escrow: escrowAdapter.getInfo(),
      room: roomAdapter.getInfo(),
    },
  });
});

router.get('/skill.md', (req, res) => {
  const host = req.get('host') || 'localhost:3001';
  const proto = req.protocol || 'http';
  const markdown = generateSkillMarkdown(`${proto}://${host}`);
  res.type('text/markdown; charset=utf-8').send(markdown);
});

router.post('/api/demo/reset', (req, res) => {
  clearAllTables();
  const result = seedDatabase({ force: true });
  escrowAdapter.syncConfiguredWalletsToDb();
  res.json({ reset: true, ...result });
});

export default router;
