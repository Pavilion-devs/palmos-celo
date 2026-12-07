/**
 * Altana session-key routes for the operator dashboard (PLAN.md §6, Phase 2).
 *
 * The product flow keeps the owner's Altana ADMIN key in the browser (passkey):
 *   1. POST …/session/prepare   PalmOS generates the agent's session key → returns the public half
 *   2. (browser) client.grantSession({ wallet, signer: passkey, sessionSigner: <public half>, … })
 *   3. POST …/session/activate  browser posts serializeSession(granted) + tx → agent goes live on Celo
 *   4. (browser) client.revokeSession(…) → POST …/session/revoked → PalmOS stops using it at once
 *
 * The dev-* routes do steps 1–4 with a server-held admin key (ALTANA_DEV_ADMIN_PRIVATE_KEY) so the
 * flow can be exercised before the passkey UI lands (Phase 4). They refuse to run without that env.
 */
import type express from 'express'
import type { SerializedSession } from '@altananetwork/sdk'
import { AltanaExecutor, erc8004FromAgentIdentities, type GrantRequest } from '../../../integrations/altana/executor.js'
import type { AgentRecord } from '../../../store/AgentRegistry.js'
import { requireDashboardRole } from '../access.js'
import { sendDashboardApiError, sendDashboardInternalError } from '../apiErrors.js'
import { recordDashboardAudit } from '../audit.js'
import type { DashboardRouteContext } from '../context.js'
import { readMaybeString, readRecord } from '../shared.js'

const HEX = /^0x[0-9a-fA-F]+$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const TX = /^0x[0-9a-fA-F]{64}$/

function readSerializedSession(value: unknown): SerializedSession | undefined {
  const v = readRecord(value)
  const permissions = readRecord(v.permissions)
  if (
    typeof v.walletAddress !== 'string' || !ADDRESS.test(v.walletAddress) ||
    typeof v.publicKey !== 'string' || !HEX.test(v.publicKey) ||
    typeof v.expiry !== 'number' || !Number.isFinite(v.expiry)
  ) {
    return undefined
  }
  return { walletAddress: v.walletAddress, publicKey: v.publicKey, permissions, expiry: v.expiry } as SerializedSession
}

function readTx(value: unknown): `0x${string}` | undefined {
  return typeof value === 'string' && TX.test(value) ? (value as `0x${string}`) : undefined
}

async function markAgentAltanaBacked(input: {
  context: DashboardRouteContext
  agent: AgentRecord
  walletAddress?: string
  chainId: number
  erc8004AgentId?: string
}): Promise<AgentRecord> {
  const at = new Date().toISOString()
  const updated: AgentRecord = {
    ...input.agent,
    ...(input.erc8004AgentId ? { erc8004AgentId: input.erc8004AgentId } : {}),
    walletBackend: 'altana',
    settlementMode: 'altana-celo',
    altanaWalletAddress: input.walletAddress ?? input.agent.altanaWalletAddress,
    altanaChainId: input.chainId,
    updatedAt: at,
  }
  await input.context.workspace.agentRegistry.put(updated)
  return updated
}

export function registerAgentSessionRoutes(app: express.Express, context: DashboardRouteContext): void {
  /** Shared preamble: role check, agent lookup, executor present. */
  async function begin(
    req: express.Request,
    res: express.Response,
    operation: string,
    roles: Array<'owner' | 'operator' | 'viewer'> = ['owner', 'operator'],
  ) {
    const identity = requireDashboardRole({ req, res, context, roles: roles as never, operation })
    if (!identity) return undefined
    const agentId = readMaybeString(req.params.agentId)
    if (!agentId) {
      sendDashboardApiError(res, 400, { code: 'invalid_request', message: 'Missing agent id.' })
      return undefined
    }
    const agent = await context.workspace.agentRegistry.get(agentId)
    if (!agent) {
      sendDashboardApiError(res, 404, { code: 'not_found', message: `Agent ${agentId} was not found.`, details: { agentId } })
      return undefined
    }
    const executor = context.altanaExecutor
    if (!executor) {
      sendDashboardApiError(res, 503, { code: 'altana_unavailable', message: 'Altana is not configured on this server.' })
      return undefined
    }
    return { identity, agent, executor }
  }

  const sessionPayload = async (executor: AltanaExecutor, agentId: string) => {
    const session = await executor.getSessionView(agentId)
    return { session: session ?? null, caps: session ? AltanaExecutor.describeCaps(session) : [] }
  }

  /**
   * What the browser needs to grant/revoke with the owner's passkey: the chain, the attribution
   * codes every transaction must carry, the ERC-8004 record, and whether the dev path is enabled.
   * No secrets.
   */
  app.get('/api/dashboard/altana/config', (req, res) => {
    const identity = requireDashboardRole({ req, res, context, roles: ['owner', 'operator', 'viewer'] as never, operation: 'altana.config.read' })
    if (!identity) return
    const executor = context.altanaExecutor
    if (!executor) {
      res.json({ ok: true, enabled: false })
      return
    }
    const { chainId, attributionCodes, explorerUrl, agentIdentity, devAdminPrivateKey, sessionSecretKey } = executor.config
    res.json({
      ok: true,
      enabled: Boolean(sessionSecretKey),
      chainId,
      attributionCodes,
      attributionReady: attributionCodes.some((c) => c.startsWith('celo_')),
      explorerUrl,
      agentIdentity,
      devGrantEnabled: Boolean(devAdminPrivateKey),
    })
  })

  app.get('/api/dashboard/agents/:agentId/session', async (req, res) => {
    const ctx = await begin(req, res, 'agent.session.read', ['owner', 'operator', 'viewer'])
    if (!ctx) return
    try {
      res.json({ ok: true, agentId: ctx.agent.agentId, ...(await sessionPayload(ctx.executor, ctx.agent.agentId)) })
    } catch (error) {
      sendDashboardInternalError(res, error instanceof Error ? error.message : 'Unable to read the session.')
    }
  })

  app.post('/api/dashboard/agents/:agentId/session/prepare', async (req, res) => {
    const ctx = await begin(req, res, 'agent.session.prepare')
    if (!ctx) return
    try {
      const prepared = await ctx.executor.prepareSession(ctx.agent.agentId)
      await recordDashboardAudit({
        context, identity: ctx.identity, action: 'agent.session.prepare',
        target: { type: 'agent', id: ctx.agent.agentId },
        summary: `Prepared a new Altana session key ${prepared.sessionAddress} for ${ctx.agent.agentId}.`,
        metadata: { sessionAddress: prepared.sessionAddress, chainId: prepared.chainId },
      })
      res.json({ ok: true, prepared })
    } catch (error) {
      sendDashboardInternalError(res, error instanceof Error ? error.message : 'Unable to prepare a session key.')
    }
  })

  app.post('/api/dashboard/agents/:agentId/session/activate', async (req, res) => {
    const ctx = await begin(req, res, 'agent.session.grant')
    if (!ctx) return
    const body = readRecord(req.body)
    const serializedSession = readSerializedSession(body.serializedSession)
    if (!serializedSession) {
      sendDashboardApiError(res, 400, { code: 'invalid_request', message: 'serializedSession is missing or malformed.' })
      return
    }
    try {
      const session = await ctx.executor.activateSession({
        agentId: ctx.agent.agentId,
        serializedSession,
        grantTx: readTx(body.grantTx),
        keyId: readTx(body.keyId),
        keyHash: readTx(body.keyHash),
        erc8004: erc8004FromAgentIdentities(body.agentIdentities, ctx.executor.config.chainId),
      })
      const agent = await markAgentAltanaBacked({ context, agent: ctx.agent, walletAddress: session.walletAddress, chainId: session.chainId, erc8004AgentId: session.erc8004?.agentId })
      await recordDashboardAudit({
        context, identity: ctx.identity, action: 'agent.session.grant',
        target: { type: 'agent', id: agent.agentId },
        summary: `Owner granted ${agent.agentId} an Altana session: ${AltanaExecutor.describeCaps(session).join(', ') || 'no caps'}.`,
        metadata: { walletAddress: session.walletAddress, grantTx: session.grantTx, expiry: session.expiry },
      })
      res.json({ ok: true, agentId: agent.agentId, session, caps: AltanaExecutor.describeCaps(session) })
    } catch (error) {
      sendDashboardApiError(res, 409, { code: 'conflict', message: error instanceof Error ? error.message : 'Unable to activate the session.' })
    }
  })

  app.post('/api/dashboard/agents/:agentId/session/revoked', async (req, res) => {
    const ctx = await begin(req, res, 'agent.session.revoke')
    if (!ctx) return
    try {
      const session = await ctx.executor.recordRevocation({ agentId: ctx.agent.agentId, revokeTx: readTx(readRecord(req.body).revokeTx) })
      await recordDashboardAudit({
        context, identity: ctx.identity, action: 'agent.session.revoke',
        target: { type: 'agent', id: ctx.agent.agentId },
        summary: `Owner revoked ${ctx.agent.agentId}'s Altana session. The agent is stopped.`,
        metadata: { revokeTx: session?.revokeTx },
      })
      res.json({ ok: true, agentId: ctx.agent.agentId, session: session ?? null })
    } catch (error) {
      sendDashboardInternalError(res, error instanceof Error ? error.message : 'Unable to record the revocation.')
    }
  })

  // ── DEV ONLY (server-held admin key) ───────────────────────────────────────

  app.post('/api/dashboard/agents/:agentId/session/dev-grant', async (req, res) => {
    const ctx = await begin(req, res, 'agent.session.grant')
    if (!ctx) return
    if (!ctx.executor.config.devAdminPrivateKey) {
      sendDashboardApiError(res, 403, { code: 'altana_dev_only', message: 'Dev grant is disabled (ALTANA_DEV_ADMIN_PRIVATE_KEY not set). Grant from the browser.' })
      return
    }
    const body = readRecord(req.body)
    const spend = Array.isArray(body.spend) ? (body.spend as GrantRequest['spend']) : [{ token: 'USDC', limit: '1', period: 'day' as const }]
    const expirySeconds = typeof body.expirySeconds === 'number' ? body.expirySeconds : 24 * 3600
    try {
      const session = await ctx.executor.grantSessionWithDevAdmin({
        agentId: ctx.agent.agentId,
        spend,
        calls: Array.isArray(body.calls) ? (body.calls as GrantRequest['calls']) : undefined,
        expiry: typeof body.expiry === 'number' ? body.expiry : Math.floor(Date.now() / 1000) + expirySeconds,
        x402Tokens: Array.isArray(body.x402Tokens) ? (body.x402Tokens as string[]) : undefined,
      })
      const agent = await markAgentAltanaBacked({ context, agent: ctx.agent, walletAddress: session.walletAddress, chainId: session.chainId, erc8004AgentId: session.erc8004?.agentId })
      await recordDashboardAudit({
        context, identity: ctx.identity, action: 'agent.session.grant',
        target: { type: 'agent', id: agent.agentId },
        summary: `[dev] Granted ${agent.agentId} an Altana session: ${AltanaExecutor.describeCaps(session).join(', ')}.`,
        metadata: { walletAddress: session.walletAddress, grantTx: session.grantTx, expiry: session.expiry, dev: true },
      })
      res.json({ ok: true, agentId: agent.agentId, session, caps: AltanaExecutor.describeCaps(session) })
    } catch (error) {
      sendDashboardApiError(res, 502, { code: 'altana_failed', message: error instanceof Error ? error.message : 'Altana grant failed.' })
    }
  })

  app.post('/api/dashboard/agents/:agentId/session/dev-revoke', async (req, res) => {
    const ctx = await begin(req, res, 'agent.session.revoke')
    if (!ctx) return
    if (!ctx.executor.config.devAdminPrivateKey) {
      sendDashboardApiError(res, 403, { code: 'altana_dev_only', message: 'Dev revoke is disabled (ALTANA_DEV_ADMIN_PRIVATE_KEY not set). Revoke from the browser.' })
      return
    }
    try {
      const session = await ctx.executor.revokeWithDevAdmin(ctx.agent.agentId)
      await recordDashboardAudit({
        context, identity: ctx.identity, action: 'agent.session.revoke',
        target: { type: 'agent', id: ctx.agent.agentId },
        summary: `[dev] Revoked ${ctx.agent.agentId}'s Altana session. The agent is stopped.`,
        metadata: { revokeTx: session?.revokeTx, dev: true },
      })
      res.json({ ok: true, agentId: ctx.agent.agentId, session: session ?? null })
    } catch (error) {
      sendDashboardApiError(res, 502, { code: 'altana_failed', message: error instanceof Error ? error.message : 'Altana revoke failed.' })
    }
  })
}
