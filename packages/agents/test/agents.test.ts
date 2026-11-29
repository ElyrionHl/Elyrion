import { decodeFunctionData, erc20Abi, type Address, type PublicClient } from "viem";
import { describe, expect, it, vi } from "vitest";
import { ELYRION_MAINNET, toCreditReport } from "@elyrion/sdk";
import { borrowTx, describeCredit, formatUsd, loanFee, parseAddress, parseAgentId, poolWriteAbi, repayTxs, requestLineTx, usdToUnits } from "../src/core.js";

// AgentKit's customActionProvider, reduced to what matters here: it keeps the actions and, like the real one,
// passes the wallet only to an `invoke` that takes exactly two parameters.
vi.mock("@coinbase/agentkit", () => ({
  customActionProvider: (actions: unknown) => ({ actions }),
}));

const OWNER = "0x00000000000000000000000000000000000000AA" as Address;
const report = (over: Partial<Record<number, unknown>> = {}) => {
  const base: unknown[] = [15n, 1n, 0n, 0n, 5_000_000n, "0x12A30B8952a626a38F17c3Bb78D8C2AB9CbD7Ae1", 1_700_000_000n, false, 0n];
  for (const [k, v] of Object.entries(over)) base[Number(k)] = v;
  return base;
};

function fakeClient(rep: unknown[] = report(), owner: Address = OWNER): PublicClient {
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => (functionName === "ownerOf" ? owner : rep)),
  } as unknown as PublicClient;
}

describe("core", () => {
  it("converts dollars and fees exactly like the pool", () => {
    expect(usdToUnits(5)).toBe(5_000_000n);
    expect(usdToUnits(0.01)).toBe(10_000n);
    expect(() => usdToUnits(0)).toThrow();
    expect(loanFee(5_000_000n, 3)).toBe(5_000n); // $5 for 3 days = $0.005
    expect(loanFee(50_000_000n, 7)).toBe(116_667n); // matches the pool tests
    expect(formatUsd(5_000_000n)).toBe("$5.00");
    expect(formatUsd(5_000n)).toBe("$0.005");
    expect(formatUsd(5_005_000n)).toBe("$5.005");
  });

  it("encodes the pool calls", () => {
    const req = decodeFunctionData({ abi: poolWriteAbi, data: requestLineTx(7, 5).data });
    expect(req).toEqual({ functionName: "requestLine", args: [7n, 5_000_000n] });
    const b = borrowTx(7, 5, 3);
    expect(b.to).toBe(ELYRION_MAINNET.pool);
    expect(decodeFunctionData({ abi: poolWriteAbi, data: b.data }).args).toEqual([7n, 5_000_000n, 259_200n]);
    expect(() => borrowTx(7, 5, 8)).toThrow();
    expect(() => borrowTx(7, 4, 3)).toThrow();
    const [approve, repay] = repayTxs(3n, 5_005_000n);
    expect(approve.to).toBe(ELYRION_MAINNET.usdc);
    expect(decodeFunctionData({ abi: erc20Abi, data: approve.data }).args).toEqual([ELYRION_MAINNET.pool, 5_005_000n]);
    expect(decodeFunctionData({ abi: poolWriteAbi, data: repay.data }).args).toEqual([3n]);
  });

  it("parses agent ids and addresses from text", () => {
    expect(parseAgentId("score of agent #12?")).toBe(12);
    expect(parseAgentId("Agent 3 please")).toBe(3);
    expect(parseAgentId("#4")).toBe(4);
    expect(parseAgentId("no number here")).toBeNull();
    expect(parseAddress("owner 0x95c35f6926d7b87e5bb64d19ca6d0d036003a8da ok")).toBe("0x95c35f6926d7b87e5bb64d19ca6d0d036003a8da");
  });

  it("describes credit in plain words", () => {
    expect(describeCredit(toCreditReport(1, report()))).toContain("score of 15/1000");
    expect(describeCredit(toCreditReport(1, report()))).toContain("Active line: $5.00");
    expect(describeCredit(toCreditReport(1, report({ 0: 0n, 7: true })))).toContain("defaulted");
  });
});

describe("AgentKit actions", () => {
  async function actions(client = fakeClient()) {
    const { elyrionActionProvider } = await import("../src/agentkit.js");
    const p = elyrionActionProvider({ client }) as unknown as { actions: { name: string; invoke: (...a: unknown[]) => Promise<string> }[] };
    return Object.fromEntries(p.actions.map((a) => [a.name, a.invoke]));
  }

  function wallet(chainId = "99901", address: Address = OWNER) {
    return {
      getAddress: () => address,
      getNetwork: () => ({ protocolFamily: "evm", chainId }),
      sendTransaction: vi.fn(async () => "0xabc" as const),
      waitForTransactionReceipt: vi.fn(async () => ({ status: "success" })),
      readContract: vi.fn(async () => ({ principal: 5_000_000n, fee: 5_000n })),
    };
  }

  it("gives the wallet only to the write actions", async () => {
    const a = await actions();
    expect(a.elyrion_check_agent.length).toBe(1);
    for (const n of ["elyrion_my_agents", "elyrion_request_line", "elyrion_borrow", "elyrion_repay"]) expect(a[n].length).toBe(2);
  });

  it("reads an agent", async () => {
    const a = await actions();
    expect(await a.elyrion_check_agent({ agentId: 1 })).toContain("score of 15/1000");
  });

  it("refuses to write off Elysium or for an agent the wallet does not own", async () => {
    const a = await actions();
    const w = wallet("8453");
    expect(await a.elyrion_borrow(w, { agentId: 1, amountUsd: 5, days: 3 })).toContain("Elysium");
    expect(w.sendTransaction).not.toHaveBeenCalled();
    const stranger = wallet("99901", "0x00000000000000000000000000000000000000BB");
    expect(await a.elyrion_request_line(stranger, { agentId: 1, amountUsd: 5 })).toContain("does not own");
    expect(stranger.sendTransaction).not.toHaveBeenCalled();
  });

  it("borrows within the line and states what to repay", async () => {
    const a = await actions();
    const w = wallet();
    expect(await a.elyrion_borrow(w, { agentId: 1, amountUsd: 10, days: 3 })).toContain("at most $5.00");
    const msg = await a.elyrion_borrow(w, { agentId: 1, amountUsd: 5, days: 3 });
    expect(msg).toContain("Repay $5.005 within 3 days");
    expect(w.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it("repays with an exact approval", async () => {
    const a = await actions(fakeClient(report({ 8: 4n })));
    const w = wallet();
    expect(await a.elyrion_repay(w, { agentId: 1 })).toContain("Repaid loan #4 for Agent #1: $5.005");
    expect(w.sendTransaction).toHaveBeenCalledTimes(2);
    const first = (w.sendTransaction.mock.calls[0] as unknown as [{ data: `0x${string}` }])[0];
    expect(decodeFunctionData({ abi: erc20Abi, data: first.data }).args).toEqual([ELYRION_MAINNET.pool, 5_005_000n]);
  });
});

describe("elizaOS plugin", () => {
  it("answers a credit question and fills the self-credit provider", async () => {
    const { createElyrionPlugin } = await import("../src/elizaos.js");
    const plugin = createElyrionPlugin({ client: fakeClient() });
    const check = plugin.actions!.find((x) => x.name === "ELYRION_CHECK_AGENT")!;
    const message = { content: { text: "what's the elyrion score of agent #1?" } };
    expect(await check.validate({ getSetting: () => null }, message)).toBe(true);
    const said: string[] = [];
    const result = await check.handler({ getSetting: () => null }, message, undefined, undefined, async (c) => {
      said.push(String(c.text));
      return [];
    });
    expect(result.success).toBe(true);
    expect(said[0]).toContain("score of 15/1000");

    const provider = plugin.providers![0];
    expect(await provider.get({ getSetting: () => null }, message, {})).toEqual({});
    const self = await provider.get({ getSetting: () => "1" }, message, {});
    expect(self.text).toContain("My Elyrion credit");
  });

  it("asks for an agent when none is given", async () => {
    const { createElyrionPlugin } = await import("../src/elizaos.js");
    const check = createElyrionPlugin({ client: fakeClient() }).actions![0];
    const r = await check.handler({ getSetting: () => null }, { content: { text: "check credit" } });
    expect(r.success).toBe(false);
  });
});
