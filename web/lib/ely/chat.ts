import { ELY_SYSTEM } from "./prompt";
import { ELY_TOOLS, runElyTool, type ElyDeps } from "./tools";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const DEFAULT_MODEL = "anthropic/claude-haiku-5.5";
export const MAX_TURNS = 12;
export const MAX_CHARS = 1_000;
/** Tool rounds per reply; a reply that still wants tools after this is cut off politely. */
export const MAX_TOOL_ROUNDS = 4;
export const MAX_OUTPUT_TOKENS = 900;

export type ChatTurn = { role: "user" | "assistant"; content: string };

/** The browser's conversation, re-checked: alternating user/assistant text, last turn the user's, bounded. */
export function sanitizeTurns(raw: unknown): ChatTurn[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const turns: ChatTurn[] = [];
  for (const t of raw.slice(-MAX_TURNS)) {
    if (!t || typeof t !== "object") return null;
    const { role, content } = t as Record<string, unknown>;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return null;
    const text = content.trim().slice(0, role === "user" ? MAX_CHARS : 4 * MAX_CHARS);
    if (!text) return null;
    turns.push({ role, content: text });
  }
  while (turns.length && turns[0].role !== "user") turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== "user") return null;
  return turns;
}

type ToolCall = { id: string; type?: string; function: { name: string; arguments: string } };
type ApiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ElyChatOptions {
  apiKey: string;
  model?: string;
  fetch?: typeof fetch;
  site?: string;
  timeoutMs?: number;
}

export class ElyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

/** One reply from Ely: the model may call read-only tools a few times, then answers in text. */
export async function elyReply(turns: ChatTurn[], deps: ElyDeps, opts: ElyChatOptions): Promise<string> {
  const doFetch = opts.fetch ?? fetch;
  const messages: ApiMessage[] = [{ role: "system", content: ELY_SYSTEM }, ...turns];

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 25_000);
    let body: { choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[]; error?: { message?: string } };
    try {
      const res = await doFetch(OPENROUTER_URL, {
        method: "POST",
        signal: ctl.signal,
        headers: {
          authorization: `Bearer ${opts.apiKey}`,
          "content-type": "application/json",
          "http-referer": opts.site ?? "https://elyrion.app",
          "x-title": "Elyrion · Ask Ely",
        },
        body: json({
          model: opts.model || DEFAULT_MODEL,
          messages,
          tools: round < MAX_TOOL_ROUNDS ? ELY_TOOLS : undefined,
          max_tokens: MAX_OUTPUT_TOKENS,
        }),
      });
      body = (await res.json().catch(() => ({}))) as typeof body;
      if (!res.ok) throw new ElyError(body.error?.message ?? `model answered ${res.status}`, res.status === 429 ? 429 : 502);
    } catch (e) {
      if (e instanceof ElyError) throw e;
      throw new ElyError("Ely could not be reached", 502);
    } finally {
      clearTimeout(timer);
    }

    const msg = body.choices?.[0]?.message;
    if (!msg) throw new ElyError("empty answer from the model", 502);
    const calls = (msg.tool_calls ?? []).slice(0, 4);
    if (!calls.length) {
      const text = (msg.content ?? "").trim();
      if (!text) throw new ElyError("empty answer from the model", 502);
      return text;
    }
    messages.push({ role: "assistant", content: msg.content ?? null, tool_calls: calls });
    const results = await Promise.all(
      calls.map(async (c) => {
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(c.function?.arguments || "{}");
          if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
        } catch {
          return { id: c.id, out: { error: "arguments were not valid JSON" } };
        }
        return { id: c.id, out: await runElyTool(c.function?.name ?? "", args, deps) };
      }),
    );
    for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: json(r.out).slice(0, 6_000) });
  }
  return "I could not finish reading that just now. Could you ask again, a bit more specifically?";
}
