import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchDashboardApi } from '../useDashboardStore'

const POLL_INTERVAL_MS = Number(import.meta.env.VITE_DASHBOARD_POLL_INTERVAL_MS || '3000')

/** Poll a dashboard GET endpoint. `path` null = idle. Mirrors the other dashboard hooks. */
function usePolledApi(path, { intervalMs = POLL_INTERVAL_MS } = {}) {
  const [state, setState] = useState({ status: 'idle', data: null, error: null })
  const inFlight = useRef(false)

  const load = useCallback(async () => {
    if (!path || inFlight.current) return
    inFlight.current = true
    try {
      const response = await fetchDashboardApi(path, { cache: 'no-store' })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.message || payload?.error || `Request failed (${response.status})`)
      }
      setState({ status: 'ready', data: payload, error: null })
    } catch (error) {
      setState((prev) => ({ status: 'error', data: prev.data, error: error instanceof Error ? error.message : 'Request failed' }))
    } finally {
      inFlight.current = false
    }
  }, [path])

  useEffect(() => {
    if (!path) return undefined
    void load()
    const id = setInterval(() => void load(), intervalMs)
    return () => clearInterval(id)
  }, [path, intervalMs, load])

  return { ...state, refresh: load }
}

/** POST JSON to the dashboard API (origin-checked; idempotency key per call). */
export async function postDashboardJson(path, body = {}) {
  const response = await fetchDashboardApi(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify(body),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || payload?.ok === false) {
    throw new Error(payload?.message || payload?.error || `Request failed (${response.status})`)
  }
  return payload
}

/** Altana settings for the browser (chain, attribution codes, dev grant on/off). */
export function useAltanaConfig() {
  const { data, status } = usePolledApi('/api/dashboard/altana/config', { intervalMs: 60_000 })
  return { config: data, status }
}

/** The agent's Altana session (caps, allowlist, expiry, revoke state). */
export function useAgentSession(agentId) {
  const path = agentId ? `/api/dashboard/agents/${encodeURIComponent(agentId)}/session` : null
  const { data, status, error, refresh } = usePolledApi(path)
  return { session: data?.session ?? null, caps: data?.caps ?? [], status, error, refresh }
}

/** Self Agent ID + ERC-8004 identity of one agent. Polled slowly: Self's API is rate-limited. */
export function useAgentIdentity(agentId) {
  const path = agentId ? `/api/dashboard/agents/${encodeURIComponent(agentId)}/identity` : null
  const { data, status, refresh } = usePolledApi(path, { intervalMs: 30_000 })
  return { identity: data?.identity ?? null, status, refresh }
}

/** Agents turned away by the Self gate, plus per-human budget hits (newest first). */
export function useSelfGateEvents(limit = 20) {
  const { data, status } = usePolledApi(`/api/dashboard/self/events?limit=${limit}`)
  return { events: data?.events ?? [], status }
}
