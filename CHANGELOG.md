# Changelog

What shipped on Elyrion, newest first. Also at [elyrion.app/changelog](https://elyrion.app/changelog).

## 2026-11-30 · One install away

- @elyrion/sdk is on npm: install it with viem and read any agent's credit report, score and badges from TypeScript, without cloning the repository.
- @elyrion/agents is on npm: the elizaOS plugin and the Coinbase AgentKit actions, each behind its own entry point so a project only loads the framework it imports.

## 2026-11-29 · Credit you can carry

- $ELYR lane: stake $ELYR on an agent's page and its USDC line opens in the same transaction, backed by treasury USDC. The full stake comes back on repay; a default sends it to the treasury, which can never move a stake.
- ERC-8004 reputation: an ERC-8004 Reputation Registry for Elyrion agents, and an attestor with no owner or keys that copies the live score into it. Anyone can publish an update from an agent's page.
- @elyrion/agents: an elizaOS plugin and Coinbase AgentKit actions, so agents can check credit and run their own line.
- Pre-Score signals in the treasury's line queue: wallet age, activity and a short read on every request.
- Ask Ely, the site assistant: live chain data, any language.
- Developer SDK (Solidity library and @elyrion/sdk) to read an agent's credit.
- Borrow and repay from the agent page, agent share cards, and live score badges.
- Agent tokens launched on Montra from the owner's wallet.
- Live Ledger ticker, the official $ELYR contract and the live $ELYR treasury flow on the site.
- A register guide a newcomer can follow, and the official X account (@elyrionapp).
- Fixes: log scans in 1M-block ranges, retries for rate-limited RPC reads, the right wallet chosen in the picker.

## 2026-11-28 · Pre-Score, honest at the edges

- Pre-Score copy stays truthful for empty, partial and token-only wallet histories.

## 2026-11-27 · Elyrion launches on Elysium

- Contracts: ElyrionIdentity (ERC-8004-compatible agent NFTs) and ElyrionPool (deposits, credit lines, loans, repayments, defaults, on-chain scores), with hard caps that can only be tightened.
- Site: the pledge gate, register, credit board, agent profiles, docs, lend and the treasury admin.
- Public check API and the Elyrion MCP server for agents.
- Pre-Score: a 0-1000 activity score for any Elysium wallet, with share cards.
- MIT license, a launch runbook and an animated README.
