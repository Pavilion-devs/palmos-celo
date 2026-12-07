/**
 * Celo portfolio reader: balances of an Altana smart wallet (or any 0x address) on Celo mainnet.
 *
 * One multicall reads native CELO + the stablecoins PalmOS settles in (USDC, USD₮, USA₮).
 * Stablecoins are valued at $1. CELO is priced best-effort (CoinGecko, cached); if no price is
 * available its USD value is left undefined (never fabricated) and `valuationComplete` is false.
 */
import { createPublicClient, erc20Abi, formatUnits, http, isAddress, type PublicClient } from 'viem'
import { celo } from 'viem/chains'
import { CELO_TOKENS } from '../altana/config.js'
import type { PortfolioReader, WalletPortfolioPosition, WalletPortfolioSnapshot } from './types.js'

export const CELO_CHAIN_ID = 'celo'

/** Does this chain id mean Celo? Accepts 'celo', '42220', 'eip155:42220' (and Sepolia). */
export function isCeloChainId(chainId: string | undefined): boolean {
  const v = (chainId ?? '').trim().toLowerCase()
  return v === 'celo' || v === 'celo-sepolia' || v.endsWith('42220') || v.endsWith('11142220')
}

type CeloPriceSource = () => Promise<number | undefined>

const PRICE_TTL_MS = 5 * 60_000

/** CELO/USD from CoinGecko's public endpoint, cached. Never throws. */
export function coingeckoCeloPrice(fetchImpl: typeof fetch = fetch): CeloPriceSource {
  let cached: { at: number; value?: number } | undefined
  return async () => {
    if (cached && Date.now() - cached.at < PRICE_TTL_MS) return cached.value
    try {
      const res = await fetchImpl('https://api.coingecko.com/api/v3/simple/price?ids=celo&vs_currencies=usd', {
        headers: { accept: 'application/json' },
      })
      const body = (await res.json()) as { celo?: { usd?: number } }
      const value = typeof body.celo?.usd === 'number' && body.celo.usd > 0 ? body.celo.usd : undefined
      cached = { at: Date.now(), value }
      return value
    } catch {
      cached = { at: Date.now(), value: cached?.value }
      return cached.value
    }
  }
}

export class CeloPortfolioReader implements PortfolioReader {
  private readonly client: Pick<PublicClient, 'getBalance' | 'multicall'>
  private readonly celoPrice: CeloPriceSource

  constructor(options: {
    rpcUrl?: string
    client?: Pick<PublicClient, 'getBalance' | 'multicall'>
    celoPrice?: CeloPriceSource
  } = {}) {
    this.client = options.client ?? createPublicClient({ chain: celo, transport: http(options.rpcUrl) })
    this.celoPrice = options.celoPrice ?? coingeckoCeloPrice()
  }

  static fromEnv(env: Record<string, string | undefined> = process.env): CeloPortfolioReader {
    return new CeloPortfolioReader({ rpcUrl: env.CELO_RPC_URL?.trim() || undefined })
  }

  async getWalletSnapshot(address: string, options?: { chainId?: string }): Promise<WalletPortfolioSnapshot> {
    const chainId = options?.chainId && isCeloChainId(options.chainId) ? options.chainId : CELO_CHAIN_ID
    const wallet = address.trim()
    if (!wallet || !isAddress(wallet)) {
      return {
        address: wallet,
        positions: [],
        transactions: [],
        sync: {
          kind: 'missing_wallet_address',
          chainId,
          message: 'No Celo wallet yet: the owner grants the agent a session from its Altana wallet.',
        },
      }
    }

    try {
      const tokens = Object.values(CELO_TOKENS)
      const [native, results, celoUsd] = await Promise.all([
        this.client.getBalance({ address: wallet }),
        this.client.multicall({
          contracts: tokens.map((t) => ({ address: t.address, abi: erc20Abi, functionName: 'balanceOf' as const, args: [wallet] })),
          allowFailure: true,
        }),
        this.celoPrice(),
      ])

      const positions: WalletPortfolioPosition[] = []
      if (native > 0n) {
        const quantity = Number(formatUnits(native, 18))
        positions.push({ id: 'celo:native', symbol: 'CELO', chainId, quantity, value: celoUsd !== undefined ? quantity * celoUsd : undefined })
      }
      tokens.forEach((token, i) => {
        const r = results[i]
        const raw = r && r.status === 'success' ? (r.result as bigint) : 0n
        if (raw > 0n) {
          const quantity = Number(formatUnits(raw, token.decimals))
          positions.push({ id: `celo:${token.address}`, symbol: token.symbol === 'USDT' ? 'USD₮' : token.symbol, chainId, quantity, value: quantity })
        }
      })

      return {
        address: wallet,
        positions,
        transactions: [],
        valuationComplete: positions.every((p) => p.value !== undefined),
        sync: positions.length
          ? { kind: 'synced', chainId, message: `Read ${positions.length} Celo balance(s).` }
          : { kind: 'empty', chainId, message: 'This Celo wallet holds no CELO or stablecoins yet.' },
      }
    } catch (error) {
      return {
        address: wallet,
        positions: [],
        transactions: [],
        sync: {
          kind: 'request_failed',
          chainId,
          message: `Celo balance read failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      }
    }
  }
}

/**
 * Sends Celo reads (chain id says Celo, or a 0x address with no Solana chain) to the Celo
 * reader and everything else to the Solana reader, so Celo and legacy agents coexist.
 */
export class ChainRoutingPortfolioReader implements PortfolioReader {
  constructor(private readonly readers: { celo: PortfolioReader; solana?: PortfolioReader }) {}

  getWalletSnapshot(address: string, options?: { chainId?: string }): Promise<WalletPortfolioSnapshot> {
    const chainId = options?.chainId
    const looksEvm = /^0x[0-9a-fA-F]{40}$/.test(address.trim())
    const toCelo = isCeloChainId(chainId) || (looksEvm && !(chainId ?? '').startsWith('solana'))
    if (toCelo || !this.readers.solana) {
      return this.readers.celo.getWalletSnapshot(address, options)
    }
    return this.readers.solana.getWalletSnapshot(address, options)
  }
}

/**
 * The address to read balances for: a Celo (Altana) agent's smart wallet, else the runtime
 * wallet. An Altana agent with no granted wallet yet reads as "missing", never a placeholder.
 */
export function resolvePortfolioAddress(
  agent: { walletBackend?: string; altanaWalletAddress?: string },
  wallet?: { address?: string },
): string {
  if (agent.walletBackend === 'altana') return agent.altanaWalletAddress?.trim() ?? ''
  return wallet?.address?.trim() ?? ''
}
