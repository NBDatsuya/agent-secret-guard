import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { checkRawPath, type CheckEnv } from "./classify.ts";
import { scanCode, scanCommand } from "./command.ts";
import { slashes, resolvePath } from "./paths.ts";
import { loadPolicy } from "./policy.ts";
import { DENY_SUFFIX, GUARD_NAME, type Policy, type Runtime, type Verdict } from "./types.ts";

export interface ToolCall {
  /** Tool name as the host reports it, e.g. `read`, `bash`, `run_command`. */
  tool: string;
  args: unknown;
  /** Session working directory. */
  cwd: string;
}

export interface GuardOptions {
  policy?: Policy;
  rt?: Runtime;
  selfRoot?: string;
}

const COMMAND_TOOLS = new Set(["bash", "shell", "terminal", "run_command", "powershell", "execute_command", "exec", "command"]);
const READ_TOOLS = new Set(["read", "read_file", "view_file", "view_file_outline", "view_code_item", "read_many_files", "cat"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "list", "ls", "search_files", "grep_search", "find_by_name", "list_dir", "list_directory", "codebase_search", "semantic_search"]);
const WRITE_TOOLS = new Set([
  "write", "edit", "edit_file", "multiedit", "write_file", "patch", "apply_patch", "replace_file_content", "multi_replace_file_content",
  "write_to_file", "str_replace_editor", "str_replace", "notebookedit", "insert", "create_file",
]);
const PATCH_TOOLS = new Set(["apply_patch", "patch"]);
const GREP_TOOLS = new Set(["grep", "grep_search", "search_files"]);

const PATH_KEYS = new Set([
  "filepath", "file_path", "path", "absolutepath", "targetfile", "target_file", "searchpath", "searchdirectory",
  "directorypath", "directory", "dir", "file", "filename", "paths", "files", "notebook_path",
]);
const FILTER_KEYS = new Set(["include", "glob", "file_glob", "includes"]);
const COMMAND_KEYS = new Set(["command", "cmd", "commandline"]);
const CWD_KEYS = new Set(["workdir", "cwd", "working_directory", "workingdirectory"]);
const PATCH_KEYS = new Set(["patchtext", "patch", "diff", "input"]);
const CODE_TOOLS = new Set(["execute_code", "python", "run_python", "code_interpreter"]);
const CODE_KEYS = new Set(["code", "script", "source"]);

const MAX_DEPTH = 4;
const MAX_TOKEN_REPORT = 80;

/** Builds the runtime description of the current process. */
export function currentRuntime(): Runtime {
  return { home: slashes(homedir()), platform: process.platform, env: process.env };
}

function packageRoot(): string {
  return slashes(fileURLToPath(new URL("..", import.meta.url))).replace(/\/+$/, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collects string values stored under any of the given keys, searching nested objects and arrays. */
function collect(value: unknown, keys: ReadonlySet<string>, out: string[], depth = 0, hit = false): void {
  if (depth > MAX_DEPTH) return;
  if (typeof value === "string") {
    if (hit && value !== "") out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collect(item, keys, out, depth + 1, hit);
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      collect(item, keys, out, depth + 1, keys.has(key.toLowerCase()));
    }
  }
}

/** Extracts file targets from patch and diff text. */
export function patchTargets(text: string): string[] {
  const targets: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const codex = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line) ?? /^\*\*\* Move to: (.+)$/.exec(line);
    const unified = /^(?:\+\+\+|---) (?:[ab]\/)?(\S.*?)(?:\t.*)?$/.exec(line);
    const target = codex?.[1] ?? unified?.[1];
    if (target && target !== "/dev/null") targets.push(target.trim());
  }
  return targets;
}

function firstString(args: Record<string, unknown>, keys: ReadonlySet<string>): string | undefined {
  for (const [key, value] of Object.entries(args)) {
    if (keys.has(key.toLowerCase()) && typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

/**
 * Evaluates one tool call. Returns the first violation found, or allow.
 * Command tools are scanned for path references; file tools are checked by their path arguments.
 */
export function evaluateToolCall(call: ToolCall, options: GuardOptions = {}): Verdict {
  const rt = options.rt ?? currentRuntime();
  const policy = options.policy ?? loadPolicy(rt.env, rt.home);
  const env: CheckEnv = { rt, policy, selfRoot: options.selfRoot ?? packageRoot() };
  const tool = call.tool.toLowerCase();
  const args = isRecord(call.args) ? call.args : {};
  const baseCwd = slashes(call.cwd);

  const requested = firstString(args, CWD_KEYS);
  const cwd = (requested ? resolvePath(requested, baseCwd, rt) : null) ?? baseCwd;

  const check = (raw: string, access: "read" | "write", gitignore: boolean, dir = cwd): Verdict =>
    checkRawPath(raw, dir, { access, gitignore }, env);

  const commandText = COMMAND_TOOLS.has(tool)
    ? firstString(args, COMMAND_KEYS)
    : tool === "manage_task" && args.Action === "send_input" && typeof args.Input === "string"
      ? args.Input
      : undefined;

  const codeText = CODE_TOOLS.has(tool) ? firstString(args, CODE_KEYS) : undefined;

  if (commandText !== undefined || codeText !== undefined) {
    const refs = commandText !== undefined ? scanCommand(commandText, cwd, rt) : scanCode(codeText as string, cwd, rt);
    for (const ref of refs) {
      const verdict = check(ref.raw, ref.write ? "write" : "read", ref.reader, ref.cwd);
      if (!verdict.allow) return { ...verdict, token: ref.raw.slice(0, MAX_TOKEN_REPORT) };
    }
    return { allow: true };
  }

  const reading = READ_TOOLS.has(tool) || SEARCH_TOOLS.has(tool);
  const writing = WRITE_TOOLS.has(tool);
  const targets: string[] = [];
  collect(args, PATH_KEYS, targets);
  if (PATCH_TOOLS.has(tool) || writing) {
    const patches: string[] = [];
    collect(args, PATCH_KEYS, patches);
    targets.push(...patches.flatMap(patchTargets));
  }

  for (const target of targets) {
    const verdict = check(target, writing ? "write" : "read", reading);
    if (!verdict.allow) return verdict;
  }

  if (GREP_TOOLS.has(tool)) {
    const filters: string[] = [];
    collect(args, FILTER_KEYS, filters);
    for (const filter of filters) {
      const verdict = check(filter, "read", false);
      if (!verdict.allow) return verdict;
    }
  }

  const urls: string[] = [];
  collect(args, new Set(["url", "uri"]), urls);
  for (const url of urls) {
    if (!/^file:\/\//i.test(url)) continue;
    const verdict = check(url.replace(/^file:\/\/\/?/i, ""), "read", true);
    if (!verdict.allow) return verdict;
  }
  return { allow: true };
}

/** Builds the message an agent sees when a call is blocked. */
export function formatDenial(tool: string, verdict: Extract<Verdict, { allow: false }>): string {
  const target = verdict.path ? `\nPath: ${verdict.path}` : "";
  const token = verdict.token === undefined ? "" : `\nMatched command token: ${JSON.stringify(verdict.token)}`;
  return `[${GUARD_NAME}] Blocked ${tool}: ${verdict.reason} (rule ${verdict.ruleId}).${target}${token}\n${DENY_SUFFIX}`;
}
