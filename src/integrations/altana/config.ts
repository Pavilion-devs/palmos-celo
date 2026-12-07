/**
 * Altana on Celo: configuration and the Celo stablecoin table.
 *
 * PalmOS's custody model on Celo (PLAN.md §3):
 *   - the OWNER holds the Altana admin key (a browser passkey) and grants/revokes sessions;
 *   - PalmOS holds only the SESSION key (encrypted at rest), capped/allowlisted/expiring on-chain;
 *   - every transaction carries the hackathon attribution tag via Altana's `appCode`.
 */
export const CELO_MAINNET_CHAIN_ID = 42220
export const CELO_SEPOLIA_CHAIN_ID = 11142220

export type CeloToken = {
  symbol: 'USDC' | 'USDT' | 'USAT'
  address: `0x${string}`
  decimals: number
  /** EIP-712 domain name used by x402 EIP-3009 (not always the symbol). */
  eip712Name: string
  eip712Version: string
}

/** Celo mainnet stablecoins (6 decimals). Never use the 18-decimal fee-currency adapters. */
export const CELO_TOKENS: Record<CeloToken['symbol'], CeloToken> = {
  USDC: {
    symbol: 'USDC',
    address: '0xcebA9300f2b948710d2653dD7B07f33A8B32118C',
    decimals: 6,
    eip712Name: 'USDC',
    eip712Version: '2',
  },
  USDT: {
    symbol: 'USDT',
    address: '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e',
    decimals: 6,
    eip712Name: 'Tether USD',
    eip712Version: '1',
  },
  USAT: {
    symbol: 'USAT',
    address: '0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771',
    decimals: 6,
    eip712Name: 'Tether America USD',
    eip712Version: '1',
  },
}

/** Resolve "USDC" / "USD₮" / "usdt" / a token address to a known Celo token. */
export function resolveCeloToken(symbolOrAddress: string): CeloToken | undefined {
  const raw = symbolOrAddress.trim()
  if (/^0x[0-9a-fA-F]{40}$/.test(raw)) {
    return Object.values(CELO_TOKENS).find((t) => t.address.toLowerCase() === raw.toLowerCase())
  }
  const normalized = raw.toUpperCase().replace('₮', 'T').replace(/[^A-Z]/g, '')
  if (normalized === 'USDC') return CELO_TOKENS.USDC
  if (normalized === 'USDT') return CELO_TOKENS.USDT
  if (normalized === 'USAT') return CELO_TOKENS.USAT
  return undefined
}

/** Accepts "celo", "42220", "eip155:42220" (and the Sepolia equivalents). */
export function resolveCeloChainId(chain: string | number | undefined): number | undefined {
  if (chain === undefined) return undefined
  const value = String(chain).trim().toLowerCase()
  if (['celo', 'celo-mainnet', '42220', 'eip155:42220'].includes(value)) return CELO_MAINNET_CHAIN_ID
  if (['celo-sepolia', '11142220', 'eip155:11142220'].includes(value)) return CELO_SEPOLIA_CHAIN_ID
  return undefined
}

/** Decimal string → base units without float drift ("0.01", 6 → 10000n). */
export function toBaseUnits(amount: string, decimals: number): bigint {
  const trimmed = amount.trim()
  if (!/^\d*(\.\d*)?$/.test(trimmed) || trimmed === '' || trimmed === '.') {
    throw new Error(`Invalid token amount: "${amount}"`)
  }
  const [whole = '0', fraction = ''] = trimmed.split('.')
  if (fraction.length > decimals) {
    throw new Error(`Amount "${amount}" has more than ${decimals} decimal places.`)
  }
  return BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0')
}

export function fromBaseUnits(value: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals)
  const whole = value / base
  const fraction = (value % base).toString().padStart(decimals, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

const CODE_RE = /^[a-z0-9_]{1,32}$/

export type AltanaConfig = {
  chainId: number
  rpcUrl?: string
  explorerUrl: string
  /** ERC-8021 codes: the hackathon-assigned code first, then our own app code. */
  attributionCodes: string[]
  /** 32-byte hex key that encrypts stored session keys (AES-256-GCM). */
  sessionSecretKey?: `0x${string}`
  /**
   * DEV ONLY. An admin key held by the server so Phase 2 can be exercised before the
   * browser passkey flow exists (Phase 4). In the product the owner holds the admin key.
   */
  devAdminPrivateKey?: `0x${string}`
  agentIdentity: { name: string; description: string; endpoint: string }
}

export function readAltanaConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): AltanaConfig {
  const codes: string[] = []
  for (const candidate of [env.LOOPS_ATTRIBUTION_CODE, env.ALTANA_APP_CODE]) {
    const code = candidate?.trim()
    if (code && CODE_RE.test(code) && !codes.includes(code)) codes.push(code)
  }
  const secret = env.ALTANA_SESSION_SECRET_KEY?.trim()
  const devAdmin = env.ALTANA_DEV_ADMIN_PRIVATE_KEY?.trim()
  return {
    chainId: resolveCeloChainId(env.CELO_CHAIN_ID) ?? CELO_MAINNET_CHAIN_ID,
    rpcUrl: env.CELO_RPC_URL?.trim() || undefined,
    explorerUrl: env.CELO_EXPLORER?.trim() || 'https://celoscan.io',
    attributionCodes: codes,
    sessionSecretKey: secret && /^0x[0-9a-fA-F]{64}$/.test(secret) ? (secret as `0x${string}`) : undefined,
    devAdminPrivateKey:
      devAdmin && /^0x[0-9a-fA-F]{64}$/.test(devAdmin) ? (devAdmin as `0x${string}`) : undefined,
    agentIdentity: {
      name: env.PALMOS_AGENT_IDENTITY_NAME?.trim() || 'PalmOS Agent',
      description:
        env.PALMOS_AGENT_IDENTITY_DESCRIPTION?.trim() ||
        'PalmOS governed agent wallet on Celo: Altana session keys enforce limits on-chain; ' +
          'Self Agent ID gates agents to verified humans; PalmOS runs approvals and the audit trail.',
      endpoint: env.PALMOS_AGENT_IDENTITY_ENDPOINT?.trim() || 'https://github.com/Pavilion-devs/palmos-celo',
    },
  }
}

export function celoTxUrl(config: Pick<AltanaConfig, 'explorerUrl'>, hash?: string): string | undefined {
  return hash ? `${config.explorerUrl.replace(/\/$/, '')}/tx/${hash}` : undefined
}
