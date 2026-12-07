/**
 * Where PalmOS keeps each agent's Altana SESSION key: the only key PalmOS ever holds.
 *
 * - The private key is encrypted at rest with AES-256-GCM (ALTANA_SESSION_SECRET_KEY).
 * - The rest of the session (wallet, public key, permissions, expiry) is stored as
 *   Altana's `serializeSession` output, which carries no secret.
 * - Lifecycle: prepared (key generated, public half handed to the owner to grant)
 *   → active (owner granted it on-chain) → revoked | expired. Old sessions are kept in
 *   `previous` for the audit trail.
 *
 * File-backed like the other PalmOS registries (one JSON per agent under
 * <baseDir>/altana/sessions). A Postgres implementation is a Phase 6 item.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'
import { mkdir, readFile, rename, writeFile } from 'fs/promises'
import { join } from 'path'
import { generatePrivateKey } from 'viem/accounts'
import { signerFromPrivateKey } from '@altananetwork/sdk'

export type AltanaSessionStatus = 'prepared' | 'active' | 'revoked' | 'expired'

export type AltanaSpendCap = { token: `0x${string}`; limit: string; period: string }
export type AltanaCallRule = { to?: `0x${string}`; signature?: string }

export type AltanaSessionRecord = {
  agentId: string
  chainId: number
  status: AltanaSessionStatus
  walletAddress?: `0x${string}`
  sessionAddress: `0x${string}`
  sessionPublicKey: `0x${string}`
  /** base64(iv[12] | authTag[16] | ciphertext). Never logged, never returned by the API. */
  encryptedSessionKey: string
  /** Altana `serializeSession(session)`; no secret inside. */
  serializedSession?: unknown
  spendCaps?: AltanaSpendCap[]
  calls?: AltanaCallRule[]
  expiry?: number
  keyId?: `0x${string}`
  keyHash?: `0x${string}`
  grantTx?: `0x${string}`
  revokeTx?: `0x${string}`
  /** ERC-8004 identity Altana registered for the wallet after its first admin action (Celo). */
  erc8004?: { agentId: string; registry?: string; transactionHash?: string }
  createdAt: string
  updatedAt: string
  activatedAt?: string
  revokedAt?: string
  previous?: Array<Omit<AltanaSessionRecord, 'previous' | 'encryptedSessionKey'>>
}

/** What the API may expose: everything except the encrypted key. */
export type PublicAltanaSession = Omit<AltanaSessionRecord, 'encryptedSessionKey'>

export function toPublicAltanaSession(record: AltanaSessionRecord): PublicAltanaSession {
  const { encryptedSessionKey: _omit, ...rest } = record
  return rest
}

export interface AltanaSessionVault {
  get(agentId: string): Promise<AltanaSessionRecord | undefined>
  put(record: AltanaSessionRecord): Promise<void>
  /** Generate a fresh session key for an agent; the previous session (if any) moves to `previous`. */
  prepare(input: { agentId: string; chainId: number; now?: string }): Promise<AltanaSessionRecord>
  /** Decrypt the session private key. Only the executor calls this. */
  revealSessionKey(record: AltanaSessionRecord): `0x${string}`
}

function encrypt(secret: `0x${string}`, plaintext: string): string {
  const key = Buffer.from(secret.slice(2), 'hex')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
}

function decrypt(secret: `0x${string}`, payload: string): string {
  const key = Buffer.from(secret.slice(2), 'hex')
  const raw = Buffer.from(payload, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

function safeAgentFileName(agentId: string): string {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(agentId)) {
    throw new Error(`Invalid agentId for session storage: ${agentId}`)
  }
  return `${agentId.replace(/:/g, '_')}.json`
}

export class FileAltanaSessionVault implements AltanaSessionVault {
  private readonly dir: string

  constructor(
    baseDir: string,
    private readonly secret: `0x${string}` | undefined,
  ) {
    this.dir = join(baseDir, 'altana', 'sessions')
  }

  private requireSecret(): `0x${string}` {
    if (!this.secret) {
      throw new Error(
        'ALTANA_SESSION_SECRET_KEY is not set (32-byte hex). PalmOS will not store session keys unencrypted.',
      )
    }
    return this.secret
  }

  async get(agentId: string): Promise<AltanaSessionRecord | undefined> {
    try {
      const raw = await readFile(join(this.dir, safeAgentFileName(agentId)), 'utf8')
      return JSON.parse(raw) as AltanaSessionRecord
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async put(record: AltanaSessionRecord): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const file = join(this.dir, safeAgentFileName(record.agentId))
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(record, null, 2), { mode: 0o600 })
    await rename(tmp, file)
  }

  async prepare(input: { agentId: string; chainId: number; now?: string }): Promise<AltanaSessionRecord> {
    const secret = this.requireSecret()
    const now = input.now ?? new Date().toISOString()
    const existing = await this.get(input.agentId)
    const privateKey = generatePrivateKey()
    const signer = signerFromPrivateKey(privateKey)
    const previous = existing
      ? [...(existing.previous ?? []), toPublicAltanaSession({ ...existing, previous: undefined })]
      : undefined
    const record: AltanaSessionRecord = {
      agentId: input.agentId,
      chainId: input.chainId,
      status: 'prepared',
      walletAddress: existing?.walletAddress,
      sessionAddress: signer.address,
      sessionPublicKey: signer.publicKey,
      encryptedSessionKey: encrypt(secret, privateKey),
      createdAt: now,
      updatedAt: now,
      ...(previous ? { previous } : {}),
    }
    await this.put(record)
    return record
  }

  revealSessionKey(record: AltanaSessionRecord): `0x${string}` {
    return decrypt(this.requireSecret(), record.encryptedSessionKey) as `0x${string}`
  }
}
