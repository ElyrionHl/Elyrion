/**
 * Wiring a lane from its environment: config, clients, the factories' implementations, and the two readings
 * `runLane` needs (chain time and the wallet's gas balance).
 *
 * Both entry points share all of this, which is why it lives here rather than twice. The lane's key reaches
 * exactly two places: the wallet client, and the `secrets` list that scrubs it out of any error text.
 */
import { createPublicClient, createWalletClient, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agentVaultFactoryAbi } from "../../mcp/src/abi/AgentVaultFactory.js";
import { makeChain } from "../../mcp/src/chain.js";
import { loadRunnerConfig, type Lane, type RunnerConfig } from "./config.js";
import type { TickDeps } from "./ticks.js";

export interface Booted {
  config: RunnerConfig;
  /** The lane's own wallet address. Safe to log; the key never is. */
  address: Address;
  deps: TickDeps;
  /** A tenth of the interval, so independent copies of a lane do not line up. */
  jitterSec: number;
  now: () => Promise<number>;
  gasBalance: () => Promise<bigint>;
}

export async function boot(lane: Lane): Promise<Booted> {
  const config = loadRunnerConfig(lane);
  const chain = makeChain(config.base.rpcUrl);
  // Elysium has no multicall3; batching is how a tick's reads go out in few round trips.
  const client = createPublicClient({
    chain,
    transport: http(config.base.rpcUrl, { batch: { batchSize: 100 } }),
  });
  const account = privateKeyToAccount(config.key);
  const wallet = createWalletClient({ account, chain, transport: http(config.base.rpcUrl) });

  const implementations = await Promise.all(
    config.factories.map((factory) =>
      client.readContract({ address: factory, abi: agentVaultFactoryAbi, functionName: "implementation" }),
    ),
  );

  return {
    config,
    address: account.address,
    jitterSec: Math.max(1, Math.round(config.intervalSec / 10)),
    deps: {
      client,
      wallet,
      pool: config.base.pool,
      registry: config.base.identity,
      implementations,
      extraVaults: config.extraVaults,
      vaultsOnly: config.vaultsOnly,
      windowSec: config.windowSec,
      deployBlock: config.base.fromBlock,
      secrets: [config.key],
    },
    now: async () => Number((await client.getBlock()).timestamp),
    gasBalance: () => client.getBalance({ address: account.address }),
  };
}
