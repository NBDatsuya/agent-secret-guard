import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Verdict } from "./types.ts";

/** Directory holding the denial log. Contains rule ids and paths, never file contents. */
export function stateDir(home: string = homedir()): string {
  return join(home, ".local", "state", "agent-secret-guard");
}

/** Appends one denial to the audit log. Failures are ignored so logging never blocks a decision. */
export function recordDenial(
  agent: string,
  tool: string,
  verdict: Extract<Verdict, { allow: false }>,
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.AGENT_SECRET_GUARD_NO_AUDIT) return;
  try {
    const dir = stateDir();
    mkdirSync(dir, { recursive: true });
    const entry = { time: new Date().toISOString(), agent, tool, ruleId: verdict.ruleId, path: verdict.path, token: verdict.token };
    appendFileSync(join(dir, "denials.jsonl"), `${JSON.stringify(entry)}\n`);
  } catch {
    // best effort
  }
}

/** True when the operator opted out of failing closed on internal errors. */
export function failOpen(env: Record<string, string | undefined> = process.env): boolean {
  return env.AGENT_SECRET_GUARD_FAIL_OPEN === "1";
}
