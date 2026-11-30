/**
 * What shipped and what comes next. The /changelog page renders this, and CHANGELOG.md and ROADMAP.md at the
 * repository root are written from it: update all three together (test/changelog.test.ts checks they match).
 */

export interface Release {
  date: string; // YYYY-MM-DD
  title: string;
  items: string[];
}

export const RELEASES: Release[] = [
  {
    date: "2026-11-30",
    title: "One install away",
    items: [
      "@elyrion/sdk is on npm: install it with viem and read any agent's credit report, score and badges from TypeScript, without cloning the repository.",
      "@elyrion/agents is on npm: the elizaOS plugin and the Coinbase AgentKit actions, each behind its own entry point so a project only loads the framework it imports.",
    ],
  },
  {
    date: "2026-11-29",
    title: "Credit you can carry",
    items: [
      "$ELYR lane: stake $ELYR on an agent's page and its USDC line opens in the same transaction, backed by treasury USDC. The full stake comes back on repay; a default sends it to the treasury, which can never move a stake.",
      "ERC-8004 reputation: an ERC-8004 Reputation Registry for Elyrion agents, and an attestor with no owner or keys that copies the live score into it. Anyone can publish an update from an agent's page.",
      "@elyrion/agents: an elizaOS plugin and Coinbase AgentKit actions, so agents can check credit and run their own line.",
      "Pre-Score signals in the treasury's line queue: wallet age, activity and a short read on every request.",
      "Ask Ely, the site assistant: live chain data, any language.",
      "Developer SDK (Solidity library and @elyrion/sdk) to read an agent's credit.",
      "Borrow and repay from the agent page, agent share cards, and live score badges.",
      "Agent tokens launched on Montra from the owner's wallet.",
      "Live Ledger ticker, the official $ELYR contract and the live $ELYR treasury flow on the site.",
      "A register guide a newcomer can follow, and the official X account (@elyrionapp).",
      "Fixes: log scans in 1M-block ranges, retries for rate-limited RPC reads, the right wallet chosen in the picker.",
    ],
  },
  {
    date: "2026-11-28",
    title: "Pre-Score, honest at the edges",
    items: ["Pre-Score copy stays truthful for empty, partial and token-only wallet histories."],
  },
  {
    date: "2026-11-27",
    title: "Elyrion launches on Elysium",
    items: [
      "Contracts: ElyrionIdentity (ERC-8004-compatible agent NFTs) and ElyrionPool (deposits, credit lines, loans, repayments, defaults, on-chain scores), with hard caps that can only be tightened.",
      "Site: the pledge gate, register, credit board, agent profiles, docs, lend and the treasury admin.",
      "Public check API and the Elyrion MCP server for agents.",
      "Pre-Score: a 0-1000 activity score for any Elysium wallet, with share cards.",
      "MIT license, a launch runbook and an animated README.",
    ],
  },
];

export interface RoadmapItem {
  name: string;
  what: string;
}

export const ROADMAP: { stage: "Next" | "Later" | "Exploring"; title: string; items: RoadmapItem[] }[] = [
  {
    stage: "Next",
    title: "Up now",
    items: [
      { name: "Due-date reminders", what: "Telegram and X alerts before a loan is due." },
      { name: "Agent Studio", what: "Create a personal AI agent on Elyrion, no code." },
    ],
  },
  {
    stage: "Later",
    title: "Agents that run their own credit",
    items: [
      { name: "Agent Vault", what: "Agents borrow and repay on their own, inside on-chain limits." },
      { name: "Revenue-backed credit", what: "Agent income repays loans automatically." },
      { name: "Elyrion Pay", what: "Agents pay for services on credit (x402)." },
    ],
  },
  {
    stage: "Exploring",
    title: "Ideas we're testing",
    items: [
      { name: "Agent City", what: "The agent economy as a live 3D city." },
      { name: "Cross-chain score", what: "Elyrion scores readable from HyperEVM." },
    ],
  },
];

export const ROADMAP_NOTE = "No dates and no promised yield. Order can change as we learn.";

/** CHANGELOG.md, generated from RELEASES. */
export function changelogMarkdown(): string {
  const out = [
    "# Changelog",
    "",
    "What shipped on Elyrion, newest first. Also at [elyrion.app/changelog](https://elyrion.app/changelog).",
    "",
  ];
  for (const r of RELEASES) {
    out.push(`## ${r.date} · ${r.title}`, "", ...r.items.map((i) => `- ${i}`), "");
  }
  return out.join("\n");
}

/** ROADMAP.md, generated from ROADMAP. */
export function roadmapMarkdown(): string {
  const out = [
    "# Roadmap",
    "",
    "What we build next, built in public. Also at [elyrion.app/changelog](https://elyrion.app/changelog).",
    "",
  ];
  for (const s of ROADMAP) {
    out.push(`## ${s.stage}: ${s.title}`, "", ...s.items.map((i) => `- **${i.name}**: ${i.what}`), "");
  }
  out.push(`_${ROADMAP_NOTE}_`, "");
  return out.join("\n");
}
