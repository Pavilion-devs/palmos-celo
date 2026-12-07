/**
 * Phase 2: Altana execution layer. Runs offline: the Altana client is a fake, so these
 * tests prove PalmOS's own wiring (vault, session lifecycle, outcome mapping, transfer
 * routing), not Altana's chain behaviour. That is what the Phase 1 live spike proves.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { decodeFunctionData, erc20Abi } from 'viem'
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
  AltanaExecutor,
  AltanaStoppedError,
  CELO_TOKENS,
  FileAltanaSessionVault,
  outcomeFromAltanaError,
  readAltanaConfigFromEnv,
  toBaseUnits,
  type AltanaClientLike,
} from '../src/integrations/altana/index.js'
import {
  requestAssetTransfer,
  resolvePendingAssetTransferApproval,
} from '../src/app/requestAssetTransfer.js'
import { createAgentPolicyCandidateResolver } from '../src/policies/compileAgentPolicy.js'
import { InMemoryActionRequestRegistry } from '../src/store/ActionRequestRegistry.js'
import { InMemoryAgentRegistry, type AgentRecord } from '../src/store/AgentRegistry.js'

const NOW = '2026-12-07T12:00:00.000Z'
const NOW_S = Math.floor(new Date(NOW).getTime() / 1000)
const SECRET = `0x${'ab'.repeat(32)}` as `0x${string}`
const WALLET = privateKeyToAccount(generatePrivateKey()).address
const PAYEE = privateKeyToAccount(generatePrivateKey()).address
const USDC = CELO_TOKENS.USDC.address

type ExecuteCall = Parameters<AltanaClientLike['execute']>[0]

function fakeClient(behaviour: {
  execute?: (opts: ExecuteCall) => Promise<Awaited<ReturnType<AltanaClientLike['execute']>>>
  fetchWithX402?: AltanaClientLike['fetchWithX402']
}) {
  const calls: ExecuteCall[] = []
  const client = {
    async execute(opts: ExecuteCall) {
      calls.push(opts)
      return behaviour.execute
        ? behaviour.execute(opts)
        : { status: 'CONFIRMED' as const, callsId: '0x01' as `0x${string}`, transactionHash: `0x${'1'.repeat(64)}` as `0x${string}` }
    },
    fetchWithX402: behaviour.fetchWithX402 ?? (async () => new Response('{"ok":true}', { status: 200 })),
    createWallet: async () => { throw new Error('not used') },
    grantSession: async () => { throw new Error('not used') },
    revokeSession: async () => { throw new Error('not used') },
    balances: async () => { throw new Error('not used') },
  } as unknown as AltanaClientLike
  return { client, calls }
}

async function setupExecutor(client: AltanaClientLike, now = () => NOW) {
  const dir = await mkdtemp(join(tmpdir(), 'palmos-altana-'))
  const config = readAltanaConfigFromEnv({ ALTANA_SESSION_SECRET_KEY: SECRET, LOOPS_ATTRIBUTION_CODE: 'celo_test1234abcd' })
  const vault = new FileAltanaSessionVault(dir, config.sessionSecretKey)
  const executor = new AltanaExecutor(config, vault, { client, now })
  return { dir, vault, executor }
}

/** Prepare a key, then activate it as if the owner granted it in the browser. */
async function grant(executor: AltanaExecutor, agentId: string, expiry = NOW_S + 3600) {
  const prepared = await executor.prepareSession(agentId)
  return executor.activateSession({
    agentId,
    serializedSession: {
      walletAddress: WALLET,
      publicKey: prepared.sessionPublicKey,
      permissions: {
        calls: [{ to: USDC, signature: 'transfer(address,uint256)' }],
        spend: [{ token: USDC, limit: '500000', period: 'day' }],
      },
      expiry,
    },
    grantTx: `0x${'a'.repeat(64)}`,
  })
}

// ── Config and amounts ────────────────────────────────────────────────────────

test('attribution codes: Loops code first, own app code second, invalid codes dropped', () => {
  const config = readAltanaConfigFromEnv({ LOOPS_ATTRIBUTION_CODE: 'celo_abc123', ALTANA_APP_CODE: 'palmos' })
  assert.deepEqual(config.attributionCodes, ['celo_abc123', 'palmos'])
  assert.deepEqual(readAltanaConfigFromEnv({ LOOPS_ATTRIBUTION_CODE: 'Bad Code!' }).attributionCodes, [])
})

test('toBaseUnits is exact and rejects too many decimals', () => {
  assert.equal(toBaseUnits('0.01', 6), 10_000n)
  assert.equal(toBaseUnits('5', 6), 5_000_000n)
  assert.throws(() => toBaseUnits('0.0000001', 6))
  assert.throws(() => toBaseUnits('abc', 6))
})

// ── Vault ────────────────────────────────────────────────────────────────────

test('vault stores the session key encrypted and never in plaintext', async () => {
  const { dir, vault, executor } = await setupExecutor(fakeClient({}).client)
  try {
    const prepared = await executor.prepareSession('agent_vault')
    const record = (await vault.get('agent_vault'))!
    const key = vault.revealSessionKey(record)
    assert.equal(privateKeyToAccount(key).address, prepared.sessionAddress)
    const files = await readdir(join(dir, 'altana', 'sessions'))
    const raw = await readFile(join(dir, 'altana', 'sessions', files[0]!), 'utf8')
    assert.ok(!raw.includes(key.slice(2)), 'private key must not appear in the stored file')
    assert.equal(record.status, 'prepared')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('vault refuses to store keys without ALTANA_SESSION_SECRET_KEY', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'palmos-altana-'))
  try {
    const vault = new FileAltanaSessionVault(dir, undefined)
    await assert.rejects(() => vault.prepare({ agentId: 'a', chainId: 42220 }), /ALTANA_SESSION_SECRET_KEY/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ── Session lifecycle ────────────────────────────────────────────────────────

test('activateSession rejects a session that is not the prepared key', async () => {
  const { dir, executor } = await setupExecutor(fakeClient({}).client)
  try {
    await executor.prepareSession('agent_x')
    const otherKey = privateKeyToAccount(generatePrivateKey())
    await assert.rejects(
      () =>
        executor.activateSession({
          agentId: 'agent_x',
          serializedSession: { walletAddress: WALLET, publicKey: otherKey.publicKey, permissions: {}, expiry: NOW_S + 60 },
        }),
      /not the key PalmOS prepared/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('granted session shows caps, allowlist, expiry and explorer link', async () => {
  const { dir, executor } = await setupExecutor(fakeClient({}).client)
  try {
    const view = await grant(executor, 'agent_view')
    assert.equal(view.status, 'active')
    assert.equal(view.walletAddress, WALLET)
    assert.deepEqual(AltanaExecutor.describeCaps(view), ['0.5 USDC per day'])
    assert.equal(view.secondsLeft, 3600)
    assert.match(view.explorer.grantTx ?? '', /^https:\/\/celoscan\.io\/tx\/0xa+$/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ── Executor outcomes ────────────────────────────────────────────────────────

test('transfer with no session is stopped by PalmOS before reaching Altana', async () => {
  const fake = fakeClient({})
  const { dir, executor } = await setupExecutor(fake.client)
  try {
    const out = await executor.transfer({ agentId: 'nobody', token: 'USDC', to: PAYEE, amount: '0.01' })
    assert.equal(out.status, 'stopped')
    assert.equal(out.status === 'stopped' && out.reason, 'no_session')
    assert.equal(fake.calls.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('transfer inside the cap sends USDC.transfer through the session and pays fees in USDC', async () => {
  const fake = fakeClient({})
  const { dir, executor } = await setupExecutor(fake.client)
  try {
    await grant(executor, 'agent_pay')
    const out = await executor.transfer({ agentId: 'agent_pay', token: 'USD C'.replace(' ', ''), to: PAYEE, amount: '0.01' })
    assert.equal(out.status, 'confirmed')
    assert.equal(fake.calls.length, 1)
    const call = fake.calls[0]! as { session: { walletAddress: string }; calls: { to: string; data: `0x${string}` }; feeToken: string }
    assert.equal(call.session.walletAddress, WALLET)
    assert.equal(call.calls.to, USDC)
    assert.equal(call.feeToken, USDC)
    const decoded = decodeFunctionData({ abi: erc20Abi, data: call.calls.data })
    assert.equal(decoded.functionName, 'transfer')
    assert.deepEqual(decoded.args, [PAYEE, 10_000n])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a FAILED execute (on-chain revert) becomes stopped/onchain_failed, not success', async () => {
  const fake = fakeClient({ execute: async () => ({ status: 'FAILED', callsId: '0x02', transactionHash: `0x${'f'.repeat(64)}` }) as never })
  const { dir, executor } = await setupExecutor(fake.client)
  try {
    await grant(executor, 'agent_revert')
    const out = await executor.transfer({ agentId: 'agent_revert', token: 'USDC', to: PAYEE, amount: '1' })
    assert.equal(out.status, 'stopped')
    assert.equal(out.status === 'stopped' && out.reason, 'onchain_failed')
    assert.equal(out.status === 'stopped' && out.stoppedBy, 'chain')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an SDK spend-cap refusal becomes stopped/spend_limit_exceeded', async () => {
  const fake = fakeClient({
    execute: async () => {
      throw Object.assign(new Error('Session spend cap exceeded for USDC'), { code: 'spend_limit_exceeded' })
    },
  })
  const { dir, executor } = await setupExecutor(fake.client)
  try {
    await grant(executor, 'agent_cap')
    const out = await executor.transfer({ agentId: 'agent_cap', token: 'USDC', to: PAYEE, amount: '1' })
    assert.equal(out.status, 'stopped')
    assert.equal(out.status === 'stopped' && out.reason, 'spend_limit_exceeded')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('after the owner revokes, the agent is stopped and Altana is never called', async () => {
  const fake = fakeClient({})
  const { dir, executor } = await setupExecutor(fake.client)
  try {
    await grant(executor, 'agent_revoke')
    await executor.recordRevocation({ agentId: 'agent_revoke', revokeTx: `0x${'b'.repeat(64)}` })
    const out = await executor.transfer({ agentId: 'agent_revoke', token: 'USDC', to: PAYEE, amount: '0.01' })
    assert.equal(out.status === 'stopped' && out.reason, 'session_revoked')
    assert.equal(fake.calls.length, 0)
    const pay = executor.x402FetchFor('agent_revoke')
    await assert.rejects(() => pay('https://example.test/paid'), (err: unknown) => err instanceof AltanaStoppedError && err.outcome.status === 'stopped' && err.outcome.reason === 'session_revoked')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an expired session stops the agent and is marked expired', async () => {
  let now = NOW
  const fake = fakeClient({})
  const { dir, executor, vault } = await setupExecutor(fake.client, () => now)
  try {
    await grant(executor, 'agent_exp', NOW_S + 60)
    now = new Date((NOW_S + 61) * 1000).toISOString()
    const out = await executor.transfer({ agentId: 'agent_exp', token: 'USDC', to: PAYEE, amount: '0.01' })
    assert.equal(out.status === 'stopped' && out.reason, 'session_expired')
    assert.equal((await vault.get('agent_exp'))!.status, 'expired')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('outcomeFromAltanaError keeps unknown failures as failed (never a fake stop)', () => {
  const out = outcomeFromAltanaError(new Error('relay timeout'))
  assert.equal(out.status, 'failed')
})

// ── PalmOS transfer routing (policy → Altana) ────────────────────────────────

function celoAgent(): AgentRecord {
  return {
    agentId: 'agent_celo',
    createdAt: NOW,
    updatedAt: NOW,
    displayName: 'Celo Payroll Agent',
    organizationId: 'org_test',
    treasuryId: 'treasury_test',
    environment: 'test',
    actorId: 'actor_celo',
    sessionId: 'session_celo',
    walletType: 'ops',
    walletId: 'wallet_celo',
    walletState: 'active_full',
    signerProfileId: 'multisig_default',
    policyProfileId: 'policy_celo',
    walletBackend: 'altana',
    settlementMode: 'altana-celo',
    altanaWalletAddress: WALLET,
    altanaChainId: 42220,
    policyConfig: {
      agentId: 'agent_celo',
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
      policyProfileId: 'policy_celo',
    },
    trustTier: 'healthy',
    status: 'ready',
    lastCheckInAt: NOW,
  }
}

async function transferDeps(executor: AltanaExecutor) {
  const dir = await mkdtemp(join(tmpdir(), 'palmos-altana-kernel-'))
  let seq = 0
  const createId = (prefix: string) => `${prefix}_${++seq}`
  const agentRegistry = new InMemoryAgentRegistry([celoAgent()])
  const actionRequests = new InMemoryActionRequestRegistry()
  const runRegistry = new InMemoryRunRegistry()
  const walletRegistry = new InMemoryWalletRegistry([
    {
      walletId: 'wallet_celo', createdAt: NOW, updatedAt: NOW, state: 'active_full', organizationId: 'org_test',
      treasuryId: 'treasury_test', subjectId: 'agent_celo', walletType: 'ops', address: WALLET, supportedChains: ['celo'],
      signerProfileId: 'multisig_default', providerId: 'deterministic_wallet_provider', complianceStatus: 'approved',
      policyAttachmentStatus: 'attached', signerHealthStatus: 'healthy', trustStatus: 'sufficient',
    },
  ])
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
  return { dir, deps: { kernel, agentRegistry, actionRequests, runRegistry, altanaExecutor: executor, now: () => NOW, createId } }
}

test('auto-approved transfer settles on Celo through the Altana session (real hash, celoscan link)', async () => {
  const fake = fakeClient({})
  const ex = await setupExecutor(fake.client)
  const ctx = await transferDeps(ex.executor)
  try {
    await grant(ex.executor, 'agent_celo')
    const result = await requestAssetTransfer(ctx.deps, {
      agentId: 'agent_celo', destinationAddress: PAYEE, chainId: 'celo', assetSymbol: 'USDC', amount: '0.5', source: 'sdk',
    })
    assert.equal(result.kind, 'executed')
    assert.equal(fake.calls.length, 1)
    assert.equal(result.actionRequest.resultRef, `0x${'1'.repeat(64)}`)
    assert.equal(result.actionRequest.requestContext?.settlementBackend, 'altana')
    assert.match(String(result.actionRequest.requestContext?.settlementExplorerUrl), /celoscan\.io\/tx\//)
  } finally {
    await rm(ctx.dir, { recursive: true, force: true })
    await rm(ex.dir, { recursive: true, force: true })
  }
})

test('PalmOS policy still runs first: over-max transfer is blocked without touching Altana', async () => {
  const fake = fakeClient({})
  const ex = await setupExecutor(fake.client)
  const ctx = await transferDeps(ex.executor)
  try {
    await grant(ex.executor, 'agent_celo')
    const result = await requestAssetTransfer(ctx.deps, {
      agentId: 'agent_celo', destinationAddress: PAYEE, chainId: 'celo', assetSymbol: 'USDC', amount: '9', source: 'sdk',
    })
    assert.equal(result.kind, 'blocked')
    assert.equal(fake.calls.length, 0)
  } finally {
    await rm(ctx.dir, { recursive: true, force: true })
    await rm(ex.dir, { recursive: true, force: true })
  }
})

test('human-approved transfer settles through Altana; a revoked session blocks it with altana.session_revoked', async () => {
  const fake = fakeClient({})
  const ex = await setupExecutor(fake.client)
  const ctx = await transferDeps(ex.executor)
  try {
    await grant(ex.executor, 'agent_celo')
    const pending = await requestAssetTransfer(ctx.deps, {
      agentId: 'agent_celo', destinationAddress: PAYEE, chainId: 'celo', assetSymbol: 'USDC', amount: '3', source: 'sdk',
    })
    assert.equal(pending.kind, 'approval_pending')
    assert.equal(fake.calls.length, 0, 'nothing moves while waiting for the human')

    // The owner revokes the session before approving: the approval must not move money.
    await ex.executor.recordRevocation({ agentId: 'agent_celo' })
    const approved = await resolvePendingAssetTransferApproval(ctx.deps, {
      actionRequestId: pending.actionRequest.actionRequestId,
      decision: 'approved',
      approverActorId: 'owner',
      approverRole: 'manager',
    })
    assert.equal(approved.kind, 'blocked')
    assert.equal(approved.actionRequest.errorCode, 'altana.session_revoked')
    assert.equal(fake.calls.length, 0)
  } finally {
    await rm(ctx.dir, { recursive: true, force: true })
    await rm(ex.dir, { recursive: true, force: true })
  }
})

test('ERC-8004 identity is captured from Altana grant agentIdentities for our chain only', async () => {
  const { erc8004FromAgentIdentities } = await import('../src/integrations/altana/executor.js')
  const outcomes = [
    { status: 'registered', chainId: 56, agentId: '1', registry: '0xbnb' },
    { status: 'registered', chainId: 42220, agentId: '10188', registry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', transactionHash: '0xabc' },
  ]
  assert.deepEqual(erc8004FromAgentIdentities(outcomes, 42220), {
    agentId: '10188',
    registry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
    transactionHash: '0xabc',
  })
  assert.equal(erc8004FromAgentIdentities([{ status: 'skipped', chainId: 42220, reason: 'passkey' }], 42220), undefined)
  assert.equal(erc8004FromAgentIdentities(undefined, 42220), undefined)
})
