export * from './config.js'
export * from './outcomes.js'
export * from './sessionVault.js'
export * from './executor.js'

import { readAltanaConfigFromEnv } from './config.js'
import { AltanaExecutor } from './executor.js'
import { FileAltanaSessionVault } from './sessionVault.js'

/** Build the executor from env + the workspace base dir (the same dir the other registries use). */
export function createAltanaExecutorFromEnv(
  baseDir: string,
  env: Record<string, string | undefined> = process.env,
): AltanaExecutor {
  const config = readAltanaConfigFromEnv(env)
  return new AltanaExecutor(config, new FileAltanaSessionVault(baseDir, config.sessionSecretKey))
}
