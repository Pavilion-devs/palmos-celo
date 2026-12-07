/**
 * Agent identity for the dashboard (PLAN.md §6, Phase 3): Self Agent ID (human-backed) and
 * ERC-8004 (on-chain agent identity on Celo). Feeds the AgentIdentityCard and the
 * "turned away" feed in Phase 4.
 */
import type express from 'express'
import { erc8004ExplorerUrl, fetchSelfAgentInfo, readErc8004Owner } from '../../../integrations/self/agentInfo.js'
import type { AgentRecord } from '../../../store/AgentRegistry.js'
import { requireDashboardRole } from '../access.js'
import { sendDashboardApiError, sendDashboardInternalError } from '../apiErrors.js'
import { recordDashboardAudit } from '../audit.js'
import type { DashboardRouteContext } from '../context.js'
import { stripAgentSecrets } from '../sanitizers.js'
import { readMaybeString, readRecord } from '../shared.js'

/** Self's REST API allows 120 req/min per IP: cache lookups briefly. */
const SELF_INFO_TTL_MS = 60_000
const selfInfoCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof fetchSelfAgentInfo>> }>()

async function cachedSelfInfo(selfAgentId: string) {
  const hit = selfInfoCache.get(selfAgentId)
  if (hit && Date.now() - hit.at < SELF_INFO_TTL_MS) return hit.value
  const value = await fetchSelfAgentInfo(selfAgentId).catch(() => undefined)
  selfInfoCache.set(selfAgentId, { at: Date.now(), value })
  return value
}

export function registerAgentIdentityRoutes(app: express.Express, context: DashboardRouteContext): void {
  async function loadAgent(req: express.Request, res: express.Response, operation: string, mutation: boolean) {
    const identity = requireDashboardRole({
      req, res, context, operation,
      ...(mutation ? {} : { roles: ['owner', 'operator', 'viewer'] as const }),
    })
    if (!identity) return undefined
    const agentId = readMaybeString(req.params.agentId)
    const agent = agentId ? await context.workspace.agentRegistry.get(agentId) : undefined
    if (!agent) {
      sendDashboardApiError(res, 404, { code: 'not_found', message: `Agent ${agentId ?? ''} was not found.` })
      return undefined
    }
    return { identity, agent }
  }

  async function buildIdentity(agent: AgentRecord) {
    const required = context.selfGate?.gate.isRequiredFor(agent) ?? false
    const selfInfo = agent.selfAgent ? await cachedSelfInfo(agent.selfAgent.selfAgentId) : undefined
    const walletAddress = agent.altanaWalletAddress
    const erc8004Owner = agent.erc8004AgentId
      ? await readErc8004Owner(agent.erc8004AgentId, { rpcUrl: context.env.CELO_RPC_URL })
      : undefined
    return {
      self: {
        required,
        workspaceRequiresAll: context.selfGate?.gate.config.requiredForAll ?? false,
        humanDailyBudgetUsd: context.selfGate?.gate.config.humanDailyBudgetUsd,
        bound: agent.selfAgent ?? null,
        live: selfInfo ?? null,
        verified: selfInfo ? selfInfo.isVerified : null,
        judgeCheckUrl: agent.selfAgent
          ? `https://agent-api.self.xyz/api/agent/info/42220/${agent.selfAgent.selfAgentId}`
          : null,
      },
      erc8004: agent.erc8004AgentId
        ? {
            agentId: agent.erc8004AgentId,
            owner: erc8004Owner ?? null,
            ownedByAgentWallet:
              !!erc8004Owner && !!walletAddress && erc8004Owner.toLowerCase() === walletAddress.toLowerCase(),
            explorerUrl: erc8004ExplorerUrl(agent.erc8004AgentId, context.env.CELO_EXPLORER?.trim() || undefined),
          }
        : null,
      wallet: walletAddress ? { address: walletAddress, chainId: agent.altanaChainId ?? 42220 } : null,
    }
  }

  app.get('/api/dashboard/agents/:agentId/identity', async (req, res) => {
    const ctx = await loadAgent(req, res, 'agent.identity.read', false)
    if (!ctx) return
    try {
      res.json({ ok: true, agentId: ctx.agent.agentId, identity: await buildIdentity(ctx.agent) })
    } catch (error) {
      sendDashboardInternalError(res, error instanceof Error ? error.message : 'Unable to read agent identity.')
    }
  })

  /** Require (or stop requiring) a Self Agent ID for this agent's SDK calls. */
  app.post('/api/dashboard/agents/:agentId/identity/self-required', async (req, res) => {
    const ctx = await loadAgent(req, res, 'agent.identity.update', true)
    if (!ctx) return
    const required = readRecord(req.body).required
    if (typeof required !== 'boolean') {
      sendDashboardApiError(res, 400, { code: 'invalid_request', message: 'Body must be { "required": true | false }.' })
      return
    }
    const agent: AgentRecord = { ...ctx.agent, requireSelfAgentId: required, updatedAt: new Date().toISOString() }
    await context.workspace.agentRegistry.put(agent)
    await recordDashboardAudit({
      context, identity: ctx.identity, action: 'agent.identity.update',
      target: { type: 'agent', id: agent.agentId },
      summary: `${required ? 'Required' : 'Stopped requiring'} a Self Agent ID for ${agent.agentId}.`,
      metadata: { requireSelfAgentId: required },
    })
    res.json({ ok: true, agent: stripAgentSecrets(agent), identity: await buildIdentity(agent) })
  })

  /** Forget the bound Self agent (e.g. the owner rotated the agent's Self key). */
  app.post('/api/dashboard/agents/:agentId/identity/self-unbind', async (req, res) => {
    const ctx = await loadAgent(req, res, 'agent.identity.update', true)
    if (!ctx) return
    const { selfAgent: previous, ...rest } = ctx.agent
    const agent: AgentRecord = { ...rest, updatedAt: new Date().toISOString() }
    await context.workspace.agentRegistry.put(agent)
    await recordDashboardAudit({
      context, identity: ctx.identity, action: 'agent.identity.update',
      target: { type: 'agent', id: agent.agentId },
      summary: `Unbound Self agent #${previous?.selfAgentId ?? '?'} from ${agent.agentId}.`,
      metadata: { previousSelfAgentId: previous?.selfAgentId },
    })
    res.json({ ok: true, agent: stripAgentSecrets(agent) })
  })

  /**
   * Record an ERC-8004 agent id registered outside the Altana grant (e.g. a passkey wallet that
   * called registerAgentIdentity). Accepted only if the token is owned by the agent's Altana wallet.
   */
  app.post('/api/dashboard/agents/:agentId/identity/erc8004', async (req, res) => {
    const ctx = await loadAgent(req, res, 'agent.identity.update', true)
    if (!ctx) return
    const erc8004AgentId = String(readRecord(req.body).agentId ?? '')
    if (!/^\d+$/.test(erc8004AgentId)) {
      sendDashboardApiError(res, 400, { code: 'invalid_request', message: 'Body must be { "agentId": "<ERC-8004 token id>" }.' })
      return
    }
    const owner = await readErc8004Owner(erc8004AgentId, { rpcUrl: context.env.CELO_RPC_URL })
    const wallet = ctx.agent.altanaWalletAddress
    if (!owner || !wallet || owner.toLowerCase() !== wallet.toLowerCase()) {
      sendDashboardApiError(res, 409, {
        code: 'conflict',
        message: `ERC-8004 agent #${erc8004AgentId} is not owned by this agent's Altana wallet.`,
        details: { owner: owner ?? null, wallet: wallet ?? null },
      })
      return
    }
    const agent: AgentRecord = { ...ctx.agent, erc8004AgentId, updatedAt: new Date().toISOString() }
    await context.workspace.agentRegistry.put(agent)
    await recordDashboardAudit({
      context, identity: ctx.identity, action: 'agent.identity.update',
      target: { type: 'agent', id: agent.agentId },
      summary: `Linked ERC-8004 agent #${erc8004AgentId} to ${agent.agentId}.`,
      metadata: { erc8004AgentId, owner },
    })
    res.json({ ok: true, agent: stripAgentSecrets(agent), identity: await buildIdentity(agent) })
  })

  /** Agents turned away by the Self gate, and per-human budget hits (newest first). */
  app.get('/api/dashboard/self/events', async (req, res) => {
    const identity = requireDashboardRole({ req, res, context, roles: ['owner', 'operator', 'viewer'], operation: 'self.events.read' })
    if (!identity) return
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50))
    try {
      res.json({ ok: true, events: (await context.selfGate?.events.list(limit)) ?? [] })
    } catch (error) {
      sendDashboardInternalError(res, error instanceof Error ? error.message : 'Unable to read Self gate events.')
    }
  })
}
