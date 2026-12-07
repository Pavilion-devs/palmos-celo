import { useCallback, useEffect, useMemo, useState } from 'react'
import { stringToHex } from 'viem'
import { WalletContext } from './walletContext'

// EVM wallet connection for Celo (replaces the Solana wallet adapter). Discovers every
// injected wallet via EIP-6963 (MetaMask, Rabby, Coinbase, …) and falls back to
// window.ethereum (e.g. MiniPay, which injects without announcing). The operator uses it only
// to sign in (SIWE). It never sends transactions from here.
//
// The context mirrors the shape the dashboard already used (wallets / select / connected /
// connecting / wallet / disconnect / signMessage), so the Connect screen keeps its design.

function injectedFallback() {
  const eth = typeof window !== 'undefined' ? window.ethereum : undefined
  if (!eth) return undefined
  const name = eth.isMiniPay ? 'MiniPay' : eth.isRabby ? 'Rabby' : eth.isMetaMask ? 'MetaMask' : 'Browser wallet'
  return { info: { uuid: 'injected', name, icon: '', rdns: 'injected' }, provider: eth }
}

export function WalletProviders({ children }) {
  const [announced, setAnnounced] = useState([])
  const [selected, setSelected] = useState(null)
  const [address, setAddress] = useState(null)
  const [connecting, setConnecting] = useState(false)

  useEffect(() => {
    const onAnnounce = (event) => {
      const detail = event.detail
      if (!detail?.info?.uuid || !detail.provider) return
      setAnnounced((prev) => (prev.some((p) => p.info.uuid === detail.info.uuid) ? prev : [...prev, detail]))
    }
    window.addEventListener('eip6963:announceProvider', onAnnounce)
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    return () => window.removeEventListener('eip6963:announceProvider', onAnnounce)
  }, [])

  const discovered = useMemo(() => {
    if (announced.length > 0) return announced
    const fallback = injectedFallback()
    return fallback ? [fallback] : []
  }, [announced])

  // Follow account switches in the wallet; a disconnect from the wallet signs us out locally.
  useEffect(() => {
    const provider = selected?.provider
    if (!provider?.on) return undefined
    const onAccounts = (accounts) => setAddress(accounts?.[0] ?? null)
    provider.on('accountsChanged', onAccounts)
    return () => provider.removeListener?.('accountsChanged', onAccounts)
  }, [selected])

  const select = useCallback(
    async (name) => {
      const entry = discovered.find((p) => p.info.name === name)
      if (!entry) return
      setConnecting(true)
      try {
        const accounts = await entry.provider.request({ method: 'eth_requestAccounts' })
        setSelected(entry)
        setAddress(accounts?.[0] ?? null)
      } finally {
        setConnecting(false)
      }
    },
    [discovered],
  )

  const disconnect = useCallback(async () => {
    try {
      await selected?.provider?.request?.({
        method: 'wallet_revokePermissions',
        params: [{ eth_accounts: {} }],
      })
    } catch {
      // Not every wallet supports revoking; clearing local state is enough.
    }
    setSelected(null)
    setAddress(null)
  }, [selected])

  /** EIP-191 personal_sign of a UTF-8 message; returns the 0x signature. */
  const signMessage = useCallback(
    async (message) => {
      if (!selected || !address) throw new Error('Connect a wallet first.')
      return selected.provider.request({
        method: 'personal_sign',
        params: [stringToHex(message), address],
      })
    },
    [selected, address],
  )

  const value = useMemo(
    () => ({
      wallets: discovered.map((p) => ({
        adapter: { name: p.info.name, icon: p.info.icon || undefined },
        readyState: 'Installed',
      })),
      select,
      connected: Boolean(address),
      connecting,
      address,
      wallet: selected ? { adapter: { name: selected.info.name, icon: selected.info.icon || undefined } } : null,
      disconnect,
      signMessage,
    }),
    [discovered, select, address, connecting, selected, disconnect, signMessage],
  )

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
}
