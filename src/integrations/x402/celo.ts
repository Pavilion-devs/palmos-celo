/**
 * x402 on Celo mainnet (eip155:42220) through Celo's native facilitator.
 *
 * Two halves:
 *  - BUYER side: `createCeloX402ServiceCatalog` lists the Celo x402 services an Altana-backed
 *    agent may buy. Payment itself happens in AltanaExecutor.x402FetchFor (session key, on-chain cap).
 *  - SELLER side: `createCeloX402SellerRouter` mounts PalmOS's own paid route, settled by
 *    api.x402.celo.org. It gives the demo (and other teams' agents) a real Celo x402 service.
 *
 * Prices are always explicit `{ amount, asset, extra }` objects. A bare "$0.01" on Celo
 * silently resolves to USDC, and we want the asset to be visible in code.
 */
import express from 'express'
import { HTTPFacilitatorClient } from '@x402/core/server'
import { ExactEvmScheme } from '@x402/evm/exact/server'
import { paymentMiddleware, x402ResourceServer } from '@x402/express'
import { CELO_TOKENS, toBaseUnits } from '../altana/config.js'
import type { X402ServiceCatalog, X402ServiceDefinition } from './serviceCatalog.js'

export const CELO_X402_NETWORK = 'eip155:42220'
export const CELO_MARKET_BRIEF_SERVICE_ID = 'palmos.celo.market_brief'
export const CELO_MARKET_BRIEF_PATH = '/x402/celo/market-brief'

type Env = Record<string, string | undefined>

function trimTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value
}

function briefPrice(env: Env): string {
  return env.CELO_X402_BRIEF_PRICE?.trim() || '0.01'
}

/** A JSON entry in CELO_X402_SERVICES lets operators add external Celo x402 services. */
type ExternalServiceConfig = {
  serviceId: string
  label?: string
  vendorId?: string
  url: string
  method?: 'GET' | 'POST'
  amount: string
}

function readExternalServices(env: Env): ExternalServiceConfig[] {
  const raw = env.CELO_X402_SERVICES?.trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed)
      ? parsed.filter(
          (s): s is ExternalServiceConfig =>
            !!s && typeof s === 'object' && typeof (s as ExternalServiceConfig).serviceId === 'string' &&
            typeof (s as ExternalServiceConfig).url === 'string' && typeof (s as ExternalServiceConfig).amount === 'string',
        )
      : []
  } catch {
    return []
  }
}

export function createCeloX402ServiceCatalog(input: { env: Env; palmosApiUrl?: string }): X402ServiceCatalog {
  const base = trimTrailingSlash(input.palmosApiUrl ?? input.env.PALMOS_API_URL?.trim() ?? 'http://127.0.0.1:4030')
  const catalog: X402ServiceCatalog = {}

  const brief: X402ServiceDefinition<{ focus?: string }> = {
    serviceId: CELO_MARKET_BRIEF_SERVICE_ID,
    label: 'Celo stablecoin market brief (x402, Celo)',
    paymentRail: 'x402',
    vendorId: 'palmos_celo_data',
    chainId: CELO_X402_NETWORK,
    assetSymbol: 'USDC',
    expectedAmount: briefPrice(input.env),
    buildRequest(request) {
      const url = new URL(`${base}${CELO_MARKET_BRIEF_PATH}`)
      if (request?.focus?.trim()) url.searchParams.set('focus', request.focus.trim())
      return { url: url.toString(), init: { method: 'GET' }, requestSummary: { focus: request?.focus?.trim() } }
    },
  }
  catalog[brief.serviceId] = brief as X402ServiceDefinition<unknown>

  for (const ext of readExternalServices(input.env)) {
    catalog[ext.serviceId] = {
      serviceId: ext.serviceId,
      label: ext.label ?? ext.serviceId,
      paymentRail: 'x402',
      vendorId: ext.vendorId ?? ext.serviceId.split('.')[0] ?? 'celo_x402_vendor',
      chainId: CELO_X402_NETWORK,
      assetSymbol: 'USDC',
      expectedAmount: ext.amount,
      buildRequest(request: unknown) {
        const method = ext.method ?? 'GET'
        return {
          url: ext.url,
          init:
            method === 'POST'
              ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(request ?? {}) }
              : { method },
          requestSummary: { url: ext.url },
        }
      },
    }
  }
  return catalog
}

/**
 * PalmOS's own Celo x402 seller. Mounted only when X402_API_KEY and X402_SELLER_PAY_TO are set.
 * Settles through api.x402.celo.org. The facilitator key stays server-side.
 */
export function createCeloX402SellerRouter(env: Env): express.Router | undefined {
  const apiKey = env.X402_API_KEY?.trim()
  const payTo = env.X402_SELLER_PAY_TO?.trim()
  if (!apiKey || !payTo || !/^0x[0-9a-fA-F]{40}$/.test(payTo)) return undefined

  const facilitator = new HTTPFacilitatorClient({
    url: env.X402_FACILITATOR_URL?.trim() || 'https://api.x402.celo.org',
    createAuthHeaders: async () => {
      const headers = { 'X-API-Key': apiKey }
      return { verify: headers, settle: headers, supported: headers }
    },
  })
  const server = new x402ResourceServer(facilitator)
  server.register('eip155:*', new ExactEvmScheme())

  const usdc = CELO_TOKENS.USDC
  const router = express.Router()
  router.use(
    paymentMiddleware(
      {
        [`GET ${CELO_MARKET_BRIEF_PATH}`]: {
          accepts: [
            {
              scheme: 'exact',
              network: CELO_X402_NETWORK,
              payTo,
              price: {
                amount: toBaseUnits(briefPrice(env), usdc.decimals).toString(),
                asset: usdc.address,
                extra: { name: usdc.eip712Name, version: usdc.eip712Version },
              },
            },
          ],
          description: 'PalmOS: Celo stablecoin market brief',
        },
      } as never,
      server,
    ),
  )
  router.get(CELO_MARKET_BRIEF_PATH, (req, res) => {
    res.json({
      service: CELO_MARKET_BRIEF_SERVICE_ID,
      generatedAt: new Date().toISOString(),
      focus: typeof req.query.focus === 'string' ? req.query.focus : undefined,
      network: CELO_X402_NETWORK,
      stablecoins: Object.values(CELO_TOKENS).map((t) => ({ symbol: t.symbol, address: t.address, decimals: t.decimals })),
      note: 'Paid over x402 on Celo mainnet; settled by Celo\'s native facilitator.',
    })
  })
  return router
}
