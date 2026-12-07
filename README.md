<p align="center">
  <img src="./image.png" alt="PalmOS — Governed Wallets for AI Agents" width="100%" />
</p>

# PalmOS on Celo: governed wallets for human-backed agents

> **Self proves who is behind the agent. Altana enforces what it can spend on-chain.
> PalmOS runs the approvals and keeps the audit trail.**

PalmOS lets an AI agent pay for what its job needs, in stablecoins on Celo mainnet, inside
**two layers of limits**:

| Layer | Enforced by | What it does |
|---|---|---|
| **Outer (hard)** | **Altana session key**, on-chain | Per-token spend cap per period, contract allowlist, expiry. Anything outside it reverts; one transaction revokes it |
| **Inner (soft)** | **PalmOS policy + approvals** | Per-transaction limits, allowlisted payees and vendors, a human approval queue for larger moves |
| **Identity** | **Self Agent ID** | Only agents a real, unique human stands behind are served. Limits are **per human**: every agent from one passport shares one budget |

The owner keeps the keys: the Altana **admin key is a passkey on the owner's device**. PalmOS
only ever holds the agent's capped, expiring **session key** (encrypted at rest). If PalmOS's
server were compromised, the most anyone could move is the session cap until it expires or is
revoked.

Built for **[Agents Open for Business](https://www.loops.house/agents-open-for-business)**
(Loops House × Celo), tracks **Altana Smart Agentic Wallets** and **Self Agent ID: Verified Agent
Payments**. Requirement-by-requirement map with file:line references: **[JUDGES.md](./JUDGES.md)**.

---

## Built on PalmOS (disclosure)

PalmOS existed before this hackathon: it was a Solana (Byreal + Mantle) governance layer,
written May–Jun 2026 ([Pavilion-devs/palmos](https://github.com/Pavilion-devs/palmos)).
This repository starts from that code as a clearly labelled baseline commit:

```
6b5e1ac  baseline: PalmOS as of Jun 2026 (pre-hackathon)
```

**Everything after that commit was written during the hackathon (from 7 Dec 2026)**, including
all Celo, Altana, Self Agent ID, x402-on-Celo, ERC-8004-on-Celo and attribution-tag code, plus
the removal of the Byreal and Mantle layers. See it with:

```bash
git log --oneline 6b5e1ac..HEAD
git diff --stat 6b5e1ac..HEAD
```

### What's new during the hackathon

| Area | New code |
|---|---|
| **Altana execution** | `src/integrations/altana/`: Celo client with attribution codes, an **encrypted session-key vault** (AES-256-GCM), an executor that settles transfers and x402 payments through the agent's session, and outcome mapping where every stop (over cap, revoked, expired, on-chain revert) is a `stopped` result, never a fake success |
| **Transfers and x402 through Altana** | `requestAssetTransfer` settles on Celo after PalmOS policy (auto-approved and human-approved). `executePaidServiceCall` pays Celo x402 services from the agent's own Altana wallet |
| **x402 seller on Celo** | `src/integrations/x402/celo.ts`: PalmOS's own paid route (`/x402/celo/market-brief`), settled by Celo's native facilitator |
| **Self Agent ID gate** | `src/integrations/self/` + `applySelfAgentGate` in the SDK: signature checked over the exact raw body, binding to one Self agent, **per-human daily budget** keyed on the Self nullifier, turned-away log, fails closed |
| **ERC-8004** | The agent's Altana wallet is registered on Celo's Identity Registry (captured from the grant), with an `ownerOf` check |
| **Dashboard** | Sign-In With Ethereum, **on-chain session panel** (grant with passkey, revoke in one transaction), identity card (Self + ERC-8004), "Turned away" feed, Celo balances, Celo onboarding, Celo docs. The existing landing and dashboard designs are kept |
| **Agent side** | `@getpalmos/agent` and `@getpalmos/mcp` sign every call with the agent's Self Agent ID; `get_session` tool |
| **Tests** | `tests/altana.test.ts`, `tests/self-gate.test.ts` (real Self signatures over HTTP), `tests/siwe-auth.test.ts`, `tests/celo-portfolio.test.ts` |

The Solana rails from before the hackathon (**PUSD payments, OWS custody, Umbra privacy**) are
still in the codebase for existing Solana agents. Celo agents never use them.

---

## How it works

```
 Agent (Claude Code / Codex / any MCP client / plain Node)
   │  every call signed with its Self Agent ID key
   ▼
 PalmOS SDK ─► Self gate ─► PalmOS policy ─► approval queue (if needed)
                 │ unverified → 401            │ over limit → denied
                 │ per-human budget → 402      ▼
                 │                    Altana executor (session key)
                 ▼                             │ client.execute / fetchWithX402
            turned-away log                    ▼
                                      Celo mainnet ── cap · allowlist · expiry, on-chain
                                               │ over cap / revoked → stopped
                                               ▼
                         tagged tx (ERC-8021) · ERC-8004 identity · audit trail
```

1. **Owner** signs in with a Celo wallet, creates an agent, and on the agent's wallet page
   **grants a session with their passkey**: cap (USDC/day), allowlist (`USDC.transfer`), expiry.
2. **Agent** connects with its PalmOS credential and signs every call with its **Self Agent ID**.
3. **PalmOS** checks the human, the per-human budget and policy, then pays through the session:
   transfers to allowlisted payees, x402 for data and compute.
4. **The chain** enforces the session. The owner can **revoke** at any time; the agent is
   stopped at once.

---

## Run it

Prerequisites: Node 22+.

```bash
npm install --legacy-peer-deps && (cd frontend && npm install --legacy-peer-deps)
cp .env.example .env
npm run spike:keys          # fills ALTANA_SESSION_SECRET_KEY + throwaway test keys (prints addresses only)
npm run dashboard:api       # API + SDK on :4030
cd frontend && npm run dev  # dashboard on :5173
```

Set before any mainnet transaction (see `.env.example`):

| Var | Why |
|---|---|
| `LOOPS_ATTRIBUTION_CODE` | Attribution tag on every Celo transaction (untagged transactions can never be credited) |
| `ALTANA_SESSION_SECRET_KEY` | Encrypts stored session keys |
| `X402_API_KEY`, `X402_SELLER_PAY_TO` | Celo x402 facilitator key (created at x402.celo.org) and payout address for PalmOS's paid route |
| `REQUIRE_SELF_AGENT_ID=1` | Only human-backed agents are served |
| `SELF_HUMAN_DAILY_BUDGET_USD` | Shared daily budget per human (default 5) |

Register an agent with Self (real passport, Celo mainnet):

```bash
npm run self:register
```

Live checks on Celo mainnet (they refuse to run without `LOOPS_ATTRIBUTION_CODE`):

```bash
npm run spike:altana -- --live   # grant → pay inside cap → over cap stopped → revoke → stopped
npm run spike:x402 -- --live     # x402 payment from an Altana session via Celo's facilitator
npm run spike:self               # unverified agent turned away by the mainnet registry
```

Connect an agent over MCP (Claude Code, Codex):

```json
{
  "mcpServers": {
    "palmos": {
      "command": "npx",
      "args": ["-y", "@getpalmos/mcp"],
      "env": { "PALMOS_AGENT_TOKEN": "palmos_...", "AGENT_SELF_PRIVATE_KEY": "0x..." }
    }
  }
}
```

Tests:

```bash
npm test          # backend + integration tests
npm run check     # typecheck
```

---

## Repo guide

| Path | What |
|---|---|
| `src/integrations/altana/` | Celo config + tokens, session vault, executor, outcomes |
| `src/integrations/self/` | Self Agent ID gate, per-human budget, turned-away log, Self REST + ERC-8004 reads |
| `src/integrations/x402/celo.ts` | Celo x402 catalog + PalmOS seller route |
| `src/integrations/portfolio/celoPortfolioReader.ts` | Celo balances (CELO, USDC, USD₮, USA₮) |
| `src/server/dashboard/routes/agentSessionRoutes.ts` | Session prepare / activate / revoked (+ dev grant/revoke) |
| `src/server/dashboard/routes/agentIdentityRoutes.ts` | Self + ERC-8004 identity, turned-away events |
| `frontend/src/lib/altanaOwner.js` | Owner side in the browser: passkey wallet, grant, revoke |
| `frontend/src/components/redesign/SessionPanel.jsx` | On-chain session panel |
| `runtime/` | The PalmOS kernel (policy, approvals, reconciliation), chain-agnostic |
| `PLAN.md` | The integration plan and per-phase status |
| `JUDGES.md` | Track requirements → code and proofs |

## License

MIT
