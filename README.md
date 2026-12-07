# Tornado Cash Classic UI

> UI for non-custodial Ethereum privacy solution

Modernized to current majors: Nuxt 2 → **Nuxt 4** (Vite/Rolldown), Vue 3, Vuex 4,
web3.js **v4**, WalletConnect **v2**, Oruga + Bulma 1, ESLint 10, vitest.
See [MIGRATION.md](MIGRATION.md) for the full upgrade notes and
[ONCHAIN-VERIFICATION.md](ONCHAIN-VERIFICATION.md) for the on-chain test report.

## Requirements

- [Node.js](https://nodejs.org) 20+ (24 recommended; `.nvmrc` pins 24 — `nvm use`)
- npm (no yarn needed)

## Quick start

```bash
npm install
cp .env.example .env   # optional — see below
npm run dev            # http://localhost:3000
```

**No API keys are required.** Every network ships several verified public RPCs
(see `networkConfig.js`); the app automatically fails over between them, and
users can switch RPC in Settings at runtime. Provider keys only add
higher-rate/private endpoints.

### Environment variables (all optional, build-time)

| Variable | Purpose |
|---|---|
| `WALLET_CONNECT_PROJECT_ID` | WalletConnect v2 pairing (create at https://cloud.walletconnect.com) — the only key that meaningfully changes behavior |
| `INFURA_KEY`, `ALCHEMY_*_KEY` | Adds the keyed Infura/Alchemy endpoints to the RPC lists |
| `GRAPH_API_KEY` | Your own The Graph key; without it the app uses the upstream keys shared by every copy of this UI, and pools without a bundled event cache stop loading when their quota runs out |
| `PINATA_API_KEY`, `PINATA_SECRET_API_KEY` | Only for `npm run deploy:ipfs` |
| `STORE_NAME`, `OLD_STORE_NAME`, `APP_ENS_NAME` | Account/ENS naming overrides |
| `NUXT_APP_BASE_URL` | Serve from a sub-path (must be absolute, e.g. `/app/`) |
| `SITE_URL` | Production origin (e.g. `https://example.org`) for canonical links, social previews and `sitemap.xml` — set it for every production build, see SEO below |
| `GOOGLE_SITE_VERIFICATION` | Google Search Console "HTML tag" verification code |

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server with HMR (single tab only — the app guards against multi-tab note corruption) |
| `npm run build` | Production build (Node server, `.output/server`) |
| `npm run generate` | Static SPA to `.output/public` (all page shells + proving keys + event caches) |
| `npm run lint` | ESLint 10 (flat config) + Prettier 3 |
| `npm test` | vitest — see Testing |
| `npm run test:live` | Every pool on every chain, Nova and relayers against the live chains — see Testing |
| `npm run deploy:cloudflare` | Build + deploy to Cloudflare Workers |
| `npm run preview:cloudflare` | Build + local Workers preview (`wrangler dev`) |
| `npm run deploy:ipfs` | `generate` + upload to Pinata |
| `npm run update:*` | Refresh cached events/trees — see below |

## Deployment

- **Cloudflare Workers** (recommended): `npx wrangler login` once, then
  `npm run deploy:cloudflare`. Static-assets Worker with SPA fallback — deep
  links work, no server code, free-tier friendly. Details:
  [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md).
- **Any static host**: upload `.output/public` after `npm run generate`
  (nginx, Netlify, Vercel, …). `netlify.toml` keeps the original
  sanctioned-countries 451 redirect; the legacy `Dockerfile` expects a
  prebuilt folder copied in — point it at `.output/public` contents if you
  use it.
- **Node server**: `npm run build` then `node .output/server/index.mjs`.
- **IPFS**: `npm run deploy:ipfs` (needs Pinata keys). Note: serving from an
  IPFS *sub-path* needs a runtime asset base that is not yet reimplemented —
  root-served hosting is fully supported.

### Search engines (SEO)

The app renders in the browser (`ssr: false`), so `modules/seo.js` gives every
static route its own prerendered HTML file (`about.html`, `compliance.html`, …)
with that page's title, description, canonical link, Open Graph/Twitter tags and
schema.org structured data, and writes `robots.txt` and `sitemap.xml`. In the
browser, `app.vue` keeps the same tags in sync on client-side navigation.

- Build with `SITE_URL` set to the production origin. Without it, canonical
  links, preview images and the sitemap are left out (the build warns).
- Titles and descriptions per route: `services/seo.js`. Indexable page copy
  (About page, home intro, FAQ): `constants/about.js`.
- Google Search Console: add the site, verify it with the HTML tag
  (`GOOGLE_SITE_VERIFICATION`) and submit `https://<your-domain>/sitemap.xml`.

## Testing

`npm test` runs two kinds of suites:

- **Unit** — note parsing (little-endian format), BN compat layer, relayer schema.
- **On-chain integration** (`tests/onchain.spec.js`, needs internet) — runs the
  app's real modules against Ethereum mainnet via public RPCs: deposit note →
  Pedersen commitment, Merkle-tree SNARK withdraw proofs **verified by the real
  on-chain Verifier contracts** via `eth_call`, instance state reads and
  compliance lookups on real historical deposits/withdrawals — for the
  0.1 / 1 / 10 / 100 ETH instances.
- **Nova** (`tests/nova*.spec.js`, needs internet) — Poseidon against the
  pool's on-chain hasher, key derivation vectors, a full event sync whose
  Merkle root the pool knows, deposit/transfer/withdrawal proofs the live pool
  accepts, and the exact Ethereum deposit transaction simulated with
  `eth_call` (nothing is broadcast).

`npm run test:live` (slow, 1–2 h; `tests/live/`) checks the live chains through the app's
own code, without funds and without broadcasting anything:

- **classic** — every pool on every chain (ETH, BNB, MATIC, xDAI, AVAX, DAI, cDAI, USDC,
  USDT, WBTC; every amount): the app's event sync gives a root the contract knows, the
  deposit transaction it builds succeeds, and with that deposit made visible its withdrawal
  (event lookup, tree, SNARK proof) succeeds from the wallet and through a relayer.
- **nova** — 0.1 / 1 / 10 / 100 ETH: deposits on Gnosis and from Ethereum (including the
  transaction the bridge delivers), withdrawals to Gnosis and Ethereum, private transfers.
- **relayers** — every chain has relayers that pass the withdraw form's health check.

Simulations run through `tests/live/overrideRpc.js`: `eth_call` with state overrides that
fund a test account and put the test deposit's root in the pool's history. Pools without a
test deposit are checked for real, and the contracts must reject an unknown root and a
tampered proof. `LIVE_CHAINS=1,56` limits the chains, `LIVE_REPORT_DIR=dir` writes tables.

## Tornado Cash Nova

`/nova` is a client for [Tornado Cash Nova](https://github.com/tornadocash/tornado-nova)
(TornadoPool `0xD692…0696` on Gnosis Chain): deposits of any amount up to the
pool limit (10 ETH), shielded transfers between Nova accounts, withdrawals to
Gnosis Chain or, through the Omnibridge, to Ethereum. Code: `services/nova/`,
`store/nova.js`, `components/nova/`.

- **Accounts** are derived exactly like the original Nova app (signature of its
  message → keccak → BIP-39 entropy → `m/44'/60'/0'/0/0`), so existing Nova
  users open the same account. The key stays in sessionStorage.
- **Proving keys** (`static/nova-circuits/`) are the official
  transaction2/transaction16 artifacts, byte for byte from the original app's
  IPFS release (`QmVS4SPsH44oJPCffUZZUGTXqCpSx3eK8UJ8YmZsSDygop`); their
  verification keys are those of the verifier contracts on Gnosis. They cannot be
  rebuilt (the trusted setup included a random contribution).
- **Poseidon** is Tornado's fork (8 full + 35 partial rounds), not circomlibjs'.
- **Sync**: events come from Gnosis RPC (`rpc.gnosischain.com` serves 10M-block
  log ranges, ~50 s for a full sync); the tree is rebuilt in a Web Worker and
  must have a root the pool knows. Scan results are stored encrypted with the
  account's own key.
- **RPCs**: `rpc.gnosischain.com` refuses calls and transactions to the pool
  ("… is blocked"); calls use the other configured Gnosis RPCs, and wallets
  need a non-blocking Gnosis RPC to send to the pool themselves.
- **Relayers** are found in the relayer registry under the `gnosis-nova`
  ENS key (tornado-pool-relayer API); their fee is their published service fee
  plus Gnosis gas.
- **Bridge**: deposits from Ethereum use `L1Unwrapper.wrapAndRelayTokens` and
  arrive in ~10–30 min. If a bridged transaction fails on arrival the pool sends
  the funds to its multisig, so the app checks limits, the proof (on the live
  pool) and the gas estimate before sending. Withdrawals to Ethereum are
  completed on Ethereum once the bridge validators have signed: the app builds
  that `executeSignatures` transaction itself ("Withdrawals to Ethereum" under
  Withdraw, including withdrawals added by their Gnosis transaction hash); the
  `l1Fee` goes to whoever completes it.

## Supported networks

Ethereum, BNB Chain, Polygon, Optimism, Arbitrum, Gnosis, Avalanche. Contract addresses and RPC lists live in
`networkConfig.js`.

## Architecture

Nuxt 4 SPA (`ssr: false`, `srcDir: '.'`) · Vue 3 · Vuex 4 · vue-i18n 11
(legacy mode) · Oruga + Bulma 1 · web3.js v4 (v1-style string numbers via
`utils/web3.js`) · WalletConnect v2 · snarkjs/websnark pinned Tornado forks
(proof-format critical, intentionally not upgraded).

Store wiring lives in `plugins/09.store.js` (not the Nuxt `store/` dir
convention) so the legacy `this.$provider` / `this.app.i18n` context keeps
working inside store actions. A Buefy-compatibility layer
(`plugins/11.buefy-compat.js` + `services/ui/`) keeps the programmatic
modal/dialog/snackbar/toast call sites working on Oruga.

The zk proving keys, Merkle-tree slices and event caches ship from `static/`
(mapped via `dir.public`), so deposits/withdrawals need no extra hosting setup.

## Update cached files

The bundled deposit/withdrawal caches (Ethereum and BNB Chain native pools) spare fresh
browsers from paging every event from The Graph. Refresh them with
`npm run update:events:graph -- {1|56}`: Graph data, verified on-chain (the deposits' root
must be known to the contract, new withdrawals must be spent). Where the Graph misses
events (its BNB Chain subgraph lacks blocks ~53.09M-53.16M) the script reads those blocks
from the RPC; old BNB Chain logs need an archive RPC, given as `EVENTS_RPC_URL`. The app
repairs such gaps the same way at runtime, with the user's RPC.

- For update deposits and withdrawals events use `npm run update:events {chainId}`
- For update encrypted notes use `npm run update:encrypted {chainId}`
- For update merkle tree use `npm run update:tree {chainId}`

#### NOTE!

After update cached files do not forget to use `npm run update:zip`

### Example for Ethereum Mainnet:

```
npm run update:events 1
npm run update:encrypted 1
npm run update:tree 1

npm run update:zip
```

### Example for Binance Smart Chain:

```
npm run update:events 56
npm run update:encrypted 56

npm run update:zip
```

## Audit

[TornadoCash_Classic_dApp_audit_Decurity.pdf](https://tornado.cash/audits/TornadoCash_Classic_dApp_audit_Decurity.pdf)

## License

[MIT](LICENSE)
