/**
 * Spike S2: x402 payment on Celo mainnet FROM an Altana session (PLAN.md §6, Phase 1).
 * This is the biggest unknown: Altana's docs only show BNB/Base x402 examples.
 *
 * Starts a local x402 seller (@x402/express) settling through Celo's native facilitator
 * (api.x402.celo.org), priced at 0.01 USDC. Then the agent pays it with
 * client.fetchWithX402({ session }) from the owner's Altana wallet, under a session whose
 * cap covers USDC and whose x402Tokens makes the ERC-1271 approvals in the same grant.
 *
 * Satisfies: Self track "≥1 x402 payment through Celo's native facilitator (submit the hash)"
 * and Altana "agents that pay their own way over x402 inside that cap".
 *
 *   npm run spike:x402            # read-only: start seller, show the 402 challenge
 *   npm run spike:x402 -- --live  # grant a session and actually pay (mainnet, ~0.01 USDC + fees)
 */
import express from 'express'
import type { AddressInfo } from 'net'
import { CELO, createClient, signerFromPrivateKey } from '@altananetwork/sdk'
import { HTTPFacilitatorClient } from '@x402/core/server'
import { ExactEvmScheme } from '@x402/evm/exact/server'
import { paymentMiddleware, x402ResourceServer } from '@x402/express'
import {
  addressOf,
  attributionCodes,
  env,
  LIVE,
  requireKey,
  requireLiveTagging,
  saveResult,
  step,
  tx,
  USDC,
} from './common.js'

const PRICE = '10000' // 0.01 USDC (6 decimals). Never use a bare "$0.01" on Celo.

async function main() {
  requireLiveTagging()
  const apiKey = env.X402_API_KEY?.trim()
  if (!apiKey) throw new Error('X402_API_KEY is empty. Create one at https://x402.celo.org (a human must do this).')
  const payTo = (env.X402_SELLER_PAY_TO?.trim() || addressOf(requireKey('SPIKE_RECIPIENT_PRIVATE_KEY'))) as `0x${string}`
  const result: Record<string, unknown> = { live: LIVE, payTo, price: PRICE }

  step('Seller: local x402 route on eip155:42220 via Celo facilitator')
  const facilitator = new HTTPFacilitatorClient({
    url: env.X402_FACILITATOR_URL ?? 'https://api.x402.celo.org',
    createAuthHeaders: async () => {
      const h = { 'X-API-Key': apiKey }
      return { verify: h, settle: h, supported: h }
    },
  })
  const resourceServer = new x402ResourceServer(facilitator)
  resourceServer.register('eip155:*', new ExactEvmScheme())
  const app = express()
  app.use(
    paymentMiddleware(
      {
        'GET /report': {
          accepts: [
            {
              scheme: 'exact',
              network: 'eip155:42220',
              payTo,
              price: { amount: PRICE, asset: USDC, extra: { name: 'USDC', version: '2' } },
            },
          ],
          description: 'PalmOS spike: paid data report',
        },
      } as never,
      resourceServer,
    ),
  )
  app.get('/report', (_req, res) => res.json({ report: 'Celo stablecoin corridor snapshot', paid: true }))
  const server = app.listen(0)
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/report`

  try {
    const challenge = await fetch(url)
    console.log('Unpaid request → HTTP', challenge.status)
    const header = challenge.headers.get('payment-required')
    const body = await challenge.text()
    result.challenge = { status: challenge.status, header: header?.slice(0, 120), body: body.slice(0, 400) }
    console.log(body.slice(0, 400) || header?.slice(0, 200))

    if (!LIVE) {
      console.log('\nRead-only run. Re-run with --live to pay from an Altana session.')
      return
    }

    const codes = attributionCodes()
    const client = createClient({ chains: [CELO], defaultChainId: CELO.chainId, appCode: codes })
    const admin = signerFromPrivateKey(requireKey('SPIKE_OWNER_PRIVATE_KEY'))
    const wallet = await client.createWallet({ signer: admin })

    step('Grant an x402 session (cap 0.10 USDC/day, x402Tokens: [USDC], expiry 1h)')
    const session = await client.grantSession({
      wallet,
      signer: admin,
      permissions: {
        calls: [{ to: USDC }],
        spend: [{ token: USDC, limit: 100_000n, period: 'day' }],
      },
      expiry: Math.floor(Date.now() / 1000) + 3600,
      feeToken: USDC,
      x402Tokens: [USDC],
    } as never)
    console.log('status', session.status, tx((session as { transactionHash?: string }).transactionHash))
    result.grant = { status: session.status, transactionHash: (session as { transactionHash?: string }).transactionHash }

    for (const rail of ['eip3009', 'permit2'] as const) {
      step(`Pay with fetchWithX402 (rail: ${rail})`)
      try {
        const paid = await client.fetchWithX402({ session, url, preferRail: rail } as never)
        const receipt = paid.headers.get('payment-response') ?? paid.headers.get('x-payment-response')
        const text = await paid.text()
        console.log('HTTP', paid.status, text.slice(0, 200))
        console.log('payment receipt header:', receipt?.slice(0, 200) ?? '(none)')
        result[`pay_${rail}`] = { status: paid.status, body: text.slice(0, 400), receipt }
        if (paid.ok) break
      } catch (err) {
        console.log(`${rail} failed:`, (err as Error).message)
        result[`pay_${rail}`] = { error: (err as Error).message }
      }
    }
  } finally {
    server.close()
    console.log('\nSaved:', saveResult(`s2-x402-${LIVE ? 'live' : 'challenge'}`, result))
  }
}

main().catch((err) => {
  console.error('\nS2 failed:', err?.message ?? err)
  process.exit(1)
})
