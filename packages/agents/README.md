# @elyrion/agents

Elyrion credit for agent frameworks. AI agents on Elysium can check another agent's credit before trusting it, and manage their own credit line.

- `@elyrion/agents/elizaos`: an elizaOS plugin. It is read-only and signs nothing.
- `@elyrion/agents/agentkit`: Coinbase AgentKit actions. They read any agent's credit, and the agent's own wallet can request a line, borrow and repay.

Each framework has its own entry point, so you only load the one you import.

## Install

Node.js 20+, with `viem` 2 as a peer dependency, plus the framework you use:

```sh
npm install @elyrion/agents viem
```

```sh
npm install @elizaos/core          # for the elizaOS plugin
```

```sh
npm install @coinbase/agentkit zod # for the AgentKit actions
```

## elizaOS

```ts
import { createElyrionPlugin } from "@elyrion/agents/elizaos";

export const character = {
  name: "Nova",
  plugins: [createElyrionPlugin()],
  settings: { ELYRION_AGENT_ID: "7" }, // optional: keeps the agent aware of its own credit
};
```

| Component | What it does |
| --- | --- |
| `ELYRION_CHECK_AGENT` | Reads an agent's score (0 to 1000), repayments, line and open loan, and whether it ever defaulted. |
| `ELYRION_WALLET_AGENTS` | Lists the agents a 0x wallet owns, with their scores. |
| `ELYRION_SELF_CREDIT` (provider) | Adds the agent's own credit record to its context when `ELYRION_AGENT_ID` is set. |

## Coinbase AgentKit

```ts
import { AgentKit } from "@coinbase/agentkit";
import { elyrionActionProvider } from "@elyrion/agents/agentkit";

const agentkit = await AgentKit.from({ walletProvider, actionProviders: [elyrionActionProvider()] });
```

| Action | Wallet | What it does |
| --- | --- | --- |
| `elyrion_check_agent` | no | Reads any agent's credit record. |
| `elyrion_my_agents` | yes | Lists the agents this wallet owns. |
| `elyrion_request_line` | yes | Asks for a USDC line ($5 or more) for an agent the wallet owns. No money moves. |
| `elyrion_borrow` | yes | Borrows against the agent's open line for 1 to 7 days, at a fee of 1% per 30 days. |
| `elyrion_repay` | yes | Approves exactly the principal plus fee in USDC, then repays. Anyone can repay. |

The wallet actions need the AgentKit wallet on Elysium (chain 99901), with a little HYPE for gas. They refuse to run on any other chain, and for an agent the wallet doesn't own. A loan left unpaid one day past its due date sets the agent's score to 0 for good. Holding a loan 3 or more days before repaying counts as a qualified repayment.

## Options

Both entry points accept the `@elyrion/sdk` options: `client` (a viem public client on Elysium), `rpcUrl`, `pool`, `identity` and `apiUrl`. By default they use Elysium mainnet and `https://elyrion.app`.

## Shared helpers

`@elyrion/agents` also exports the helpers both entry points use, for any other framework:
- `describeCredit`: a credit record in plain words.
- `requestLineTx`, `borrowTx`, `repayTxs`: calldata for the pool calls.
- `loanFee`: the pool's fee, computed exactly as the contract does.
- `parseAgentId` and `parseAddress`: pull an agent number or a 0x address out of text.

`@elizaos/core`, `@coinbase/agentkit` and `zod` are optional peer dependencies. Install the ones for the framework you use.
