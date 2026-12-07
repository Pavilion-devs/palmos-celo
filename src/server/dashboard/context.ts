import type {
  OwsClient,
  PalmosClient,
  PortfolioReader,
  DashboardAgentRoster,
  DashboardAgentWalletList,
  ShowcaseSnapshot,
  XmtpNotifier,
} from '../../index.js'
import type { PalmosServiceCatalog } from '../../integrations/pusd/serviceCatalog.js'
import type { PortfolioSnapshotRegistry } from '../../store/PortfolioSnapshotRegistry.js'
import type { PusdReadinessReportRegistry } from '../../store/PusdReadinessReportRegistry.js'
import type { DashboardOperationalMetricsStore } from './operationalMetrics.js'
import type { DashboardOperationalAlertDispatcher } from './operationalAlerts.js'
import type { DashboardMutationIdempotencyStore } from './mutationIdempotency.js'
import type { AgentSpendWorkspace } from '../../workspace/loadWorkspace.js'
import type { Env } from './shared.js'
import type { AltanaExecutor } from '../../integrations/altana/executor.js'
import type { X402ServiceCatalog } from '../../integrations/x402/serviceCatalog.js'
import type { SelfGateBundle } from '../../integrations/self/index.js'

export type LocalPusdServerHandle = {
  port: number
  payToAddress: string
  close(): Promise<void>
}

export type DashboardRouteContext = {
  env: Env
  baseDir: string
  workspace: AgentSpendWorkspace
  palmosClient: PalmosClient
  owsClient?: OwsClient
  // Celo: acts for Altana-backed agents through their session keys (PLAN.md §3).
  altanaExecutor?: AltanaExecutor
  // Celo x402 services an Altana-backed agent may buy (paid from its own wallet).
  celoX402Catalog: X402ServiceCatalog
  // Self Agent ID gate: only human-backed agents are served; limits are per human.
  selfGate?: SelfGateBundle
  portfolioReader?: PortfolioReader
  portfolioSnapshotRegistry?: PortfolioSnapshotRegistry
  xmtpNotifier?: XmtpNotifier
  pusdReadinessReports: PusdReadinessReportRegistry
  operationalMetrics: DashboardOperationalMetricsStore
  operationalAlerts: DashboardOperationalAlertDispatcher
  mutationIdempotency?: DashboardMutationIdempotencyStore
  localServer?: LocalPusdServerHandle
  localDemoBaseUrl: string
  buildPalmosServiceCatalog(): Promise<PalmosServiceCatalog>
  buildDashboardAgentRoster(): Promise<DashboardAgentRoster>
  buildDashboardAgentWalletList(): Promise<DashboardAgentWalletList>
  buildDashboardSnapshot(): Promise<ShowcaseSnapshot>
  runDashboardDeadMansSwitchSweep(): Promise<void>
}
