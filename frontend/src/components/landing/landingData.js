/**
 * Landing copy + structured content for the dark/lime PalmOS landing page.
 * Adapted from the editorial template's `lib/data.ts`, rewritten for PalmOS:
 * governed agent wallets on Celo (Altana session keys, Self Agent ID, x402, ERC-8004).
 */

export const WAITLIST_URL = 'https://tally.so/r/aQva1q'
export const DEMO_URL =
  'https://x.com/palmos_xyz/status/2066643994382078450'
export const CONSOLE_URL = '/dashboard'

export const navLinks = [
  { label: 'How it works', href: '#how-it-works' },
  { label: 'Capabilities', href: '#capabilities' },
  { label: 'Why PalmOS', href: '#why' },
  { label: 'Docs', href: '/docs' },
]

/** Four-step product flow shown in the 2×2 "How it works" grid. */
export const steps = [
  {
    step: 'Step 01',
    title: 'Provision a wallet',
    description:
      'Create an Altana smart wallet on Celo secured by your passkey. You keep the admin key; the agent only ever gets a scoped session key.',
  },
  {
    step: 'Step 02',
    title: 'Set the policy',
    description:
      'Grant a session with a spend cap, a contract allowlist and an expiry — enforced on-chain — then layer PalmOS limits and approvals on top.',
  },
  {
    step: 'Step 03',
    title: 'Agent executes',
    description:
      'Human-backed agents (Self Agent ID) pay for what the job needs over x402 and move stablecoins — inside both your policy and the on-chain cap.',
  },
  {
    step: 'Step 04',
    title: 'Govern & audit',
    description:
      'Sensitive moves escalate to you. Every outcome — settled, blocked, or stopped on-chain — is tagged and verifiable. Revoke in one transaction.',
  },
]

/** Settlement targets rendered in the Step 04 visual. */
export const settlementRails = [
  { name: 'Celo · USDC / USD₮', note: 'Primary settlement rail', primary: true },
  { name: 'x402', note: 'Pay-per-request, Celo facilitator', primary: false },
  { name: 'ERC-8004', note: 'On-chain agent identity', primary: false },
]

/** Capability cards (replaces the template's prompt library). */
export const capabilities = [
  {
    index: '01',
    category: 'Payments',
    title: 'Governed payments',
    description:
      'Agents pay in USDC on Celo within policy. Spend caps, vendor allowlists and per-call limits are checked before anything leaves the wallet.',
    icon: 'Wallet',
    badge: null,
  },
  {
    index: '02',
    category: 'Self Agent ID',
    title: 'Human-backed agents',
    description:
      'Only agents a real, unique person stands behind are served. Limits are per human: every agent from one passport shares one budget.',
    icon: 'BadgeCheck',
    badge: null,
  },
  {
    index: '03',
    category: 'x402',
    title: 'Pay per request',
    description:
      'Agents buy data and compute over x402 on Celo, straight from their Altana wallet — every payment checked against the session\'s on-chain cap.',
    icon: 'Repeat',
    badge: 'New',
  },
  {
    index: '04',
    category: 'Insight',
    title: 'Portfolio intelligence',
    description:
      'Agents read balances, positions, and on-chain flow before acting — every decision grounded in live, verifiable wallet state.',
    icon: 'LineChart',
    badge: null,
  },
  {
    index: '05',
    category: 'ERC-8004',
    title: 'On-chain identity',
    description:
      'Every agent wallet is registered on Celo\'s ERC-8004 registry, and every transaction carries an attribution tag. Provable, end to end.',
    icon: 'BadgeCheck',
    badge: null,
  },
  {
    index: '06',
    category: 'Controls',
    title: 'Policy controls',
    description:
      'Set limits, escalation thresholds, and approval rules in a live editor. Sensitive moves route to you for sign-off.',
    icon: 'SlidersHorizontal',
    badge: null,
  },
]

/** "Why PalmOS" differentiation bento (4 cards). */
export const features = [
  {
    icon: 'Lock',
    title: 'Non-custodial by design',
    description:
      'Your passkey holds the admin key; agents get a capped, expiring Altana session key — and one transaction revokes it.',
  },
  {
    icon: 'SlidersHorizontal',
    title: 'Structured policies',
    description:
      'Spend caps, vendor allowlists, and per-call limits expressed as enforceable rules the runtime checks on every action — not vibes.',
  },
  {
    icon: 'ScrollText',
    title: 'Full audit trail',
    description:
      'Every action, approval, and block is written on-chain. Provable accountability for autonomous agents, end to end.',
  },
  {
    icon: 'Zap',
    title: 'Real settlement',
    description:
      'Live settlement on Celo mainnet in stablecoins. Propose, approve, settle — and the chain enforces the ceiling.',
  },
]

/** Trust strip: built-with rails + headline stats (replaces testimonials). */
export const builtWith = [
  'Celo',
  'Altana',
  'Self',
  'x402',
  'ERC-8004',
  'USDC',
  'XMTP',
]

export const stats = [
  { value: '0', label: 'Raw keys exposed to agents' },
  { value: '2', label: 'Layers of limits: policy + chain' },
  { value: '100%', label: 'Decisions written on-chain' },
  { value: '24/7', label: 'Autonomous, always governed' },
]
