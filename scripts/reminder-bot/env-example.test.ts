import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const here = import.meta.dirname;
const example = readFileSync(join(here, ".env.example"), "utf8");
const configSource = readFileSync(join(here, "config.ts"), "utf8");

/** Variables the shared loader reads, which this file's own source never names. */
const FROM_SHARED_LOADER = ["ELYRION_IDENTITY", "ELYRION_POOL", "ELYRION_RPC_URL", "ELYRION_FROM_BLOCK"];

/** Every variable `config.ts` actually reads: `env.NAME` or a name handed to one of its helpers. */
function readByConfig(): string[] {
  const names = new Set<string>();
  for (const m of configSource.matchAll(/env\.(ELYRION_[A-Z_]+)/g)) names.add(m[1]!);
  for (const m of configSource.matchAll(/"(ELYRION_[A-Z_]+)"/g)) names.add(m[1]!);
  return [...names];
}

test("every variable the bot reads is listed in its .env.example", () => {
  // The operator copies this file; a variable missing from it is a setting nobody knows exists.
  for (const name of [...readByConfig(), ...FROM_SHARED_LOADER]) {
    expect(example, `${name} is read but not listed in .env.example`).toContain(name);
  }
});

test("the example carries no values for anything secret", () => {
  const token = example.split("\n").find((l) => l.startsWith("ELYRION_TELEGRAM_TOKEN="));
  expect(token).toBe("ELYRION_TELEGRAM_TOKEN=");
});

test("the example never invites anyone to set a private key", () => {
  // This process sends no transaction. A key line in the file an operator copies is an invitation to
  // put one somewhere it is not needed and cannot be taken back.
  expect(example).not.toContain("ELYRION_AGENT_KEY");
  expect(example).not.toMatch(/KEEPER_KEY|STARTER_KEY|PRIVATE_KEY/);
});

test("the real .env is ignored by git, and the example is not", () => {
  // Checked rather than trusted: the live file holds a bot token, and `.env*` would swallow the example
  // too were it not for the negation beside it.
  const gitignore = readFileSync(join(here, "..", "..", ".gitignore"), "utf8");
  expect(gitignore).toMatch(/^\.env\*$/m);
  expect(gitignore).toMatch(/^!\.env\.example$/m);
});
