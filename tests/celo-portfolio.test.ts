import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CeloPortfolioReader,
  ChainRoutingPortfolioReader,
  isCeloChainId,
  resolvePortfolioAddress,
} from '../src/integrations/portfolio/celoPortfolioReader.js'
import type { PortfolioReader } from '../src/integrations/portfolio/types.js'

const WALLET = '0x85381eae0Ab6908815498Cf1b5D4c152b3d30E70'

function fakeClient(native: bigint, balances: bigint[]) {
  return {
    getBalance: async () => native,
    multicall: async () => balances.map((result) => ({ status: 'success' as const, result })),
  } as never
}

test('reads CELO + stablecoins; stables at $1, CELO at the oracle price', async () => {
  const reader = new CeloPortfolioReader({
    client: fakeClient(2n * 10n ** 18n, [1_500_000n, 0n, 250_000n]), // USDC 1.5, USDT 0, USAT 0.25
    celoPrice: async () => 0.5,
  })
  const snap = await reader.getWalletSnapshot(WALLET, { chainId: 'celo' })
  assert.equal(snap.sync.kind, 'synced')
  assert.deepEqual(
    snap.positions.map((p) => [p.symbol, p.quantity, p.value]),
    [['CELO', 2, 1], ['USDC', 1.5, 1.5], ['USAT', 0.25, 0.25]],
  )
  assert.equal(snap.valuationComplete, true)
})

test('CELO without a price keeps value undefined (never fabricated)', async () => {
  const reader = new CeloPortfolioReader({ client: fakeClient(10n ** 18n, [0n, 0n, 0n]), celoPrice: async () => undefined })
  const snap = await reader.getWalletSnapshot(WALLET)
  assert.equal(snap.positions[0]?.value, undefined)
  assert.equal(snap.valuationComplete, false)
})

test('no wallet yet → missing_wallet_address; empty wallet → empty', async () => {
  const reader = new CeloPortfolioReader({ client: fakeClient(0n, [0n, 0n, 0n]), celoPrice: async () => 1 })
  assert.equal((await reader.getWalletSnapshot('')).sync.kind, 'missing_wallet_address')
  assert.equal((await reader.getWalletSnapshot(WALLET)).sync.kind, 'empty')
})

test('router sends Celo agents to the Celo reader and Solana agents to the Solana reader', async () => {
  const calls: string[] = []
  const stub = (name: string): PortfolioReader => ({
    getWalletSnapshot: async (address) => {
      calls.push(name)
      return { address, positions: [], transactions: [], sync: { kind: 'empty', message: name } }
    },
  })
  const router = new ChainRoutingPortfolioReader({ celo: stub('celo'), solana: stub('solana') })
  await router.getWalletSnapshot(WALLET, { chainId: 'celo' })
  await router.getWalletSnapshot(WALLET, { chainId: 'eip155:42220' })
  await router.getWalletSnapshot('Crc86vhXFrYBwN5rwccX9sVKixcnHFHuWkPkJyRXv2Gz', { chainId: 'solana-mainnet' })
  assert.deepEqual(calls, ['celo', 'celo', 'solana'])
  assert.ok(isCeloChainId('42220') && !isCeloChainId('solana-devnet'))
})

test('Altana agents read their Altana wallet, never the runtime placeholder', () => {
  assert.equal(resolvePortfolioAddress({ walletBackend: 'altana', altanaWalletAddress: WALLET }, { address: '0xruntime' }), WALLET)
  assert.equal(resolvePortfolioAddress({ walletBackend: 'altana' }, { address: '0xruntime' }), '')
  assert.equal(resolvePortfolioAddress({ walletBackend: 'ows' }, { address: 'SoLaNa' }), 'SoLaNa')
})
