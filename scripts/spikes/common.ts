/**
 * Shared helpers for the Phase 1 spikes (PLAN.md §6). Throwaway code: it proves
 * the Altana / x402 / Self / ERC-8004 / attribution mechanics on Celo before the
 * real integration lands in src/integrations/*.
 *
 * Safety rails:
 *  - Nothing is sent on-chain unless the script is run with `--live`.
 *  - `--live` on mainnet refuses to run without a valid LOOPS_ATTRIBUTION_CODE,
 *    because an untagged transaction can never be credited later.
 *  - Keys are read from .env (gitignored) and never printed; only addresses are.
 */
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { privateKeyToAccount } from 'viem/accounts'
import { loadProcessEnv } from '../../src/env/loadProcessEnv.js'

export const env = loadProcessEnv()
export const LIVE = process.argv.includes('--live')

export const CELO_CHAIN_ID = 42220
export const USDC = (env.CELO_USDC ?? '0xcebA9300f2b948710d2653dD7B07f33A8B32118C') as `0x${string}`
export const USDT = (env.CELO_USDT ?? '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e') as `0x${string}`
export const CELOSCAN = env.CELO_EXPLORER ?? 'https://celoscan.io'

const CODE_RE = /^[a-z0-9_]{1,32}$/

/** Attribution codes for every tx: the Loops-assigned code first, then our own. */
export function attributionCodes(): string[] {
  const codes: string[] = []
  const loops = env.LOOPS_ATTRIBUTION_CODE?.trim()
  if (loops) {
    if (!CODE_RE.test(loops)) throw new Error(`LOOPS_ATTRIBUTION_CODE "${loops}" is not [a-z0-9_]{1,32}`)
    codes.push(loops)
  }
  const own = env.ALTANA_APP_CODE?.trim()
  if (own && CODE_RE.test(own) && !codes.includes(own)) codes.push(own)
  return codes
}

export function requireLiveTagging(): void {
  if (!LIVE) return
  if (!env.LOOPS_ATTRIBUTION_CODE?.trim()) {
    throw new Error(
      'Refusing to send mainnet transactions: LOOPS_ATTRIBUTION_CODE is empty in .env. ' +
        'Enroll on Loops House first; untagged txs can never be credited.',
    )
  }
  attributionCodes()
}

export function requireKey(name: string): `0x${string}` {
  const v = env[name]?.trim()
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) {
    throw new Error(`${name} is missing or not a 32-byte hex key in .env. Run: npm run spike:keys`)
  }
  return v as `0x${string}`
}

export function addressOf(key: `0x${string}`): `0x${string}` {
  return privateKeyToAccount(key).address
}

export const tx = (hash?: string) => (hash ? `${CELOSCAN}/tx/${hash}` : '(no hash)')

/** JSON-safe (bigints → strings). */
export function jsonSafe(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
}

/** Results land in scripts/spikes/out/ (gitignored). Never pass secrets here. */
export function saveResult(name: string, data: unknown): string {
  const dir = join(process.cwd(), 'scripts', 'spikes', 'out')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify(jsonSafe(data), null, 2))
  return file
}

export function step(label: string): void {
  console.log(`\n── ${label}`)
}
