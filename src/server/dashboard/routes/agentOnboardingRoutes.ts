import type express from 'express'
import { createAgentFromOnboarding } from '../../../index.js'
import { readPusdNetworkFromEnv } from '../../../integrations/pusd/constants.js'
import {
  createOnboardingTurn,
  readOnboardingField,
  readOnboardingState,
} from '../../onboardingEngine.js'
import { requireDashboardRole } from '../access.js'
import { recordDashboardAudit } from '../audit.js'
import type { DashboardRouteContext } from '../context.js'
import { sanitizeCredential, stripAgentSecrets } from '../sanitizers.js'
import { readMaybeString, readOnboardingSetup } from '../shared.js'

export function registerAgentOnboardingRoutes(
  app: express.Express,
  context: DashboardRouteContext,
): void {
  app.post('/api/dashboard/onboarding/turn', async (req, res) => {
    try {
      const turn = await createOnboardingTurn(context.env, {
        field: readMaybeString(req.body?.field),
        userReply: readMaybeString(req.body?.userReply) ?? '',
        state: req.body?.state,
      })

      res.json(turn)
    } catch (error) {
      res.status(500).json({
        ok: false,
        complete: false,
        state: readOnboardingState(req.body?.state),
        field: readOnboardingField(req.body?.field),
        inputType: 'text',
        message:
          error instanceof Error
            ? error.message
            : 'Unable to continue PalmOS onboarding.',
      })
    }
  })

  app.get('/api/dashboard/agents', async (_req, res) => {
    const snapshot = await context.buildDashboardAgentRoster()
    res.json({
      ok: true,
      agents: snapshot.agents,
      summary: snapshot.summary,
    })
  })

  app.get('/api/dashboard/agent-wallets', async (_req, res) => {
    const snapshot = await context.buildDashboardAgentWalletList()
    res.json({
      ok: true,
      agents: snapshot.agents,
    })
  })

  app.post('/api/dashboard/agents', async (req, res) => {
    const identity = requireDashboardRole({
      req,
      res,
      context,
      operation: 'agent.create',
    })
    if (!identity) {
      return
    }

    try {
      const setup = readOnboardingSetup(req.body?.setup ?? req.body)
      if (!setup) {
        res.status(400).json({
          ok: false,
          error: 'Missing agent setup payload.',
        })
        return
      }

      // Celo (Altana): the agent's wallet is the owner's Altana smart wallet, granted later
      // with a passkey. Vendors come from the Celo x402 catalog; their pay-to is the seller.
      const isCelo = setup.walletMode === 'altana-celo'
      const servicePayToAddress = isCelo
        ? context.env.X402_SELLER_PAY_TO?.trim() || '0x0000000000000000000000000000000000000000'
        : context.localServer?.payToAddress ??
          context.env.PUSD_MERCHANT_WALLET?.trim()
      if (!servicePayToAddress) {
        res.status(400).json({
          ok: false,
          error:
            'No default service recipient wallet is configured. Start the local PUSD server or set PUSD_MERCHANT_WALLET.',
        })
        return
      }

      // Both wallet choices provision a real OWS Solana wallet. "create-new"
      // mints a fresh keypair (no import); "connect-existing" (walletMode
      // 'ows-import') links the operator's configured OWS_WALLET_PRIVATE_KEY.
      const wantsImport = setup.walletMode === 'ows-import'

      const created = await createAgentFromOnboarding(
        {
          workspace: context.workspace,
          credentials: context.workspace.agentCredentialRegistry,
          serviceCatalog: await context.buildPalmosServiceCatalog(),
          celoServiceCatalog: context.celoX402Catalog,
          registeredServices: await context.workspace.serviceRegistry.list(),
        },
        {
          ...setup,
          walletMode: isCelo ? 'altana-celo' : 'ows',
          solanaNetwork: readPusdNetworkFromEnv(context.env),
          organizationId:
            context.env.PALMOS_ORG_ID?.trim() || 'palmos_workspace_default',
          treasuryId:
            context.env.PALMOS_TREASURY_ID?.trim() || 'palmos_treasury_default',
          owsImportPrivateKey: wantsImport && !isCelo
            ? context.env.OWS_WALLET_PRIVATE_KEY?.trim()
            : undefined,
          servicePayToAddress,
        },
      )
      const snapshot = await context.buildDashboardSnapshot()
      await recordDashboardAudit({
        context,
        identity,
        action: 'agent.create',
        target: {
          type: 'agent',
          id: created.agent.agentId,
        },
        summary: `Created agent ${created.agent.agentId}.`,
        metadata: {
          settlementMode: created.agent.settlementMode,
          walletType: created.agent.walletType,
        },
      })

      // Export-once backup: for a freshly CREATED wallet (not an import), return the recovery phrase
      // exactly once so the user can save it. We never persist it anywhere new — this is the only
      // time it leaves the vault. The client must show it once and discard it.
      const walletBackup =
        !wantsImport && created.walletRecoveryPhrase
          ? {
              recoveryPhrase: created.walletRecoveryPhrase,
              warning:
                'Save this recovery phrase somewhere safe. It is shown only once and is the only way to recover this wallet — PalmOS cannot show it again.',
            }
          : undefined

      res.json({
        ok: true,
        agent: stripAgentSecrets(created.agent),
        credential: sanitizeCredential(created.credential),
        token: created.token,
        walletBackup,
        snapshot,
      })
    } catch (error) {
      res.status(500).json({
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : 'Unable to create PalmOS agent.',
      })
    }
  })
}
