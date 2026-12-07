/**
 * Spike S4: Self Agent ID gate (PLAN.md §6, Phase 1). No transactions; reads the
 * Self registry on Celo mainnet only, so it runs without funds or a tag code.
 *
 * Starts a local "PalmOS gateway" stub protected by SelfAgentVerifier.auth(), then:
 *   A. an agent with NO Self Agent ID calls it            → must be turned away (401)
 *   B. AGENT_SELF_PRIVATE_KEY (registered, passport) calls → must be served; we log its nullifier
 *   C. AGENT_SELF_PRIVATE_KEY_2 (same human, 2nd agent)   → same nullifier → shares one budget
 * B and C are skipped until those keys exist (registration needs a real passport in the Self app).
 *
 *   npm run spike:self
 */
import express from 'express'
import type { AddressInfo } from 'net'
import { SelfAgent, SelfAgentVerifier } from '@selfxyz/agent-sdk'
import { addressOf, env, requireKey, saveResult, step } from './common.js'

const network = (env.SELF_NETWORK === 'testnet' ? 'testnet' : 'mainnet') as 'mainnet' | 'testnet'

// Per-human daily budget in USDC atomic units, keyed by the human's nullifier.
// In the product this lives in Postgres (`human_budgets`, PLAN.md §5).
const HUMAN_DAILY_BUDGET = 500_000n // 0.50 USDC
const spentByHuman = new Map<string, bigint>()

async function main() {
  const verifier = SelfAgentVerifier.create()
    .network(network)
    // Must be > 0: the SDK only returns the human's nullifier when the sybil check runs.
    // 10 = the mainnet registry's own per-human cap, so it never rejects a legitimate agent.
    .sybilLimit(10)
    .build()

  const app = express()
  app.use(express.json({ verify: (req, _res, buf) => { (req as unknown as { rawBody: Buffer }).rawBody = buf } }))
  app.post('/api/sdk/v1/pay', verifier.auth(), (req, res) => {
    const agent = req.agent!
    const human = agent.nullifier.toString()
    const amount = BigInt((req.body as { amount?: string }).amount ?? '0')
    const spent = spentByHuman.get(human) ?? 0n
    if (spent + amount > HUMAN_DAILY_BUDGET) {
      res.status(402).json({ ok: false, reason: 'per_human_budget_exceeded', human, spent: spent.toString() })
      return
    }
    spentByHuman.set(human, spent + amount)
    res.json({ ok: true, agentId: agent.agentId.toString(), human, spentAfter: (spent + amount).toString() })
  })

  const server = app.listen(0)
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const results: Record<string, unknown> = { network }

  const call = async (label: string, key: `0x${string}`, amount: bigint) => {
    const agent = new SelfAgent({ privateKey: key, network })
    const res = await agent.fetch(`${base}/api/sdk/v1/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: amount.toString() }),
    })
    const body = await res.json().catch(() => null)
    console.log(`${label}: HTTP ${res.status}`, JSON.stringify(body))
    results[label] = { agent: addressOf(key), status: res.status, body }
    return { status: res.status, body }
  }

  try {
    step('A. Unverified agent (no Self Agent ID) → expect 401')
    const a = await call('unverified', requireKey('SPIKE_UNVERIFIED_AGENT_KEY'), 10_000n)
    console.log(a.status === 401 ? '→ turned away ✓' : '→ NOT turned away ✗')

    const k1 = env.AGENT_SELF_PRIVATE_KEY?.trim() as `0x${string}` | undefined
    const k2 = env.AGENT_SELF_PRIVATE_KEY_2?.trim() as `0x${string}` | undefined
    if (!k1) {
      console.log('\nB/C skipped: set AGENT_SELF_PRIVATE_KEY (exported from a mainnet Self Agent ID registration).')
    } else {
      step('B. Verified agent → expect 200 and a human nullifier')
      await call('verified_1', k1, 300_000n)
      if (k2) {
        step('C. Second agent, same human → shares the 0.50/day budget (0.30 already used → 0.30 more must be refused)')
        const c = await call('verified_2_same_human', k2, 300_000n)
        console.log(c.status === 402 ? '→ shared per-human limit enforced ✓' : '→ limit NOT shared ✗ (different human?)')
      } else {
        console.log('\nC skipped: set AGENT_SELF_PRIVATE_KEY_2 (a second agent registered by the same passport).')
      }
    }
  } finally {
    server.close()
  }
  console.log('\nSaved:', saveResult('s4-self', results))
}

main().catch((err) => {
  console.error('\nS4 failed:', err?.message ?? err)
  process.exit(1)
})
