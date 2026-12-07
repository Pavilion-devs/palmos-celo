import {
  CeloPortfolioReader,
  ChainRoutingPortfolioReader,
} from '../integrations/portfolio/celoPortfolioReader.js'
import { createAltanaExecutorFromEnv } from '../integrations/altana/index.js'
import { createSelfGateFromEnv } from '../integrations/self/index.js'
import {
  createCeloX402SellerRouter,
  createCeloX402ServiceCatalog,
} from '../integrations/x402/celo.js'
import express from 'express'
import { join } from 'path'
import {
  buildDashboardAgentRoster,
  buildDashboardAgentWalletList,
  buildShowcaseSnapshot,
  createDefaultPalmosServiceCatalog,
  loadAgentSpendWorkspace,
  mergeRegisteredPalmosServices,
  OwsClient,
  PalmosClient,
  readLocalPusdServerConfigFromEnv,
  runDeadMansSwitchSweep,
  startLocalPusdDemoServer,
  XmtpNotifier,
  CachedPortfolioReader,
  SolanaPortfolioReader,
  type ShowcaseSnapshot,
} from '../index.js'
import { FilePusdReadinessReportRegistry } from '../store/PusdReadinessReportRegistry.js'
import { PostgresPusdReadinessReportRegistry } from '../storage/postgres/registries.js'
import type { PalmosServiceCatalog } from '../integrations/pusd/serviceCatalog.js'
import {
  installCors,
  installDashboardAccessGuard,
} from './dashboard/access.js'
import { installDashboardCsrfProtection } from './dashboard/csrfProtection.js'
import {
  readProcessEnv,
  resolveDashboardBaseDir,
  resolveDashboardPort,
} from './dashboard/config.js'
import type { DashboardRouteContext } from './dashboard/context.js'
import { startPortfolioSnapshotScheduler } from './dashboard/portfolioSnapshotScheduler.js'
import { installDashboardAbuseProtection } from './dashboard/abuseProtection.js'
import { createDashboardOperationalMetricsStore } from './dashboard/operationalMetrics.js'
import { createDashboardOperationalAlertDispatcher } from './dashboard/operationalAlerts.js'
import { createDashboardMutationIdempotencyStore } from './dashboard/mutationIdempotency.js'
import { installDashboardRequestTelemetry } from './dashboard/requestTelemetry.js'
import { registerAgentRoutes } from './dashboard/routes/agentRoutes.js'
import { registerActionRequestRoutes } from './dashboard/routes/actionRequestRoutes.js'
import { registerApprovalReadRoutes } from './dashboard/routes/approvalRoutes.js'
import { registerPortfolioHistoryRoutes } from './dashboard/routes/portfolioHistoryRoutes.js'
import { registerPublicRoutes } from './dashboard/routes/publicRoutes.js'
import { registerAuthRoutes } from './dashboard/auth/siws.js'
import { registerSdkRoutes } from './dashboard/routes/sdkRoutes.js'
import { registerNetworkRoutes } from './dashboard/routes/networkRoutes.js'
import {
  applyNetworkToEnv,
  currentNetwork,
  loadNetworkOverride,
} from './dashboard/networkOverride.js'
import { registerServiceRoutes } from './dashboard/routes/serviceRoutes.js'
import { registerSystemRoutes } from './dashboard/routes/systemRoutes.js'
import { registerTransactionRoutes } from './dashboard/routes/transactionRoutes.js'
import { registerWalletActionRoutes } from './dashboard/routes/walletActionRoutes.js'
import {
  sanitizeAgentRoster,
  sanitizeAgentWalletList,
  sanitizeSnapshot,
} from './dashboard/sanitizers.js'

async function resolveDemoPayToAddress(
  baseDir: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  const workspace = loadAgentSpendWorkspace({ baseDir, env })
  const agents = await workspace.agentRegistry.list()

  for (const agent of agents) {
    const destination =
      agent.policyConfig?.allowedVendors?.find(
        (vendor) =>
          vendor.vendorId === 'palmos_intel_vendor' ||
          vendor.vendorId === 'palmos_research_vendor' ||
          vendor.vendorId === 'palmos_ops_vendor' ||
          vendor.vendorId === 'local_pusd_demo' ||
          vendor.vendorId === 'ops_research_vendor',
      )?.destinationAddress
    if (destination?.trim()) {
      return destination
    }
  }

  return undefined
}

async function main() {
  const env = readProcessEnv()
  // loadProcessEnv() merges .env into a fresh map but does NOT mutate the global
  // process.env. Integrations that read process.env directly (the OWS broadcast
  // RPC, the price oracle, etc.) would otherwise miss .env-only values such as
  // PUSD_SOLANA_NETWORK. Hydrate the gaps so .env is authoritative everywhere;
  // a real process-env value always wins.
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && process.env[key] === undefined) {
      process.env[key] = value
    }
  }
  const baseDir = resolveDashboardBaseDir(env)
  // Solana cluster is chosen on the dashboard Settings page (persisted to baseDir), not env.
  // Apply it before building the portfolio reader so reads use the right cluster, and to
  // process.env so settlement (OWS broadcast RPC, read live per call) follows it too.
  const activeNetwork = loadNetworkOverride(baseDir) ?? currentNetwork(process.env)
  applyNetworkToEnv(activeNetwork, env)
  applyNetworkToEnv(activeNetwork, process.env)
  const port = resolveDashboardPort(env)
  const workspace = loadAgentSpendWorkspace({ baseDir, env })
  const palmosClient = PalmosClient.fromEnv(env)
  const owsClient = workspace.owsClient ?? OwsClient.fromEnv(baseDir, env)
  const altanaExecutor = createAltanaExecutorFromEnv(baseDir, env)
  // Celo agents (Altana wallets) read Celo balances; legacy Solana agents keep the Solana reader.
  const livePortfolioReader = new ChainRoutingPortfolioReader({
    celo: CeloPortfolioReader.fromEnv(env),
    solana: SolanaPortfolioReader.fromEnv(env),
  })
  const portfolioCacheTtlMs = Number(
    env.PALMOS_DASHBOARD_PORTFOLIO_CACHE_TTL_MS,
  )
  const portfolioReader = livePortfolioReader
    ? new CachedPortfolioReader(livePortfolioReader, {
        ttlMs:
          Number.isFinite(portfolioCacheTtlMs) && portfolioCacheTtlMs >= 0
            ? portfolioCacheTtlMs
            : undefined,
      })
    : undefined
  const pusdReadinessReports =
    workspace.postgresPool != null
      ? new PostgresPusdReadinessReportRegistry(workspace.postgresPool)
      : new FilePusdReadinessReportRegistry(baseDir)
  const operationalMetrics = createDashboardOperationalMetricsStore()
  const operationalAlerts = createDashboardOperationalAlertDispatcher({ env })
  const mutationIdempotency = createDashboardMutationIdempotencyStore()
  let xmtpNotifier = XmtpNotifier.fromEnv(
    {
      ...env,
      XMTP_DB_PATH: env.XMTP_DB_PATH?.trim() || join(baseDir, 'xmtp-local.db3'),
    },
    workspace.xmtpAlertRegistry,
  )

  try {
    await xmtpNotifier?.assertReady()
  } catch (error) {
    console.warn(
      '[DashboardApi] XMTP notifier disabled:',
      error instanceof Error ? error.message : 'Unable to initialize XMTP.',
    )
    xmtpNotifier = undefined
  }

  let localServer:
    | Awaited<ReturnType<typeof startLocalPusdDemoServer>>
    | undefined
  if (env.START_LOCAL_PUSD_SERVER !== '0') {
    const serverConfig = readLocalPusdServerConfigFromEnv(env)
    const payToAddress = await resolveDemoPayToAddress(baseDir, env)
    localServer = await startLocalPusdDemoServer({
      ...serverConfig,
      payToAddress: payToAddress ?? serverConfig.payToAddress,
    })
    process.env.PUSD_MERCHANT_WALLET = localServer.payToAddress
  }

  const localDemoBaseUrl =
    env.PUSD_DEMO_SERVER_BASE_URL?.trim() ||
    `http://127.0.0.1:${localServer?.port ?? 4021}`

  const defaultServiceCatalog = createDefaultPalmosServiceCatalog({
    localDemoBaseUrl,
    localDemoSpotPriceAmount:
      env.PUSD_DEMO_ONCHAIN_FLOW_PRICE ?? env.PUSD_DEMO_SPOT_PRICE,
    localDemoOpsBriefAmount:
      env.PUSD_DEMO_DEFI_RISK_PRICE ?? env.PUSD_DEMO_OPS_BRIEF_PRICE,
    localDemoVendorBriefAmount: env.PUSD_DEMO_VENDOR_BRIEF_PRICE,
    localDemoLaunchAuditAmount: env.PUSD_DEMO_LAUNCH_AUDIT_PRICE,
  })

  async function buildPalmosServiceCatalog(): Promise<PalmosServiceCatalog> {
    return mergeRegisteredPalmosServices({
      baseCatalog: defaultServiceCatalog,
      services: await workspace.serviceRegistry.list(),
    })
  }

  async function runDashboardDeadMansSwitchSweep(): Promise<void> {
    await runDeadMansSwitchSweep({
      agentRegistry: workspace.agentRegistry,
      walletRegistry: workspace.walletRegistry,
      controlEvents: workspace.controlEventRegistry,
      runs: workspace.runRegistry,
      kernel: workspace.kernel,
      xmtpNotifier,
    }).catch((error) => {
      console.error(
        'Dead-man sweep failed during snapshot refresh:',
        error instanceof Error ? error.message : error,
      )
    })
  }

  async function buildDashboardSnapshot(): Promise<ShowcaseSnapshot> {
    return sanitizeSnapshot(
      await buildShowcaseSnapshot({
        baseDir,
        portfolioReader,
        agentRegistry: workspace.agentRegistry,
        walletRegistry: workspace.walletRegistry,
        actionRequestRegistry: workspace.actionRequestRegistry,
        paidCallRegistry: workspace.paidCallRegistry,
        controlEventRegistry: workspace.controlEventRegistry,
        xmtpAlertRegistry: workspace.xmtpAlertRegistry,
        owsAccessRegistry: workspace.owsAccessRegistry,
        pusdReadinessRegistry: pusdReadinessReports,
      }),
    )
  }

  async function buildDashboardRoster() {
    return sanitizeAgentRoster(
      await buildDashboardAgentRoster({
        baseDir,
        agentRegistry: workspace.agentRegistry,
        actionRequestRegistry: workspace.actionRequestRegistry,
        paidCallRegistry: workspace.paidCallRegistry,
        xmtpAlertRegistry: workspace.xmtpAlertRegistry,
      }),
    )
  }

  async function buildDashboardWallets() {
    return sanitizeAgentWalletList(
      await buildDashboardAgentWalletList({
        baseDir,
        portfolioReader,
        agentRegistry: workspace.agentRegistry,
        walletRegistry: workspace.walletRegistry,
      }),
    )
  }

  const app = express()
  const context: DashboardRouteContext = {
    env,
    baseDir,
    workspace,
    palmosClient,
    owsClient,
    altanaExecutor,
    celoX402Catalog: createCeloX402ServiceCatalog({ env }),
    selfGate: createSelfGateFromEnv(baseDir, env),
    portfolioReader,
    portfolioSnapshotRegistry: workspace.portfolioSnapshotRegistry,
    xmtpNotifier,
    pusdReadinessReports,
    operationalMetrics,
    operationalAlerts,
    mutationIdempotency,
    localServer,
    localDemoBaseUrl,
    buildPalmosServiceCatalog,
    buildDashboardAgentRoster: buildDashboardRoster,
    buildDashboardAgentWalletList: buildDashboardWallets,
    buildDashboardSnapshot,
    runDashboardDeadMansSwitchSweep,
  }

  installDashboardRequestTelemetry(app, env, operationalMetrics)
  installDashboardAbuseProtection(app, env)
  installCors(app, env)
  registerPublicRoutes(app, context)
  // PalmOS's own Celo x402 seller (public: the x402 payment is the gate). Mounted only when
  // X402_API_KEY + X402_SELLER_PAY_TO are set. Settled by Celo's native facilitator.
  const celoX402Seller = createCeloX402SellerRouter(env)
  if (celoX402Seller) {
    app.use(celoX402Seller)
  }
  // SIWS sign-in routes (/api/auth/*) — the way IN. Registered before the
  // dashboard guard; they live outside /api/dashboard so the guard never blocks
  // them (docs/operator-auth-plan.md §4).
  registerAuthRoutes(app, context)
  // Dashboard guard: in public access mode, /api/dashboard/* requires a valid
  // SIWS operator session (read from the palmos_operator_session cookie).
  installDashboardAccessGuard(app, env)
  installDashboardCsrfProtection(app, env, operationalMetrics)
  registerSystemRoutes(app, context)
  registerNetworkRoutes(app, context)
  registerActionRequestRoutes(app, context)
  registerWalletActionRoutes(app, context)
  registerPortfolioHistoryRoutes(app, context)
  registerTransactionRoutes(app, context)
  registerApprovalReadRoutes(app, context)
  registerServiceRoutes(app, context)
  registerSdkRoutes(app, context)
  registerAgentRoutes(app, context)

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(
      JSON.stringify(
        {
          ok: true,
          port,
          baseDir,
          localDemoBaseUrl,
          localPusdServer: Boolean(localServer),
          storageDriver: workspace.storageDriver,
        },
        null,
        2,
      ),
    )
  })

  // Self-populate the assets-under-control history while the server runs so the
  // chart fills in from real snapshots (configurable via
  // PALMOS_PORTFOLIO_SNAPSHOT_INTERVAL_MS; 0 disables).
  const snapshotScheduler = startPortfolioSnapshotScheduler({
    workspace,
    portfolioReader: livePortfolioReader,
    env,
    log: (message) => console.log(message),
  })

  async function shutdown() {
    snapshotScheduler.stop()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve()
      })
    })

    if (localServer) {
      await localServer.close()
    }

    await workspace.postgresPool?.end()
  }

  process.on('SIGINT', () => {
    void shutdown().finally(() => process.exit(0))
  })

  process.on('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0))
  })
}

void main().catch((error) => {
  console.error(
    '[DashboardApi] Failed to start:',
    error instanceof Error ? error.stack ?? error.message : error,
  )
  process.exit(1)
})
