# PalmOS on Celo — Integration Plan

**Hackathon:** Agents Open for Business (Loops House × Celo)
**Tracks:** Altana Smart Agentic Wallets (primary) + Self Agent ID: Verified Agent Payments (secondary)
**Status:** plan only. No code has been changed yet.

> **Ground rules for this work**
> 1. **The landing page and dashboard designs stay as they are.** We change copy, data sources and chain-specific labels. We don't change layout, styling, components or motion. New UI (the session card, the Self badge) is built from existing dashboard components and tokens.
> 2. **Nothing gets deleted until it's in git.** Step 0 commits the untouched PalmOS baseline, so every removal can be reviewed and reverted.
> 3. **Old code is never presented as new.** See [§9 Hackathon-rule risk](#9-hackathon-rule-risk-code-written-from-20-nov).

---

## 1. The pitch

> **Self proves who is behind the agent. Altana enforces what it can spend on-chain. PalmOS runs the approvals and keeps the audit trail.**

PalmOS was already "governance for agentic wallets", but on Solana with custodial OWS vault keys and off-chain policy only. On Celo it becomes a **two-layer** model:

| Layer | Enforced by | What it does | If PalmOS's server is compromised… |
|---|---|---|---|
| **Outer (hard)** | **Altana session key**, on-chain | Per-token spend cap per period, contract allowlist, expiry, one-tx revoke | …the most anyone can lose is the session cap, before expiry |
| **Inner (soft)** | **PalmOS policy engine** (existing) | Per-tx limits, auto-approve threshold, vendor/recipient allowlists, human approval queue, dead-man's switch | n/a |
| **Identity gate** | **Self Agent ID** | Only human-backed agents get served. Limits are per *human* (nullifier), so ten agents from one person share one budget | n/a |
| **Record** | ERC-8004 identity + tagged Celo txs (+ optional on-chain decision log) | Public, verifiable proof of what the agent did, and of what it was stopped from doing | n/a |

The owner keeps custody: **PalmOS never holds the Altana admin key.** PalmOS holds only the session key, which is capped, allowlisted, expiring and revocable.

### Where this matches each sponsor's own idea list
- **Altana:** "Swap agent within a daily cap", "Agent that hires other agents" (pays per job over x402), "Payroll agent under a weekly cap".
- **Self:** "**Agent Passport**: a dashboard where a person sees all their verified agents, sets limits on them and revokes them." That is the PalmOS dashboard. Also "Know-Your-Agent Gateway".

---

## 2. Track requirements → how we meet each one

A project that misses any one requirement is **not scored** in that track.

### Altana (judged by Altana; 25% each: execution, value prop, tagged on-chain traction, named user + real job)
| Requirement | How we meet it | Phase |
|---|---|---|
| Agent acts from an Altana wallet on **Celo mainnet** | Owner's Altana smart wallet (chain 42220). Every agent action goes through `client.execute({ session, calls })` | 2 |
| ≥1 session key with spend cap, contract allowlist or expiry, **shown in the demo** | `grantSession` with all three. The dashboard Session card shows cap, used/remaining, allowlist and expiry, read back from the Keystore | 2, 4 |
| Demo shows a **revoke transaction and the agent being stopped** | "Revoke" button → `revokeSession` tx (Celoscan link) → agent's next call fails, shown in Activity | 2, 4 |
| ERC-8004 identity | Agent smart wallet registered on Celo's Identity Registry `0x8004A169…a432` | 3 |
| Product review (optional, +5,000 XP) | Post a reproducible SDK finding in Altana's Telegram "SDK - Bug Report". We'll likely hit real ones (see §8) | 6 |

### Self Agent ID (judged by Self; integration 30, innovation 30, named user 25, real use 15)
| Requirement | How we meet it | Phase |
|---|---|---|
| Agent registered with Self Agent ID on **Celo mainnet**; submit `agentId` | Team member registers via `requestRegistration({ mode: 'linked', network: 'mainnet' })` with a **real passport** | 3 |
| ≥1 x402 payment via **Celo's native facilitator**; submit hash | Agent pays an x402 service on Celo (target: a `buy` service, which also counts as "real use") | 2 |
| **Identity changes what the product does:** proof checked with `SelfAgentVerifier` or a registry read before serving/paying/limiting; link file + line | PalmOS SDK gateway runs `verifier.auth()` before any agent tool call. Per-human budget keyed on `req.agent.nullifier` | 3 |
| Demo: verified agent pays/gets paid, **unverified agent turned away**; per-person limits shared across that person's agents | Demo shows the 401 rejection, then two agents from one human drawing down **one** shared daily budget | 3, 5 |
| ERC-8004 identity | Same as Altana | 3 |
| Public X post (team member) with demo clip + repo, tagging @selfxyz and @Celo | Submission checklist | 6 |

### Rules for every entry
- Celo **mainnet** only (testnet references in the repo are fine).
- Public GitHub repo at registration that still resolves at judging.
- **Attribution tag on every tx we want counted.** It can't be added later. Get the code at Loops enrollment *before* the first mainnet tx.
- Code written from 20 Nov (see §9).
- Sponsored gas doesn't count as builder contribution. Independent users = wallets outside the team, not funded by us.

---

## 3. Target architecture

```
 Agent (Claude Code / Codex / any MCP client / plain Node)
   │  signs every request with its Self Agent ID key  (SelfAgent.fetch → x-self-agent-* headers)
   ▼
 PalmOS SDK gateway  /api/sdk/v1/*   ──► SelfAgentVerifier.auth()  ── unverified → 401 (logged as "rejected agent")
   │                                     └─ req.agent.nullifier → per-human budget lookup
   ▼
 PalmOS policy engine (existing: compileAgentPolicy / RestrictivePolicyResolver)
   │  allowed ──────────┐     needs approval ─────────┐     over limit / off-policy ─────┐
   ▼                    ▼                              ▼                                  ▼
 Altana executor     auto-settle              dashboard approval queue                 DENIED
 (session key)          │                      (human-in-the-loop)                      (no tx)
   │  client.execute({ session, calls })        client.fetchWithX402({ session, url })
   ▼
 Celo mainnet ── on-chain session check: cap / allowlist / expiry ── over cap or revoked → REVERT
   │  every tx carries the attribution tag (Altana appCode → `altana,<our_code>`)
   ▼
 Reconcile → Activity / Audit log → (optional) AgentActionLog.recordDecision on Celo
```

**Who holds which key**
| Key | Holder | Used for |
|---|---|---|
| Altana **admin** key | **Owner** (passkey wallet in the browser, or an exported key the owner keeps; see Decision D1) | Create wallet, `grantSession`, `revokeSession` |
| Altana **session** key | PalmOS server (encrypted at rest, `serializeSession` + separate secret) | `execute`, `fetchWithX402` within the cap |
| Self Agent ID key | The agent (exported once from Self registration) | Signing requests to the PalmOS gateway |
| Operator login | Owner's EVM wallet (MetaMask / Rabby / MiniPay) | SIWE login to the dashboard only |

---

## 4. Inventory: keep / replace / remove

Line counts are approximate. "Replace" means the file's *role* stays and its chain-specific internals change.

### 4.1 Keep as-is (chain-agnostic core)
- `runtime/**`: SessionKernel, policy resolver, approval engine, simulation, reconciliation, signing contracts. **Only** `runtime/wallets/OwsWalletProvider.ts` gets replaced (below).
- `src/policies/compileAgentPolicy.ts`: spend/transfer evaluation stays. Byreal-specific swap/liquidity reason codes get generalized (§4.2).
- `src/store/*` registries (Agent, ActionRequest, PaidCall, AuditLog, Operator, Workspace, AgentCredential, ControlEvent, PortfolioSnapshot). `OwsAccessRegistry` and `PusdReadinessReportRegistry` are removed.
- `src/storage/postgres/*`: keep. Drop the PUSD and OWS tables and columns. Add `altana_sessions` and `self_agent_bindings` (§5).
- `src/server/dashboard/*`: access, CSRF, idempotency, approvals, transactions, audit, metrics, alerts, health, storage. Edit chain labels only.
- `src/app/*` lifecycle: approvals, reconcile, agent credentials, onboarding, dead-man's switch, wallet-policy updates.
- `packages/agent` and `packages/mcp` (`@getpalmos/*`): keep the API shape and swap the tool list (§4.2).
- `src/integrations/xmtp`: XMTP alerts are EVM-native. Keep, but dormant (not part of the demo).
- `src/integrations/openai` + `src/agents/OpenAIResearchAgent.ts`: keep as a sample agent.

### 4.2 Replace (same role, Celo internals)
| Current | Becomes | Notes |
|---|---|---|
| `src/integrations/ows/client.ts` (custodial vault) + `runtime/wallets/OwsWalletProvider.ts` | **`src/integrations/altana/`**: `client.ts` (createClient `[CELO]`, appCode = our tag), `sessions.ts` (grant/revoke/serialize/read-back), `executor.ts` (`execute`, `fetchWithX402`, quotes), `walletProvider.ts` | Settlement mode `'ows' \| 'real-solana'` → **`'altana-celo'`**; `'local-demo'` stays for tests |
| `src/integrations/x402/*` (legacy `x402-fetch` on Base) | **`src/integrations/x402/`** on `@x402/fetch` + `@x402/evm` v2, Celo `eip155:42220`, USDC/USDT with explicit `{ amount, asset, extra }` | Buyer goes through Altana `fetchWithX402` (spike S1). Demo seller uses `@x402/express` + Celo facilitator |
| `src/integrations/mantle/*` (8004 + decision log on Mantle Sepolia) | **`src/integrations/celo/`**: `erc8004.ts` (official registry, agent card per Celo's registration-v1 format), `attribution.ts` (`@celo/attribution-tags`), `chain.ts` (viem `celo`), optional `decisionLog.ts` | We use Celo's official 8004 registry, not our own `IdentityRegistry.sol`. `AgentActionLog.sol` can be redeployed on Celo (P2) |
| `src/integrations/portfolio/solanaPortfolioReader.ts` + `jupiterPriceOracle.ts` | `celoPortfolioReader.ts` (viem `balanceOf` for USDC/USDT/USA₮/CELO; stablecoins priced at $1, CELO from a simple feed) | `cachedPortfolioReader.ts` and `types.ts` stay |
| `src/server/dashboard/auth/siws.ts` (Sign-In With Solana, tweetnacl) | `auth/siwe.ts` (EIP-4361 message, `viem.verifyMessage`) | Same nonce/session/cookie flow |
| `src/integrations/byreal/client.ts`, `src/app/requestAssetSwap.ts`, `requestLiquidityAction.ts` | `src/integrations/celoSwap/` (**P2**: one allowlisted DEX router on Celo, e.g. Uniswap v3 SwapRouter02, through `execute`) | Byreal client removed now. Swap returns only if time allows (Altana idea #1) |
| Agent tools in `src/server/dashboard/sdkTools.ts` and `routes/sdkRoutes.ts` | `list_services`, `request_paid_service` (x402), `request_asset_transfer` (USDC/USDT), `check_policy`, `get_agent_status`, `get_wallet_context` **(+ `get_session` new)** | `get_byreal_quote`, `request_asset_swap`, `*_byreal_*`, `request_liquidity_action` removed; swap returns in P2 |
| `src/integrations/mantle/agentCard.ts` | ERC-8004 registration-v1 JSON: services (MCP, web), `x402Support: true`, `registrations: [{ agentId, agentRegistry: "eip155:42220:0x8004A169…" }]` | |

### 4.3 Remove (Solana / old-hackathon only)
**Backend**
- `src/integrations/pusd/**` (PUSD Solana stablecoin: client, demo server, readiness, catalog, transfer, verifier, keypair, SPL assets)
- `src/integrations/umbra/**` (Solana privacy mixer) and `src/app/agentPrivacyMode.ts`
- `src/integrations/byreal/**`, `src/mcp/byrealMcpServer.ts`, `.mcp.json` entry `palmos-byreal` (it already fails to connect)
- `src/integrations/mantle/**` once the `celo/` equivalents land
- `src/integrations/ows/**`, `src/store/OwsAccessRegistry.ts`, `src/store/PusdReadinessReportRegistry.ts`, `src/workers/PusdResearchWorker.ts`
- `src/app/mantleDecisionRecording.ts`, `src/app/localDemoSettlement.ts` (check usage first)
- CLI: `generatePusdWallet`, `checkPusdReadiness`, `runLocalPusdServer`, `runOwsProof`, `runUmbraPrivateProof`, `runHackathonShowcase` (old showcase), `seedJudgeWorkspace` (reseed for Celo later)
- Scripts: all `byreal`, `mantle-*`, `spike*`, `verify-c*`, `live-swap/lp/deny`, `seed-byreal-demo`, `apply-risk-policy` (Byreal), `allow-mainnet-policy` (check)
- Tests: `byreal-risk-policy`, `pusd`, `umbra`, `spl-settlement`. Rewrite `siws-auth` → `siwe-auth`, and `deposit-events`/`portfolio-*` for Celo
- `package.json` scripts and deps: `@solana/*`, `@open-wallet-standard/core`, `@umbra-privacy/*`, `snarkjs`, `tweetnacl`, `bs58`, `x402-fetch`
- Docs: `SUBMISSION.md` (Byreal/Mantle) gets replaced. `README.md` is rewritten (§7)

**Frontend (logic only; designs stay)**
- `@solana/wallet-adapter-*`, `@solana/web3.js`, `bs58`, `buffer` → an EVM injected-wallet connector (viem; no heavy kit unless needed)
- `hooks/useMantleIdentity.js` → `useAgentIdentity.js` (ERC-8004 on Celo + Self status)
- `dashboardSnapshot.js` (1,044 lines of Solana demo data) → regenerated Celo demo snapshot via `syncFrontendSnapshot`

### 4.4 Frontend: exact touch list (design preserved)
| File | Change | Visual change? |
|---|---|---|
| `auth/WalletProviders.jsx`, `auth/ConnectScreen.jsx`, `hooks/OperatorSessionProvider.jsx` | Solana adapter → EVM wallet + SIWE. Copy says "Sign in with your wallet" | No: same card, same steps |
| `redesign/AgentIdentityCard.jsx` | Shows ERC-8004 id (8004scan link), **Self Agent ID badge** (verified / unverified / proof expiry), Altana wallet address | Adds a badge row in the existing card style |
| `redesign/WalletDetailPage.jsx` | **New "Session" panel** from existing panel components: cap, used/remaining, period, allowlist, expiry countdown, **Revoke** (+ Grant/Renew) | New panel, existing design language |
| `redesign/ActivityPage.jsx`, `RecentActivity.jsx`, `NeedsAttention.jsx` | Solscan → Celoscan links. New event kinds: `session.granted`, `session.revoked`, `onchain.reverted`, `agent.rejected_unverified` | Same rows and chips |
| `redesign/controls/PolicyEditorDrawer.jsx`, `ControlsPage.jsx` | Token list → USDC/USDT/USA₮. Add "per-human daily budget" field | Same drawer |
| `redesign/data/selectors.js`, `StatCards.jsx`, `OverviewPage.jsx` | Chain/asset labels | No |
| `landing/landingData.js`, `content.js`, `LandingHero.jsx`, `HowItWorks.jsx` | Copy: Solana/Byreal/Mantle → Celo/Altana/Self. Same sections, same motion | Text only |
| `docs/DocsContent.jsx`, `docsNav.js` | Rewrite docs content for the Celo setup | Text only |

---

## 5. Data model additions
- `altana_wallets`: `workspace_id`, `agent_id`, `wallet_address`, `chain_id`, `admin_kind` (`passkey` \| `exported_key`), `created_tx`.
- `altana_sessions`: `agent_id`, `public_key`, `serialized` (no secret), `session_secret_ref` (encrypted), `spend_caps` (token, limit, period), `calls_allowlist`, `expiry`, `status` (`active` \| `revoked` \| `expired`), `grant_tx`, `revoke_tx`.
- `self_agent_bindings`: `agent_id` (PalmOS), `self_agent_id`, `self_agent_address`, `nullifier` (text), `verified_at`, `proof_expires_at`.
- `human_budgets`: `nullifier`, `period_start`, `spent_atomic` per token. **This is how two agents from one human share one limit.**
- `rejected_agent_events`: timestamp, address, reason (`no_proof`, `stale_proof`, `bad_signature`, `sybil_limit`). These feed the "turned away" moment in the demo.

---

## 6. Phases (minimum-to-qualify first)

> Every phase ends compiling (`npm run check`) and committed. "Done when" is the acceptance test.

### Phase 0: Baseline and setup (no code changes)
- `git init`. Commit the untouched download as **`baseline: PalmOS as of Jun 2026 (pre-hackathon)`**. Then make a hackathon branch.
- New **public** GitHub repo (see §9), linked in the Loops enrollment.
- Enroll on Loops House → get the **attribution code**. Create the x402 facilitator API key at x402.celo.org (a human does this). Fund the wallets (USDC/USDT on Celo; faucet codes are on the hackathon page).
- **Done when:** the baseline commit exists, we have the tag code, and `.env` has `LOOPS_ATTRIBUTION_CODE`, `X402_API_KEY`, `CELO_RPC_URL`.

### Phase 1: Spikes (prove the risky bits before refactoring anything), ~1–2 h
Throwaway scripts in `scripts/spikes/`, on mainnet with cents:
- **S1:** Altana `createClient([CELO], appCode)` → `createWallet` → `grantSession` (cap 1 USDC/day, allowlist USDC, expiry 1 day) → `execute` an ERC-20 transfer → over-cap transfer reverts → `revokeSession` → `execute` fails. Then `verifyTx` shows our tag.
- **S2:** `fetchWithX402({ session, url })` against a Celo-facilitator seller (our own `@x402/express` route, then a `buy` service). **Biggest unknown:** the Altana docs only show BNB/Base.
- **S3:** Can a **passkey** admin (`createPasskeyWallet`) run in the browser for grant/revoke? (D1)
- **S4:** Self: register one agent on mainnet (`linked` mode) → `SelfAgent.fetch` against a local `SelfAgentVerifier.auth()` route → read `req.agent.nullifier`.
- **Done when:** each spike has a tx hash or a clear failure. Fallbacks are in §8.

#### Phase 1 status (7 Dec 2026)
Scripts: `scripts/spikes/` · run with `npm run spike:keys | spike:altana | spike:x402 | spike:self` (add `-- --live` to send mainnet txs; refuses without `LOOPS_ATTRIBUTION_CODE`). Results go to `scripts/spikes/out/` (gitignored). Needs Node 22: `~/.nvm/versions/node/v22.23.1`. Install with `npm install --legacy-peer-deps` (Umbra peer conflict until Phase 6).

| Spike | Result so far | Still needed |
|---|---|---|
| **S1 Altana** | ✅ Read-only on mainnet works: client, wallet (EIP-7702, so the wallet address = owner key address), balances, relay fee list (CELO, USDC, USD₮, USA₮, EURm). **The first grant costs ≈ 22.6 CELO (≈ $1.10) Keystore registration, paid in CELO.** | Fund owner `0x8538…0E70` with **~30 CELO + ~2 USDC**, set the Loops code, run `--live` |
| **S2 x402** | ✅ Local `@x402/express` seller on `eip155:42220` returns the 402 challenge. ✅ The Altana SDK source has Celo-specific v2 handling (`networkToChainId('celo') → 42220`, a comment about Celo facilitator `invalid_format` on v1 envelopes), so `fetchWithX402` targets Celo | `X402_API_KEY` + funded owner, run `--live` (tries EIP-3009 then Permit2) |
| **S3 passkey admin (D1)** | ✅ **Resolved from SDK source:** `client.createPasskeyWallet({ name })` is browser-native WebAuthn (rpId = current host), with `recoverFromPasskey` on other devices. `createHeadlessPasskey()` exists for Node tests. **Decision: owner admin = browser passkey.** | Try it in the dashboard during Phase 4 |
| **S4 Self** | ✅ `SelfAgentVerifier.auth()` against the **mainnet** registry turns away an unregistered agent: `401 {"error":"Agent not verified on-chain"}`. Per-human budget keyed on `nullifier` is wired | Register an agent with a real passport → `AGENT_SELF_PRIVATE_KEY` (+ `_2` for the same-human test) |
| **ERC-8004** | ✅ **Altana auto-registers** a new wallet on Celo's 8004 registry after its first admin action, with our `{ name, description, endpoint }` record (`agentIdentity` option). That meets "register from the agent wallet". Checked in S1 `--live` output | — |
| **Attribution** | ✅ `createClient({ appCode: [LOOPS_CODE, 'palmos'] })` → every `execute` carries `altana,<loops>,palmos`. S1 checks each hash with `verifyTx` | Loops code |

### Phase 2: Altana execution layer (Altana track)
- `src/integrations/altana/*` (client, sessions, executor, walletProvider). New settlement mode `altana-celo`.
- Route `request_asset_transfer` and `request_paid_service` through `execute` / `fetchWithX402` after the existing policy and approval steps.
- Map on-chain reverts (`spend_limit_exceeded`, not allowlisted, expired, revoked) to new `ActionRequest` outcomes.
- Dashboard API: `POST /agents/:id/session` (grant: admin-signed in the browser, see D1), `POST /agents/:id/session/revoke`, `GET /agents/:id/session`.
- **Done when:** an agent tool call → policy → Altana tx on Celo mainnet (tagged), the over-cap call reverts, and after a revoke the agent is stopped. All visible through the API.

#### Phase 2 status (7 Dec 2026): built, tested offline; live check waits on funds + Loops code
| Piece | Where | Notes |
|---|---|---|
| Altana module | `src/integrations/altana/` (`config`, `sessionVault`, `executor`, `outcomes`) | Session key encrypted at rest (AES-256-GCM). PalmOS never holds the admin key. Lifecycle: prepared → active → revoked/expired. Every "the chain stopped the agent" path (SDK refusal, on-chain revert, revoked, expired, no session) becomes `stopped` with an `altana.*` reason, never a fake success |
| Settlement mode | `AgentRecord.settlementMode = 'altana-celo'`, `walletBackend = 'altana'`, `altanaWalletAddress` | Readiness checks: wallet present, vault key set, Loops code (warning) |
| Transfers | `src/app/requestAssetTransfer.ts` → `settleAssetTransferViaAltana` | Policy first (inner layer), then Altana. **Auto-approved transfers now settle for real** (the old OWS path only settled after a human approval). Approved-after-revoke is blocked with `altana.session_revoked` |
| x402 paid calls | `src/app/executePaidServiceCall.ts` | Altana agents pay from their own wallet via `executor.x402FetchFor` (`fetchWithX402`). Reads the v2 `PAYMENT-RESPONSE` header. Celoscan links |
| Celo x402 catalog + seller | `src/integrations/x402/celo.ts` | `palmos.celo.market_brief` (0.01 USDC) at `/x402/celo/market-brief`, mounted when `X402_API_KEY` + `X402_SELLER_PAY_TO` are set. Extra services via `CELO_X402_SERVICES`. Altana agents see only Celo services in `list_services` |
| Session API | `src/server/dashboard/routes/agentSessionRoutes.ts` | `GET …/agents/:id/session`, `POST …/session/prepare`, `…/activate`, `…/revoked` (browser flow) + `…/dev-grant`, `…/dev-revoke` (only with `ALTANA_DEV_ADMIN_PRIVATE_KEY`). Audited as `agent.session.*` |
| Agent SDK | `get_session` tool + `GET /api/sdk/v1/session` | Agent sees its caps, allowlist, expiry, revoke state (no key material) |
| Runtime | `runtime/signing/SignerProfileRegistry.ts` | Celo chain ids added to the default signer profiles |
| Tests | `tests/altana.test.ts` (16) | Vault encryption, prepare/activate mismatch, caps view, no-session / revoked / expired / cap-refusal / on-chain revert, and end-to-end policy → Altana transfers (auto, over-max blocked, approved-after-revoke blocked). **Full suite: 200 pass, 0 fail, 1 skipped (pre-existing)** |

**Browser grant flow (Phase 4) confirmed from SDK source:** `grantSession` needs only the session signer's `address` + `publicKey` (secp256k1). So the browser can grant with a public-only signer built from `/session/prepare`, and PalmOS keeps the private half.

### Phase 3: Identity: Self Agent ID + ERC-8004 (Self track + both tracks' 8004 requirement)
- `src/integrations/self/verifier.ts`: `SelfAgentVerifier.create().network('mainnet').sybilLimit(0).build()`. Raw-body capture in Express. Mount `verifier.auth()` on `/api/sdk/v1/*` (feature flag `REQUIRE_SELF_AGENT_ID=1`).
- Per-human budget: middleware reads `req.agent.nullifier` and checks/updates `human_budgets` before the policy engine.
- `packages/agent`: sign requests with `SelfAgent` (agent key from env). Keep the old bearer token as a fallback for local dev only.
- ERC-8004: register the agent's Altana wallet on `0x8004A169…a432` with the PalmOS registration-v1 card. Note: Altana may auto-register a new wallet (`agentIdentity` flag). Decide in S1 whether to let it, then `setAgentURI` with our card.
- **Done when:** an unverified agent gets 401 (logged), a verified agent gets served, two agents from one passport share one budget, the x402 payment hash is recorded, and the agent shows on 8004scan.

#### Phase 3 status (7 Dec 2026): built and tested; live "verified agent" check waits on a passport registration
| Piece | Where | Notes |
|---|---|---|
| Self gate | `src/integrations/self/gate.ts` | `SelfAgentGate.verifyRequest` checks the request's Self signature against the exact raw body and fails closed if the registry is unreachable. **Uses `sybilLimit(10)`, not 0**: the SDK only returns the human's nullifier when the sybil check runs, so 0 would merge every human into one budget (also fixed in `spike:self`) |
| Where it applies | `authenticateSdkRequest` → `applySelfAgentGate` in `routes/sdkRoutes.ts` | Every SDK route. Required when `REQUIRE_SELF_AGENT_ID=1` or per agent (`requireSelfAgentId`). A present but invalid signature is always refused, never silently downgraded. **File:line for the Self judges** = this function |
| Binding | `AgentRecord.selfAgent` | The first verified Self agent is bound to the PalmOS agent. A different Self agent using the same PalmOS credential gets `401 self_agent_mismatch` |
| Per-human budget | `checkHumanBudget` + `enforceHumanBudget` / `recordHumanSpend` | One daily USD limit per nullifier (`SELF_HUMAN_DAILY_BUDGET_USD`, default 5), shared by every agent of that passport. Checked before paid calls and transfers (`402 human_budget_exceeded`). Reserved on executed, waiting or approval-pending |
| Turned-away log | `FileSelfGateEventLog` → `GET /api/dashboard/self/events` | Rejections + budget hits, for the dashboard feed and the demo's rejection moment |
| ERC-8004 | `erc8004FromAgentIdentities` (executor) | Captured from Altana's grant result `agentIdentities` (registered on the wallet's first admin action) → `AgentRecord.erc8004AgentId`. Manual link endpoint verifies `ownerOf` = the Altana wallet |
| Identity API | `routes/agentIdentityRoutes.ts` | `GET …/agents/:id/identity` (bound Self agent + live Self REST status + ERC-8004 owner check + judge URL), `POST …/identity/self-required`, `…/self-unbind`, `…/erc8004` |
| Agent side | `@getpalmos/agent` (`selfSigner`, `fromEnvWithSelf`), `@getpalmos/mcp` | Sign every call with `AGENT_SELF_PRIVATE_KEY` (optional dep `@selfxyz/agent-sdk`) |
| Registration helper | `npm run self:register` (`--second`, `--human 0x…`) | Prints the Self QR, waits for the passport scan, saves the key to `.env`, prints the judges' check URL |
| Tests | `tests/self-gate.test.ts` (6) + ERC-8004 capture (altana.test.ts) | Real Self signatures over real HTTP through PalmOS's SDK routes; only the on-chain registry is faked. Covers unsigned/unregistered → 401 + logged, binding, **two agents of one human share one budget** (402) while another human is unaffected, credential reused by another Self agent → 401, body tampered after signing → 401. **Full suite: 208 tests, 207 pass, 0 fail, 1 skipped (pre-existing)** |
| Live | `npm run spike:self` | ✅ Mainnet registry turns away an unregistered agent (`401 Agent not verified on-chain`) |

### Phase 4: Dashboard and landing (design-preserving)
- Everything in §4.4. SIWE login. Session panel with Revoke. Self badge. Celoscan/8004scan links. Rejected-agents feed.
- Regenerate the demo snapshot for Celo.
- **Done when:** a full click-through works on the live dashboard, and screenshots match the current design with Celo content.

#### Phase 4 status (7 Dec 2026): core UI done and checked in the browser; 3 items left
**Design rule kept:** no layout/style/motion changes to existing sections; new panels reuse the existing card, row, chip and button styles.

| Piece | Where | Checked |
|---|---|---|
| Operator login: Sign-In With Ethereum (EIP-4361, Celo chain 42220) | `src/server/dashboard/auth/siws.ts` (`verifySignIn`, Solana SIWS kept) · `frontend/.../auth/WalletProviders.jsx` (EIP-6963 discovery + `window.ethereum`/MiniPay fallback, `personal_sign`) | `tests/siwe-auth.test.ts` (4) · Connect screen renders with Celo copy (browser pane has no wallet extension, so the real wallet click-through is still to do) |
| **On-chain session panel** (grant with passkey, revoke, dev grant/revoke, caps, allowlist, expiry countdown, Celoscan links, attribution warning) | `frontend/.../SessionPanel.jsx` · `frontend/src/lib/altanaOwner.js` (browser passkey: `createPasskeyWallet` / `recoverFromPasskey`, grants a **public-only** session signer so PalmOS keeps the private half; Altana SDK lazy-loaded) · `GET /api/dashboard/altana/config` | Renders on the wallet page. Live passkey grant needs funds + Loops code |
| Identity card (Self "human-backed" chip, Self agent + judge URL, proof expiry, per-human budget, Altana wallet, ERC-8004 NFT + owner check) | `frontend/.../AgentIdentityCard.jsx` (Overview + wallet page) · `useAgentIdentity` | Hidden until there is identity data (by design) |
| "Turned away" feed (401 / 402 events) | `frontend/.../TurnedAwayCard.jsx` on Activity | ✅ Rendered with sample events (since removed) |
| Celoscan links | `data/selectors.js` (0x hashes → Celoscan; prefers `settlementExplorerUrl`) | — |
| **Celo onboarding** | `createAgentFromOnboarding` (`walletMode: 'altana-celo'`) · `ConnectAgentPanel.jsx` | ✅ Live: creates `walletBackend: altana`, chains `celo` + `eip155:42220`, USDC/USDT, vendor `palmos_celo_data`, **no Solana wallet / recovery phrase**. SDK `list_services` shows the Celo x402 service; `request_paid_service` before a grant → `altana.no_session` (honest stop) |
| Landing copy | `landing/landingData.js`, `LandingHero`, `HowItWorks`, `WhyPalmos`, `LandingFooter`, `Capabilities`, `content.js` | ✅ Same sections and motion, Celo/Altana/Self/x402/ERC-8004 wording |
| Policy editor | 0x recipients accepted on Celo chains | — |

**Phase 4 leftovers, done:**
| Piece | Where | Checked |
|---|---|---|
| Celo portfolio reader | `src/integrations/portfolio/celoPortfolioReader.ts`: one multicall for CELO + USDC/USD₮/USA₮; stables at $1, CELO via CoinGecko (cached, never fabricated). `ChainRoutingPortfolioReader` sends Celo agents to it and Solana agents to the Solana reader. `resolvePortfolioAddress`: Altana agents read their Altana wallet (never the runtime placeholder), used by roster, wallet context, snapshots, deposits and the showcase | `tests/celo-portfolio.test.ts` (5). ✅ Live mainnet read. ✅ Wallet page rendered **$7.94 USD₮** from a real Celo address (temporary local test data, restored) |
| Settings → Network | `SettingsPage.jsx`: read-only "Celo mainnet · 42220" pill instead of the Solana cluster toggle | ✅ Browser |
| Docs | `docs/DocsContent.jsx` + `docsNav.js`: Overview, two-layer architecture, governance flow, **Altana wallets** (session keys, grant/revoke, x402), **Self Agent ID** (gate, per-human limits, register), policy (Celo), connecting (CLI/HTTP/MCP with Self signing), running (Celo env), custody, verifiability | ✅ Browser, same layout |

**Full suite: 217 tests, 216 pass, 0 fail, 1 skipped (pre-existing).** Still to do with a real wallet once funded: passkey grant/revoke and wallet login click-through.

### Phase 5: Real job, named user, traction (25% of both scores)
- Onboard **at least one named real user** (D2) whose agent does a real job through PalmOS on mainnet: buying data/compute on `buy` via x402 (counts as real use), and/or paying named payees in USDC/USDT under a weekly cap.
- Invite other hackathon teams' agents to connect via `@getpalmos/agent`. An agent from another team with its own ERC-8004 identity counts as an independent user.
- **Done when:** the submission lists the user, their job and tx links, and says where users and volume came from.

### Phase 6: Cleanup, docs, submission
- Delete the §4.3 removals (in their own commit), fix tests, `npm run check` + `npm test` green.
- `README.md` with a "What's new during the hackathon" section, `JUDGES.md` (requirements → file:line / tx links), proof page.
- Demo video (§7). X post tagging @selfxyz and @Celo. Altana product review. Submit `agentId`, x402 hash, Altana wallet address (for XP), website and repo.

#### Phase 6 status (7 Dec 2026): cleanup + docs done; submission items wait on the live runs
- **Removed:** Byreal (client, swap/liquidity flows, 5 SDK tools, MCP server, risk-policy test), Mantle (integration, decision recording, dashboard route and activity chips, `contracts/`), 22 one-off Solana/Byreal/Mantle scripts, old `SUBMISSION.md`, `BYREAL_*` / `MANTLE_*` env vars. `.mcp.json` now runs the PalmOS MCP bridge.
- **Kept as legacy Solana rails (decision):** PUSD payments, OWS custody, Umbra privacy. They run through ~25 files, the approval flow and the Rails "Privacy" control; removing them would change working code and the dashboard design for no Celo gain. The README says so explicitly.
- **README** rewritten: pitch, two-layer table, disclosure (baseline `6b5e1ac`, `git diff 6b5e1ac..HEAD`), what's new, how it works, run, repo guide.
- **JUDGES.md:** every Altana and Self requirement → file:line → proof (pending rows fill in from the live runs).
- **Checks:** typecheck clean · 209 tests: 208 pass, 0 fail, 1 skipped (pre-existing) · frontend lint + build clean.
- **Still to do for submission:** live mainnet runs (fill JUDGES.md proofs), demo video, X post (@selfxyz @Celo), Altana product review, Loops submission form.

---

## 7. Demo script (≈2 min, hits every "shown in the demo" requirement)
1. Owner signs in (SIWE) → creates an Altana wallet → **grants a session**: 5 USDC/day, allowlist = USDC + x402 seller, expiry 7 days (tx on Celoscan).
2. **Unverified agent** calls PalmOS → **401, turned away** (Self).
3. Verified agent (Self badge, 8004scan link) asks to buy a data report over **x402** → policy OK → pays from the Altana wallet → tx hash.
4. A second agent from **the same human** tries to spend → hits the **shared per-human budget**.
5. Agent tries a larger payment → PalmOS approval queue → owner approves → settles.
6. Agent tries to exceed the on-chain cap → **reverts on-chain** (Altana enforcement, not just PalmOS).
7. Owner clicks **Revoke** → revoke tx → agent's next call fails → **agent stopped**.
8. Audit trail: every outcome, including denied and reverted ones, with tagged tx links.

---

## 8. Open decisions, risks, fallbacks

| # | Item | Default / fallback |
|---|---|---|
| **D1** | **Altana admin key.** Browser wallets (MetaMask etc.) *cannot* be the Altana admin signer. | Preferred: **passkey wallet in the browser** (`createPasskeyWallet`), so the owner holds the key. Fallback: generate the admin key in the browser and show it once for export (like PalmOS's existing "export-once recovery phrase"). Never store the admin key server-side |
| **D2** | **Named user and real job.** Who is it, and what does their agent do every day? | Needed by Phase 5. Without one we lose ~25% in both tracks |
| **D3** | Swap (Altana idea #1) in scope? | P2 only, after Phases 2–4 |
| **D4** | On-chain decision log on Celo (port `AgentActionLog.sol`)? | P2. Nice proof, not a requirement |
| R1 | `fetchWithX402` on Celo is undocumented (examples are BNB/Base) | Spike S2. Fallback A: PalmOS signs the x402 payment with `@x402/fetch` + `ExactEvmScheme` using an ERC-1271 signer for the smart wallet. Fallback B: agent pays via `execute` ERC-20 transfer, and the x402 hash comes from a PalmOS-run seller route the agent's Self key calls. Report the gap as an Altana product review |
| R2 | Attribution: Altana appends its own `altana,<codes>` tag. We can't append our own suffix to `execute` | Pass our Loops code in `createClient({ appCode: [code] })`. Confirm with `verifyTx` in S1. Use `withAttribution` for non-Altana txs (8004 register, admin txs) |
| R3 | Relay fees come out of the spend cap. Registration fee amount is undocumented | Quote first (`quoteGrantSession` / `quoteExecute`). Leave headroom. `register:false` where allowed |
| R4 | Self mainnet needs a **real passport** (supported countries list); max 10 agents per human; `sybilLimit` default 1 | Use `sybilLimit(0)` and enforce our own per-nullifier budget |
| R5 | Celo token decimal traps (USDT/USA₮ fee-currency adapters report 18 decimals) | Always use token addresses: USDC `0xcebA…118C`, USD₮ `0x4806…3D5e` (6 dec) |
| R6 | Removing Solana code breaks imports widely (`sdkRoutes`, `executePaidServiceCall`, `settlementReadiness`, `dashboardApi`…) | Replace first, remove last (Phase 6). Keep `local-demo` mode so tests run without chain access |

---

## 9. Hackathon-rule risk: "code written from 20 Nov"
PalmOS was written May–Jun 2026. The Loops judge reads the repo.

**Plan:**
1. The first commit is the untouched PalmOS baseline, labelled as pre-hackathon. Every hackathon change is a later, dated commit, so judges can diff exactly what's new.
2. The README states it plainly: *"Built on PalmOS (pre-existing, link). Everything Celo, Altana, Self Agent ID, x402-on-Celo, ERC-8004-on-Celo and attribution was written during the hackathon. See `git log baseline..HEAD`."*
3. **Ask the organizers in the hackathon Telegram before submitting** whether building on your own pre-existing product is allowed. If not, the fallback is a fresh repo containing only new code that consumes the published `@getpalmos/*` packages as declared dependencies.

---

## 10. Environment variables (new)
```
CELO_RPC_URL=https://forno.celo.org
LOOPS_ATTRIBUTION_CODE=celo_xxxxxxxxxxxx      # from Loops enrollment
ALTANA_APP_CODE=palmos                         # optional own code; combined with the Loops code
ALTANA_SESSION_SECRET_KEY=...                  # encrypts stored session keys
X402_API_KEY=x402_...                          # human-created at x402.celo.org (seller side only)
X402_SELLER_PAY_TO=0x...
SELF_NETWORK=mainnet
REQUIRE_SELF_AGENT_ID=1
AGENT_SELF_PRIVATE_KEY=0x...                   # agent side (packages/agent), exported from Self registration
ERC8004_IDENTITY_REGISTRY=0x8004A169FB4a3325136EB29fA0ceB6D2e539a432
```
Removed: `PUSD_*`, `SOLANA_RPC_URL`, `HELIUS_*`, `BYREAL_*`, `MANTLE_*`, `OWS_*`, `UMBRA_*`.

## 11. Reference: addresses and packages
- Packages: `@altananetwork/sdk@1.2.0`, `@selfxyz/agent-sdk@0.3.1`, `@x402/{core,evm,fetch,express}@2.33.0`, `@celo/attribution-tags@0.7.0`, `viem@2.x`, (optional) `@celo/buy@0.8.8`
- Altana on Celo: KeyStore `0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c` · KeyStoreController `0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6` · Relay `https://relay.altana.network`
- Self Agent ID registry (mainnet): `0xaC3DF9ABf80d0F5c020C06B04Cced27763355944` · judges check `GET https://agent-api.self.xyz/api/agent/info/42220/<agentId>`
- ERC-8004 Identity Registry (mainnet): `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` · Reputation `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`
- x402 facilitator (mainnet): `https://api.x402.celo.org` (`eip155:42220`, header `X-API-Key`)
- Tokens: USDC `0xcebA9300f2b948710d2653dD7B07f33A8B32118C` (6, name `USDC` v2) · USD₮ `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e` (6, name `Tether USD` v1) · USA₮ `0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771`
