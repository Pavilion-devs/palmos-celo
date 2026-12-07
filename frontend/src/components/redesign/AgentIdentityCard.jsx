import { Fingerprint, ExternalLink, UserCheck, UserX, ShieldCheck } from 'lucide-react'

function shortHex(value, tail = 4) {
  if (!value || typeof value !== 'string') return ''
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-tail)}` : value
}

function DetailRow({ label, value, href }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <span className="text-xs uppercase tracking-wide text-muted-foreground">{label}</span>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-mono text-sm text-foreground transition-colors hover:text-lime"
        >
          {value}
          <ExternalLink className="size-3" strokeWidth={2} aria-hidden="true" />
        </a>
      ) : (
        <span className="font-mono text-sm text-foreground">{value}</span>
      )}
    </div>
  )
}

function Chip({ icon: Icon, tone = 'neutral', children }) {
  const tones = {
    good: 'bg-lime/15 text-lime',
    warn: 'bg-pending/15 text-pending',
    neutral: 'bg-panel-2 text-foreground',
  }
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs ${tones[tone]}`}>
      {Icon ? <Icon className="size-3.5" strokeWidth={2} aria-hidden="true" /> : null}
      {children}
    </span>
  )
}

/**
 * The agent's identity on Celo: ERC-8004 (on-chain agent identity NFT) and Self Agent ID (proof a
 * real, unique human stands behind it). Renders only once there is something to show.
 */
export function AgentIdentityCard({ agentName, identity, explorerUrl = 'https://celoscan.io' }) {
  if (!identity) {
    return null
  }
  const explorer = explorerUrl.replace(/\/$/, '')
  const self = identity.self ?? {}
  const bound = self.bound
  const live = self.live
  const erc8004 = identity.erc8004
  const wallet = identity.wallet
  const humanBacked = Boolean(bound) && live?.isVerified !== false

  if (!bound && !erc8004 && !wallet) {
    return null
  }

  return (
    <section className="flex flex-col rounded-3xl bg-panel p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-panel-2 text-lime">
            <Fingerprint className="size-5" strokeWidth={2} aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-foreground">
              {agentName ?? 'Agent'} identity
            </h2>
            <p className="text-xs text-muted-foreground">ERC-8004 · Self Agent ID · Celo</p>
          </div>
        </div>
        {erc8004?.agentId && (
          <a
            href={erc8004.explorerUrl}
            target="_blank"
            rel="noreferrer"
            title="View the ERC-8004 identity NFT on Celoscan"
            className="inline-flex items-center gap-1.5 rounded-full bg-lime/10 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-lime transition-colors hover:bg-lime/20"
          >
            NFT #{erc8004.agentId}
            <ExternalLink className="size-3.5" strokeWidth={2} aria-hidden="true" />
          </a>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {humanBacked ? (
          <Chip icon={UserCheck} tone="good">Human-backed · Self #{bound.selfAgentId}</Chip>
        ) : (
          <Chip icon={UserX} tone="warn">No Self Agent ID yet</Chip>
        )}
        {self.required ? <Chip icon={ShieldCheck}>Only human-backed agents served</Chip> : null}
        {erc8004 && !erc8004.ownedByAgentWallet ? <Chip tone="warn">ERC-8004 owner ≠ agent wallet</Chip> : null}
      </div>

      <div className="mt-4 divide-y divide-hairline border-t border-hairline">
        {bound && (
          <DetailRow label="Self agent" value={`#${bound.selfAgentId} · ${shortHex(bound.agentAddress)}`} href={self.judgeCheckUrl ?? undefined} />
        )}
        {(live?.proofExpiresAt || bound?.proofExpiresAt) && (
          <DetailRow label="Proof valid until" value={String(live?.proofExpiresAt || bound?.proofExpiresAt).slice(0, 10)} />
        )}
        {self.humanDailyBudgetUsd && (
          <DetailRow label="Per-human budget" value={`$${self.humanDailyBudgetUsd} / day, shared`} />
        )}
        {wallet?.address && (
          <DetailRow label="Agent wallet (Altana)" value={shortHex(wallet.address)} href={`${explorer}/address/${wallet.address}`} />
        )}
        {erc8004?.owner && (
          <DetailRow label="ERC-8004 owner" value={shortHex(erc8004.owner)} href={`${explorer}/address/${erc8004.owner}`} />
        )}
      </div>
    </section>
  )
}
