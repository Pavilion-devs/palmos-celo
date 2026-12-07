/**
 * Self Agent ID gate for the PalmOS SDK (PLAN.md §6, Phase 3, Self track).
 *
 * "Identity changes what the product does":
 *   - An agent calling PalmOS must sign the request with a Self Agent ID key that a real,
 *     unique human registered with their passport on Celo mainnet. Unverified → 401, logged.
 *   - Limits are per HUMAN, not per wallet: every agent registered by the same passport shares
 *     one daily budget, keyed on the human's Self nullifier.
 *
 * NOTE: the Self SDK only returns the human's nullifier when the sybil check is on
 * (maxAgentsPerHuman > 0). `sybilLimit(0)` would make every agent's nullifier 0, collapsing all
 * humans into one budget. We use the registry's mainnet cap (10) instead.
 */
import { appendFile, mkdir, readFile, rename, writeFile } from 'fs/promises'
import { join } from 'path'
import { SelfAgentVerifier } from '@selfxyz/agent-sdk'
import { toBaseUnits, fromBaseUnits } from '../altana/config.js'

export type SelfNetwork = 'mainnet' | 'testnet'

export type SelfGateConfig = {
  network: SelfNetwork
  /** Workspace-wide: every SDK call must carry a valid Self Agent ID signature. */
  requiredForAll: boolean
  /** Shared daily budget per human (USD, stablecoins). */
  humanDailyBudgetUsd: string
  /** Max agents one human may hold (the mainnet registry caps at 10). Must be > 0 (see note above). */
  maxAgentsPerHuman: number
}

export function readSelfGateConfigFromEnv(env: Record<string, string | undefined> = process.env): SelfGateConfig {
  const limit = Number(env.SELF_MAX_AGENTS_PER_HUMAN ?? '10')
  return {
    network: env.SELF_NETWORK?.trim() === 'testnet' ? 'testnet' : 'mainnet',
    requiredForAll: env.REQUIRE_SELF_AGENT_ID?.trim() === '1',
    humanDailyBudgetUsd: env.SELF_HUMAN_DAILY_BUDGET_USD?.trim() || '5',
    maxAgentsPerHuman: Number.isInteger(limit) && limit > 0 ? limit : 10,
  }
}

/** The human-backed identity a verified request carries. */
export type SelfHumanIdentity = {
  selfAgentId: string
  agentAddress: string
  /** The human's Self nullifier: the same for every agent this passport registered. */
  nullifier: string
  agentCountForHuman: string
  proofExpiresAt?: string
}

export type SelfRejectReason =
  | 'missing_signature'
  | 'not_verified'
  | 'invalid_signature'
  | 'self_agent_mismatch'
  | 'rate_limited'
  | 'registry_unavailable'

export type SelfVerifyOutcome =
  | { ok: true; identity: SelfHumanIdentity }
  | { ok: false; reason: SelfRejectReason; message: string; agentAddress?: string }

/** What the gate needs from a verifier (lets tests inject a fake). */
export type SelfVerifierLike = Pick<SelfAgentVerifier, 'verify'>

export type SelfSignedRequest = {
  method: string
  /** Path + query, exactly as received (req.originalUrl). */
  url: string
  headers: Record<string, string | string[] | undefined>
  /** The exact raw body bytes received (never a re-serialised parsed body). */
  rawBody?: Buffer | string
}

function header(headers: SelfSignedRequest['headers'], name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

function classify(error: string | undefined): SelfRejectReason {
  const e = (error ?? '').toLowerCase()
  if (e.includes('rate')) return 'rate_limited'
  if (e.includes('signature') || e.includes('timestamp') || e.includes('replay')) return 'invalid_signature'
  return 'not_verified'
}

export class SelfAgentGate {
  private readonly verifier: SelfVerifierLike

  constructor(
    readonly config: SelfGateConfig,
    options: { verifier?: SelfVerifierLike } = {},
  ) {
    this.verifier =
      options.verifier ??
      SelfAgentVerifier.create()
        .network(config.network)
        .sybilLimit(config.maxAgentsPerHuman)
        .build()
  }

  /** Does this agent have to present a Self Agent ID? */
  isRequiredFor(agent: { requireSelfAgentId?: boolean; selfAgent?: unknown }): boolean {
    return this.config.requiredForAll || agent.requireSelfAgentId === true
  }

  async verifyRequest(request: SelfSignedRequest): Promise<SelfVerifyOutcome> {
    const signature = header(request.headers, 'x-self-agent-signature')
    const timestamp = header(request.headers, 'x-self-agent-timestamp')
    const claimedAddress = header(request.headers, 'x-self-agent-address')
    if (!signature || !timestamp) {
      return {
        ok: false,
        reason: 'missing_signature',
        message: 'This PalmOS workspace only serves human-backed agents: sign requests with a Self Agent ID.',
        agentAddress: claimedAddress,
      }
    }
    try {
      const result = await this.verifier.verify({
        signature,
        timestamp,
        method: request.method.toUpperCase(),
        url: request.url,
        body: request.rawBody === undefined ? undefined : request.rawBody.toString(),
        keytype: header(request.headers, 'x-self-agent-keytype'),
        agentKey: header(request.headers, 'x-self-agent-key'),
      })
      if (!result.valid) {
        return {
          ok: false,
          reason: classify(result.error),
          message: result.error ?? 'Agent is not verified by Self Agent ID.',
          agentAddress: result.agentAddress || claimedAddress,
        }
      }
      return {
        ok: true,
        identity: {
          selfAgentId: result.agentId.toString(),
          agentAddress: result.agentAddress,
          nullifier: result.nullifier.toString(),
          agentCountForHuman: result.agentCount.toString(),
          proofExpiresAt: result.proofExpiresAt?.toISOString(),
        },
      }
    } catch (error) {
      // Fail closed: if the registry cannot be read, nobody is served.
      return {
        ok: false,
        reason: 'registry_unavailable',
        message: `Self registry unavailable: ${error instanceof Error ? error.message : String(error)}`,
        agentAddress: claimedAddress,
      }
    }
  }
}

// ── Rejected-agent log (feeds the dashboard's "turned away" feed) ─────────────

export type SelfGateEvent = {
  at: string
  outcome: 'rejected' | 'served' | 'budget_exceeded'
  reason?: SelfRejectReason | 'human_budget_exceeded'
  message?: string
  palmosAgentId?: string
  agentAddress?: string
  selfAgentId?: string
  path: string
}

export interface SelfGateEventLog {
  append(event: SelfGateEvent): Promise<void>
  list(limit?: number): Promise<SelfGateEvent[]>
}

export class FileSelfGateEventLog implements SelfGateEventLog {
  private readonly file: string
  constructor(baseDir: string) {
    this.file = join(baseDir, 'self', 'gate-events.jsonl')
  }
  async append(event: SelfGateEvent): Promise<void> {
    await mkdir(join(this.file, '..'), { recursive: true })
    await appendFile(this.file, `${JSON.stringify(event)}\n`)
  }
  async list(limit = 50): Promise<SelfGateEvent[]> {
    try {
      const lines = (await readFile(this.file, 'utf8')).trim().split('\n').filter(Boolean)
      return lines.slice(-limit).reverse().map((l) => JSON.parse(l) as SelfGateEvent)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}

export class InMemorySelfGateEventLog implements SelfGateEventLog {
  readonly events: SelfGateEvent[] = []
  async append(event: SelfGateEvent) {
    this.events.push(event)
  }
  async list(limit = 50) {
    return this.events.slice(-limit).reverse()
  }
}

// ── Per-human budget (one limit shared by every agent of the same passport) ─────

export type HumanBudgetCheck =
  | { ok: true; spentUsd: string; remainingUsd: string; limitUsd: string }
  | { ok: false; spentUsd: string; remainingUsd: string; limitUsd: string; message: string }

export interface HumanBudgetLedger {
  /** Micro-USD (6 decimals) spent today (UTC) by this human. */
  spentToday(nullifier: string, at: Date): Promise<bigint>
  add(nullifier: string, amountMicroUsd: bigint, at: Date): Promise<void>
}

const day = (at: Date) => at.toISOString().slice(0, 10)

export class FileHumanBudgetLedger implements HumanBudgetLedger {
  private readonly dir: string
  constructor(baseDir: string) {
    this.dir = join(baseDir, 'self', 'human-budgets')
  }
  private fileFor(at: Date) {
    return join(this.dir, `${day(at)}.json`)
  }
  private async read(at: Date): Promise<Record<string, string>> {
    try {
      return JSON.parse(await readFile(this.fileFor(at), 'utf8')) as Record<string, string>
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
  }
  async spentToday(nullifier: string, at: Date) {
    return BigInt((await this.read(at))[nullifier] ?? '0')
  }
  async add(nullifier: string, amount: bigint, at: Date) {
    await mkdir(this.dir, { recursive: true })
    const data = await this.read(at)
    data[nullifier] = (BigInt(data[nullifier] ?? '0') + amount).toString()
    const tmp = `${this.fileFor(at)}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(data, null, 2))
    await rename(tmp, this.fileFor(at))
  }
}

export class InMemoryHumanBudgetLedger implements HumanBudgetLedger {
  private readonly data = new Map<string, bigint>()
  async spentToday(nullifier: string, at: Date) {
    return this.data.get(`${day(at)}:${nullifier}`) ?? 0n
  }
  async add(nullifier: string, amount: bigint, at: Date) {
    const k = `${day(at)}:${nullifier}`
    this.data.set(k, (this.data.get(k) ?? 0n) + amount)
  }
}

/** Stablecoins PalmOS counts against the per-human USD budget at $1. */
const USD_STABLES = new Set(['USDC', 'USDT', 'USD₮', 'USAT', 'PUSD', 'CUSD', 'USDM'])

export function isUsdStable(assetSymbol: string | undefined): boolean {
  return !!assetSymbol && USD_STABLES.has(assetSymbol.trim().toUpperCase())
}

export async function checkHumanBudget(input: {
  ledger: HumanBudgetLedger
  config: Pick<SelfGateConfig, 'humanDailyBudgetUsd'>
  nullifier: string
  amountUsd: string
  at?: Date
}): Promise<HumanBudgetCheck> {
  const at = input.at ?? new Date()
  const limit = toBaseUnits(input.config.humanDailyBudgetUsd, 6)
  const spent = await input.ledger.spentToday(input.nullifier, at)
  const amount = toBaseUnits(input.amountUsd, 6)
  const remaining = limit > spent ? limit - spent : 0n
  const base = {
    spentUsd: fromBaseUnits(spent, 6),
    remainingUsd: fromBaseUnits(remaining, 6),
    limitUsd: input.config.humanDailyBudgetUsd,
  }
  if (spent + amount > limit) {
    return {
      ok: false,
      ...base,
      message:
        `Per-human daily budget reached: this person's agents have spent ${base.spentUsd} of ` +
        `${base.limitUsd} USD today (all agents from one passport share one limit).`,
    }
  }
  return { ok: true, ...base }
}
