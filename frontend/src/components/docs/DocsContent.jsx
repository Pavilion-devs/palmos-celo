import {
  Section,
  SubHeading,
  Callout,
  CodeBlock,
  DocTable,
  Code,
} from './docsPrimitives'

const B = ({ children }) => (
  <strong className="font-medium text-white/90">{children}</strong>
)
const UL = ({ children }) => (
  <ul className="space-y-2 pl-5 list-disc marker:text-lime/40">{children}</ul>
)

const ARCH_DIAGRAM = `  AI agent (Claude Code, Codex, any MCP client, plain Node)
        │  signs every call with its Self Agent ID key
        ▼
  PalmOS SDK ─► Self gate ─► PalmOS policy ─► approval queue (if needed)
                  │ unverified → 401          │ over limit → denied
                  │ per-human budget → 402    ▼
                  │                 Altana executor (session key)
                  │                           │ client.execute / fetchWithX402
                  ▼                           ▼
             turned-away log        Celo mainnet ── cap · allowlist · expiry enforced on-chain
                                              │ over cap / revoked → reverts
                                              ▼
                               tagged tx (ERC-8021) · ERC-8004 identity · audit trail`

export default function DocsContent() {
  return (
    <div className="docs-content">
      {/* 1 — Overview */}
      <Section id="overview" eyebrow="Getting started" title="Overview">
        <p>
          <B>Governance for agentic wallets, on Celo.</B> PalmOS lets an AI
          agent pay for what its job needs, in stablecoins, but only within
          limits two layers enforce: PalmOS policy and approvals, and an Altana
          session key the chain itself checks. And only if a real, verified
          human stands behind the agent.
        </p>

        <SubHeading id="the-problem">The problem</SubHeading>
        <p>
          Giving an agent a wallet is easy. <i>Trusting what it does with the
          money</i> is the hard part: an agent with funds is one bad decision
          away from draining them, anyone can spin up a thousand agent keys,
          and there is rarely a neutral record of what happened.
        </p>

        <SubHeading id="what-palmos-does">What PalmOS does</SubHeading>
        <UL>
          <li>
            <B>Limits the chain enforces.</B> The owner grants each agent an
            Altana session key with a spend cap, a contract allowlist and an
            expiry. Anything outside it reverts on Celo, and one transaction
            revokes it.
          </li>
          <li>
            <B>Policy and approvals on top.</B> Per-transaction limits,
            allowlisted payees and vendors, and a human approval queue for
            larger moves.
          </li>
          <li>
            <B>Only human-backed agents.</B> Agents sign every call with a Self
            Agent ID. Unverified agents are turned away, and limits are per
            human: every agent from one passport shares one budget.
          </li>
          <li>
            <B>Keys stay with the owner.</B> The owner&apos;s admin key is a
            passkey on their device. PalmOS only holds the capped session key.
          </li>
        </UL>

        <SubHeading id="the-one-liner">The one-liner</SubHeading>
        <Callout title="In one sentence">
          Self proves who is behind the agent, Altana enforces what it can
          spend on-chain, and PalmOS runs the approvals and keeps the audit trail.
        </Callout>
      </Section>

      {/* 2 — Architecture */}
      <Section id="architecture" eyebrow="Getting started" title="Architecture: two layers of limits">
        <CodeBlock title="sign → gate → govern → settle → record" code={ARCH_DIAGRAM} copy={false} />
        <DocTable
          head={['Layer', 'Enforced by', 'If PalmOS’s server were compromised']}
          rows={[
            ['Outer (hard)', 'Altana session key on Celo: cap, allowlist, expiry, revoke', 'At most the session cap, until it expires or is revoked'],
            ['Inner (soft)', 'PalmOS policy engine + approval queue', '—'],
            ['Identity', 'Self Agent ID (human-backed, per-human limits)', '—'],
          ]}
        />
      </Section>

      {/* 3 — Core concepts */}
      <Section id="concepts" eyebrow="Concepts" title="Core concepts">
        <DocTable
          head={['Term', 'Meaning']}
          rows={[
            [<B key="b">Owner</B>, 'The person who controls the money. Holds the Altana admin key as a passkey.'],
            [<B key="b">Agent</B>, 'Any AI agent. Reaches PalmOS with a PalmOS credential plus a Self Agent ID signature.'],
            [<B key="b">Altana wallet</B>, 'The owner’s smart wallet on Celo (EIP-7702). The agent acts from it.'],
            [<B key="b">Session key</B>, 'A delegated key with a spend cap, allowlist and expiry, checked on-chain. PalmOS holds it, encrypted.'],
            [<B key="b">Human (nullifier)</B>, 'Self’s anonymous ID for one passport. Every agent of the same human shares one budget.'],
            [<B key="b">Attribution tag</B>, 'An ERC-8021 code appended to every transaction so on-chain activity is credited.'],
          ]}
        />
      </Section>

      {/* 4 — Governance flow */}
      <Section id="governance" eyebrow="Concepts" title="The governance flow">
        <UL>
          <li><B>Signed request.</B> No valid Self Agent ID signature → <Code>401 self_agent_required</Code>, logged under Activity → Turned away.</li>
          <li><B>Per-human budget.</B> Over the shared daily budget → <Code>402 human_budget_exceeded</Code>.</li>
          <li><B>Policy.</B> Off-policy or over the per-transaction limit → denied, nothing moves.</li>
          <li><B>Approval.</B> Above the auto-approve threshold → waits for the owner in Approvals.</li>
          <li><B>Settlement.</B> Sent through the Altana session. Over the cap, expired or revoked → stopped (<Code>altana.*</Code>), never reported as success.</li>
        </UL>
      </Section>

      {/* 5 — Altana */}
      <Section id="altana" eyebrow="Integrations" title="Altana smart agentic wallets">
        <SubHeading id="altana-session">Session keys</SubHeading>
        <p>
          Each agent acts through an Altana session key: a per-token spend cap
          per period, a contract allowlist (by default only{' '}
          <Code>USDC.transfer</Code>) and an expiry. The grant is recorded in
          the Altana Keystore on Celo, readable by anyone.
        </p>
        <SubHeading id="altana-grant">Grant and revoke</SubHeading>
        <UL>
          <li>Open the agent’s wallet page → <B>On-chain session</B>.</li>
          <li>Set the cap and expiry → <B>Grant with passkey</B>. The first time, this creates the owner’s Altana wallet.</li>
          <li>PalmOS generates the session key; the browser grants only its public half, so PalmOS keeps the private half and never sees the passkey.</li>
          <li><B>Revoke session</B> sends one transaction. PalmOS stops using the key immediately.</li>
        </UL>
        <Callout variant="warn" title="Funding">
          Fund the owner wallet address shown in the panel with CELO and USDC
          on Celo mainnet. The first grant pays a one-time Keystore registration
          fee in CELO; relay fees after that are paid in USDC from the cap.
        </Callout>
        <SubHeading id="altana-x402">Paying over x402</SubHeading>
        <p>
          Agents buy Celo x402 services straight from the Altana wallet with{' '}
          <Code>fetchWithX402</Code>, inside the session’s cap. PalmOS also
          hosts its own paid route, <Code>/x402/celo/market-brief</Code>,
          settled by Celo’s native facilitator.
        </p>
      </Section>

      {/* 6 — Self */}
      <Section id="self" eyebrow="Integrations" title="Self Agent ID">
        <SubHeading id="self-gate">Human-backed agents only</SubHeading>
        <p>
          Every SDK call is checked against the Self registry on Celo mainnet
          before PalmOS serves it. The first verified Self agent is bound to the
          PalmOS agent; a different Self agent using the same credential is
          refused. If the registry can’t be read, nobody is served.
        </p>
        <SubHeading id="self-budget">Per-human limits</SubHeading>
        <p>
          Spending is counted per human (Self nullifier), so two agents
          registered with the same passport share one daily budget (
          <Code>SELF_HUMAN_DAILY_BUDGET_USD</Code>, default 5).
        </p>
        <SubHeading id="self-register">Register an agent</SubHeading>
        <CodeBlock title="scan the QR with the Self app" code={`npm run self:register            # first agent  → AGENT_SELF_PRIVATE_KEY
npm run self:register -- --second # second agent, same human → AGENT_SELF_PRIVATE_KEY_2`} />
      </Section>

      {/* 7 — Policy reference */}
      <Section id="policy" eyebrow="Reference" title="Policy reference">
        <DocTable
          head={['Field', 'Meaning']}
          rows={[
            [<Code key="c">allowedAssets</Code>, <>Assets the agent may move (Celo agents: <Code>{'["USDC","USDT"]'}</Code>).</>],
            [<Code key="c">allowedChains</Code>, <>Settlement chains (<Code>{'["celo","eip155:42220"]'}</Code>).</>],
            [<Code key="c">maxPerTransaction</Code>, 'Hard cap per action; above it → denied.'],
            [<Code key="c">autoApproveUnder</Code>, 'Below this, settles on its own; above it (under the cap) → approval.'],
            [<Code key="c">transferPolicy.allowedRecipients</Code>, 'Payees the agent may pay (0x addresses on Celo).'],
            [<Code key="c">allowedVendors</Code>, 'Paid services the agent may buy (e.g. palmos_celo_data).'],
          ]}
        />
        <p>The Altana session’s on-chain cap applies on top of all of these.</p>
      </Section>

      {/* 8 — Connecting an agent */}
      <Section id="connect" eyebrow="Reference" title="Connecting an agent">
        <SubHeading id="connect-cli">A. CLI</SubHeading>
        <CodeBlock title="connect" code={`npx @getpalmos/agent connect`} />
        <SubHeading id="connect-http">B. HTTP SDK</SubHeading>
        <CodeBlock
          title="SDK endpoints"
          code={`GET  /api/sdk/v1/tools            # governed tools + schemas
POST /api/sdk/v1/tools/:toolName  # e.g. request_paid_service, request_asset_transfer, get_session
# headers: Authorization: Bearer palmos_…  +  x-self-agent-* (Self Agent ID signature)`}
        />
        <SubHeading id="connect-mcp">C. MCP (Claude Code, Codex)</SubHeading>
        <CodeBlock
          title=".mcp.json"
          code={`{
  "mcpServers": {
    "palmos": {
      "command": "npx",
      "args": ["-y", "@getpalmos/mcp"],
      "env": {
        "PALMOS_AGENT_TOKEN": "palmos_...",
        "AGENT_SELF_PRIVATE_KEY": "0x...  (signs every call with your Self Agent ID)"
      }
    }
  }
}`}
        />
      </Section>

      {/* 9 — Running PalmOS */}
      <Section id="running" eyebrow="Reference" title="Running PalmOS">
        <p>
          <Code>{'npm start → node --import tsx src/server/dashboardApi.ts'}</Code> (Node 22+).
        </p>
        <DocTable
          head={['Var', 'Effect']}
          rows={[
            [<Code key="c">LOOPS_ATTRIBUTION_CODE</Code>, 'Attribution tag on every Celo transaction. Set it before the first transaction.'],
            [<Code key="c">ALTANA_SESSION_SECRET_KEY</Code>, 'Encrypts stored session keys (32-byte hex). Required.'],
            [<Code key="c">X402_API_KEY</Code>, 'Celo facilitator key (created at x402.celo.org) for PalmOS’s own paid route.'],
            [<Code key="c">REQUIRE_SELF_AGENT_ID</Code>, <><Code>1</Code> = every agent must present a Self Agent ID.</>],
            [<Code key="c">CELO_RPC_URL</Code>, 'Celo mainnet RPC (default forno.celo.org).'],
          ]}
        />
      </Section>

      {/* 10 — Custody & security */}
      <Section id="custody" eyebrow="Security" title="Custody & security">
        <UL>
          <li><B>The owner keeps the admin key</B> as a passkey; PalmOS never receives it.</li>
          <li><B>PalmOS holds only session keys</B>, encrypted at rest, and only ever the ones the owner granted.</li>
          <li><B>Worst case is bounded on-chain</B> by the session cap and expiry, and revocation is one transaction.</li>
        </UL>
      </Section>

      {/* 11 — Verifiability */}
      <Section id="verifiability" eyebrow="Security" title="Verifiability">
        <UL>
          <li><B>Transactions</B> link to Celoscan and carry the ERC-8021 attribution tag.</li>
          <li><B>Session grants</B> are readable in the Altana Keystore on Celo.</li>
          <li><B>Agent identity</B> is an ERC-8004 NFT on Celo’s Identity Registry, owned by the agent’s Altana wallet.</li>
          <li><B>Human backing</B> is checkable at <Code>agent-api.self.xyz/api/agent/info/42220/&lt;agentId&gt;</Code>.</li>
        </UL>
      </Section>
    </div>
  )
}
