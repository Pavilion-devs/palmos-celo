/**
 * Register an agent with Self Agent ID on Celo mainnet (real passport), then save its key.
 * This is the one step only a human can do: scan the QR with the Self app.
 *
 *   npm run self:register                      # wallet-free agent → AGENT_SELF_PRIVATE_KEY
 *   npm run self:register -- --second          # a 2nd agent for the same human → AGENT_SELF_PRIVATE_KEY_2
 *   npm run self:register -- --human 0xYourWallet   # 'linked' mode: the agent NFT is owned by your wallet
 *
 * Prints the QR link, waits (up to 30 min) for the scan, exports the agent key (export window is
 * 30 min after completion) and appends it to .env (gitignored). The key is never printed.
 * Judges check the result at GET https://agent-api.self.xyz/api/agent/info/42220/<agentId>.
 */
import { appendFileSync, readFileSync } from 'fs'
import { requestRegistration } from '@selfxyz/agent-sdk'

const args = process.argv.slice(2)
const second = args.includes('--second')
const humanIdx = args.indexOf('--human')
const humanAddress = humanIdx >= 0 ? args[humanIdx + 1] : undefined
const envName = second ? 'AGENT_SELF_PRIVATE_KEY_2' : 'AGENT_SELF_PRIVATE_KEY'
const network = process.env.SELF_NETWORK === 'testnet' ? 'testnet' : 'mainnet'

async function main() {
  const existing = readFileSync('.env', 'utf8')
  if (new RegExp(`^${envName}=0x[0-9a-fA-F]{64}\\s*$`, 'm').test(existing)) {
    throw new Error(`${envName} is already set in .env. Remove it first if you want a new agent.`)
  }
  if (humanAddress && !/^0x[0-9a-fA-F]{40}$/.test(humanAddress)) {
    throw new Error('--human must be a 0x wallet address')
  }

  const session = await requestRegistration({
    mode: humanAddress ? 'linked' : 'wallet-free',
    network,
    ...(humanAddress ? { humanAddress } : {}),
  })
  console.log(`\nSelf Agent ID registration (${network}, ${humanAddress ? 'linked' : 'wallet-free'})`)
  console.log('Agent address :', session.agentAddress)
  console.log('Scan this QR with the Self app (passport):')
  console.log('  ', session.scanUrl)
  console.log('Or open on your phone:')
  console.log('  ', session.deepLink)
  for (const line of session.humanInstructions ?? []) console.log(' -', line)
  console.log(`\nWaiting for the scan (expires ${session.expiresAt})…`)

  const result = await session.waitForCompletion()
  const privateKey = await session.exportKey()
  appendFileSync('.env', `\n# Self Agent ID #${result.agentId} (${network}), registered by scripts/self-register.ts\n${envName}=${privateKey}\n`)
  console.log(`\nRegistered: Self agent #${result.agentId} at ${result.agentAddress}`)
  console.log(`Saved the agent key to .env as ${envName} (not printed).`)
  console.log(`Judges' check: https://agent-api.self.xyz/api/agent/info/${network === 'mainnet' ? 42220 : 11142220}/${result.agentId}`)
}

main().catch((err) => {
  console.error('\nSelf registration failed:', err?.message ?? err)
  process.exit(1)
})
