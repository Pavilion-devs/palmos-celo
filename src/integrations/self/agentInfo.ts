/**
 * Read-only lookups for the dashboard: Self Agent ID status (Self REST API, no key) and
 * ERC-8004 ownership on Celo (Identity Registry is an ERC-721).
 */
import { createPublicClient, http, parseAbi } from 'viem'
import { celo } from 'viem/chains'

export const SELF_AGENT_API = 'https://agent-api.self.xyz'
export const ERC8004_IDENTITY_REGISTRY_CELO = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' as const

export type SelfAgentInfo = {
  agentId: number
  chainId: number
  agentAddress: string
  isVerified: boolean
  hasHumanProof: boolean
  isProofFresh: boolean
  proofExpiresAt?: string
  strengthLabel?: string
  network?: string
}

/** GET /api/agent/info/{chainId}/{agentId}. This is what Self's judges check. 120 req/min per IP: cache it. */
export async function fetchSelfAgentInfo(
  selfAgentId: string,
  options: { chainId?: number; fetchImpl?: typeof fetch } = {},
): Promise<SelfAgentInfo | undefined> {
  if (!/^\d+$/.test(selfAgentId)) return undefined
  const res = await (options.fetchImpl ?? fetch)(
    `${SELF_AGENT_API}/api/agent/info/${options.chainId ?? 42220}/${selfAgentId}`,
    { headers: { accept: 'application/json' } },
  )
  if (!res.ok) return undefined
  return (await res.json()) as SelfAgentInfo
}

const ERC721 = parseAbi(['function ownerOf(uint256 tokenId) view returns (address)'])

/** Who owns ERC-8004 agent #id on Celo (undefined if it does not exist). */
export async function readErc8004Owner(
  agentId: string,
  options: { rpcUrl?: string; registry?: `0x${string}` } = {},
): Promise<string | undefined> {
  if (!/^\d+$/.test(agentId)) return undefined
  const client = createPublicClient({ chain: celo, transport: http(options.rpcUrl) })
  try {
    return await client.readContract({
      address: options.registry ?? ERC8004_IDENTITY_REGISTRY_CELO,
      abi: ERC721,
      functionName: 'ownerOf',
      args: [BigInt(agentId)],
    })
  } catch {
    return undefined
  }
}

/** The identity NFT on Celoscan (ERC-8004 identities are ERC-721 tokens of the registry). */
export function erc8004ExplorerUrl(agentId: string, explorer = 'https://celoscan.io'): string {
  return `${explorer.replace(/\/$/, '')}/nft/${ERC8004_IDENTITY_REGISTRY_CELO}/${agentId}`
}
