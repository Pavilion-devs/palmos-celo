/**
 * Spike S1: Altana smart agentic wallet on Celo mainnet (PLAN.md §6, Phase 1).
 *
 * Proves every Altana track requirement end to end:
 *   wallet → session key (spend cap + contract allowlist + expiry) → agent tx inside the cap
 *   → over-cap tx is stopped → owner revokes → agent's next tx is stopped.
 * Also checks: our attribution tag lands on the tx, and the wallet's automatic
 * ERC-8004 registration (Altana registers new wallets after their first admin action).
 *
 *   npm run spike:altana            # read-only: balances, fee currencies, grant quote
 *   npm run spike:altana -- --live  # sends real (cents-sized) mainnet transactions
 */
import {
  CELO,
  createClient,
  serializeSession,
  signerFromPrivateKey,
} from '@altananetwork/sdk'
import { verifyTx } from '@celo/attribution-tags'
import { createPublicClient, encodeFunctionData, erc20Abi, http } from 'viem'
import { celo } from 'viem/chains'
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
  USDT,
} from './common.js'

const ONE_USDC = 1_000_000n // 6 decimals on Celo
const CAP = ONE_USDC / 2n // 0.50 USDC per day
const SMALL = ONE_USDC / 100n // 0.01 USDC: inside the cap
const OVER_CAP = ONE_USDC // 1.00 USDC: over the cap

async function main() {
  requireLiveTagging()
  const ownerKey = requireKey('SPIKE_OWNER_PRIVATE_KEY')
  const sessionKey = requireKey('SPIKE_SESSION_PRIVATE_KEY')
  const recipient = addressOf(requireKey('SPIKE_RECIPIENT_PRIVATE_KEY'))
  const codes = attributionCodes()
  const result: Record<string, unknown> = { live: LIVE, codes, startedAt: new Date().toISOString() }

  const client = createClient({
    chains: [CELO],
    defaultChainId: CELO.chainId,
    ...(codes.length ? { appCode: codes } : {}),
    agentIdentity: {
      name: 'PalmOS Spike Agent',
      description: 'PalmOS governed agent wallet on Celo (Altana session keys + Self Agent ID). Phase 1 spike.',
      endpoint: 'https://github.com/Pavilion-devs/palmos-celo',
    },
  })
  const admin = signerFromPrivateKey(ownerKey)

  step('Wallet')
  const wallet = await client.createWallet({ signer: admin })
  console.log('Altana wallet  ', wallet.address, '(EIP-7702: same as the owner key address)')
  console.log('Recipient      ', recipient)
  result.wallet = wallet.address
  result.recipient = recipient

  step('Balances and fee currencies')
  const balances = await client.balances({ wallet, tokens: [USDC, USDT] })
  console.log(JSON.stringify(balances, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
  const fees = await client.feeCurrencies()
  console.log('Relay accepts fees in:', JSON.stringify(fees, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
  result.balances = balances
  result.feeCurrencies = fees

  const grantArgs = {
    wallet,
    signer: admin,
    sessionSigner: signerFromPrivateKey(sessionKey),
    permissions: {
      // Allowlist: the session may only call USDC.transfer.
      calls: [{ to: USDC, signature: 'transfer(address,uint256)' }],
      // Cap: 0.50 USDC per UTC day.
      spend: [{ token: USDC, limit: CAP, period: 'day' as const }],
    },
    // Expiry: 24 hours.
    expiry: Math.floor(Date.now() / 1000) + 24 * 3600,
    feeToken: USDC,
  }

  step('Quote grantSession')
  try {
    const quote = await client.quoteGrantSession(grantArgs)
    console.log(JSON.stringify(quote, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
    result.grantQuote = quote
  } catch (err) {
    console.log('quoteGrantSession failed:', (err as Error).message)
    result.grantQuoteError = (err as Error).message
  }

  if (!LIVE) {
    console.log('\nRead-only run. Re-run with --live to send the mainnet transactions.')
    console.log('Saved:', saveResult('s1-altana-quote', result))
    return
  }

  const publicClient = createPublicClient({ chain: celo, transport: http(env.CELO_RPC_URL) })
  const checkTag = async (label: string, hash?: string) => {
    if (!hash) return null
    try {
      const decoded = await verifyTx({ client: publicClient as never, hash: hash as `0x${string}` })
      console.log(`  tag on ${label}:`, decoded ? JSON.stringify(decoded) : 'NONE (suffix did not land)')
      return decoded
    } catch (err) {
      console.log(`  tag check on ${label} failed:`, (err as Error).message)
      return { error: (err as Error).message }
    }
  }
  const transferCall = (amount: bigint) => ({
    to: USDC,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [recipient, amount] }),
  })

  step('1. grantSession (cap 0.50 USDC/day, allowlist USDC.transfer, expiry 24h)')
  const session = await client.grantSession(grantArgs)
  console.log('status', session.status, tx((session as { transactionHash?: string }).transactionHash))
  result.grant = {
    status: session.status,
    transactionHash: (session as { transactionHash?: string }).transactionHash,
    keyId: session.keyId,
    publicKey: session.publicKey,
    agentIdentity: (session as { agentIdentity?: unknown }).agentIdentity,
    serialized: serializeSession(session), // no secret in here
    legs: session.legs,
  }
  result.grantTag = await checkTag('grant', (session as { transactionHash?: string }).transactionHash)

  step('2. Agent pays 0.01 USDC inside the cap (session key)')
  const inCap = await client.execute({ session, calls: transferCall(SMALL), feeToken: USDC })
  console.log('status', inCap.status, tx(inCap.transactionHash))
  result.inCap = inCap
  result.inCapTag = await checkTag('in-cap transfer', inCap.transactionHash)

  step('3. Agent tries 1.00 USDC, over the 0.50/day cap (must be stopped)')
  try {
    const over = await client.execute({ session, calls: transferCall(OVER_CAP), feeToken: USDC })
    console.log('status', over.status, tx(over.transactionHash), over.status === 'FAILED' ? '→ stopped on-chain ✓' : '→ NOT stopped ✗')
    result.overCap = over
  } catch (err) {
    console.log('refused before sending →', (err as Error).message)
    result.overCap = { refused: (err as Error).message }
  }

  step('4. Owner revokes the session')
  const revoked = await client.revokeSession({ wallet, signer: admin, session, feeToken: USDC })
  console.log('status', revoked.status, tx(revoked.transactionHash))
  result.revoke = { status: revoked.status, transactionHash: revoked.transactionHash, legs: revoked.legs }
  result.revokeTag = await checkTag('revoke', revoked.transactionHash)

  step('5. Agent tries 0.01 USDC after revoke (must be stopped)')
  try {
    const after = await client.execute({ session, calls: transferCall(SMALL), feeToken: USDC })
    console.log('status', after.status, tx(after.transactionHash), after.status === 'FAILED' ? '→ agent stopped ✓' : '→ NOT stopped ✗')
    result.afterRevoke = after
  } catch (err) {
    console.log('refused →', (err as Error).message, '→ agent stopped ✓')
    result.afterRevoke = { refused: (err as Error).message }
  }

  console.log('\nSaved:', saveResult('s1-altana-live', result))
}

main().catch((err) => {
  console.error('\nS1 failed:', err?.message ?? err)
  process.exit(1)
})
