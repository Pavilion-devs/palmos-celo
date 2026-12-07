/**
 * AltanaExecutor: how PalmOS acts on Celo for an agent.
 *
 * PalmOS's policy engine and approval queue decide WHETHER an action may happen (inner layer).
 * This executor carries it out through the agent's Altana session key, where the chain
 * enforces the hard limits (outer layer): spend cap, contract allowlist, expiry, revocation.
 *
 * Session lifecycle:
 *   prepareSession   → PalmOS generates the session key; the public half goes to the owner
 *   (owner grants it in the browser with their passkey; Phase 4)
 *   activateSession  → PalmOS stores the granted session (serializeSession output)
 *   recordRevocation → owner revoked it in the browser; PalmOS marks it revoked
 *   *WithDevAdmin    → DEV ONLY: same flows signed by a server-held admin key, so this phase
 *                      can be exercised before the passkey UI exists.
 */
import {
  CELO,
  CELO_SEPOLIA,
  createClient,
  deserializeSession,
  serializeSession,
  signerFromPrivateKey,
  type Client,
  type SerializedSession,
  type Session,
} from '@altananetwork/sdk'
import { encodeFunctionData, erc20Abi, isAddress } from 'viem'
import {
  CELO_SEPOLIA_CHAIN_ID,
  celoTxUrl,
  fromBaseUnits,
  resolveCeloToken,
  toBaseUnits,
  type AltanaConfig,
  type CeloToken,
} from './config.js'
import {
  outcomeFromAltanaError,
  outcomeFromExecuteResult,
  type AltanaExecutionOutcome,
  type AltanaStopReason,
} from './outcomes.js'
import {
  toPublicAltanaSession,
  type AltanaCallRule,
  type AltanaSessionRecord,
  type AltanaSessionVault,
  type AltanaSpendCap,
  type PublicAltanaSession,
} from './sessionVault.js'

/** The slice of the Altana client PalmOS uses (lets tests inject a fake). */
export type AltanaClientLike = Pick<
  Client,
  'createWallet' | 'execute' | 'grantSession' | 'revokeSession' | 'fetchWithX402' | 'balances'
>

/** Thrown from the x402 fetch when PalmOS/Altana stops a payment before it is made. */
export class AltanaStoppedError extends Error {
  constructor(readonly outcome: Extract<AltanaExecutionOutcome, { status: 'stopped' | 'failed' }>) {
    super(outcome.message)
    this.name = 'AltanaStoppedError'
  }
}

export type AltanaSessionView = PublicAltanaSession & {
  expired: boolean
  secondsLeft?: number
  explorer: { grantTx?: string; revokeTx?: string }
}

export type GrantRequest = {
  agentId: string
  /** Spend caps, e.g. [{ token: 'USDC', limit: '5', period: 'day' }]. Amounts in whole tokens. */
  spend: Array<{ token: string; limit: string; period: 'hour' | 'day' | 'week' | 'month' }>
  /** Contract allowlist. Defaults to `transfer(address,uint256)` on each capped token. */
  calls?: AltanaCallRule[]
  /** Unix seconds. */
  expiry: number
  /** Tokens the session will pay x402 with (makes the ERC-1271 approvals in the same grant). */
  x402Tokens?: string[]
}

/** Pull our chain's registered ERC-8004 identity out of Altana's `agentIdentities` outcomes. */
export function erc8004FromAgentIdentities(
  outcomes: unknown,
  chainId: number,
): { agentId: string; registry?: string; transactionHash?: string } | undefined {
  if (!Array.isArray(outcomes)) return undefined
  const hit = outcomes.find(
    (o): o is { status: 'registered'; chainId: number; agentId: string; registry?: string; transactionHash?: string } =>
      !!o && typeof o === 'object' && (o as { status?: string }).status === 'registered' && (o as { chainId?: number }).chainId === chainId,
  )
  return hit ? { agentId: String(hit.agentId), registry: hit.registry, transactionHash: hit.transactionHash } : undefined
}

function nowSeconds(now: () => string): number {
  return Math.floor(new Date(now()).getTime() / 1000)
}

export class AltanaExecutor {
  private client?: AltanaClientLike
  private readonly now: () => string

  constructor(
    readonly config: AltanaConfig,
    readonly vault: AltanaSessionVault,
    options: { client?: AltanaClientLike; now?: () => string } = {},
  ) {
    this.client = options.client
    this.now = options.now ?? (() => new Date().toISOString())
  }

  private getClient(): AltanaClientLike {
    if (!this.client) {
      const network = this.config.chainId === CELO_SEPOLIA_CHAIN_ID ? CELO_SEPOLIA : CELO
      this.client = createClient({
        chains: [network],
        defaultChainId: network.chainId,
        ...(this.config.attributionCodes.length ? { appCode: this.config.attributionCodes } : {}),
        agentIdentity: this.config.agentIdentity,
      })
    }
    return this.client
  }

  // ── Session reads ──────────────────────────────────────────────────────────

  async getSessionView(agentId: string): Promise<AltanaSessionView | undefined> {
    const record = await this.vault.get(agentId)
    if (!record) return undefined
    const now = nowSeconds(this.now)
    const expired = record.expiry !== undefined && record.expiry > 0 && record.expiry <= now
    return {
      ...toPublicAltanaSession(record),
      status: record.status === 'active' && expired ? 'expired' : record.status,
      expired,
      secondsLeft: record.expiry ? Math.max(0, record.expiry - now) : undefined,
      explorer: {
        grantTx: celoTxUrl(this.config, record.grantTx),
        revokeTx: celoTxUrl(this.config, record.revokeTx),
      },
    }
  }

  /** Load a usable Session, or say exactly why there is none. */
  private async loadSession(
    agentId: string,
  ): Promise<{ session: Session; record: AltanaSessionRecord } | { stopped: AltanaStopReason; message: string }> {
    const record = await this.vault.get(agentId)
    if (!record) {
      return { stopped: 'no_session', message: `Agent ${agentId} has no Altana session. The owner must grant one first.` }
    }
    if (record.status === 'revoked') {
      return { stopped: 'session_revoked', message: 'The owner revoked this agent\'s session key. The agent is stopped.' }
    }
    if (record.status !== 'active' || !record.serializedSession) {
      return { stopped: 'session_not_active', message: 'The session key has not been granted on-chain yet.' }
    }
    if (record.expiry && record.expiry <= nowSeconds(this.now)) {
      if (record.status === 'active') {
        await this.vault.put({ ...record, status: 'expired', updatedAt: this.now() })
      }
      return { stopped: 'session_expired', message: 'The session key has expired. The owner must grant a new one.' }
    }
    const signer = signerFromPrivateKey(this.vault.revealSessionKey(record))
    const session = deserializeSession(record.serializedSession as SerializedSession, signer)
    return { session, record }
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  /** ERC-20 transfer from the agent's Altana wallet, through its session key. */
  async transfer(input: {
    agentId: string
    token: string
    to: string
    amount: string
  }): Promise<AltanaExecutionOutcome & { token?: CeloToken; amountBaseUnits?: string }> {
    const token = resolveCeloToken(input.token)
    if (!token) return { status: 'failed', message: `Unsupported Celo token: ${input.token}`, code: 'unsupported_token' }
    if (!isAddress(input.to)) return { status: 'failed', message: `Invalid recipient address: ${input.to}`, code: 'invalid_recipient' }
    let amount: bigint
    try {
      amount = toBaseUnits(input.amount, token.decimals)
    } catch (error) {
      return { status: 'failed', message: (error as Error).message, code: 'invalid_amount' }
    }

    const loaded = await this.loadSession(input.agentId)
    if ('stopped' in loaded) {
      return { status: 'stopped', reason: loaded.stopped, message: loaded.message, stoppedBy: 'palmos', token }
    }
    try {
      const result = await this.getClient().execute({
        session: loaded.session,
        calls: {
          to: token.address,
          data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [input.to, amount] }),
        },
        // Fees come out of the same stablecoin (and therefore out of the session's cap).
        feeToken: token.address,
      })
      return { ...outcomeFromExecuteResult(result), token, amountBaseUnits: amount.toString() }
    } catch (error) {
      return { ...outcomeFromAltanaError(error), token, amountBaseUnits: amount.toString() }
    }
  }

  /**
   * A fetch that pays x402 challenges from the agent's Altana wallet (session key, inside
   * the on-chain cap). Plug into PalmOS's X402Client: `new X402Client(executor.x402FetchFor(id))`.
   */
  x402FetchFor(agentId: string): typeof fetch {
    return (async (url: string | URL | Request, init?: RequestInit) => {
      const loaded = await this.loadSession(agentId)
      if ('stopped' in loaded) {
        throw new AltanaStoppedError({ status: 'stopped', reason: loaded.stopped, message: loaded.message, stoppedBy: 'palmos' })
      }
      try {
        return await this.getClient().fetchWithX402({
          session: loaded.session,
          url: typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url,
          ...(init ? { init } : {}),
        })
      } catch (error) {
        const outcome = outcomeFromAltanaError(error)
        if (outcome.status === 'stopped' || outcome.status === 'failed') throw new AltanaStoppedError(outcome)
        throw error
      }
    }) as typeof fetch
  }

  // ── Session lifecycle (owner side) ─────────────────────────────────────────

  /** Step 1: PalmOS generates the session key. Returns only the public half. */
  async prepareSession(agentId: string): Promise<{ agentId: string; chainId: number; sessionAddress: `0x${string}`; sessionPublicKey: `0x${string}` }> {
    const record = await this.vault.prepare({ agentId, chainId: this.config.chainId, now: this.now() })
    return { agentId, chainId: record.chainId, sessionAddress: record.sessionAddress, sessionPublicKey: record.sessionPublicKey }
  }

  /** Step 2: the owner granted the prepared key on-chain; store it as the agent's active session. */
  async activateSession(input: {
    agentId: string
    serializedSession: SerializedSession
    grantTx?: `0x${string}`
    keyId?: `0x${string}`
    keyHash?: `0x${string}`
    /** From the grant result's `agentIdentities` (or registerAgentIdentity) when Altana registered the wallet. */
    erc8004?: { agentId: string; registry?: string; transactionHash?: string }
  }): Promise<AltanaSessionView> {
    const record = await this.vault.get(input.agentId)
    if (!record || record.status !== 'prepared') {
      throw new Error('No prepared session key for this agent. Call prepareSession first.')
    }
    if (input.serializedSession.publicKey.toLowerCase() !== record.sessionPublicKey.toLowerCase()) {
      throw new Error('The granted session is not the key PalmOS prepared for this agent.')
    }
    // Throws if the stored key does not match the granted public key.
    deserializeSession(input.serializedSession, signerFromPrivateKey(this.vault.revealSessionKey(record)))
    const at = this.now()
    await this.vault.put({
      ...record,
      status: 'active',
      walletAddress: input.serializedSession.walletAddress,
      serializedSession: input.serializedSession,
      spendCaps: (input.serializedSession.permissions.spend ?? []).map(
        (s): AltanaSpendCap => ({ token: (s.token ?? '0x0000000000000000000000000000000000000000') as `0x${string}`, limit: s.limit, period: s.period }),
      ),
      calls: (input.serializedSession.permissions.calls ?? []) as AltanaCallRule[],
      expiry: input.serializedSession.expiry,
      grantTx: input.grantTx,
      keyId: input.keyId,
      keyHash: input.keyHash,
      erc8004: input.erc8004 ?? record.erc8004 ?? [...(record.previous ?? [])].reverse().find((p) => p.erc8004)?.erc8004,
      activatedAt: at,
      updatedAt: at,
    })
    return (await this.getSessionView(input.agentId))!
  }

  /** The owner revoked the session on-chain (browser). PalmOS stops using it immediately. */
  async recordRevocation(input: { agentId: string; revokeTx?: `0x${string}` }): Promise<AltanaSessionView | undefined> {
    const record = await this.vault.get(input.agentId)
    if (!record) return undefined
    const at = this.now()
    await this.vault.put({ ...record, status: 'revoked', revokeTx: input.revokeTx ?? record.revokeTx, revokedAt: at, updatedAt: at })
    return this.getSessionView(input.agentId)
  }

  // ── DEV ONLY: server-held admin key (until the passkey UI lands in Phase 4) ─

  private devAdmin() {
    if (!this.config.devAdminPrivateKey) {
      throw new Error('ALTANA_DEV_ADMIN_PRIVATE_KEY is not set. In the product, the owner grants and revokes from the browser.')
    }
    return signerFromPrivateKey(this.config.devAdminPrivateKey)
  }

  async grantSessionWithDevAdmin(request: GrantRequest): Promise<AltanaSessionView> {
    const admin = this.devAdmin()
    const client = this.getClient()
    const prepared = await this.vault.prepare({ agentId: request.agentId, chainId: this.config.chainId, now: this.now() })
    const sessionSigner = signerFromPrivateKey(this.vault.revealSessionKey(prepared))
    const wallet = await client.createWallet({ signer: admin })

    const spend = request.spend.map((cap) => {
      const token = resolveCeloToken(cap.token)
      if (!token) throw new Error(`Unsupported Celo token in spend cap: ${cap.token}`)
      return { token: token.address, limit: toBaseUnits(cap.limit, token.decimals), period: cap.period }
    })
    const calls =
      request.calls && request.calls.length
        ? request.calls
        : spend.map((s) => ({ to: s.token, signature: 'transfer(address,uint256)' }))
    const x402Tokens = (request.x402Tokens ?? []).map((t) => {
      const token = resolveCeloToken(t)
      if (!token) throw new Error(`Unsupported x402 token: ${t}`)
      return token.address
    })
    const feeToken = spend[0]?.token

    const granted = await client.grantSession({
      wallet,
      signer: admin,
      sessionSigner,
      permissions: { calls: calls as never, spend },
      expiry: request.expiry,
      ...(feeToken ? { feeToken } : {}),
      ...(x402Tokens.length ? { x402Tokens } : {}),
    } as never)
    if (granted.status !== 'granted') {
      throw new Error(`Altana grantSession did not authorize the key (status: ${granted.status}).`)
    }
    return this.activateSession({
      agentId: request.agentId,
      serializedSession: serializeSession(granted),
      grantTx: (granted as { transactionHash?: `0x${string}` }).transactionHash,
      keyId: granted.keyId,
      keyHash: granted.keyHash,
      erc8004: erc8004FromAgentIdentities((granted as { agentIdentities?: unknown }).agentIdentities, this.config.chainId),
    })
  }

  async revokeWithDevAdmin(agentId: string): Promise<AltanaSessionView | undefined> {
    const admin = this.devAdmin()
    const record = await this.vault.get(agentId)
    if (!record || record.status === 'revoked') return this.getSessionView(agentId)
    const client = this.getClient()
    const wallet = await client.createWallet({ signer: admin })
    const result = await client.revokeSession({ wallet, signer: admin, session: record.sessionPublicKey })
    return this.recordRevocation({ agentId, revokeTx: result.transactionHash as `0x${string}` | undefined })
  }

  /** Spend caps as human-readable strings (for the dashboard / agent context). */
  static describeCaps(record: Pick<AltanaSessionRecord, 'spendCaps'>): string[] {
    return (record.spendCaps ?? []).map((cap) => {
      const token = resolveCeloToken(cap.token)
      return token
        ? `${fromBaseUnits(BigInt(cap.limit), token.decimals)} ${token.symbol} per ${cap.period}`
        : `${cap.limit} units of ${cap.token} per ${cap.period}`
    })
  }
}
