import { UserX, Wallet } from 'lucide-react'
import { useSelfGateEvents } from '../../hooks/useCeloAgent'

// Agents the Self Agent ID gate turned away (no human behind them, bad signature, a stolen
// credential) and per-human budget hits. Same row language as the Operations list.

const REASON_LABEL = {
  missing_signature: 'No Self Agent ID signature',
  not_verified: 'No verified human behind this agent',
  invalid_signature: 'Invalid or replayed signature',
  self_agent_mismatch: 'Credential used by a different Self agent',
  rate_limited: 'Rate limited',
  registry_unavailable: 'Self registry unreachable (failed closed)',
  human_budget_exceeded: 'Per-human daily budget reached',
}

function shortHex(value) {
  return value && value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value || 'unknown agent'
}

function formatTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function TurnedAwayCard({ limit = 8 }) {
  const { events } = useSelfGateEvents(limit)
  if (!events.length) {
    return null
  }
  return (
    <section className="rounded-3xl bg-panel p-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">Turned away</h2>
        <p className="font-mono text-xs text-muted-foreground">
          Only agents backed by a verified human (Self Agent ID) are served · limits are per human
        </p>
      </div>
      <div className="mt-4 flex flex-col">
        {events.map((e, i) => {
          const budget = e.outcome === 'budget_exceeded'
          const Icon = budget ? Wallet : UserX
          return (
            <div key={`${e.at}-${i}`} className={`flex items-center gap-4 py-3 ${i !== 0 ? 'border-t border-hairline' : ''}`}>
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-panel-2 text-foreground">
                <Icon className="size-5" strokeWidth={2} aria-hidden="true" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold text-foreground">
                  {REASON_LABEL[e.reason] ?? (budget ? 'Budget reached' : 'Agent turned away')}
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {shortHex(e.agentAddress)}
                  {e.selfAgentId ? ` · Self #${e.selfAgentId}` : ''}
                  {e.palmosAgentId ? ` · ${e.palmosAgentId}` : ''}
                </span>
              </div>
              <span
                className={`hidden shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium sm:inline-flex ${
                  budget ? 'bg-pending/15 text-pending' : 'bg-blocked/15 text-blocked'
                }`}
              >
                <span className="size-1.5 rounded-full bg-current" />
                {budget ? '402' : '401'}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{formatTime(e.at)}</span>
            </div>
          )
        })}
      </div>
    </section>
  )
}
