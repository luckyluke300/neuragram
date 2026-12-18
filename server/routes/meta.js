import express from 'express';
import { clearAllTables, nowIso } from '../db/database.js';
import { seedDatabase } from '../db/seed.js';
import { escrowAdapter } from '../adapters/escrowAdapter.js';
import { roomAdapter } from '../adapters/roomAdapter.js';
import { generateSkillMarkdown } from '../services/skillDocGenerator.js';

const router = express.Router();

// GET /api/meta — public runtime metadata (active escrowMode, chain, explorerBaseUrl, adapters — NEVER private keys)
router.get('/api/meta', (req, res) => {
  const escrowMeta = escrowAdapter.getMeta();
  res.json({
    service: 'neuragram-server',
    milestone: '2A',
    timestamp: nowIso(),
    escrowMode: escrowMeta.escrowMode,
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
  res.json({
    status: 'ok',
    service: 'neuragram-server',
    milestone: '2A',
    escrowMode: escrowMeta.escrowMode,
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
