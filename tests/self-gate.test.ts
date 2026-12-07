/**
 * Phase 3: Self Agent ID gate on the PalmOS SDK (Self track).
 *
 * Requests are signed with the real Self SDK (`SelfAgent.signRequest`) and sent over real HTTP
 * through PalmOS's SDK routes. The only fake is the on-chain registry: a verifier that recovers
 * the signer exactly as Self's does (computeSigningMessage + EIP-191) and looks it up in a map
 * standing in for the Celo registry. The live mainnet rejection is covered by `npm run spike:self`.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import express from 'express'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recoverMessageAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { SelfAgent, computeSigningMessage } from '@selfxyz/agent-sdk'
import {
  DefaultSessionKernel,
  DeterministicBroadcaster,
  DeterministicSignerGateway,
  FileKernelPersistence,
  InMemoryRunRegistry,
  InMemorySessionRegistry,
  InMemoryWalletRegistry,
} from '../runtime/index.js'
import {
  InMemoryHumanBudgetLedger,
  InMemorySelfGateEventLog,
  SelfAgentGate,
  checkHumanBudget,
  type SelfVerifierLike,
} from '../src/integrations/self/gate.js'
import { createAgentCredential } from '../src/app/createAgentCredential.js'
import { createAgentPolicyCandidateResolver } from '../src/policies/compileAgentPolicy.js'
import { createDashboardOperationalMetricsStore } from '../src/server/dashboard/operationalMetrics.js'
import { registerSdkRoutes } from '../src/server/dashboard/routes/sdkRoutes.js'
import { InMemoryActionRequestRegistry } from '../src/store/ActionRequestRegistry.js'
import { InMemoryAgentCredentialRegistry } from '../src/store/AgentCredentialRegistry.js'
import { InMemoryAgentRegistry, type AgentRecord } from '../src/store/AgentRegistry.js'
import { InMemoryPaidCallRegistry } from '../src/store/PaidCallRegistry.js'

const NOW = new Date().toISOString()
const PAYEE = privateKeyToAccount(generatePrivateKey()).address

/** Stand-in for the Celo Self registry: Self agent address → { agentId, human nullifier }. */
function fakeRegistryVerifier(registry: Map<string, { agentId: bigint; nullifier: bigint }>): SelfVerifierLike {
  return {
    async verify(params) {
      const message = computeSigningMessage(params.timestamp, params.method, params.url, params.body)
      const agentAddress = await recoverMessageAddress({
        message: { raw: message as `0x${string}` },
        signature: params.signature as `0x${string}`,
      })
      const entry = registry.get(agentAddress.toLowerCase())
      if (!entry) {
        return { valid: false, agentAddress, agentKey: '', agentId: 0n, agentCount: 0n, nullifier: 0n, error: 'Agent not verified on-chain' }
      }
      return { valid: true, agentAddress, agentKey: '', agentId: entry.agentId, agentCount: 2n, nullifier: entry.nullifier }
    },
  }
}

function agentRecord(agentId: string): AgentRecord {
  return {
    agentId,
    createdAt: NOW,
    updatedAt: NOW,
    displayName: agentId,
    organizationId: 'org_test',
    treasuryId: 'treasury_test',
    environment: 'test',
    actorId: `actor_${agentId}`,
    sessionId: `session_${agentId}`,
    walletType: 'ops',
    walletId: `wallet_${agentId}`,
    walletState: 'active_full',
    signerProfileId: 'multisig_default',
    policyProfileId: `policy_${agentId}`,
    policyConfig: {
      agentId,
      organizationId: 'org_test',
      environment: 'test',
      walletType: 'ops',
      allowedChains: ['celo'],
      allowedAssets: ['USDC'],
      allowedSignerClasses: ['multisig'],
      allowedVendors: [{ vendorId: 'payee', label: 'Payee', destinationAddress: PAYEE, chainId: 'celo' }],
      autoApproveUnder: '1',
      maxPerTransaction: '5',
      transferPolicy: {
        allowedRecipients: [{ counterpartyId: 'payee', label: 'Payee', destinationAddress: PAYEE, chainId: 'celo' }],
        allowedAssets: ['USDC'],
        allowedChains: ['celo'],
        autoApproveUnder: '1',
        maxPerTransfer: '5',
      },
      heartbeatTimeoutSeconds: 300,
      requireSanctionsScreening: true,
      policyProfileId: `policy_${agentId}`,
    },
    trustTier: 'healthy',
    status: 'ready',
    lastCheckInAt: NOW,
  }
}

async function startGateway(input: { selfKeys: Record<string, { agentId: bigint; nullifier: bigint }>; budgetUsd: string }) {
  const dir = await mkdtemp(join(tmpdir(), 'palmos-self-gate-'))
  let seq = 0
  const createId = (prefix: string) => `${prefix}_${++seq}`
  const agentIds = ['agent_a1', 'agent_a2', 'agent_b1', 'agent_x']
  const agentRegistry = new InMemoryAgentRegistry(agentIds.map(agentRecord))
  const walletRegistry = new InMemoryWalletRegistry(
    agentIds.map((id) => ({
      walletId: `wallet_${id}`, createdAt: NOW, updatedAt: NOW, state: 'active_full' as const, organizationId: 'org_test',
      treasuryId: 'treasury_test', subjectId: id, walletType: 'ops' as const, address: privateKeyToAccount(generatePrivateKey()).address,
      supportedChains: ['celo'], signerProfileId: 'multisig_default', providerId: 'deterministic_wallet_provider',
      complianceStatus: 'approved' as const, policyAttachmentStatus: 'attached' as const, signerHealthStatus: 'healthy' as const, trustStatus: 'sufficient' as const,
    })),
  )
  const runRegistry = new InMemoryRunRegistry()
  const kernel = new DefaultSessionKernel({
    persistence: new FileKernelPersistence(dir),
    sessions: new InMemorySessionRegistry(),
    runs: runRegistry,
    walletRegistry,
    signerGateway: new DeterministicSignerGateway('signed'),
    broadcaster: new DeterministicBroadcaster({ now: () => NOW, createId }),
    getPolicyCandidates: createAgentPolicyCandidateResolver({ agentRegistry, now: () => NOW }),
    now: () => NOW,
    createId,
  })
  const agentCredentialRegistry = new InMemoryAgentCredentialRegistry()
  const tokens: Record<string, string> = {}
  for (const id of agentIds) {
    tokens[id] = (await createAgentCredential({ credentials: agentCredentialRegistry, now: () => NOW, createId }, { agentId: id })).token
  }

  const registry = new Map(Object.entries(input.selfKeys).map(([k, v]) => [privateKeyToAccount(k as `0x${string}`).address.toLowerCase(), v]))
  const events = new InMemorySelfGateEventLog()
  const budgets = new InMemoryHumanBudgetLedger()
  const gate = new SelfAgentGate(
    { network: 'mainnet', requiredForAll: true, humanDailyBudgetUsd: input.budgetUsd, maxAgentsPerHuman: 10 },
    { verifier: fakeRegistryVerifier(registry) },
  )

  const context = {
    env: {},
    baseDir: dir,
    workspace: {
      storageDriver: 'file',
      kernel,
      agentRegistry,
      walletRegistry,
      actionRequestRegistry: new InMemoryActionRequestRegistry(),
      paidCallRegistry: new InMemoryPaidCallRegistry(),
      agentCredentialRegistry,
      owsAccessRegistry: { get: async () => undefined },
    },
    palmosClient: {} as never,
    operationalMetrics: createDashboardOperationalMetricsStore(),
    localDemoBaseUrl: 'http://127.0.0.1:0',
    celoX402Catalog: {},
    selfGate: { gate, events, budgets },
    buildPalmosServiceCatalog: async () => ({}),
  }

  const app = express()
  app.use(express.json({ verify: (req, _res, buf) => { (req as { rawBody?: Buffer }).rawBody = buf } }))
  registerSdkRoutes(app, context as never)
  const server = app.listen(0)
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  /** Call a PalmOS SDK tool as `agentId`, optionally signed with a Self Agent ID key. */
  const callTool = async (agentId: string, tool: string, body: unknown, selfKey?: `0x${string}`, signedBody?: unknown) => {
    const url = `${base}/api/sdk/v1/tools/${tool}`
    const text = JSON.stringify(body)
    const headers: Record<string, string> = { authorization: `Bearer ${tokens[agentId]}`, 'content-type': 'application/json' }
    // `signedBody` lets a test sign one body and send another (tampering in transit).
    const signedText = signedBody === undefined ? text : JSON.stringify(signedBody)
    if (selfKey) Object.assign(headers, await new SelfAgent({ privateKey: selfKey, network: 'mainnet' }).signRequest('POST', url, signedText))
    const res = await fetch(url, { method: 'POST', headers, body: text })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }

  return {
    callTool,
    events,
    agentRegistry,
    async close() {
      await new Promise((r) => server.close(r))
      await rm(dir, { recursive: true, force: true })
    },
  }
}

const transfer = (amount: string) => ({ destinationAddress: PAYEE, chainId: 'celo', assetSymbol: 'USDC', amount })

// ── Unit ──────────────────────────────────────────────────────────────────────

test('gate refuses unsigned requests and fails closed when the registry is unreachable', async () => {
  const unsigned = await new SelfAgentGate(
    { network: 'mainnet', requiredForAll: true, humanDailyBudgetUsd: '5', maxAgentsPerHuman: 10 },
    { verifier: { verify: async () => { throw new Error('should not be called') } } },
  ).verifyRequest({ method: 'GET', url: '/api/sdk/v1/me', headers: {} })
  assert.equal(unsigned.ok, false)
  assert.equal(!unsigned.ok && unsigned.reason, 'missing_signature')

  const down = await new SelfAgentGate(
    { network: 'mainnet', requiredForAll: true, humanDailyBudgetUsd: '5', maxAgentsPerHuman: 10 },
    { verifier: { verify: async () => { throw new Error('rpc down') } } },
  ).verifyRequest({ method: 'GET', url: '/x', headers: { 'x-self-agent-signature': '0x01', 'x-self-agent-timestamp': '1' } })
  assert.equal(!down.ok && down.reason, 'registry_unavailable')
})

test('per-human budget is shared across a human\'s agents and separate between humans', async () => {
  const ledger = new InMemoryHumanBudgetLedger()
  const config = { humanDailyBudgetUsd: '1' }
  assert.equal((await checkHumanBudget({ ledger, config, nullifier: 'H1', amountUsd: '0.6' })).ok, true)
  await ledger.add('H1', 600_000n, new Date())
  const second = await checkHumanBudget({ ledger, config, nullifier: 'H1', amountUsd: '0.6' })
  assert.equal(second.ok, false)
  assert.equal(second.remainingUsd, '0.4')
  assert.equal((await checkHumanBudget({ ledger, config, nullifier: 'H2', amountUsd: '0.6' })).ok, true)
})

// ── Through the real SDK routes ───────────────────────────────────────────────

test('unverified agent is turned away with 401 self_agent_required, and the rejection is logged', async () => {
  const unregistered = generatePrivateKey()
  const gw = await startGateway({ selfKeys: {}, budgetUsd: '1' })
  try {
    const noSig = await gw.callTool('agent_x', 'request_asset_transfer', transfer('0.1'))
    assert.equal(noSig.status, 401)
    assert.equal(noSig.body.error, 'self_agent_required')

    const notHuman = await gw.callTool('agent_x', 'request_asset_transfer', transfer('0.1'), unregistered)
    assert.equal(notHuman.status, 401)
    assert.equal((notHuman.body.details as { reason: string }).reason, 'not_verified')

    const events = await gw.events.list()
    assert.equal(events.length, 2)
    assert.ok(events.every((e) => e.outcome === 'rejected' && e.palmosAgentId === 'agent_x'))
  } finally {
    await gw.close()
  }
})

test('verified agent is served and bound; two agents of one human share one budget; another human is unaffected', async () => {
  const humanA1 = generatePrivateKey()
  const humanA2 = generatePrivateKey()
  const humanB = generatePrivateKey()
  const gw = await startGateway({
    selfKeys: {
      [humanA1]: { agentId: 101n, nullifier: 777n },
      [humanA2]: { agentId: 102n, nullifier: 777n }, // same passport
      [humanB]: { agentId: 201n, nullifier: 888n },
    },
    budgetUsd: '1',
  })
  try {
    const first = await gw.callTool('agent_a1', 'request_asset_transfer', transfer('0.6'), humanA1)
    assert.equal(first.status, 200, JSON.stringify(first.body))
    const bound = await gw.agentRegistry.get('agent_a1')
    assert.equal(bound?.selfAgent?.selfAgentId, '101')
    assert.equal(bound?.selfAgent?.nullifier, '777')

    // Same human, different agent: 0.6 + 0.6 > 1.0 → refused with 402.
    const second = await gw.callTool('agent_a2', 'request_asset_transfer', transfer('0.6'), humanA2)
    assert.equal(second.status, 402)
    assert.equal(second.body.error, 'human_budget_exceeded')

    // Another human has their own budget.
    const other = await gw.callTool('agent_b1', 'request_asset_transfer', transfer('0.6'), humanB)
    assert.equal(other.status, 200, JSON.stringify(other.body))

    const kinds = (await gw.events.list()).map((e) => e.outcome)
    assert.deepEqual(kinds, ['budget_exceeded'])
  } finally {
    await gw.close()
  }
})

test('a PalmOS credential signed by a different Self agent than the bound one is refused', async () => {
  const owner = generatePrivateKey()
  const intruder = generatePrivateKey()
  const gw = await startGateway({
    selfKeys: { [owner]: { agentId: 1n, nullifier: 1n }, [intruder]: { agentId: 2n, nullifier: 2n } },
    budgetUsd: '5',
  })
  try {
    assert.equal((await gw.callTool('agent_a1', 'get_agent_status', {}, owner)).status, 200)
    const stolen = await gw.callTool('agent_a1', 'get_agent_status', {}, intruder)
    assert.equal(stolen.status, 401)
    assert.equal((stolen.body.details as { reason: string }).reason, 'self_agent_mismatch')
  } finally {
    await gw.close()
  }
})

test('a tampered body breaks the Self signature (raw-body verification)', async () => {
  const key = generatePrivateKey()
  const gw = await startGateway({ selfKeys: { [key]: { agentId: 5n, nullifier: 5n } }, budgetUsd: '5' })
  try {
    // Honest request first: served.
    assert.equal((await gw.callTool('agent_a1', 'request_asset_transfer', transfer('0.01'), key)).status, 200)
    // Signed for 0.01, amount changed to 4.99 in transit: the signature no longer recovers to
    // the registered agent, so the gate refuses it.
    const res = await gw.callTool('agent_a1', 'request_asset_transfer', transfer('4.99'), key, transfer('0.01'))
    assert.equal(res.status, 401)
    assert.equal(res.body.error, 'self_agent_required')
  } finally {
    await gw.close()
  }
})
