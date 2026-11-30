/**
 * A local anvil with the whole Elyrion stack on it, for the runner's integration tests.
 *
 * It follows what `contracts/script/smoke-local.sh` does, with one difference: the contracts are deployed
 * straight from the Foundry artifacts in `contracts/out` rather than through `forge script`, so there is no
 * subprocess output to parse and no second toolchain in the loop. `forge build` is still the prerequisite,
 * and `foundryAvailable()` reports whether both anvil and those artifacts are present.
 *
 * Anvil runs with `--chain-id 99901`, Elysium's id, because `makeClients` in `mcp/src/chain.ts` pins that id.
 * The runner's own clients therefore work against this stack unchanged, which is the point of the harness.
 *
 * The keys below are anvil's well-known development accounts. They are public and hold nothing real.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agentVaultAbi } from "../../../mcp/src/abi/AgentVault.js";
import { agentVaultFactoryAbi } from "../../../mcp/src/abi/AgentVaultFactory.js";
import { identityAbi } from "../../../mcp/src/abi/ElyrionIdentity.js";
import { poolAbi } from "../../../mcp/src/abi/ElyrionPool.js";

const CONTRACTS = resolve(import.meta.dirname, "../../../contracts");

/** anvil's development accounts 0, 1 and 2. Public keys, published in anvil's own startup banner. */
export const DEV_KEYS = {
  owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  operator: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  other: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const satisfies Record<string, Hex>;

/** Deposited once at startup so every test has a pool with room. The pool's per-wallet cap is 1,000 USDC. */
const SEED_DEPOSIT = 900_000_000n;
const SEED_MINT = 10_000_000_000n;

export interface SendCall {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
}

export interface CreditReport {
  lineAmount: bigint;
  backer: Address;
  defaulted: boolean;
  openLoanId: bigint;
  repaidCount: bigint;
}

export interface Stack {
  rpcUrl: string;
  usdc: Address;
  identity: Address;
  pool: Address;
  factory: Address;
  implementation: Address;
  /** The block the pool was deployed in: the floor for every log scan against this stack. */
  deployBlock: bigint;
  owner: Address;
  operator: Address;
  publicClient: PublicClient;
  wallets: { owner: WalletClient; operator: WalletClient; other: WalletClient };
  /** Sends a write and waits for it, throwing when the transaction reverts. */
  send(wallet: WalletClient, call: SendCall): Promise<void>;
  createVault(principal: bigint, termDays: bigint): Promise<{ vault: Address; agentId: bigint }>;
  /** Has the vault request a line of `amount`, then backs it from the seeded lender. */
  openLine(agentId: bigint, amount: bigint): Promise<void>;
  fundVault(vault: Address, amount: bigint): Promise<void>;
  /** Makes every USDC transfer revert, standing in for a token that pauses or blacklists. */
  blockUsdcTransfers(blocked: boolean): Promise<void>;
  warp(seconds: number): Promise<void>;
  /** Mines `count` empty blocks, so a block-window scan can be pushed past its clamp. */
  mine(count: number): Promise<void>;
  openLoanOf(agentId: bigint): Promise<bigint>;
  creditReport(agentId: bigint): Promise<CreditReport>;
  stop(): Promise<void>;
}

function exeName(name: string): string {
  return process.platform === "win32" ? `${name}.exe` : name;
}

function onPath(exe: string): string | null {
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of (process.env.PATH ?? "").split(sep)) {
    if (dir && existsSync(join(dir, exe))) return join(dir, exe);
  }
  return null;
}

export function anvilBinary(): string | null {
  const exe = exeName("anvil");
  const installed = join(homedir(), ".foundry", "bin", exe);
  return existsSync(installed) ? installed : onPath(exe);
}

/** True when anvil can be started and the Foundry artifacts this harness deploys from are built. */
export function foundryAvailable(): boolean {
  return anvilBinary() !== null && existsSync(join(CONTRACTS, "out", "ElyrionPool.sol", "ElyrionPool.json"));
}

function artifact(dir: string, name: string): { abi: Abi; bytecode: Hex } {
  const parsed = JSON.parse(readFileSync(join(CONTRACTS, "out", dir, `${name}.json`), "utf8")) as {
    abi: Abi;
    bytecode: { object: Hex };
  };
  return { abi: parsed.abi, bytecode: parsed.bytecode.object };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function startStack(): Promise<Stack> {
  const bin = anvilBinary();
  if (!bin) throw new Error("anvil not found: install Foundry, or run this suite where anvil is on PATH.");

  // A random high port, retried, so parallel suites on one machine do not collide.
  let proc: ChildProcess | undefined;
  let port = 0;
  let publicClient: PublicClient | undefined;
  for (let attempt = 0; attempt < 5 && !publicClient; attempt++) {
    port = 20_000 + Math.floor(Math.random() * 40_000);
    const candidate = spawn(bin, ["--port", String(port), "--chain-id", "99901", "--silent"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const chain = defineChain({
      id: 99901,
      name: "Elysium (anvil)",
      nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
      rpcUrls: { default: { http: [`http://127.0.0.1:${port}`] } },
    });
    const client = createPublicClient({ chain, transport: http(`http://127.0.0.1:${port}`), pollingInterval: 50 });
    for (let i = 0; i < 100; i++) {
      if (candidate.exitCode !== null) break;
      try {
        await client.getBlockNumber();
        proc = candidate;
        publicClient = client as PublicClient;
        break;
      } catch {
        await sleep(100);
      }
    }
    if (!publicClient) candidate.kill();
  }
  if (!proc || !publicClient) throw new Error("anvil did not start on any attempted port.");

  const rpcUrl = `http://127.0.0.1:${port}`;
  const chain = publicClient.chain!;
  const wallet = (key: Hex) =>
    createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(rpcUrl), pollingInterval: 50 }) as WalletClient;
  const wallets = { owner: wallet(DEV_KEYS.owner), operator: wallet(DEV_KEYS.operator), other: wallet(DEV_KEYS.other) };
  const owner = wallets.owner.account!.address;
  const operator = wallets.operator.account!.address;

  const stop = async () => {
    proc.kill();
    for (let i = 0; i < 20 && proc.exitCode === null; i++) await sleep(50);
    if (proc.exitCode === null) proc.kill("SIGKILL");
  };

  // Everything past this point can throw; anvil must not be left running if it does.
  try {
    const send = async (w: WalletClient, call: SendCall): Promise<void> => {
      const hash = await w.writeContract({
        address: call.address,
        abi: call.abi as Abi,
        functionName: call.functionName,
        args: call.args ?? [],
        account: w.account!,
        chain,
      });
      const receipt = await publicClient!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`${call.functionName} reverted (tx ${hash})`);
    };

    const deploy = async (dir: string, name: string, args: readonly unknown[]): Promise<Address> => {
      const { abi, bytecode } = artifact(dir, name);
      const hash = await wallets.owner.deployContract({
        abi,
        bytecode,
        args: args as never,
        account: wallets.owner.account!,
        chain,
      });
      const receipt = await publicClient!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`${name} failed to deploy`);
      return receipt.contractAddress;
    };

    const usdcAbi = artifact("MockUSDC.sol", "MockUSDC").abi;

    const usdc = await deploy("MockUSDC.sol", "MockUSDC", []);
    const identity = await deploy("ElyrionIdentity.sol", "ElyrionIdentity", []);
    // Treasury and guardian are the owner account, as smoke-local.sh does on a local node.
    const pool = await deploy("ElyrionPool.sol", "ElyrionPool", [usdc, identity, owner, owner, owner]);
    const deployBlock = await publicClient.getBlockNumber();
    const factory = await deploy("AgentVaultFactory.sol", "AgentVaultFactory", [
      pool,
      identity,
      usdc,
      operator,
      owner,
    ]);
    const implementation = (await publicClient.readContract({
      address: factory,
      abi: agentVaultFactoryAbi,
      functionName: "implementation",
    })) as Address;

    // Seed the lender side once: mint, approve, deposit. Every test then has liquidity to borrow against.
    await send(wallets.owner, { address: usdc, abi: usdcAbi, functionName: "mint", args: [owner, SEED_MINT] });
    await send(wallets.owner, { address: usdc, abi: usdcAbi, functionName: "approve", args: [pool, SEED_MINT] });
    await send(wallets.owner, { address: pool, abi: poolAbi, functionName: "deposit", args: [SEED_DEPOSIT] });

    const openLoanOf = async (agentId: bigint): Promise<bigint> =>
      (await publicClient!.readContract({
        address: pool,
        abi: poolAbi,
        functionName: "openLoanOf",
        args: [agentId],
      })) as bigint;

    const creditReport = async (agentId: bigint): Promise<CreditReport> => {
      const r = (await publicClient!.readContract({
        address: pool,
        abi: poolAbi,
        functionName: "creditReport",
        args: [agentId],
      })) as readonly [bigint, bigint, bigint, bigint, bigint, Address, bigint, boolean, bigint];
      return { repaidCount: r[1], lineAmount: r[4], backer: r[5], defaulted: r[7], openLoanId: r[8] };
    };

    const createVault = async (principal: bigint, termDays: bigint) => {
      const hash = await wallets.owner.writeContract({
        address: factory,
        abi: agentVaultFactoryAbi,
        functionName: "createWithNewAgent",
        args: ["https://example.invalid/agent.json", principal, termDays],
        account: wallets.owner.account!,
        chain,
      });
      const receipt = await publicClient!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`createWithNewAgent reverted (tx ${hash})`);
      const [event] = parseEventLogs({ abi: agentVaultFactoryAbi, eventName: "VaultCreated", logs: receipt.logs });
      if (!event) throw new Error("createWithNewAgent emitted no VaultCreated");
      const args = event.args as { vault: Address; agentId: bigint };
      return { vault: args.vault, agentId: args.agentId };
    };

    const openLine = async (agentId: bigint, amount: bigint): Promise<void> => {
      // The pool gates requestLine on the agent's owner, which is the vault, so the request comes from there.
      const vault = (await publicClient!.readContract({
        address: identity,
        abi: identityAbi,
        functionName: "ownerOf",
        args: [agentId],
      })) as Address;
      await send(wallets.owner, { address: vault, abi: agentVaultAbi, functionName: "requestLine", args: [amount] });
      await send(wallets.owner, { address: pool, abi: poolAbi, functionName: "openLine", args: [agentId, amount] });
    };

    const fundVault = async (vault: Address, amount: bigint): Promise<void> => {
      await send(wallets.owner, { address: usdc, abi: usdcAbi, functionName: "mint", args: [vault, amount] });
    };

    const blockUsdcTransfers = async (blocked: boolean): Promise<void> => {
      await send(wallets.owner, {
        address: usdc,
        abi: usdcAbi,
        functionName: "setTransfersBlocked",
        args: [blocked],
      });
    };

    const mine = async (count: number): Promise<void> => {
      await publicClient!.request({ method: "anvil_mine", params: [`0x${count.toString(16)}`] } as never);
    };

    const warp = async (seconds: number): Promise<void> => {
      await publicClient!.request({ method: "evm_increaseTime", params: [seconds] } as never);
      await publicClient!.request({ method: "evm_mine", params: [] } as never);
    };

    return {
      rpcUrl,
      usdc,
      identity,
      pool,
      factory,
      implementation,
      deployBlock,
      owner,
      operator,
      publicClient,
      wallets,
      send,
      createVault,
      openLine,
      fundVault,
      blockUsdcTransfers,
      warp,
      mine,
      openLoanOf,
      creditReport,
      stop,
    };
  } catch (e) {
    await stop();
    throw e;
  }
}
