import { useState } from 'react'
import { ExternalLink, Fingerprint, KeyRound, ShieldOff, TimerReset } from 'lucide-react'
import { postDashboardJson, useAgentSession, useAltanaConfig } from '../../hooks/useCeloAgent'
import {
  createOwnerWallet,
  grantSessionWithPasskey,
  rememberedOwnerWallet,
  revokeSessionWithPasskey,
  unlockOwnerWallet,
} from '../../lib/altanaOwner'

// The agent's on-chain authority: an Altana session key the OWNER grants with their passkey.
// Spend cap + contract allowlist + expiry are enforced by the chain; one click revokes it.
// Visual language follows the Rails card on this page (panel, hairline rows, mono values).

const badge = {
  active: 'bg-lime/15 text-lime',
  prepared: 'bg-pending/15 text-pending',
  expired: 'bg-pending/15 text-pending',
  revoked: 'bg-blocked/15 text-blocked',
  none: 'bg-panel-2 text-muted-foreground',
}

function shortHex(value) {
  return value && value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value || '—'
}

function formatCountdown(seconds) {
  if (seconds == null) return '—'
  if (seconds <= 0) return 'expired'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`
}

function describeCall(call) {
  if (call.signature && call.to) return `${call.signature.split('(')[0]} on ${shortHex(call.to)}`
  if (call.signature) return call.signature.split('(')[0]
  return `any call to ${shortHex(call.to)}`
}

function Row({ label, children, first }) {
  return (
    <div className={`flex items-center justify-between gap-4 py-3 ${first ? '' : 'border-t border-hairline'}`}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-right font-mono text-sm text-foreground">{children}</dd>
    </div>
  )
}

function TxLink({ href, label }) {
  if (!href) return '—'
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 transition-colors hover:text-lime">
      {label}
      <ExternalLink className="size-3" strokeWidth={2} aria-hidden="true" />
    </a>
  )
}

export function SessionPanel({ agentId }) {
  const { config } = useAltanaConfig()
  const { session, caps, refresh } = useAgentSession(agentId)
  const [owner, setOwner] = useState(null) // { address, signer } once the passkey is unlocked
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [capUsdc, setCapUsdc] = useState('5')
  const [expiryDays, setExpiryDays] = useState('7')

  const status = session?.status ?? 'none'
  const remembered = owner?.address ?? rememberedOwnerWallet()
  const explorer = (config?.explorerUrl || 'https://celoscan.io').replace(/\/$/, '')

  async function run(label, fn) {
    setBusy(label)
    setError('')
    try {
      await fn()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  async function ensureOwner() {
    if (owner) return owner
    const unlocked = remembered ? await unlockOwnerWallet(config) : await createOwnerWallet(config)
    setOwner(unlocked)
    return unlocked
  }

  const grantWithPasskey = () =>
    run('Granting with your passkey…', async () => {
      const unlocked = await ensureOwner()
      const { prepared } = await postDashboardJson(`/api/dashboard/agents/${encodeURIComponent(agentId)}/session/prepare`)
      const granted = await grantSessionWithPasskey({ config, owner: unlocked, prepared, capUsdc, expiryDays })
      await postDashboardJson(`/api/dashboard/agents/${encodeURIComponent(agentId)}/session/activate`, granted)
    })

  const revokeWithPasskey = () =>
    run('Revoking on-chain…', async () => {
      const unlocked = await ensureOwner()
      const { revokeTx } = await revokeSessionWithPasskey({ config, owner: unlocked, sessionPublicKey: session.sessionPublicKey })
      await postDashboardJson(`/api/dashboard/agents/${encodeURIComponent(agentId)}/session/revoked`, { revokeTx })
    })

  const devGrant = () =>
    run('Granting (dev key)…', () =>
      postDashboardJson(`/api/dashboard/agents/${encodeURIComponent(agentId)}/session/dev-grant`, {
        spend: [{ token: 'USDC', limit: capUsdc, period: 'day' }],
        expirySeconds: Math.round(Number(expiryDays) * 86400),
        x402Tokens: ['USDC'],
      }),
    )

  const devRevoke = () =>
    run('Revoking (dev key)…', () => postDashboardJson(`/api/dashboard/agents/${encodeURIComponent(agentId)}/session/dev-revoke`))

  if (config && config.enabled === false) {
    return (
      <section className="rounded-3xl bg-panel p-6">
        <h3 className="text-lg font-semibold tracking-tight text-foreground">On-chain session</h3>
        <p className="mt-3 text-sm text-muted-foreground">
          Altana is not configured on this server (set ALTANA_SESSION_SECRET_KEY).
        </p>
      </section>
    )
  }

  const canGrant = status !== 'active'
  const devEnabled = Boolean(config?.devGrantEnabled)

  return (
    <section className="rounded-3xl bg-panel p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-panel-2 text-lime">
            <KeyRound className="size-5" strokeWidth={2} aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-foreground">On-chain session</h3>
            <p className="text-xs text-muted-foreground">Altana smart wallet · Celo · limits enforced by the chain</p>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium capitalize ${badge[status] ?? badge.none}`}>
          <span className="size-1.5 rounded-full bg-current" />
          {status === 'none' ? 'No session' : status}
        </span>
      </div>

      {config && !config.attributionReady ? (
        <div className="mt-4 rounded-[var(--radius-sm)] border border-pending/30 bg-pending/10 px-3 py-2 text-xs text-pending">
          Hackathon attribution code is not set (LOOPS_ATTRIBUTION_CODE). Transactions sent now can never be credited.
        </div>
      ) : null}

      <dl className="mt-4 flex flex-col">
        <Row label="Owner wallet (passkey)" first>
          {remembered ? (
            <TxLink href={`${explorer}/address/${remembered}`} label={shortHex(remembered)} />
          ) : (
            <span className="text-muted-foreground">not created yet</span>
          )}
        </Row>
        {session?.walletAddress ? (
          <Row label="Agent acts from">
            <TxLink href={`${explorer}/address/${session.walletAddress}`} label={shortHex(session.walletAddress)} />
          </Row>
        ) : null}
        {status === 'active' || status === 'expired' || status === 'revoked' ? (
          <>
            <Row label="Spend cap">{caps.join(' · ') || '—'}</Row>
            <Row label="Allowed calls">{(session?.calls ?? []).map(describeCall).join(' · ') || 'any (no allowlist)'}</Row>
            <Row label="Expires in">{status === 'revoked' ? '—' : formatCountdown(session?.secondsLeft)}</Row>
            <Row label="Session key">{shortHex(session?.sessionAddress)}</Row>
            <Row label="Granted">
              <TxLink href={session?.explorer?.grantTx} label={shortHex(session?.grantTx)} />
            </Row>
            {status === 'revoked' ? (
              <Row label="Revoked">
                <TxLink href={session?.explorer?.revokeTx} label={shortHex(session?.revokeTx)} />
              </Row>
            ) : null}
          </>
        ) : null}
      </dl>

      {canGrant ? (
        <div className="mt-4 flex flex-col gap-3 border-t border-hairline pt-4">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs uppercase tracking-wide text-muted-foreground">Cap (USDC / day)</span>
              <input
                value={capUsdc}
                onChange={(e) => setCapUsdc(e.target.value)}
                inputMode="decimal"
                className="rounded-[var(--radius-sm)] border border-hairline bg-panel-2 px-3 py-2 font-mono text-sm text-foreground outline-none focus:border-lime/40"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs uppercase tracking-wide text-muted-foreground">Expires after (days)</span>
              <input
                value={expiryDays}
                onChange={(e) => setExpiryDays(e.target.value)}
                inputMode="decimal"
                className="rounded-[var(--radius-sm)] border border-hairline bg-panel-2 px-3 py-2 font-mono text-sm text-foreground outline-none focus:border-lime/40"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void grantWithPasskey()}
              disabled={Boolean(busy) || !config}
              className="inline-flex items-center gap-1.5 rounded-full bg-lime px-4 py-2 text-sm font-semibold text-primary-foreground transition-transform hover:-translate-y-0.5 disabled:cursor-wait disabled:opacity-60"
            >
              <Fingerprint className="size-4" strokeWidth={2} aria-hidden="true" />
              {remembered ? 'Grant with passkey' : 'Create wallet + grant'}
            </button>
            {devEnabled ? (
              <button
                type="button"
                onClick={() => void devGrant()}
                disabled={Boolean(busy)}
                className="inline-flex items-center gap-1.5 rounded-full bg-panel-2 px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-panel-2/70 disabled:opacity-60"
              >
                <TimerReset className="size-4" strokeWidth={2} aria-hidden="true" /> Dev grant
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
          <button
            type="button"
            onClick={() => void revokeWithPasskey()}
            disabled={Boolean(busy)}
            className="inline-flex items-center gap-1.5 rounded-full bg-blocked/15 px-4 py-2 text-sm font-semibold text-blocked transition-colors hover:bg-blocked/25 disabled:cursor-wait disabled:opacity-60"
          >
            <ShieldOff className="size-4" strokeWidth={2} aria-hidden="true" /> Revoke session
          </button>
          {devEnabled ? (
            <button
              type="button"
              onClick={() => void devRevoke()}
              disabled={Boolean(busy)}
              className="inline-flex items-center gap-1.5 rounded-full bg-panel-2 px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-panel-2/70 disabled:opacity-60"
            >
              Dev revoke
            </button>
          ) : null}
          <span className="text-xs text-muted-foreground">One transaction. The agent is stopped at once.</span>
        </div>
      )}

      {busy ? <p className="mt-3 text-xs text-muted-foreground">{busy}</p> : null}
      {error ? (
        <div className="mt-3 rounded-[var(--radius-sm)] border border-blocked/30 bg-blocked/10 px-3 py-2 text-sm text-blocked">{error}</div>
      ) : null}
    </section>
  )
}
