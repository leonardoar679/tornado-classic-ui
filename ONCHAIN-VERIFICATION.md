# On-Chain Verification Report

# Every chain, every pool, Nova — 2026-12-06

Suites: `npm run test:live` (`tests/live/`), plus the real UI driven in headless Chrome.
No funds were used and nothing was broadcast.

## How

The app's own code runs against the live chains: the store actions `prepareDeposit`,
`sendDeposit`, `buildTree`, `prepareWithdraw` and `withdraw`; the event sync (bundled cache,
The Graph, RPC); the SNARK prover with the bundled circuit and key; and the relayer
discovery and health check. Without funds, simulations use `eth_call` with state overrides
(`tests/live/overrideRpc.js`):

- a test account is given ETH/BNB/… and token balance and allowance;
- the app's own deposit is made visible as a mined `Deposit` event. Its root is written into
  the pool's root history, and the pool is credited the deposit's funds.

Pools without a test deposit are checked for real. In each chain's first pool, the contract
must also **reject** the same withdrawal without that root ("Cannot find your merkle root")
and with a tampered recipient ("Invalid withdraw proof"), so an acceptance is a real one.

## Classic — every pool (Node, the app's store actions)

"Synced" is the deposit count the app's sync produced and the contract's `nextIndex`. In
every row the tree built from them has a root the contract knows (`isKnownRoot`), checked
without overrides.

| Chain     | Pools                       | Synced = on-chain                  | Deposit | Withdraw (wallet) | Withdraw (relayer, fee + refund) |
| --------- | --------------------------- | ---------------------------------- | ------- | ----------------- | -------------------------------- |
| Ethereum  | ETH 0.1 / 1 / 10 / 100      | 78,483 / 99,631 / 80,866 / 50,844  | ✓       | ✓                 | ✓                                |
| Ethereum  | DAI 100 / 1k / 10k / 100k   | 508 / 1,408 / 3,471 / 4,477        | ✓       | ✓                 | ✓                                |
| Ethereum  | cDAI 5k / 50k / 500k / 5M   | 5 / 118 / 87 / 114                 | ✓       | ✓                 | ✓                                |
| Ethereum  | USDC 100 / 1k               | 404 / 940                          | ✓       | ✓                 | ✓                                |
| Ethereum  | USDT 100 / 1k               | 1,057 / 2,177                      | ✓       | ✓                 | ✓                                |
| Ethereum  | WBTC 0.1 / 1 / 10           | 156 / 1,042 / 1,202                | ✓       | ✓                 | ✓                                |
| BNB Chain | BNB 0.1 / 1 / 10 / 100      | 89,377 / 106,410 / 69,254 / 19,720 | ✓       | ✓                 | ✓                                |
| Polygon   | MATIC 100 / 1k / 10k / 100k | 12,276 / 6,957 / 1,247 / 32        | ✓       | ✓                 | ✓                                |
| Optimism  | ETH 0.1 / 1 / 10 / 100      | 801 / 280 / 2 / 0                  | ✓       | ✓                 | ✓                                |
| Arbitrum  | ETH 0.1 / 1 / 10 / 100      | 3,216 / 2,731 / 729 / 183          | ✓       | ✓                 | ✓                                |
| Gnosis    | xDAI 100 / 1k / 10k / 100k  | 950 / 571 / 136 / 3                | ✓       | ✓                 | ✓                                |
| Avalanche | AVAX 10 / 100 / 500         | 4,675 / 2,084 / 366                | ✓       | ✓                 | ✓                                |

That is 42 pools. The USDC/USDT 10k/100k and WBTC 100 pools have no contract and are not
offered. Optimism 100 ETH (no deposits yet) and Gnosis 100k xDAI (pool emptied by
withdrawals) work too.

## Classic — the real UI (headless Chrome, test wallet)

On every pool of every chain, the UI did all of this:

- picked the token and amount and clicked Deposit (accepting the USDC/USDT risk notice);
- backed up the note and sent the deposit, a transaction the chain accepts;
- pasted the note in Withdraw and found the deposit;
- generated the proof in the browser and confirmed a wallet withdrawal the chain accepts.

The UI used relayer mode only to list relayers: relayer POSTs were blocked.

## Nova (0.1 / 1 / 10 / 100 ETH)

| Case                                                                              | 0.1 | 1   | 10  | 100                                       |
| --------------------------------------------------------------------------------- | --- | --- | --- | ----------------------------------------- |
| Deposit on Gnosis (WETH, `transact`)                                              | ✓   | ✓   | ✓   | refused before proving: pool limit 10 ETH |
| Deposit from Ethereum (`wrapAndRelayTokens`) + the bridged arrival (`onTransact`) | ✓   | ✓   | ✓   | refused before proving                    |
| Withdraw to Gnosis via relayer                                                    | ✓   | ✓   | ✓   | ✓ (11 notes, 16-input circuit)            |
| Withdraw to Ethereum via relayer (bridge fee)                                     | ✓   | ✓   | ✓   | ✓                                         |
| Private transfer via relayer                                                      | ✓   | ✓   | ✓   | ✓                                         |

The pool also rejects an unknown root ("Invalid merkle root") and tampered arrival data
("Incorrect external data hash").

## Relayers

Every chain had relayers passing the withdraw form's health check. Counts vary from run to
run because these are third-party servers: Ethereum 21–24, BNB 18–25, Arbitrum 8–10,
Polygon 5–8, Avalanche 2–4, Optimism 1–3, Gnosis 0–1. Gnosis has a single relayer, which
often misses the form's 5 s limit. When no relayer answers in time, the form now asks the
silent ones again with 15 s; in a live run that found it when every Gnosis relayer had
missed the first window.

## Problems found and fixed

1. **Relayers on five chains were rejected as "outdated"** (`fix(relayers)`). The version
   check read only the patch number, so 5.1.0 and 5.2.x counted as older than 5.0.4. The
   rejections:
   - Polygon, Optimism, Arbitrum, Gnosis and Avalanche: every relayer;
   - BNB Chain: 23 of 25;
   - Ethereum relayers (4.x) were unaffected.

   Relayer withdrawals on those chains were impossible.

2. **BNB Chain withdrawals failed for everyone** ("Failed to fetch all deposit events")
   (`fix(events)`, `chore(events)`). The BNB subgraph lacks deposits around blocks
   53.09M–53.16M: leaf 93,831 of 1 BNB, leaf 61,167 of 10 BNB, and at times 75,950–75,958 of
   0.1 BNB. The bundled BNB caches ended in 2022.
   - The app now re-reads missing leaves from the RPC.
   - The BNB caches were refreshed to block ~137.8M, holes filled. Each set's root is
     verified on-chain, and every new nullifier is confirmed spent.

## Limits

- Nothing was broadcast. The first real deposit and withdrawal on each chain is still the
  final proof; start with the smallest pool.
- Pools without a bundled cache (everything except ETH on Ethereum and BNB on BNB Chain)
  sync from The Graph. During an indexer outage the RPC fallback cannot cover the whole
  history on public RPCs. The withdraw form and compliance page then say how many of the
  pool's deposits loaded, instead of calling the note invalid. Set `GRAPH_API_KEY` so the
  deployment does not depend on the shared upstream keys' quota.
- Repairing an old Graph gap at runtime needs an RPC that serves old logs:
  - the default free RPCs do on Optimism, Arbitrum, Gnosis and Avalanche;
  - Ethereum and Polygon need a keyed RPC (Infura);
  - BNB Chain relies on its bundled cache.
- Goerli was removed from the app: the testnet is gone, and it was offered in the network
  picker with nothing working.

# Ethereum mainnet ETH — 2026-11-17

Branch: `chore/upgrade-latest` · Suite: `tests/onchain.spec.js` (20 tests, all passing)

## What was tested, and how

The suite imports the app's **real modules** (`utils/crypto.js`, `services/pedersen.js`,
`services/mimc.js`, `utils/web3.js`, `abis/Instance.abi.json`, `networkConfig.js`) — not
reimplementations — and runs them against **real mainnet**:

- RPC: `https://eth.drpc.org` (serves archive-era data without a token; publicnode refuses
  archive requests and prunes old txs)
- Real circuit + proving key: the exact `static/tornado.json.zip` /
  `static/tornadoProvingKey.bin.zip` the browser app downloads
- Real historical events: the repo's cached mainnet event files (`static/events/*.json.zip`)

### Results (all passing)

| Area | 0.1 ETH | 1 ETH | 10 ETH | 100 ETH |
|---|---|---|---|---|
| Deposit computation (note → pedersen commitment → parseNote round-trip) | ✓ | ✓ | ✓ | ✓ |
| Withdraw proof (merkle tree → path → websnark groth16 proof, exact `createSnarkProof` path) | ✓ | ✓ | ✓ | ✓ |
| **Proof ACCEPTED by the real mainnet Verifier contract (`eth_call`)** | ✓ | ✓ | ✓ | ✓ |
| Instance state (denomination, nextIndex, roots, isKnownRoot) | ✓ | ✓ | ✓ | ✓ |
| Compliance: real deposit found by commitment (event data + tx receipt) | ✓ | ✓ | ✓ | ✓ |
| Compliance: real withdrawal found by nullifier, `isSpent() == true`, fee/recipient decoded | ✓ | ✓ | ✓ | ✓ |

The proof verification uses the verifier's real signature `verifyProof(bytes, uint256[6])`
(confirmed from the on-chain contract ABI via Blockscout) and submits the exact proof bytes
`toSolidityInput` produces — i.e., byte-for-byte what the app's `withdraw` action sends on-chain.
Sanity anchor: a known-good historical mainnet withdraw proof extracted from a real 2022
transaction also verifies `true` through the same path.

## Real bugs found by this verification (and fixed)

1. **web3 v4 contract calls always return BigInt** — ABI-decoded values ignore
   `defaultReturnFormat` entirely (`decodeFunctionReturn` takes no format). `web3.eth.*`
   responses were strings (STR config), but every `contract.methods.x().call()` result and
   event `returnValues` integer came back as BigInt. This would have crashed the app at
   runtime (JSON.stringify of BigInt throws when persisting balances/fees/events).
   Fix: `utils/web3.js` now installs a `LegacyContract` subclass on every `createWeb3()`
   instance that normalizes BigInt → decimal strings on `.call()` results and event
   `returnValues`, restoring web3-v1 behavior app-wide.
2. **`window.graph = graph` in `services/index.js` crashed Node contexts** (tests/scripts)
   — now guarded with `typeof window !== 'undefined'`.

## Environment notes

- `.env` has **no `INFURA_KEY`** and empty Alchemy keys — the configured RPC URLs are
  unusable (`.../v3/undefined`). Reads in this test used the free public drpc endpoint.
  For the browser app, set real keys or pick a custom RPC in Settings.
- Tornado's subgraph endpoints (`api.thegraph.com/subgraphs/name/tornadocash/…`) are dead
  (hosted service sunset) — the app's event fetchers fall back to RPC `getPastEvents`,
  which is the path exercised here. This is pre-existing, not migration-caused.
  (Since then the app reads The Graph's decentralized gateway; see the 2026-12-06 report.)

## Not covered — requires a funded wallet

Actually **broadcasting** deposit/withdraw transactions (real ETH) was not done: there is
no funded account in the environment, and depositing 0.1+1+10+100 = 111.1 ETH plus gas is
real money. Everything up to the signature/broadcast step is verified: the deposit calldata
construction, the proof the verifier accepts, gas estimation sites, and the post-tx event
lookups (verified against real historical transactions instead).

To complete the live cycle, either provide a funded private key (mainnet or an anvil fork
RPC at a recent block) or run the flows from the UI with a wallet you control.
