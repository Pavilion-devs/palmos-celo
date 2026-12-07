import { createContext, useContext } from 'react'

// Split from WalletProviders.jsx so that file only exports components (React fast refresh).
export const WalletContext = createContext(null)

export function useWallet() {
  const ctx = useContext(WalletContext)
  if (!ctx) throw new Error('useWallet must be used inside <WalletProviders>.')
  return ctx
}
