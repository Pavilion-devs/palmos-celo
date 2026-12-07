// The OWNER side of Altana, in the browser. The owner's admin key is a passkey (WebAuthn) that
// never leaves this device. PalmOS's server never sees it. PalmOS only ever holds the agent's
// SESSION key: we receive its public half from /session/prepare and grant it here.
//
// The Altana SDK is loaded lazily (dynamic import) so the dashboard's first paint stays small.

const OWNER_WALLET_KEY = 'palmos.altana.ownerWallet'
const USDC = '0xcebA9300f2b948710d2653dD7B07f33A8B32118C' // Celo mainnet, 6 decimals

let clientPromise

async function getClient(config) {
  clientPromise ??= (async () => {
    const sdk = await import('@altananetwork/sdk')
    const network = config?.chainId === 11142220 ? sdk.CELO_SEPOLIA : sdk.CELO
    return {
      sdk,
      network,
      client: sdk.createClient({
        chains: [network],
        defaultChainId: network.chainId,
        ...(config?.attributionCodes?.length ? { appCode: config.attributionCodes } : {}),
        ...(config?.agentIdentity ? { agentIdentity: config.agentIdentity } : {}),
      }),
    }
  })()
  return clientPromise
}

/** The owner wallet address remembered on this device (address only, never a key). */
export function rememberedOwnerWallet() {
  try {
    return localStorage.getItem(OWNER_WALLET_KEY) || null
  } catch {
    return null
  }
}

/** Create the owner's Altana wallet, secured by a new passkey on this device. */
export async function createOwnerWallet(config) {
  const { client } = await getClient(config)
  const result = await client.createPasskeyWallet({ name: 'PalmOS' })
  localStorage.setItem(OWNER_WALLET_KEY, result.address)
  return result // { address, signer }
}

/** Unlock the existing owner wallet with its passkey (works on any device the passkey syncs to). */
export async function unlockOwnerWallet(config) {
  const { client } = await getClient(config)
  const result = await client.recoverFromPasskey()
  localStorage.setItem(OWNER_WALLET_KEY, result.address)
  return result
}

/**
 * A signer object with only the PUBLIC half of the agent's session key. grantSession needs just
 * the address + public key to authorize it on-chain. The private half stays on PalmOS's server.
 */
function publicOnlySessionSigner(prepared) {
  return {
    type: 'privateKey',
    address: prepared.sessionAddress,
    publicKey: prepared.sessionPublicKey,
    async signDigest() {
      throw new Error('This session key is held by PalmOS; the browser only grants it.')
    },
  }
}

function toBaseUnits(amount, decimals = 6) {
  const [whole = '0', fraction = ''] = String(amount).trim().split('.')
  return BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0')
}

/**
 * Grant the prepared session key with the owner's passkey: a spend cap on USDC per period,
 * an allowlist (USDC.transfer only) and an expiry, all enforced on-chain.
 */
export async function grantSessionWithPasskey({ config, owner, prepared, capUsdc, period = 'day', expiryDays }) {
  const { client, sdk } = await getClient(config)
  const expiry = Math.floor(Date.now() / 1000) + Math.round(Number(expiryDays) * 86400)
  const granted = await client.grantSession({
    wallet: { address: owner.address },
    signer: owner.signer,
    sessionSigner: publicOnlySessionSigner(prepared),
    permissions: {
      // Only USDC.transfer. x402 payments are ERC-1271 signatures (approved via x402Tokens below),
      // not calls, so they need no broader allowlist entry.
      calls: [{ to: USDC, signature: 'transfer(address,uint256)' }],
      spend: [{ token: USDC, limit: toBaseUnits(capUsdc), period }],
    },
    expiry,
    feeToken: USDC,
    x402Tokens: [USDC],
  })
  if (granted.status !== 'granted') {
    throw new Error('Altana did not authorize the session key on-chain.')
  }
  return {
    serializedSession: sdk.serializeSession(granted),
    grantTx: granted.transactionHash,
    keyId: granted.keyId,
    keyHash: granted.keyHash,
    agentIdentities: granted.agentIdentities,
  }
}

/** Revoke the agent's session on-chain with the owner's passkey. Monotonic: it cannot be undone. */
export async function revokeSessionWithPasskey({ config, owner, sessionPublicKey }) {
  const { client } = await getClient(config)
  const result = await client.revokeSession({
    wallet: { address: owner.address },
    signer: owner.signer,
    session: sessionPublicKey,
  })
  return { revokeTx: result.transactionHash, status: result.status }
}
