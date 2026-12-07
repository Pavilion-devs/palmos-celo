# PalmOS on Celo: for judges

Every track requirement, where it lives in the code, and the on-chain proof.

> **Proof status:** the "Proof" column fills in from the live mainnet runs
> (`npm run spike:altana -- --live`, `npm run spike:x402 -- --live`, the dashboard grant/revoke).
> Rows marked **pending** have working, tested code but no mainnet transaction yet.

- **Repo:** https://github.com/Pavilion-devs/palmos-celo
- **Disclosure:** builds on pre-hackathon PalmOS (baseline commit `6b5e1ac`). Every line after it
  was written during the hackathon. See [README → Built on PalmOS](./README.md#built-on-palmos-disclosure).
- **Agent wallet (Altana, Celo):** _pending_
- **ERC-8004 agent id:** _pending_
- **Self Agent ID (agentId):** _pending_ · check: `GET https://agent-api.self.xyz/api/agent/info/42220/<agentId>`
- **Attribution code:** _pending (from Loops enrollment)_

---

## Altana Smart Agentic Wallets

| Requirement | Where | Proof |
|---|---|---|
| Agent acts from an Altana wallet on **Celo mainnet** | Executor: [`src/integrations/altana/executor.ts:174`](src/integrations/altana/executor.ts#L174) (`transfer`, `client.execute({ session, … })`), [`:214`](src/integrations/altana/executor.ts#L214) (`x402FetchFor` → `fetchWithX402`). Wired after PalmOS policy in [`src/app/requestAssetTransfer.ts:179`](src/app/requestAssetTransfer.ts#L179) and [`src/app/executePaidServiceCall.ts:847`](src/app/executePaidServiceCall.ts#L847) | pending |
| ≥1 session key with **spend cap, contract allowlist, expiry**, shown in the demo | Owner grants in the browser with a passkey: [`frontend/src/lib/altanaOwner.js:79`](frontend/src/lib/altanaOwner.js#L79) (cap on USDC per day, allowlist `USDC.transfer`, expiry). The browser grants only the session key's **public half** ([`:59`](frontend/src/lib/altanaOwner.js#L59)), so PalmOS keeps the private half and never sees the passkey. Shown in [`SessionPanel.jsx:62`](frontend/src/components/redesign/SessionPanel.jsx#L62) | pending (grant tx) |
| Demo shows a **revoke transaction and the agent being stopped** | Revoke: [`altanaOwner.js:109`](frontend/src/lib/altanaOwner.js#L109) → [`agentSessionRoutes.ts:182`](src/server/dashboard/routes/agentSessionRoutes.ts#L182). Stop: [`executor.ts:154`](src/integrations/altana/executor.ts#L154) (`session_revoked` before Altana is even called). Tested in `tests/altana.test.ts` ("after the owner revokes, the agent is stopped", "approved-after-revoke is blocked") | pending (revoke tx) |
| **ERC-8004** identity | Altana registers the wallet on Celo's Identity Registry (`0x8004A169…a432`) after its first admin action, with PalmOS's record ([`executor.ts:121`](src/integrations/altana/executor.ts#L121)). The id is captured from the grant ([`executor.ts:85`](src/integrations/altana/executor.ts#L85)) and `ownerOf` is checked against the wallet ([`agentIdentityRoutes.ts:76`](src/server/dashboard/routes/agentIdentityRoutes.ts#L76)) | pending |
| Tagged on-chain activity | Every `execute` carries `altana,<loops code>,palmos` via `appCode` ([`executor.ts:120`](src/integrations/altana/executor.ts#L120)); the live spike verifies each hash with `verifyTx` | pending |

**Over the cap:** the spend cap is enforced on-chain. An over-cap transfer is stopped either by the
Altana SDK before sending or by the chain; both become `altana.spend_limit_exceeded` /
`altana.onchain_failed`, never a reported success.

## Self Agent ID: Verified Agent Payments

| Requirement | Where | Proof |
|---|---|---|
| Agent registered with Self Agent ID on **Celo mainnet** (agentId) | `npm run self:register` ([`scripts/self-register.ts`](scripts/self-register.ts)): QR → passport scan → key saved | pending (agentId) |
| ≥1 **x402 payment through Celo's native facilitator** (hash) | Buyer: Altana `fetchWithX402` ([`executor.ts:214`](src/integrations/altana/executor.ts#L214)). Seller: PalmOS route settled by `api.x402.celo.org` ([`src/integrations/x402/celo.ts:110`](src/integrations/x402/celo.ts#L110)) | pending (hash) |
| **Identity changes what the product does**: proof checked before serving/paying/limiting (**file and line**) | [`src/server/dashboard/routes/sdkRoutes.ts:92`](src/server/dashboard/routes/sdkRoutes.ts#L92) `applySelfAgentGate`, which calls [`src/integrations/self/gate.ts:107`](src/integrations/self/gate.ts#L107) `verifyRequest` (`SelfAgentVerifier.verify` over the exact raw body). Runs on every SDK route before policy | ✅ live: mainnet registry turns away an unregistered agent (`npm run spike:self`) |
| Demo: verified agent pays, **unverified agent turned away** | Unverified → `401 self_agent_required`, logged and shown under Activity → **Turned away** | ✅ live (rejection); pending (verified payment) |
| Per-person limits: **two agents from the same person share one limit** | [`sdkRoutes.ts:188`](src/server/dashboard/routes/sdkRoutes.ts#L188) `enforceHumanBudget` → [`gate.ts:268`](src/integrations/self/gate.ts#L268) `checkHumanBudget`, keyed on the human's Self **nullifier**. Note [`gate.ts:98`](src/integrations/self/gate.ts#L98): `sybilLimit(10)`, not 0, because the SDK returns no nullifier when the sybil check is off | ✅ tested: `tests/self-gate.test.ts` (real Self signatures over HTTP: same human → 402, other human unaffected) |
| ERC-8004 identity | As above | pending |
| Public X post (demo clip, repo, @selfxyz @Celo) | — | pending |

## Rules

| Rule | How |
|---|---|
| Celo mainnet only | Chain 42220 throughout; testnet appears only in the spikes and docs |
| Public repo | This repo |
| ERC-8004 registration | Above |
| Attribution tag on every counted tx | Altana `appCode` for wallet transactions; the live scripts **refuse to run without `LOOPS_ATTRIBUTION_CODE`** |
| Code written during the hackathon | Baseline commit `6b5e1ac` is the pre-hackathon code; see `git diff 6b5e1ac..HEAD` |

## How to verify locally

```bash
npm install --legacy-peer-deps
npm test                              # incl. tests/altana.test.ts, tests/self-gate.test.ts
npm run spike:self                    # live: mainnet Self registry turns away an unregistered agent
npm run spike:altana                  # read-only: Altana wallet, fees, grant quote on mainnet
```
