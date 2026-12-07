export * from './gate.js'
export * from './agentInfo.js'

import {
  FileHumanBudgetLedger,
  FileSelfGateEventLog,
  readSelfGateConfigFromEnv,
  SelfAgentGate,
  type HumanBudgetLedger,
  type SelfGateEventLog,
} from './gate.js'

export type SelfGateBundle = {
  gate: SelfAgentGate
  events: SelfGateEventLog
  budgets: HumanBudgetLedger
}

export function createSelfGateFromEnv(
  baseDir: string,
  env: Record<string, string | undefined> = process.env,
): SelfGateBundle {
  return {
    gate: new SelfAgentGate(readSelfGateConfigFromEnv(env)),
    events: new FileSelfGateEventLog(baseDir),
    budgets: new FileHumanBudgetLedger(baseDir),
  }
}
