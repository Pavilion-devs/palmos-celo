/**
 * Signs each request with the agent's Self Agent ID key, proving a real human stands behind the
 * agent. Structurally matches `SelfAgent` from `@selfxyz/agent-sdk`, so you can pass one directly:
 *   new PalmosAgentClient({ token, selfSigner: new SelfAgent({ privateKey, network: 'mainnet' }) })
 */
export type PalmosSelfSigner = {
  signRequest(method: string, url: string, body?: string): Promise<Record<string, string>>
}

export type PalmosAgentClientConfig = {
  baseUrl?: string
  token: string
  fetchImpl?: typeof fetch
  /** Required by PalmOS workspaces that only serve human-backed agents (Self Agent ID). */
  selfSigner?: PalmosSelfSigner
}

export type PalmosSdkCredential = {
  credentialId: string
  agentId: string
  label: string
  keyPrefix: string
  status: string
  createdAt?: string
  updatedAt?: string
  lastUsedAt?: string
}

export type PalmosSdkAgent = {
  agentId: string
  displayName: string
  organizationId: string
  treasuryId?: string
  environment: string
  status: string
  walletType: string
  settlementMode?: 'local-demo' | 'ows' | 'real-solana'
  walletId?: string
  walletState?: string
  walletBackend?: string
  owsWalletId?: string
  owsWalletName?: string
  privacyMode?: 'disabled' | 'allowed' | 'required'
  policyConfig?: unknown
}

export type PalmosSdkService = {
  serviceId: string
  label: string
  vendorId: string
  chainId: string
  assetSymbol: string
  expectedAmount: string
  paymentRail: string
  allowed: boolean
}

export type PalmosSdkPayInput = {
  serviceId: string
  request?: Record<string, unknown>
  amount?: string
  note?: string
  idempotencyKey?: string
  privacy?: 'default' | 'required'
}

export type PalmosSdkPolicyCheckInput = {
  serviceId: string
  amount?: string
}

export type PalmosSdkToolName =
  | 'list_services'
  | 'request_paid_service'
  | 'request_asset_transfer'
  | 'get_byreal_quote'
  | 'request_asset_swap'
  | 'list_byreal_positions'
  | 'list_byreal_pools'
  | 'request_liquidity_action'
  | 'check_policy'
  | 'get_agent_status'
  | 'get_wallet_context'

export type PalmosSdkToolDefinition = {
  name: PalmosSdkToolName
  description: string
  inputSchema: Record<string, unknown>
}

export type PalmosSdkPaidCallStatus =
  | 'blocked'
  | 'approval_pending'
  | 'waiting_for_execution'
  | 'executed'
  | 'failed'

export type PalmosSdkSettlement = {
  rail: string
  mode?: string
  source: string
  amount: string
  assetSymbol: string
  network?: string
  mint?: string
  payer?: string
  payerTokenAccount?: string
  recipient?: string
  recipientTokenAccount?: string
  reference?: string
  signature?: string
  explorerUrl?: string
  confirmationStatus: string
  confirmedAt?: string
  reconciliationStatus?: string
  reconciledAt?: string
  reconciliationError?: string
}

export type PalmosSdkPaidCallExecution = {
  executionId: string
  createdAt: string
  updatedAt: string
  agentId: string
  serviceId: string
  vendorId: string
  paymentRail: string
  settlementMode?: string
  amount: string
  assetSymbol: string
  chainId?: string
  transactionSignature?: string
  transactionExplorerUrl?: string
  settlement?: PalmosSdkSettlement
  status: PalmosSdkPaidCallStatus
  runId?: string
  sessionId?: string
  walletId?: string
  runtimeStatus?: string
  runtimePhase?: string
  requestSummary: Record<string, unknown>
  requestUrl?: string
  responseStatus?: number
  responsePreview?: unknown
  errorCode?: string
  errorMessage?: string
}

export type PalmosSdkPayResult =
  | {
      kind: 'blocked'
      agent: PalmosSdkAgent
      execution: PalmosSdkPaidCallExecution
      reason: string
    }
  | {
      kind: 'approval_pending'
      agent: PalmosSdkAgent
      execution: PalmosSdkPaidCallExecution
      turnOutput: string[]
    }
  | {
      kind: 'waiting_for_execution'
      agent: PalmosSdkAgent
      execution: PalmosSdkPaidCallExecution
      turnOutput: string[]
    }
  | {
      kind: 'executed'
      agent: PalmosSdkAgent
      execution: PalmosSdkPaidCallExecution
      turnOutput: string[]
    }
  | {
      kind: 'execution_failed'
      agent: PalmosSdkAgent
      execution: PalmosSdkPaidCallExecution
      turnOutput: string[]
      error: string
    }

export type PalmosSdkMeResponse = {
  ok: true
  agent: PalmosSdkAgent
  credential: PalmosSdkCredential
}

export type PalmosSdkServicesResponse = {
  ok: true
  agentId: string
  services: PalmosSdkService[]
}

export type PalmosSdkAgentStatus = {
  agentId: string
  agentStatus: string
  credentialStatus: string
  trustTier: string
  settlementMode?: string
  walletState?: string
  lastCheckInAt?: string
}

export type PalmosSdkAgentStatusResponse = PalmosSdkMeResponse & {
  status: PalmosSdkAgentStatus
}

export type PalmosSdkWalletPosition = {
  id?: string
  symbol?: string
  chainId?: string
  value?: number
  quantity?: number
}

export type PalmosSdkPortfolioSync = {
  kind: string
  chainId?: string
  message: string
}

export type PalmosSdkWalletTransaction = {
  id?: string
  hash?: string
  chainId?: string
  operationType?: string
  minedAt?: string
  direction?: string
  value?: number
}

export type PalmosSdkWalletContextResponse = {
  ok: true
  agentId: string
  wallet: {
    walletId?: string
    address?: string
    state?: string
    walletType?: string
    settlementMode?: string
    supportedChains: string[]
  }
  portfolio: {
    sync: PalmosSdkPortfolioSync
    totalValueUsd: number
    positionsCount: number
    topPositions: PalmosSdkWalletPosition[]
  }
  activity: {
    transactionsCount: number
    latestTransactionAt?: string
    latestTransactionChain?: string
    recentTransactions: PalmosSdkWalletTransaction[]
  }
  controls: {
    allowedAssets: string[]
    allowedChains: string[]
    allowedSignerClasses?: string[]
    allowedVendors?: string[]
    privacyMode: string
    maxPerTransaction?: string
    autoApproveUnder?: string
    sessionBudget?: string
  }
}

export type PalmosSdkPayResponse = {
  ok: true
  agentId: string
  credentialId: string
  idempotencyKey?: string
  idempotentReplay?: boolean
  result: PalmosSdkPayResult
}

export type PalmosSdkPolicyCheckResponse = {
  ok: true
  agentId: string
  serviceId: string
  vendorId: string
  amount: string
  allowed: boolean
  status: 'allowed' | 'restricted' | 'denied'
  requiresApproval: boolean
  reasonCode: string
  effectiveMaxPerTransaction: string
}

export type PalmosSdkToolsResponse = {
  ok: true
  agentId: string
  tools: PalmosSdkToolDefinition[]
}

export type PalmosSdkErrorResponse = {
  ok: false
  error: string
  message?: string
  requestId?: string
  details?: Record<string, unknown>
}

export class PalmosAgentClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload: unknown,
  ) {
    super(message)
    this.name = 'PalmosAgentClientError'
  }
}

function trimTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value
}

function readDefaultEnv(): Record<string, string | undefined> {
  const scope = globalThis as typeof globalThis & {
    process?: {
      env?: Record<string, string | undefined>
    }
  }

  return scope.process?.env ?? {}
}

async function parseJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) {
    return null
  }

  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function readErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === 'object') {
    const message = (payload as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) {
      return message
    }

    const error = (payload as { error?: unknown }).error
    if (typeof error === 'string' && error.trim()) {
      return error
    }
  }

  return fallback
}

export class PalmosAgentClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly fetchImpl: typeof fetch
  private readonly selfSigner?: PalmosSelfSigner

  constructor(config: PalmosAgentClientConfig) {
    if (!config.token.trim()) {
      throw new Error('PalmOS agent token is required.')
    }

    this.baseUrl = trimTrailingSlash(config.baseUrl ?? 'https://api.getpalmos.xyz')
    this.token = config.token.trim()
    this.fetchImpl = config.fetchImpl ?? fetch
    this.selfSigner = config.selfSigner
  }

  /**
   * Like fromEnv, but when AGENT_SELF_PRIVATE_KEY is set every request is also signed with the
   * agent's Self Agent ID (needs the optional `@selfxyz/agent-sdk` package installed).
   */
  static async fromEnvWithSelf(
    env: Record<string, string | undefined> = readDefaultEnv(),
  ): Promise<PalmosAgentClient> {
    const base = PalmosAgentClient.fromEnv(env)
    const privateKey = env.AGENT_SELF_PRIVATE_KEY?.trim()
    if (!privateKey) {
      return base
    }
    const moduleName = '@selfxyz/agent-sdk'
    const { SelfAgent } = (await import(moduleName)) as {
      SelfAgent: new (config: { privateKey: string; network?: 'mainnet' | 'testnet' }) => PalmosSelfSigner
    }
    return new PalmosAgentClient({
      baseUrl: env.PALMOS_API_URL?.trim(),
      token: env.PALMOS_AGENT_TOKEN!.trim(),
      selfSigner: new SelfAgent({
        privateKey,
        network: env.SELF_NETWORK?.trim() === 'testnet' ? 'testnet' : 'mainnet',
      }),
    })
  }

  static fromEnv(
    env: Record<string, string | undefined> = readDefaultEnv(),
  ): PalmosAgentClient {
    const token = env.PALMOS_AGENT_TOKEN?.trim()
    if (!token) {
      throw new Error('Set PALMOS_AGENT_TOKEN to an issued palmos_... SDK token.')
    }

    return new PalmosAgentClient({
      baseUrl: env.PALMOS_API_URL?.trim(),
      token,
    })
  }

  async me(): Promise<PalmosSdkMeResponse> {
    return this.request<PalmosSdkMeResponse>('/api/sdk/v1/me')
  }

  async listServices(): Promise<PalmosSdkServicesResponse> {
    return this.request<PalmosSdkServicesResponse>('/api/sdk/v1/services')
  }

  async listTools(): Promise<PalmosSdkToolsResponse> {
    return this.request<PalmosSdkToolsResponse>('/api/sdk/v1/tools')
  }

  async getAgentStatus(): Promise<PalmosSdkAgentStatusResponse> {
    return this.callTool<PalmosSdkAgentStatusResponse>('get_agent_status')
  }

  async getWalletContext(): Promise<PalmosSdkWalletContextResponse> {
    return this.request<PalmosSdkWalletContextResponse>('/api/sdk/v1/wallet')
  }

  async checkPolicy(
    input: PalmosSdkPolicyCheckInput,
  ): Promise<PalmosSdkPolicyCheckResponse> {
    return this.callTool<PalmosSdkPolicyCheckResponse>('check_policy', input)
  }

  async requestPaidService(
    input: PalmosSdkPayInput,
  ): Promise<PalmosSdkPayResponse> {
    return this.callTool<PalmosSdkPayResponse>('request_paid_service', input)
  }

  async callTool<T>(
    toolName: PalmosSdkToolName,
    input: Record<string, unknown> = {},
  ): Promise<T> {
    const headers = new Headers()
    const idempotencyKey =
      typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : ''
    if (idempotencyKey) {
      headers.set('idempotency-key', idempotencyKey)
    }

    return this.request<T>(`/api/sdk/v1/tools/${toolName}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        input,
      }),
    })
  }

  async pay(input: PalmosSdkPayInput): Promise<PalmosSdkPayResponse> {
    const headers = new Headers()
    if (input.idempotencyKey?.trim()) {
      headers.set('idempotency-key', input.idempotencyKey.trim())
    }

    return this.request<PalmosSdkPayResponse>('/api/sdk/v1/pay', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        serviceId: input.serviceId,
        request: input.request ?? {},
        amount: input.amount,
        note: input.note,
        idempotencyKey: input.idempotencyKey,
        privacy: input.privacy,
      }),
    })
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${this.token}`)
    headers.set('content-type', headers.get('content-type') ?? 'application/json')
    if (this.selfSigner) {
      // The signature covers method + path/query + the exact body string we send.
      const body = typeof init.body === 'string' ? init.body : undefined
      const selfHeaders = await this.selfSigner.signRequest(
        (init.method ?? 'GET').toUpperCase(),
        `${this.baseUrl}${path}`,
        body,
      )
      for (const [name, value] of Object.entries(selfHeaders)) {
        headers.set(name, value)
      }
    }

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    })
    const payload = await parseJsonResponse(response)

    if (!response.ok) {
      throw new PalmosAgentClientError(
        readErrorMessage(payload, `PalmOS SDK request failed with ${response.status}.`),
        response.status,
        payload,
      )
    }

    return payload as T
  }
}
