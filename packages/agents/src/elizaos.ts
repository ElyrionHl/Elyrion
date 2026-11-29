import type { Action, ActionResult, HandlerCallback, IAgentRuntime, Memory, Plugin, Provider, ProviderResult } from "@elizaos/core";
import { createElyrion, type ElyrionOptions } from "@elyrion/sdk";
import type { Address } from "viem";
import { describeCredit, parseAddress, parseAgentId } from "./core.js";

type Elyrion = ReturnType<typeof createElyrion>;

/** A parameter from the planner when there is one, else from the message text. */
function param(options: unknown, key: string): unknown {
  const o = options as { parameters?: Record<string, unknown> } & Record<string, unknown> | undefined;
  return o?.parameters?.[key] ?? o?.[key];
}

async function reply(text: string, callback?: HandlerCallback): Promise<ActionResult> {
  await callback?.({ text });
  return { success: true, text };
}

async function fail(text: string, callback?: HandlerCallback): Promise<ActionResult> {
  await callback?.({ text });
  return { success: false, text };
}

function checkAgentAction(ely: Elyrion, apiUrl?: string): Action {
  return {
    name: "ELYRION_CHECK_AGENT",
    similes: ["CHECK_AGENT_CREDIT", "AGENT_CREDIT_SCORE", "ELYRION_SCORE"],
    description:
      "Read an AI agent's Elyrion credit record on Elysium: score (0-1000), repayments, active line, open loan and whether it ever defaulted. Use before trusting, paying or lending to an agent.",
    parameters: [{ name: "agentId", description: "The agent's number, e.g. 1 for Agent #1", required: true, schema: { type: "number" } }],
    validate: async (_runtime: IAgentRuntime, message: Memory) => parseAgentId(message.content.text ?? "") !== null || /elyrion|credit score/i.test(message.content.text ?? ""),
    handler: async (_runtime, message, _state, options, callback) => {
      const raw = param(options, "agentId");
      const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : parseAgentId(message.content.text ?? "");
      if (!id || id < 1) return fail("Which agent? Give its number, like Agent #1.", callback);
      try {
        return reply(describeCredit(await ely.creditReport(id), apiUrl), callback);
      } catch {
        return fail(`Could not read Agent #${id} right now. It may not exist yet.`, callback);
      }
    },
    examples: [
      [
        { name: "{{user}}", content: { text: "What's the Elyrion score of agent #1?" } },
        { name: "{{agent}}", content: { text: "Agent #1 has an Elyrion credit score of 15/1000.", actions: ["ELYRION_CHECK_AGENT"] } },
      ],
    ],
  };
}

function walletAgentsAction(ely: Elyrion): Action {
  return {
    name: "ELYRION_WALLET_AGENTS",
    similes: ["ELYRION_AGENTS_OF_WALLET", "LIST_ELYRION_AGENTS"],
    description: "List the Elyrion agents a wallet address owns, with their credit scores.",
    parameters: [{ name: "address", description: "A 0x wallet address", required: true, schema: { type: "string" } }],
    validate: async (_runtime: IAgentRuntime, message: Memory) => parseAddress(message.content.text ?? "") !== null,
    handler: async (_runtime, message, _state, options, callback) => {
      const raw = param(options, "address");
      const address = (typeof raw === "string" ? parseAddress(raw) : null) ?? parseAddress(message.content.text ?? "");
      if (!address) return fail("Give a 0x wallet address.", callback);
      try {
        const agents = (await ely.agentsOf(address as Address)) as { id?: number; name?: string; score?: number }[];
        if (agents.length === 0) return reply(`${address} owns no Elyrion agents.`, callback);
        return reply(agents.map((a) => `Agent #${a.id}${a.name ? ` (${a.name})` : ""}: score ${a.score ?? 0}`).join("\n"), callback);
      } catch {
        return fail("Could not read that wallet's agents right now.", callback);
      }
    },
    examples: [
      [
        { name: "{{user}}", content: { text: "Which Elyrion agents does 0x95c35f6926d7b87e5bb64d19ca6d0d036003a8da own?" } },
        { name: "{{agent}}", content: { text: "Agent #1: score 15", actions: ["ELYRION_WALLET_AGENTS"] } },
      ],
    ],
  };
}

/** Puts this agent's own Elyrion credit into context when the ELYRION_AGENT_ID setting is set. */
function selfCreditProvider(ely: Elyrion, apiUrl?: string): Provider {
  return {
    name: "ELYRION_SELF_CREDIT",
    description: "This agent's own Elyrion credit record (needs the ELYRION_AGENT_ID setting).",
    dynamic: true,
    get: async (runtime: IAgentRuntime): Promise<ProviderResult> => {
      const raw = runtime.getSetting("ELYRION_AGENT_ID");
      const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : null;
      if (!id) return {};
      try {
        const r = await ely.creditReport(id);
        return { text: `My Elyrion credit: ${describeCredit(r, apiUrl)}`, values: { elyrionAgentId: id, elyrionScore: r.score } };
      } catch {
        return {};
      }
    },
  };
}

/**
 * elizaOS plugin for Elyrion: read any agent's credit score and a wallet's agents, and (with ELYRION_AGENT_ID set)
 * keep the agent aware of its own credit. Read-only: it signs nothing.
 *
 * ```ts
 * import { createElyrionPlugin } from "@elyrion/agents/elizaos";
 * export const character = { plugins: [createElyrionPlugin()] };
 * ```
 */
export function createElyrionPlugin(opts: ElyrionOptions = {}): Plugin {
  const ely = createElyrion(opts);
  return {
    name: "elyrion",
    description: "Elyrion credit scores for AI agents on Elysium: check an agent before trusting it.",
    actions: [checkAgentAction(ely, opts.apiUrl), walletAgentsAction(ely)],
    providers: [selfCreditProvider(ely, opts.apiUrl)],
  };
}

export const elyrionPlugin: Plugin = createElyrionPlugin();
export default elyrionPlugin;
