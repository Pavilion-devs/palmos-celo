import assert from 'node:assert/strict'
import test from 'node:test'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { issueNonce, normalizeEvmAddress, verifySignIn } from '../src/server/dashboard/auth/siws.js'

test('SIWE: a Celo/EVM operator signs the issued EIP-4361 message and is verified once', async () => {
  const account = privateKeyToAccount(generatePrivateKey())
  const lower = account.address.toLowerCase()
  const issued = issueNonce({ address: lower, uri: 'https://app.getpalmos.xyz' })
  assert.match(issued.message, /^app\.getpalmos\.xyz wants you to sign in with your Ethereum account:\n0x/)
  assert.match(issued.message, /\nChain ID: 42220\n/)
  assert.ok(issued.message.includes(account.address), 'message carries the checksummed address')

  const signature = await account.signMessage({ message: issued.message })
  const ok = await verifySignIn({ address: lower, signature })
  assert.deepEqual(ok, { ok: true, address: account.address })

  // Single-use nonce: replay fails.
  const replay = await verifySignIn({ address: lower, signature })
  assert.deepEqual(replay, { ok: false, code: 'nonce_not_found' })
})

test('SIWE: a signature from another wallet is rejected', async () => {
  const operator = privateKeyToAccount(generatePrivateKey())
  const attacker = privateKeyToAccount(generatePrivateKey())
  const issued = issueNonce({ address: operator.address, uri: 'https://app.getpalmos.xyz' })
  const signature = await attacker.signMessage({ message: issued.message })
  assert.deepEqual(await verifySignIn({ address: operator.address, signature }), { ok: false, code: 'invalid_signature' })
})

test('SIWE: expired nonces are refused', async () => {
  const account = privateKeyToAccount(generatePrivateKey())
  const issued = issueNonce({ address: account.address, uri: 'https://x.test', now: 0 })
  const signature = await account.signMessage({ message: issued.message })
  assert.deepEqual(await verifySignIn({ address: account.address, signature, now: 10 * 60 * 1000 }), { ok: false, code: 'nonce_expired' })
})

test('normalizeEvmAddress only accepts 0x addresses', () => {
  assert.equal(normalizeEvmAddress('not-an-address'), undefined)
  assert.equal(normalizeEvmAddress('7Xf3...solana'), undefined)
  assert.ok(normalizeEvmAddress('0x' + 'ab'.repeat(20)))
})
