/**
 * One vocabulary for "what happened" when PalmOS acts through an Altana session.
 *
 * The chain (via Altana) can stop an agent in two ways: the SDK refuses before sending
 * (it reads the cap/expiry itself), or the relay/account rejects or reverts. PalmOS treats
 * both as `stopped` with a reason, so the dashboard and audit trail show the same thing
 * whichever layer caught it (PLAN.md §8, R1).
 */
import { altanaErrorOf } from '@altananetwork/sdk'

export type AltanaStopReason =
  | 'no_session'
  | 'session_not_active'
  | 'session_revoked'
  | 'session_expired'
  | 'spend_limit_exceeded'
  | 'call_not_permitted'
  | 'insufficient_funds'
  | 'onchain_failed'

export type AltanaExecutionOutcome =
  | { status: 'confirmed'; transactionHash?: `0x${string}`; callsId?: `0x${string}`; feeToken?: string }
  | { status: 'pending'; transactionHash?: `0x${string}`; callsId?: `0x${string}` }
  | {
      status: 'stopped'
      reason: AltanaStopReason
      message: string
      transactionHash?: `0x${string}`
      /** Which layer caught it: the SDK before sending, or the relay/chain. */
      stoppedBy: 'palmos' | 'altana_sdk' | 'chain'
    }
  | { status: 'failed'; message: string; code?: string }

/** PalmOS errorCode written on action requests / paid calls. */
export function altanaErrorCode(outcome: AltanaExecutionOutcome): string | undefined {
  if (outcome.status === 'stopped') return `altana.${outcome.reason}`
  if (outcome.status === 'failed') return outcome.code ? `altana.${outcome.code}` : 'altana.execution_failed'
  return undefined
}

const REASON_BY_ALTANA_CODE: Record<string, AltanaStopReason | undefined> = {
  spend_limit_exceeded: 'spend_limit_exceeded',
  session_expired: 'session_expired',
  call_not_permitted: 'call_not_permitted',
  insufficient_funds: 'insufficient_funds',
}

/** Map anything the Altana SDK throws to an outcome. */
export function outcomeFromAltanaError(error: unknown): AltanaExecutionOutcome {
  const altana = altanaErrorOf(error)
  const message =
    altana?.message ?? (error instanceof Error ? error.message : String(error ?? 'Unknown Altana error'))
  const code = altana?.code ?? (typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : undefined)
  const lowered = message.toLowerCase()

  const reason: AltanaStopReason | undefined =
    (code ? REASON_BY_ALTANA_CODE[code] : undefined) ??
    (lowered.includes('spend_limit') || lowered.includes('spend cap') || lowered.includes('exceeds')
      ? 'spend_limit_exceeded'
      : lowered.includes('revoked')
        ? 'session_revoked'
        : lowered.includes('expired')
          ? 'session_expired'
          : lowered.includes('not permitted') || lowered.includes('not allowed')
            ? 'call_not_permitted'
            : undefined)

  if (reason) {
    return { status: 'stopped', reason, message, stoppedBy: 'altana_sdk' }
  }
  return { status: 'failed', message, ...(code ? { code } : {}) }
}

/** Map an Altana ExecuteResult (FAILED is returned, not thrown). */
export function outcomeFromExecuteResult(result: {
  status: 'PENDING' | 'CONFIRMED' | 'FAILED'
  transactionHash?: `0x${string}`
  callsId?: `0x${string}`
  feeToken?: string
}): AltanaExecutionOutcome {
  if (result.status === 'CONFIRMED') {
    return { status: 'confirmed', transactionHash: result.transactionHash, callsId: result.callsId, feeToken: result.feeToken }
  }
  if (result.status === 'PENDING') {
    return { status: 'pending', transactionHash: result.transactionHash, callsId: result.callsId }
  }
  return {
    status: 'stopped',
    reason: 'onchain_failed',
    message: 'The transaction failed on-chain (the session key\'s limits or the call reverted).',
    transactionHash: result.transactionHash,
    stoppedBy: 'chain',
  }
}
