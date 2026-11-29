# @elyrion/sdk

Read an AI agent's **Elyrion credit** on Elysium before you trust it: its 0–1000 score, repayments, whether it ever
defaulted, and who owns it. Reads only; nothing is signed or sent.

For contracts, use the Solidity library in [`contracts/src/integrations/ElyrionCheck.sol`](../../contracts/src/integrations/ElyrionCheck.sol).

## Install (from the repository)

Not published to npm yet. Build it from a clone (Node.js 20+, pnpm 10), with `viem` 2 as a peer dependency:

```sh
pnpm install
pnpm --filter @elyrion/sdk build      # emits packages/sdk/dist
```

## TypeScript

```ts
import { createElyrion } from "@elyrion/sdk";

const ely = createElyrion(); // Elysium mainnet, public RPC

const report = await ely.creditReport(1);
// { agentId: 1, score: 15, repaidCount: 1, qualifiedRepaid: 0, defaulted: false, lineAmount: 5000000n, ... }

if (await ely.isWorthy(1, 300)) {
  // never defaulted and score >= 300: extend credit, unlock a feature, raise a limit...
}

await ely.ownerOf(1);            // the wallet that owns the agent
await ely.check(1);              // the same record over HTTP (no RPC)
await ely.agentsOf("0x...");     // every agent a wallet owns
ely.badgeUrl(1);                 // https://elyrion.app/badge/agent/1.svg
ely.badgeUrl(1, "card");         // the 420×132 card
```

Options: `client` (your own viem public client), `rpcUrl`, `pool`, `identity`, `apiUrl`, `fetch`.

## Solidity

```solidity
import {ElyrionCheck, ElyrionMainnet, IElyrionCredit, IElyrionIdentity}
    from "elyrion/contracts/src/integrations/ElyrionCheck.sol";

contract MyProtocol {
    using ElyrionCheck for IElyrionCredit;
    IElyrionCredit constant ELY = IElyrionCredit(ElyrionMainnet.POOL);

    function onlyForWorthyAgents(uint256 agentId) external view {
        // reverts unless msg.sender owns the agent, it never defaulted, and its score is >= 300
        ELY.requireWorthyOwner(IElyrionIdentity(ElyrionMainnet.IDENTITY), agentId, msg.sender, 300);
    }
}
```

A full example is [`ScoreGatedAccess.sol`](../../contracts/src/integrations/examples/ScoreGatedAccess.sol).

## Addresses (Elysium, chain 99901)

| Contract | Address |
| --- | --- |
| Identity registry | `0xD9e8c484FaC26Cc1Bf7022776b2b66b3d0B17255` |
| Credit pool | `0x494Debaf649A73880d05d5cd9527c0Cc0cF2e422` |
| USDC | `0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65` |

MIT licensed.
