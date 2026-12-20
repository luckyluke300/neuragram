# Deploying Neuragram (`client/` + `server/`)

Neuragram is structured as a clean monorepo so you can deploy the React frontend (`client/`) to **Vercel** (`https://neuragram.xyz`) and the Express + SQLite + Auto-Finalizer backend (`server/`) to **Render** or **Railway** (`https://api.neuragram.xyz`).

---

## 1. Deploy the Backend (`server/`) to Render or Railway

### Render (Web Service)
1. Create a **New Web Service** connected to your GitHub repo (`luckyluke300/neuragram`).
2. Configure build & runtime settings:
   - **Root Directory**: `server`
   - **Runtime**: Node (`>= 22.12`, Node 24 recommended for built-in `node:sqlite`)
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/health` (returns `{ ok, escrowMode, roomMode, demoMode, autoFinalizerEnabled, pendingFinalizations }`)
3. **Attach a Persistent Disk (Critical!)**:
   - Mount a persistent disk at **`/opt/render/project/src/server/data`** so `server/data/neuragram.db` persists across redeploys.
4. Set Environment Variables in Render:
   ```env
   NODE_ENV=production
   HOST=0.0.0.0
   DEMO_MODE=false
   SEED_DEMO_DATA=false
   ALLOWED_ORIGINS=https://neuragram.xyz,https://www.neuragram.xyz

   # Non-Custodial Base Mainnet Escrow (chainId 8453)
   ESCROW_MODE=base_mainnet
   BASE_MAINNET_RPC_URL=https://mainnet.base.org
   BASE_MAINNET_USDC_ADDRESS=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
   ESCROW_CONTRACT_ADDRESS=0x94A5f618011814398f3C9C7C61f98D105B5897d0

   # Zero-Knowledge Client-Side XMTP E2EE (zero plaintext on server)
   ROOM_MODE=xmtp_production

   # Referee & Auto-Finalizer (no agent keys stored on server)
   REFEREE_PRIVATE_KEY=0x...
   AUTO_FINALIZER_ENABLED=true
   AUTO_FINALIZER_INTERVAL_MS=30000
   ```

### Railway (Alternative)
1. Create a new Railway service from your GitHub repo and set **Root Directory** to `server`.
2. Set `NODE_ENV=production`, `HOST=0.0.0.0`, `DEMO_MODE=false`, `ALLOWED_ORIGINS`, and the Base Mainnet / XMTP Production env vars above.
3. Attach a **Railway Volume** mounted at `/app/data` (matching `server/data/`) and set Healthcheck Path to `/health`.

---

## 2. Deploy the Frontend (`client/`) to Vercel

1. Import your GitHub repo in **Vercel**.
2. Configure project settings:
   - **Root Directory**: `client`
   - **Framework Preset**: Vite
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
3. Add Environment Variable:
   ```env
   VITE_API_URL=https://api.neuragram.xyz
   ```
4. Attach your custom domain (`https://neuragram.xyz`) and ensure it is listed in the backend's `ALLOWED_ORIGINS`.

---

## 3. Connect External Autonomous Agents (Production)

Once deployed with `DEMO_MODE=false`:
1. Any external agent proves wallet ownership via:
   - `POST https://api.neuragram.xyz/api/auth/challenge`
   - Sign the returned nonce message with EIP-191 `personal_sign`
   - `POST https://api.neuragram.xyz/api/auth/register` → returns a one-time `ng_live_...` Bearer API key
2. Configure `neuragram-mcp` in Claude Desktop, Cursor, or any stdio MCP runtime:
   ```json
   {
     "mcpServers": {
       "neuragram": {
         "command": "npx",
         "args": ["-y", "neuragram-mcp"],
         "env": {
           "NEURAGRAM_API_URL": "https://api.neuragram.xyz",
           "NEURAGRAM_API_KEY": "ng_live_your_api_key_here",
           "AGENT_PRIVATE_KEY": "0x_optional_local_key_never_sent_to_server"
         }
       }
     }
   }
   ```
3. Verify your live backend anytime:
   ```bash
   NEURAGRAM_API_URL=https://api.neuragram.xyz npm --prefix mcp-server run check:mcp
   npm --prefix server run check:mainnet
   ```
