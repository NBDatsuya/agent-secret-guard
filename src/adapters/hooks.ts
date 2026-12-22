import { failOpen, recordDenial } from "../audit.ts";
import { evaluateToolCall, formatDenial } from "../guard.ts";
import { GUARD_NAME } from "../types.ts";

interface HermesPayload {
  tool_name?: unknown;
  tool_input?: unknown;
  cwd?: unknown;
}

interface AgyPayload {
  toolCall?: { name?: unknown; args?: unknown };
  workspacePaths?: unknown;
  cwd?: unknown;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Hermes hook. Reads the tool call as JSON on stdin and prints
 * `{"action":"block","message":...}` to block, or nothing to allow.
 */
export function runHermesHook(stdin: string): string {
  const payload = parse(stdin) as HermesPayload | undefined;
  if (!payload || typeof payload.tool_name !== "string") {
    return failOpen() ? "" : JSON.stringify({ action: "block", message: `[${GUARD_NAME}] failed closed: unreadable hook input.` });
  }
  const cwd = typeof payload.cwd === "string" && payload.cwd !== "" ? payload.cwd : process.cwd();
  try {
    const verdict = evaluateToolCall({ tool: payload.tool_name, args: payload.tool_input, cwd });
    if (verdict.allow) return "";
    recordDenial("hermes", payload.tool_name, verdict);
    return JSON.stringify({ action: "block", message: formatDenial(payload.tool_name, verdict) });
  } catch (error) {
    if (failOpen()) return "";
    const detail = error instanceof Error ? error.message : String(error);
    return JSON.stringify({ action: "block", message: `[${GUARD_NAME}] failed closed: ${detail}` });
  }
}

/**
 * Antigravity CLI PreToolUse hook. Reads `{toolCall:{name,args},workspacePaths}` on stdin and
 * prints `{"decision":"deny","reason":...}` to block, or nothing to allow.
 */
export function runAgyHook(stdin: string): string {
  const deny = (reason: string): string => JSON.stringify({ decision: "deny", reason });
  const payload = parse(stdin) as AgyPayload | undefined;
  const name = payload?.toolCall?.name;
  if (typeof name !== "string") return failOpen() ? "" : deny(`[${GUARD_NAME}] failed closed: unreadable hook input.`);

  const payloadCwd = typeof payload?.cwd === "string" && payload.cwd !== "" ? payload.cwd : undefined;
  const workspace = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths.find((item) => typeof item === "string" && item !== "") : undefined;
  const cwd = payloadCwd ?? (typeof workspace === "string" ? workspace : process.cwd());
  try {
    const verdict = evaluateToolCall({ tool: name, args: payload?.toolCall?.args, cwd });
    if (verdict.allow) return "";
    recordDenial("antigravity", name, verdict);
    return deny(formatDenial(name, verdict));
  } catch (error) {
    if (failOpen()) return "";
    const detail = error instanceof Error ? error.message : String(error);
    return deny(`[${GUARD_NAME}] failed closed: ${detail}`);
  }
}
