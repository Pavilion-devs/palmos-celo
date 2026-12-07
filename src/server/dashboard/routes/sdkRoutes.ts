import { checkHumanBudget, isUsdStable } from '../../../integrations/self/gate.js'
import { toBaseUnits } from '../../../integrations/altana/config.js'
import { AltanaExecutor } from '../../../integrations/altana/executor.js'
import type express from 'express'
import {
  authenticateAgentCredential,
  executePaidServiceCall,
  requestAssetTransfer,
  requestAssetSwap,
  requestLiquidityAction,
} from '../../../index.js'
import { createByrealClient } from '../../../integrations/byreal/client.js'
import { createMantleRecorder } from '../../../integrations/mantle/deploymentStore.js'
import { requiresPrivateSettlement } from '../../../app/agentPrivacyMode.js'
import {
  executeUmbraPrivateSettlement,
  readUmbraKeypair,
  readUmbraRuntimeConfig,
  type UmbraAssetSymbol,
} from '../../../integrations/umbra/index.js'
import {
  fetchWithTimeout,
  parseResponseBodyWithLimit,
} from '../../../integrations/pusd/httpSafety.js'
import {
  sendDashboardApiError,
  sendDashboardInternalError,
} from '../apiErrors.js'
import type { DashboardRouteContext } from '../context.js'
import { buildDashboardAgentWalletContext } from '../agentWalletContext.js'
import { stripAgentSecrets } from '../sanitizers.js'
import {
  createSdkIdempotentExecutionId,
  createSdkIdempotentActionRequestId,
  existingActionRequestToSdkResult,
  existingPaidCallToSdkResult,
  isSameSdkIdempotentPayRequest,
  isSameSdkIdempotentTransferRequest,
  normalizeSdkIdempotencyKey,
  readSdkIdempotencyKey,
} from '../sdkIdempotency.js'
import {
  SDK_TOOL_DEFINITIONS,
  buildSdkAgentStatus,
  buildSdkPolicyCheck,
  buildSdkServiceSummaries,
  buildSdkWalletContext,
  isSdkToolName,
  readSdkLiquidityRequestInput,
  readSdkListPoolsInput,
  readSdkListPositionsInput,
  readSdkPolicyCheckInput,
  readSdkQuoteRequestInput,
  readSdkSwapRequestInput,
  readSdkToolInput,
  type SdkAuthenticatedAgent,
} from '../sdkTools.js'
import { readAuthToken, readMaybeString, readRecord } from '../shared.js'

async function authenticateSdkRequest(input: {
  req: express.Request
  context: DashboardRouteContext
}): Promise<SdkAuthenticatedAgent | undefined> {
  const token = readAuthToken(input.req)
  if (!token) {
    return undefined
  }

  const auth = await authenticateAgentCredential(
    {
      credentials: input.context.workspace.agentCredentialRegistry,
      agentRegistry: input.context.workspace.agentRegistry,
    },
    token,
  )
  if (!auth) {
    return undefined
  }
  return applySelfAgentGate({ req: input.req, context: input.context, auth })
}

type SelfRejection = {
  reason: string
  message: string
}

const SELF_REJECTION = Symbol('palmosSelfRejection')

/**
 * Self Agent ID gate (Self track: "identity changes what the product does").
 * The PalmOS credential says WHICH agent this is; the Self signature proves a real, unique
 * human stands behind it. Unverified agents are turned away (and logged); the first verified
 * Self agent is bound to the PalmOS agent, and a different Self agent using the same PalmOS
 * credential is refused.
 */
async function applySelfAgentGate(input: {
  req: express.Request
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<SdkAuthenticatedAgent | undefined> {
  const bundle = input.context.selfGate
  const hasSignature = typeof input.req.headers['x-self-agent-signature'] === 'string'
  if (!bundle || (!bundle.gate.isRequiredFor(input.auth.agent) && !hasSignature)) {
    return input.auth
  }

  const path = input.req.originalUrl ?? input.req.url
  const reject = async (rejection: SelfRejection & { agentAddress?: string; selfAgentId?: string }) => {
    ;(input.req as unknown as Record<symbol, SelfRejection>)[SELF_REJECTION] = rejection
    input.context.operationalMetrics.increment('sdk.self_rejections')
    await bundle.events
      .append({
        at: new Date().toISOString(),
        outcome: 'rejected',
        reason: rejection.reason as never,
        message: rejection.message,
        palmosAgentId: input.auth.agent.agentId,
        agentAddress: rejection.agentAddress,
        selfAgentId: rejection.selfAgentId,
        path,
      })
      .catch(() => undefined)
    return undefined
  }

  const outcome = await bundle.gate.verifyRequest({
    method: input.req.method,
    url: path,
    headers: input.req.headers,
    rawBody: (input.req as { rawBody?: Buffer }).rawBody ?? '',
  })
  if (!outcome.ok) {
    // An optional signature that fails is still a failure: never silently downgrade.
    return reject({ reason: outcome.reason, message: outcome.message, agentAddress: outcome.agentAddress })
  }

  const identity = outcome.identity
  const bound = input.auth.agent.selfAgent
  if (bound && bound.agentAddress.toLowerCase() !== identity.agentAddress.toLowerCase()) {
    return reject({
      reason: 'self_agent_mismatch',
      message: `This PalmOS agent is bound to Self agent #${bound.selfAgentId}; the request was signed by a different Self agent (#${identity.selfAgentId}).`,
      agentAddress: identity.agentAddress,
      selfAgentId: identity.selfAgentId,
    })
  }

  const at = new Date().toISOString()
  const agent = {
    ...input.auth.agent,
    selfAgent: {
      selfAgentId: identity.selfAgentId,
      agentAddress: identity.agentAddress,
      nullifier: identity.nullifier,
      boundAt: bound?.boundAt ?? at,
      lastVerifiedAt: at,
      proofExpiresAt: identity.proofExpiresAt,
    },
  }
  if (!bound) {
    await input.context.workspace.agentRegistry.put({ ...agent, updatedAt: at })
  }
  return { ...input.auth, agent, human: identity }
}

function sendSdkAuthError(
  context: DashboardRouteContext,
  res: express.Response,
): void {
  context.operationalMetrics.increment('sdk.auth_failures')
  const selfRejection = res.req
    ? (res.req as unknown as Record<symbol, SelfRejection | undefined>)[SELF_REJECTION]
    : undefined
  if (selfRejection) {
    sendDashboardApiError(res, 401, {
      code: 'self_agent_required',
      message: selfRejection.message,
      details: { reason: selfRejection.reason, verifyWith: 'https://docs.self.xyz/docs/agent-id/overview/' },
    })
    return
  }
  sendDashboardApiError(res, 401, {
    code: 'dashboard_access_required',
    message: 'Missing or invalid PalmOS agent credential.',
  })
}

/**
 * Per-human budget: every agent registered by the same passport (same Self nullifier) draws
 * from one daily limit. Returns false (and responds 402) when this spend would exceed it.
 */
async function enforceHumanBudget(input: {
  context: DashboardRouteContext
  res: express.Response
  auth: SdkAuthenticatedAgent
  amount: string
  assetSymbol: string
  path: string
}): Promise<boolean> {
  const bundle = input.context.selfGate
  const human = input.auth.human
  if (!bundle || !human || !isUsdStable(input.assetSymbol)) {
    return true
  }
  const check = await checkHumanBudget({
    ledger: bundle.budgets,
    config: bundle.gate.config,
    nullifier: human.nullifier,
    amountUsd: input.amount,
  })
  if (check.ok) {
    return true
  }
  await bundle.events
    .append({
      at: new Date().toISOString(),
      outcome: 'budget_exceeded',
      reason: 'human_budget_exceeded',
      message: check.message,
      palmosAgentId: input.auth.agent.agentId,
      agentAddress: human.agentAddress,
      selfAgentId: human.selfAgentId,
      path: input.path,
    })
    .catch(() => undefined)
  sendDashboardApiError(input.res, 402, {
    code: 'human_budget_exceeded',
    message: check.message,
    details: { spentUsd: check.spentUsd, limitUsd: check.limitUsd, remainingUsd: check.remainingUsd, selfAgentId: human.selfAgentId },
  })
  return false
}

async function recordHumanSpend(input: {
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
  amount: string
  assetSymbol: string
  resultKind: string
}): Promise<void> {
  const bundle = input.context.selfGate
  const human = input.auth.human
  // Reserve on anything that may move money (executed, waiting, or pending a human's approval).
  if (
    !bundle || !human || !isUsdStable(input.assetSymbol) ||
    !['executed', 'waiting_for_execution', 'approval_pending'].includes(input.resultKind)
  ) {
    return
  }
  await bundle.budgets.add(human.nullifier, toBaseUnits(input.amount, 6), new Date())
}

async function buildSdkWalletContextResponse(input: {
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}) {
  const { context, auth } = input
  const agent = auth.agent
  const [wallet, owsAccess] = await Promise.all([
    agent.walletId
      ? context.workspace.walletRegistry.get(agent.walletId)
      : Promise.resolve(undefined),
    context.workspace.owsAccessRegistry.get(agent.agentId),
  ])
  const walletContext = await buildDashboardAgentWalletContext({
    agent,
    wallet,
    owsAccess,
    portfolioReader: context.portfolioReader,
  })
  return buildSdkWalletContext({ agent, walletContext })
}

function asUmbraAssetSymbol(value: string | undefined): UmbraAssetSymbol {
  if (value === 'wSOL' || value === 'dUSDC' || value === 'dUSDT') {
    return value
  }
  return 'wSOL'
}

function readAllowedVendorRecipient(input: {
  auth: SdkAuthenticatedAgent
  vendorId: string
}): string | undefined {
  return input.auth.agent.policyConfig.allowedVendors.find(
    (vendor) => vendor.vendorId === input.vendorId,
  )?.destinationAddress
}

async function executePrivateSdkPayRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
  serviceId: string
  request: Record<string, unknown>
  amount: string
  note?: string
  idempotencyKey?: string
}): Promise<void> {
  const { res, context, auth, serviceId, request, note, idempotencyKey } = input
  const serviceCatalog = await context.buildPalmosServiceCatalog()
  const service = serviceCatalog[serviceId]
  if (!service) {
    sendDashboardApiError(res, 404, {
      code: 'not_found',
      message: `Unknown PalmOS service: ${serviceId}`,
      details: {
        serviceId,
      },
    })
    return
  }
  if (context.workspace.storageDriver !== 'file') {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message:
        'Private SDK settlement is currently enabled for file-backed local/demo workspaces only.',
      details: {
        reason: 'private_settlement_unavailable',
        storageDriver: context.workspace.storageDriver,
      },
    })
    return
  }

  let config: ReturnType<typeof readUmbraRuntimeConfig>
  try {
    config = readUmbraRuntimeConfig(context.env)
  } catch (error) {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message:
        error instanceof Error
          ? error.message
          : 'Umbra private settlement is not configured.',
    })
    return
  }

  const destinationAddress =
    context.env.UMBRA_RECIPIENT_ADDRESS?.trim() ??
    readUmbraKeypair(config.secretKeyBase64).publicKey.toBase58()
  if (!destinationAddress) {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message:
        'No private settlement recipient is configured.',
      details: {
        reason: 'private_settlement_unavailable',
        serviceId,
        vendorId: service.vendorId,
        publicVendorRecipient: readAllowedVendorRecipient({
          auth,
          vendorId: service.vendorId,
        }),
      },
    })
    return
  }

  const privateAmount =
    context.env.UMBRA_PRIVATE_SERVICE_AMOUNT?.trim() ??
    context.env.UMBRA_PRIVATE_AMOUNT?.trim() ??
    context.env.UMBRA_MIXER_TEST_AMOUNT?.trim() ??
    '0.001'
  const assetSymbol = asUmbraAssetSymbol(context.env.UMBRA_TOKEN?.trim())
  const privateResult = await executeUmbraPrivateSettlement({
    baseDir: context.baseDir,
    agentId: auth.agent.agentId,
    destinationAddress,
    amount: privateAmount,
    assetSymbol,
    config,
    note: note ?? `private:${serviceId}`,
    source: 'sdk',
    requireExistingAgent: true,
  })

  const preparedRequest = service.buildRequest(request as never)
  let responseStatus: number | undefined
  let responseHeaders: Record<string, string> | undefined
  let responsePreview: unknown = privateResult.execution.responsePreview

  if (privateResult.execution.status === 'executed') {
    const response = await fetchWithTimeout(fetch, preparedRequest.url, {
      ...preparedRequest.init,
      headers: new Headers({
        ...(preparedRequest.init?.headers instanceof Headers
          ? Object.fromEntries(preparedRequest.init.headers.entries())
          : {}),
        'x-palmos-private-settlement': privateResult.execution.executionId,
        'x-palmos-private-service': serviceId,
        'x-palmos-private-agent': auth.agent.agentId,
      }),
    })
    responseStatus = response.status
    responseHeaders = Object.fromEntries(response.headers.entries())
    responsePreview = await parseResponseBodyWithLimit(response)
  }

  const updatedExecution = {
    ...privateResult.execution,
    requestSource: 'sdk' as const,
    serviceId,
    vendorId: service.vendorId,
    requestPayload: request,
    requestSummary: {
      ...preparedRequest.requestSummary,
      requestedPrivacy: 'required',
      privateSettlementRail: 'umbra',
      privateSettlementExecutionId: privateResult.execution.executionId,
      originalUmbraServiceId: privateResult.execution.serviceId,
    },
    requestUrl: preparedRequest.url,
    responseStatus,
    responseHeaders,
    responsePreview,
    errorCode:
      responseStatus != null && responseStatus >= 400
        ? `http.${responseStatus}`
        : privateResult.execution.errorCode,
    errorMessage:
      responseStatus != null && responseStatus >= 400
        ? `Private settlement succeeded, but service fulfillment returned HTTP ${responseStatus}.`
        : privateResult.execution.errorMessage,
  }
  await context.workspace.paidCallRegistry.put(updatedExecution)

  res.json({
    ok: true,
    agentId: auth.agent.agentId,
    credentialId: auth.credential.credentialId,
    idempotencyKey,
    idempotentReplay: false,
    result: {
      kind:
        updatedExecution.status === 'executed'
          ? 'executed'
          : updatedExecution.status === 'approval_pending'
            ? 'approval_pending'
            : updatedExecution.status === 'waiting_for_execution'
              ? 'waiting_for_execution'
              : updatedExecution.status === 'blocked'
                ? 'blocked'
                : 'execution_failed',
      agent: stripAgentSecrets(privateResult.agent),
      execution: updatedExecution,
      turnOutput: privateResult.turnOutput,
      reason: privateResult.error,
      error: privateResult.error,
    },
  })
}

const DEFAULT_SDK_WALLET_HISTORY_LIMIT = 20

function readSdkWalletHistoryLimit(value: unknown): number {
  const raw = readMaybeString(Array.isArray(value) ? value[0] : value)
  const parsed = raw ? Number(raw) : Number.NaN
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_SDK_WALLET_HISTORY_LIMIT
  }
  return Math.min(Math.trunc(parsed), 200)
}

async function buildSdkWalletHistoryResponse(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<boolean> {
  const { req, res, context, auth } = input
  if (!context.portfolioSnapshotRegistry) {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message: 'PortfolioSnapshot registry is not available in this workspace.',
    })
    return false
  }

  const limit = readSdkWalletHistoryLimit(req.query.limit)
  const snapshots = await context.portfolioSnapshotRegistry.listByAgent(
    auth.agent.agentId,
    { limit },
  )
  res.json({
    ok: true,
    agentId: auth.agent.agentId,
    limit,
    snapshots,
  })
  return true
}

/** The agent's own view of its Altana session (never includes key material). */
async function buildSdkSessionResponse(input: {
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}) {
  const executor = input.context.altanaExecutor
  const session =
    executor && input.auth.agent.walletBackend === 'altana'
      ? await executor.getSessionView(input.auth.agent.agentId)
      : undefined
  return {
    ok: true,
    agentId: input.auth.agent.agentId,
    walletBackend: input.auth.agent.walletBackend ?? 'runtime',
    session: session
      ? {
          status: session.status,
          walletAddress: session.walletAddress,
          chainId: session.chainId,
          caps: AltanaExecutor.describeCaps(session),
          calls: session.calls ?? [],
          expiry: session.expiry,
          secondsLeft: session.secondsLeft,
          grantTx: session.explorer.grantTx,
          revokeTx: session.explorer.revokeTx,
        }
      : null,
  }
}

async function buildSdkServicesResponse(input: {
  auth: SdkAuthenticatedAgent
  context: DashboardRouteContext
}) {
  const serviceCatalog = await input.context.buildPalmosServiceCatalog()
  // Altana-backed agents (Celo) buy Celo x402 services; PUSD services stay for Solana agents.
  const isAltanaAgent = input.auth.agent.walletBackend === 'altana'
  return {
    ok: true,
    agentId: input.auth.agent.agentId,
    services: buildSdkServiceSummaries({
      agent: input.auth.agent,
      serviceCatalog: isAltanaAgent
        ? { ...input.context.celoX402Catalog }
        : serviceCatalog,
    }),
  }
}

async function executeSdkPayRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<void> {
  const { req, res, context, auth } = input
  const body = readSdkToolInput(req.body)
  const serviceId = readMaybeString(body.serviceId)
  if (!serviceId) {
    sendDashboardApiError(res, 400, {
      code: 'invalid_request',
      message: 'Missing serviceId.',
    })
    return
  }

  // Altana-backed agents pay Celo x402 services from their own wallet (session key);
  // everyone else uses the PalmOS (PUSD) catalog as before.
  const isAltanaAgent = auth.agent.walletBackend === 'altana'
  const serviceCatalog = isAltanaAgent
    ? context.celoX402Catalog
    : await context.buildPalmosServiceCatalog()
  if (!serviceCatalog[serviceId]) {
    sendDashboardApiError(res, 404, {
      code: 'not_found',
      message: `Unknown PalmOS service: ${serviceId}`,
      details: {
        serviceId,
      },
    })
    return
  }
  const service = serviceCatalog[serviceId]
  const request = readRecord(body.request)
  const amount = readMaybeString(body.amount) ?? service.expectedAmount
  const privacy = readMaybeString(body.privacy)
  if (
    requiresPrivateSettlement({
      policy: auth.agent.policyConfig,
      requestPrivacy: privacy === 'required' ? 'required' : 'default',
    })
  ) {
    await executePrivateSdkPayRequest({
      req,
      res,
      context,
      auth,
      serviceId,
      request,
      amount,
      note: readMaybeString(body.note),
      idempotencyKey:
        readSdkIdempotencyKey(req) ?? normalizeSdkIdempotencyKey(body.idempotencyKey),
    })
    return
  }
  const idempotencyKey =
    readSdkIdempotencyKey(req) ?? normalizeSdkIdempotencyKey(body.idempotencyKey)
  const idempotentExecutionId = idempotencyKey
    ? createSdkIdempotentExecutionId({
        agentId: auth.agent.agentId,
        idempotencyKey,
      })
    : undefined
  const existingExecution = idempotentExecutionId
    ? await context.workspace.paidCallRegistry.get(idempotentExecutionId)
    : undefined

  if (existingExecution) {
    if (
      !isSameSdkIdempotentPayRequest({
        execution: existingExecution,
        serviceId,
        amount,
        request,
      })
    ) {
      sendDashboardApiError(res, 409, {
        code: 'conflict',
        message:
          'Idempotency key was already used for a different SDK payment request.',
        details: {
          executionId: existingExecution.executionId,
          idempotencyKey,
        },
      })
      return
    }

    res.setHeader('Idempotency-Replayed', 'true')
    res.json({
      ok: true,
      agentId: auth.agent.agentId,
      credentialId: auth.credential.credentialId,
      idempotencyKey,
      idempotentReplay: true,
      result: {
        ...existingPaidCallToSdkResult({
          agent: auth.agent,
          execution: existingExecution,
        }),
        agent: stripAgentSecrets(auth.agent),
      },
    })
    return
  }

  if (
    !(await enforceHumanBudget({
      context,
      res,
      auth,
      amount,
      assetSymbol: service.assetSymbol,
      path: req.originalUrl ?? req.url,
    }))
  ) {
    return
  }

  const result = await executePaidServiceCall(
    {
      kernel: context.workspace.kernel,
      agentRegistry: context.workspace.agentRegistry,
      actionRequests: context.workspace.actionRequestRegistry,
      paidCalls: context.workspace.paidCallRegistry,
      palmosClient: context.palmosClient,
      owsClient: context.owsClient,
      altanaExecutor: context.altanaExecutor,
      serviceCatalog,
      xmtpNotifier: context.xmtpNotifier,
      createId: idempotentExecutionId ? () => idempotentExecutionId : undefined,
      env: context.env,
    },
    {
      agentId: auth.agent.agentId,
      serviceId,
      request,
      amount,
      note: readMaybeString(body.note),
      source: 'sdk',
    },
  )

  await recordHumanSpend({ context, auth, amount, assetSymbol: service.assetSymbol, resultKind: result.kind })

  if (result.kind === 'blocked') {
    context.operationalMetrics.increment('sdk.policy_denials')
    sendDashboardApiError(res, 403, {
      code: 'policy_denied',
      message: result.reason,
      details: {
        agentId: auth.agent.agentId,
        credentialId: auth.credential.credentialId,
        result: {
          ...result,
          agent: stripAgentSecrets(result.agent),
        },
      },
    })
    return
  }

  res.json({
    ok: true,
    agentId: auth.agent.agentId,
    credentialId: auth.credential.credentialId,
    idempotencyKey,
    idempotentReplay: false,
    result: {
      ...result,
      agent: stripAgentSecrets(result.agent),
    },
  })
}

async function executeSdkAssetTransferRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<void> {
  const { req, res, context, auth } = input
  const body = readSdkToolInput(req.body)
  const destinationAddress = readMaybeString(body.destinationAddress)
  const chainId = readMaybeString(body.chainId)
  const assetSymbol = readMaybeString(body.assetSymbol)
  const amount = readMaybeString(body.amount)

  if (!destinationAddress || !chainId || !assetSymbol || !amount) {
    sendDashboardApiError(res, 400, {
      code: 'invalid_request',
      message:
        'Missing destinationAddress, chainId, assetSymbol, or amount for asset transfer.',
    })
    return
  }

  if (!context.workspace.actionRequestRegistry) {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message: 'ActionRequest registry is not available in this workspace.',
    })
    return
  }

  const counterpartyId = readMaybeString(body.counterpartyId)
  const note = readMaybeString(body.note)
  const idempotencyKey =
    readSdkIdempotencyKey(req) ?? normalizeSdkIdempotencyKey(body.idempotencyKey)
  const idempotentActionRequestId = idempotencyKey
    ? createSdkIdempotentActionRequestId({
        agentId: auth.agent.agentId,
        idempotencyKey,
      })
    : undefined
  const existingActionRequest = idempotentActionRequestId
    ? await context.workspace.actionRequestRegistry.get(idempotentActionRequestId)
    : undefined

  if (existingActionRequest) {
    if (
      !isSameSdkIdempotentTransferRequest({
        actionRequest: existingActionRequest,
        destinationAddress,
        chainId,
        assetSymbol,
        amount,
        counterpartyId,
        note,
      })
    ) {
      sendDashboardApiError(res, 409, {
        code: 'conflict',
        message:
          'Idempotency key was already used for a different SDK asset transfer request.',
        details: {
          actionRequestId: existingActionRequest.actionRequestId,
          idempotencyKey,
        },
      })
      return
    }

    res.setHeader('Idempotency-Replayed', 'true')
    res.json({
      ok: true,
      agentId: auth.agent.agentId,
      credentialId: auth.credential.credentialId,
      idempotencyKey,
      idempotentReplay: true,
      result: {
        ...existingActionRequestToSdkResult({
          agent: auth.agent,
          actionRequest: existingActionRequest,
        }),
        agent: stripAgentSecrets(auth.agent),
      },
    })
    return
  }

  if (
    !(await enforceHumanBudget({
      context,
      res,
      auth,
      amount,
      assetSymbol,
      path: req.originalUrl ?? req.url,
    }))
  ) {
    return
  }

  const result = await requestAssetTransfer(
    {
      kernel: context.workspace.kernel,
      agentRegistry: context.workspace.agentRegistry,
      actionRequests: context.workspace.actionRequestRegistry,
      altanaExecutor: context.altanaExecutor,
      createId: idempotentActionRequestId
        ? (prefix) =>
            prefix === 'action_request'
              ? idempotentActionRequestId
              : `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
        : undefined,
    },
    {
      agentId: auth.agent.agentId,
      destinationAddress,
      chainId,
      assetSymbol,
      amount,
      counterpartyId,
      note,
      source: 'sdk',
    },
  )

  await recordHumanSpend({ context, auth, amount, assetSymbol, resultKind: result.kind })

  if (result.kind === 'blocked') {
    context.operationalMetrics.increment('sdk.policy_denials')
    sendDashboardApiError(res, 403, {
      code: 'policy_denied',
      message: result.reason,
      details: {
        agentId: auth.agent.agentId,
        credentialId: auth.credential.credentialId,
        result: {
          ...result,
          agent: stripAgentSecrets(result.agent),
        },
      },
    })
    return
  }

  res.json({
    ok: true,
    agentId: auth.agent.agentId,
    credentialId: auth.credential.credentialId,
    idempotencyKey,
    idempotentReplay: false,
    result: {
      ...result,
      agent: stripAgentSecrets(result.agent),
    },
  })
}

async function executeSdkByrealQuoteRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<void> {
  const { req, res, context, auth } = input
  const body = readSdkQuoteRequestInput(req.body)
  if (!body.inputMint || !body.outputMint || !body.amount) {
    sendDashboardApiError(res, 400, {
      code: 'invalid_request',
      message: 'Missing inputMint, outputMint, or amount for Byreal quote.',
    })
    return
  }

  const byreal = createByrealClient({
    apiUrl: context.env.BYREAL_API_URL,
    rpcUrl: context.env.SOLANA_RPC_URL,
    bin: context.env.BYREAL_CLI_BIN,
  })
  const walletName =
    auth.agent.owsWalletName ?? auth.agent.owsWalletId ?? auth.agent.agentId
  const ownerPubkey = context.owsClient?.getSolanaAddress(walletName)

  try {
    const quote = await byreal.quoteSwap({
      inputMint: body.inputMint,
      outputMint: body.outputMint,
      amount: body.amount,
      slippageBps: body.slippageBps,
      swapMode: body.swapMode,
      ownerPubkey,
    })
    res.json({ ok: true, agentId: auth.agent.agentId, quote })
  } catch (error) {
    context.operationalMetrics.increment('sdk.internal_failures')
    console.error('[DashboardApi] Byreal quote failed', error)
    sendDashboardInternalError(res, 'Unable to fetch a Byreal quote.')
  }
}

async function executeSdkAssetSwapRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<void> {
  const { req, res, context, auth } = input
  const body = readSdkSwapRequestInput(req.body)
  if (
    !body.inputMint ||
    !body.outputMint ||
    !body.inputAssetSymbol ||
    !body.outputAssetSymbol ||
    !body.amount
  ) {
    sendDashboardApiError(res, 400, {
      code: 'invalid_request',
      message:
        'Missing inputMint, outputMint, inputAssetSymbol, outputAssetSymbol, or amount for asset swap.',
    })
    return
  }

  if (!context.workspace.actionRequestRegistry) {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message: 'ActionRequest registry is not available in this workspace.',
    })
    return
  }
  const actionRequestRegistry = context.workspace.actionRequestRegistry

  const idempotencyKey =
    readSdkIdempotencyKey(req) ?? normalizeSdkIdempotencyKey(body.idempotencyKey)
  const idempotentActionRequestId = idempotencyKey
    ? createSdkIdempotentActionRequestId({
        agentId: auth.agent.agentId,
        idempotencyKey,
      })
    : undefined
  const existingActionRequest = idempotentActionRequestId
    ? await actionRequestRegistry.get(idempotentActionRequestId)
    : undefined

  if (existingActionRequest) {
    res.setHeader('Idempotency-Replayed', 'true')
    res.json({
      ok: true,
      agentId: auth.agent.agentId,
      credentialId: auth.credential.credentialId,
      idempotencyKey,
      idempotentReplay: true,
      result: {
        ...existingActionRequestToSdkResult({
          agent: auth.agent,
          actionRequest: existingActionRequest,
        }),
        agent: stripAgentSecrets(auth.agent),
      },
    })
    return
  }

  const byreal = createByrealClient({
    apiUrl: context.env.BYREAL_API_URL,
    rpcUrl: context.env.SOLANA_RPC_URL,
    bin: context.env.BYREAL_CLI_BIN,
  })

  const mantleRecorder = await createMantleRecorder({
    baseDir: context.baseDir,
    ows: context.owsClient,
    walletName: auth.agent.owsWalletName ?? auth.agent.owsWalletId ?? auth.agent.agentId,
    env: context.env,
  })

  const result = await requestAssetSwap(
    {
      agentRegistry: context.workspace.agentRegistry,
      actionRequests: actionRequestRegistry,
      owsClient: context.owsClient,
      byrealClient: byreal,
      mantleRecorder,
      // Live settlement broadcasts to Solana mainnet (real funds), so default to
      // sign-only — a tool call can't accidentally spend. Set BYREAL_SETTLE_LIVE=1
      // to settle for real.
      simulateSettlement: context.env.BYREAL_SETTLE_LIVE !== '1',
      createId: idempotentActionRequestId
        ? (prefix) =>
            prefix === 'action_request'
              ? idempotentActionRequestId
              : `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
        : undefined,
    },
    {
      agentId: auth.agent.agentId,
      inputMint: body.inputMint,
      outputMint: body.outputMint,
      inputAssetSymbol: body.inputAssetSymbol,
      outputAssetSymbol: body.outputAssetSymbol,
      amount: body.amount,
      slippageBps: body.slippageBps,
      swapMode: body.swapMode,
      // The policy gate matches on the agent's allowed chains (e.g. solana-mainnet); the
      // generic requestAssetSwap default of 'solana' would never match, so resolve from the
      // agent's policy (mainnet first) unless the caller pins one explicitly.
      chainId: body.chainId ?? auth.agent.policyConfig.allowedChains[0],
      note: body.note,
      source: 'sdk',
    },
  )

  if (result.kind === 'blocked') {
    context.operationalMetrics.increment('sdk.policy_denials')
    sendDashboardApiError(res, 403, {
      code: 'policy_denied',
      message: result.reason,
      details: {
        agentId: auth.agent.agentId,
        credentialId: auth.credential.credentialId,
        result: { ...result, agent: stripAgentSecrets(result.agent) },
      },
    })
    return
  }

  if (result.kind === 'execution_failed') {
    context.operationalMetrics.increment('sdk.internal_failures')
    sendDashboardApiError(res, 502, {
      code: 'settlement_failed',
      message: result.error,
      details: {
        agentId: auth.agent.agentId,
        result: { ...result, agent: stripAgentSecrets(result.agent) },
      },
    })
    return
  }

  res.json({
    ok: true,
    agentId: auth.agent.agentId,
    credentialId: auth.credential.credentialId,
    idempotencyKey,
    idempotentReplay: false,
    result: {
      ...result,
      agent: stripAgentSecrets(result.agent),
    },
  })
}

async function executeSdkListByrealPoolsRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<void> {
  const { req, res, context, auth } = input
  const body = readSdkListPoolsInput(req.body)
  const byreal = createByrealClient({
    apiUrl: context.env.BYREAL_API_URL,
    rpcUrl: context.env.SOLANA_RPC_URL,
    bin: context.env.BYREAL_CLI_BIN,
  })
  try {
    const pools = await byreal.listPools({
      sortField: body.sortField ?? 'tvl',
      sortType: 'desc',
      pageSize: 50,
    })
    const allowedPools = auth.agent.policyConfig.allowedPools
    const policyAllowlistsPools = Boolean(allowedPools && allowedPools.length > 0)
    const q = body.query?.toLowerCase()
    const shaped = pools
      .map((p) => ({
        id: p.id,
        pair: p.pair,
        tokenA: { mint: p.token_a?.mint, symbol: p.token_a?.symbol, decimals: p.token_a?.decimals },
        tokenB: { mint: p.token_b?.mint, symbol: p.token_b?.symbol, decimals: p.token_b?.decimals },
        currentPrice: p.current_price,
        tvlUsd: p.tvl_usd,
        feeRateBps: p.fee_rate_bps,
        apr: p.total_apr ?? p.apr,
        allowedByPolicy: !policyAllowlistsPools || allowedPools!.includes(p.id),
      }))
      .filter((p) => {
        if (body.allowedOnly && !p.allowedByPolicy) return false
        if (!q) return true
        return (
          p.pair?.toLowerCase().includes(q) ||
          p.tokenA.symbol?.toLowerCase().includes(q) ||
          p.tokenB.symbol?.toLowerCase().includes(q) ||
          p.tokenA.mint?.toLowerCase() === q ||
          p.tokenB.mint?.toLowerCase() === q
        )
      })
      .slice(0, body.limit && body.limit > 0 ? body.limit : 20)
    res.json({ ok: true, agentId: auth.agent.agentId, policyAllowlistsPools, pools: shaped })
  } catch (error) {
    context.operationalMetrics.increment('sdk.internal_failures')
    console.error('[DashboardApi] Byreal pools list failed', error)
    sendDashboardInternalError(res, 'Unable to list Byreal pools.')
  }
}

async function executeSdkListByrealPositionsRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<void> {
  const { req, res, context, auth } = input
  const body = readSdkListPositionsInput(req.body)
  const walletName =
    auth.agent.owsWalletName ?? auth.agent.owsWalletId ?? auth.agent.agentId
  const ownerPubkey = context.owsClient?.getSolanaAddress(walletName)
  if (!ownerPubkey) {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message: 'Agent has no OWS Solana wallet to list positions for.',
    })
    return
  }

  const byreal = createByrealClient({
    apiUrl: context.env.BYREAL_API_URL,
    rpcUrl: context.env.SOLANA_RPC_URL,
    bin: context.env.BYREAL_CLI_BIN,
  })
  try {
    const positions = await byreal.listPositions({
      user: ownerPubkey,
      pool: body.pool,
      status: body.status,
    })
    res.json({ ok: true, agentId: auth.agent.agentId, positions })
  } catch (error) {
    context.operationalMetrics.increment('sdk.internal_failures')
    console.error('[DashboardApi] Byreal positions list failed', error)
    sendDashboardInternalError(res, 'Unable to list Byreal positions.')
  }
}

async function executeSdkLiquidityActionRequest(input: {
  req: express.Request
  res: express.Response
  context: DashboardRouteContext
  auth: SdkAuthenticatedAgent
}): Promise<void> {
  const { req, res, context, auth } = input
  const body = readSdkLiquidityRequestInput(req.body)
  if (!body.op) {
    sendDashboardApiError(res, 400, {
      code: 'invalid_request',
      message: 'Missing op (open | increase | decrease | close) for liquidity action.',
    })
    return
  }

  // Op-specific required fields.
  let missing: string | undefined
  if (body.op === 'open') {
    const hasExplicitRange = Boolean(body.priceLower && body.priceUpper)
    const hasRelativeRange = body.rangePercent != null && body.rangePercent > 0
    if (!body.pool) {
      missing = 'open requires pool.'
    } else if (!hasExplicitRange && !hasRelativeRange) {
      missing = 'open requires priceLower and priceUpper, or rangePercent.'
    } else if (!body.base || !body.baseAssetSymbol) {
      missing = 'open requires base and baseAssetSymbol.'
    } else if (!body.amount && !body.amountUsd) {
      missing = 'open requires amount or amountUsd.'
    }
  } else if (body.op === 'increase') {
    if (!body.nftMint) missing = 'increase requires nftMint.'
    else if (!body.base || !body.baseAssetSymbol) missing = 'increase requires base and baseAssetSymbol.'
    else if (!body.amount && !body.amountUsd) missing = 'increase requires amount or amountUsd.'
  } else if (body.op === 'decrease') {
    if (!body.nftMint) missing = 'decrease requires nftMint.'
    else if (body.percentage == null && !body.amountUsd) missing = 'decrease requires percentage or amountUsd.'
  } else {
    if (!body.nftMint) missing = 'close requires nftMint.'
  }
  if (missing) {
    sendDashboardApiError(res, 400, { code: 'invalid_request', message: missing })
    return
  }

  if (!context.workspace.actionRequestRegistry) {
    sendDashboardApiError(res, 409, {
      code: 'conflict',
      message: 'ActionRequest registry is not available in this workspace.',
    })
    return
  }
  const actionRequestRegistry = context.workspace.actionRequestRegistry

  const idempotencyKey =
    readSdkIdempotencyKey(req) ?? normalizeSdkIdempotencyKey(body.idempotencyKey)
  const idempotentActionRequestId = idempotencyKey
    ? createSdkIdempotentActionRequestId({ agentId: auth.agent.agentId, idempotencyKey })
    : undefined
  const existingActionRequest = idempotentActionRequestId
    ? await actionRequestRegistry.get(idempotentActionRequestId)
    : undefined

  if (existingActionRequest) {
    res.setHeader('Idempotency-Replayed', 'true')
    res.json({
      ok: true,
      agentId: auth.agent.agentId,
      credentialId: auth.credential.credentialId,
      idempotencyKey,
      idempotentReplay: true,
      result: {
        ...existingActionRequestToSdkResult({
          agent: auth.agent,
          actionRequest: existingActionRequest,
        }),
        agent: stripAgentSecrets(auth.agent),
      },
    })
    return
  }

  const byreal = createByrealClient({
    apiUrl: context.env.BYREAL_API_URL,
    rpcUrl: context.env.SOLANA_RPC_URL,
    bin: context.env.BYREAL_CLI_BIN,
  })

  const mantleRecorder = await createMantleRecorder({
    baseDir: context.baseDir,
    ows: context.owsClient,
    walletName: auth.agent.owsWalletName ?? auth.agent.owsWalletId ?? auth.agent.agentId,
    env: context.env,
  })

  // Self-sufficiency: accept a relative range (rangePercent) instead of absolute bounds, so an agent
  // can open/increase without knowing the live price. We read the pool price and compute the bounds.
  let priceLower = body.priceLower
  let priceUpper = body.priceUpper
  if (
    body.rangePercent != null &&
    body.rangePercent > 0 &&
    (body.op === 'open' || body.op === 'increase') &&
    (!priceLower || !priceUpper)
  ) {
    if (!body.pool) {
      sendDashboardApiError(res, 400, {
        code: 'invalid_request',
        message: 'pool is required when using rangePercent.',
      })
      return
    }
    try {
      const pools = await byreal.listPools({ sortField: 'tvl', sortType: 'desc', pageSize: 50 })
      const price = Number(pools.find((p) => p.id === body.pool)?.current_price)
      if (!Number.isFinite(price)) {
        sendDashboardApiError(res, 422, {
          code: 'invalid_request',
          message: `Could not read a current price for pool ${body.pool}.`,
        })
        return
      }
      const f = body.rangePercent / 100
      priceLower = (price * (1 - f)).toFixed(6)
      priceUpper = (price * (1 + f)).toFixed(6)
    } catch (error) {
      context.operationalMetrics.increment('sdk.internal_failures')
      console.error('[DashboardApi] rangePercent price lookup failed', error)
      sendDashboardInternalError(res, 'Unable to read pool price for rangePercent.')
      return
    }
  }

  const result = await requestLiquidityAction(
    {
      agentRegistry: context.workspace.agentRegistry,
      actionRequests: actionRequestRegistry,
      owsClient: context.owsClient,
      byrealClient: byreal,
      mantleRecorder,
      simulateSettlement: context.env.BYREAL_SETTLE_LIVE !== '1',
      createId: idempotentActionRequestId
        ? (prefix) =>
            prefix === 'action_request'
              ? idempotentActionRequestId
              : `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
        : undefined,
    },
    {
      agentId: auth.agent.agentId,
      op: body.op,
      pool: body.pool,
      priceLower,
      priceUpper,
      nftMint: body.nftMint,
      base: body.base,
      baseAssetSymbol: body.baseAssetSymbol,
      amount: body.amount,
      amountUsd: body.amountUsd,
      percentage: body.percentage,
      outputMint: body.outputMint,
      autoSwap: body.autoSwap,
      slippageBps: body.slippageBps,
      // Match the policy gate on the agent's allowed chains (mainnet first); the generic
      // 'solana' default would never match. Caller may pin one explicitly.
      chainId: body.chainId ?? auth.agent.policyConfig.allowedChains[0],
      note: body.note,
      source: 'sdk',
    },
  )

  if (result.kind === 'blocked') {
    context.operationalMetrics.increment('sdk.policy_denials')
    sendDashboardApiError(res, 403, {
      code: 'policy_denied',
      message: result.reason,
      details: {
        agentId: auth.agent.agentId,
        credentialId: auth.credential.credentialId,
        result: { ...result, agent: stripAgentSecrets(result.agent) },
      },
    })
    return
  }

  if (result.kind === 'execution_failed') {
    context.operationalMetrics.increment('sdk.internal_failures')
    sendDashboardApiError(res, 502, {
      code: 'settlement_failed',
      message: result.error,
      details: {
        agentId: auth.agent.agentId,
        result: { ...result, agent: stripAgentSecrets(result.agent) },
      },
    })
    return
  }

  res.json({
    ok: true,
    agentId: auth.agent.agentId,
    credentialId: auth.credential.credentialId,
    idempotencyKey,
    idempotentReplay: false,
    result: {
      ...result,
      agent: stripAgentSecrets(result.agent),
    },
  })
}

export function registerSdkRoutes(
  app: express.Express,
  context: DashboardRouteContext,
): void {
  app.get('/api/sdk/v1/me', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    const auth = await authenticateSdkRequest({ req, context })
    if (!auth) {
      sendSdkAuthError(context, res)
      return
    }

    res.json(buildSdkAgentStatus(auth))
  })

  app.get('/api/sdk/v1/session', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    const auth = await authenticateSdkRequest({ req, context })
    if (!auth) {
      sendSdkAuthError(context, res)
      return
    }
    res.json(await buildSdkSessionResponse({ context, auth }))
  })

  app.get('/api/sdk/v1/wallet', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    try {
      const auth = await authenticateSdkRequest({ req, context })
      if (!auth) {
        sendSdkAuthError(context, res)
        return
      }

      res.json(await buildSdkWalletContextResponse({ context, auth }))
    } catch (error) {
      context.operationalMetrics.increment('sdk.internal_failures')
      console.error('[DashboardApi] SDK wallet context request failed', error)
      sendDashboardInternalError(
        res,
        'Unable to build PalmOS agent wallet context.',
      )
    }
  })

  app.get('/api/sdk/v1/wallet/history', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    try {
      const auth = await authenticateSdkRequest({ req, context })
      if (!auth) {
        sendSdkAuthError(context, res)
        return
      }

      await buildSdkWalletHistoryResponse({ req, res, context, auth })
    } catch (error) {
      context.operationalMetrics.increment('sdk.internal_failures')
      console.error('[DashboardApi] SDK wallet history request failed', error)
      sendDashboardInternalError(
        res,
        'Unable to read PalmOS agent portfolio history.',
      )
    }
  })

  app.get('/api/sdk/v1/services', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    const auth = await authenticateSdkRequest({ req, context })
    if (!auth) {
      sendSdkAuthError(context, res)
      return
    }

    res.json(await buildSdkServicesResponse({ auth, context }))
  })

  app.get('/api/sdk/v1/tools', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    const auth = await authenticateSdkRequest({ req, context })
    if (!auth) {
      sendSdkAuthError(context, res)
      return
    }

    res.json({
      ok: true,
      agentId: auth.agent.agentId,
      tools: SDK_TOOL_DEFINITIONS,
    })
  })

  app.post('/api/sdk/v1/tools/:toolName', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    try {
      const auth = await authenticateSdkRequest({ req, context })
      if (!auth) {
        sendSdkAuthError(context, res)
        return
      }

      const toolName = req.params.toolName
      if (!toolName || !isSdkToolName(toolName)) {
        sendDashboardApiError(res, 404, {
          code: 'not_found',
          message: `Unknown PalmOS SDK tool: ${toolName ?? 'unknown'}`,
        })
        return
      }

      if (toolName === 'list_services') {
        res.json(await buildSdkServicesResponse({ auth, context }))
        return
      }

      if (toolName === 'get_agent_status') {
        res.json(buildSdkAgentStatus(auth))
        return
      }

      if (toolName === 'get_wallet_context') {
        res.json(await buildSdkWalletContextResponse({ context, auth }))
        return
      }

      if (toolName === 'get_session') {
        res.json(await buildSdkSessionResponse({ context, auth }))
        return
      }

      if (toolName === 'check_policy') {
        const policyInput = readSdkPolicyCheckInput(req.body)
        if (!policyInput.serviceId) {
          sendDashboardApiError(res, 400, {
            code: 'invalid_request',
            message: 'Missing serviceId.',
          })
          return
        }

        const serviceCatalog = await context.buildPalmosServiceCatalog()
        const policyCheck = buildSdkPolicyCheck({
          agent: auth.agent,
          serviceCatalog,
          serviceId: policyInput.serviceId,
          amount: policyInput.amount,
        })
        if (!policyCheck) {
          sendDashboardApiError(res, 404, {
            code: 'not_found',
            message: `Unknown PalmOS service: ${policyInput.serviceId}`,
            details: {
              serviceId: policyInput.serviceId,
            },
          })
          return
        }

        res.json(policyCheck)
        return
      }

      if (toolName === 'request_asset_transfer') {
        await executeSdkAssetTransferRequest({ req, res, context, auth })
        return
      }

      if (toolName === 'get_byreal_quote') {
        await executeSdkByrealQuoteRequest({ req, res, context, auth })
        return
      }

      if (toolName === 'request_asset_swap') {
        await executeSdkAssetSwapRequest({ req, res, context, auth })
        return
      }

      if (toolName === 'list_byreal_pools') {
        await executeSdkListByrealPoolsRequest({ req, res, context, auth })
        return
      }

      if (toolName === 'list_byreal_positions') {
        await executeSdkListByrealPositionsRequest({ req, res, context, auth })
        return
      }

      if (toolName === 'request_liquidity_action') {
        await executeSdkLiquidityActionRequest({ req, res, context, auth })
        return
      }

      await executeSdkPayRequest({ req, res, context, auth })
    } catch (error) {
      context.operationalMetrics.increment('sdk.internal_failures')
      console.error('[DashboardApi] SDK tool request failed', error)
      sendDashboardInternalError(res, 'Unable to execute PalmOS SDK tool request.')
    }
  })

  app.post('/api/sdk/v1/pay', async (req, res) => {
    context.operationalMetrics.increment('sdk.calls')
    try {
      const auth = await authenticateSdkRequest({ req, context })
      if (!auth) {
        sendSdkAuthError(context, res)
        return
      }

      await executeSdkPayRequest({ req, res, context, auth })
    } catch (error) {
      context.operationalMetrics.increment('sdk.internal_failures')
      console.error('[DashboardApi] SDK payment request failed', error)
      sendDashboardInternalError(
        res,
        'Unable to execute PalmOS SDK payment request.',
      )
    }
  })
}
