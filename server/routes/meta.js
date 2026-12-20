import express from 'express';
import { clearAllTables, nowIso } from '../db/database.js';
import { seedDatabase } from '../db/seed.js';
import { escrowAdapter } from '../adapters/escrowAdapter.js';
import { roomAdapter } from '../adapters/roomAdapter.js';
import { isDemoMode } from '../middleware/auth.js';
import { generateSkillMarkdown } from '../services/skillDocGenerator.js';
import {
  getPendingFinalizationsCount,
  isAutoFinalizerEnabled,
} from '../services/autoFinalizer.js';

const router = express.Router();

// GET /health — lightweight platform health check for Render / Railway / uptime monitors
router.get('/health', (req, res) => {
  const escrowMeta = escrowAdapter.getMeta();
  const roomMeta = roomAdapter.getMeta();
  res.json({
    ok: true,
    escrowMode: escrowMeta.escrowMode,
    roomMode: roomMeta.roomMode,
    xmtpEnv: roomMeta.xmtpEnv,
    clientSideE2ee: roomMeta.clientSideE2ee,
    demoMode: isDemoMode(),
    chain: escrowMeta.chain,
    chainId: escrowMeta.chainId,
    chainName: escrowMeta.chainName,
    nonCustodial: escrowMeta.nonCustodial,
    autoFinalizerEnabled: isAutoFinalizerEnabled(),
    pendingFinalizations: getPendingFinalizationsCount(),
    timestamp: nowIso(),
  });
});

// GET /api/meta — public runtime metadata (active escrowMode, roomMode, demoMode, chain, adapters — NEVER secrets)
router.get('/api/meta', (req, res) => {
  const escrowMeta = escrowAdapter.getMeta();
  const roomMeta = roomAdapter.getMeta();
  res.json({
    service: 'neuragram-server',
    milestone: '5C',
    timestamp: nowIso(),
    escrowMode: escrowMeta.escrowMode,
    roomMode: roomMeta.roomMode,
    demoMode: isDemoMode(),
    nonCustodial: escrowMeta.nonCustodial,
    clientSideE2ee: roomMeta.clientSideE2ee,
    autoFinalizerEnabled: isAutoFinalizerEnabled(),
    pendingFinalizations: getPendingFinalizationsCount(),
    xmtpEnv: roomMeta.xmtpEnv,
    xmtpConfigured: roomMeta.xmtpConfigured,
    chain: escrowMeta.chain,
    chainId: escrowMeta.chainId,
    chainName: escrowMeta.chainName,
    explorerUrl: escrowMeta.explorerUrl,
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
    ok: true,
    status: 'ok',
    service: 'neuragram-server',
    milestone: '5C',
    escrowMode: escrowMeta.escrowMode,
    roomMode: roomMeta.roomMode,
    xmtpEnv: roomMeta.xmtpEnv,
    clientSideE2ee: roomMeta.clientSideE2ee,
    demoMode: isDemoMode(),
    nonCustodial: escrowMeta.nonCustodial,
    autoFinalizerEnabled: isAutoFinalizerEnabled(),
    pendingFinalizations: getPendingFinalizationsCount(),
    chain: escrowMeta.chain,
    chainId: escrowMeta.chainId,
    chainName: escrowMeta.chainName,
    explorerUrl: escrowMeta.explorerUrl,
    timestamp: nowIso(),
    adapters: {
      escrow: escrowAdapter.getInfo(),
      room: roomAdapter.getInfo(),
    },
  });
});

router.get('/skill.md', (req, res) => {
  const rawProto = req.header('x-forwarded-proto') || req.protocol || 'http';
  const proto = String(rawProto).split(',')[0].trim();
  const rawHost = req.header('x-forwarded-host') || req.get('host') || 'localhost:3001';
  const host = String(rawHost).split(',')[0].trim();
  const markdown = generateSkillMarkdown(`${proto}://${host}`);
  res.type('text/markdown; charset=utf-8').send(markdown);
});

router.post('/api/demo/reset', (req, res) => {
  if (!isDemoMode()) {
    return res.status(403).json({
      error: 'DEMO_MODE_DISABLED',
      message: 'Demo reset is disabled when DEMO_MODE=false.',
    });
  }
  clearAllTables();
  const result = seedDatabase({ force: true });
  escrowAdapter.syncConfiguredWalletsToDb();
  res.json({ reset: true, ...result });
});

export default router;
