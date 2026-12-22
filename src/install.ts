import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GUARD_NAME } from "./types.ts";

export interface InstallResult {
  target: string;
  changed: boolean;
  path?: string;
  note?: string;
}

const MANAGED_MARK = `managed by ${GUARD_NAME}`;
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = join(PACKAGE_ROOT, "bin", "agent-secret-guard.mjs");
const KILO_ADAPTER = join(PACKAGE_ROOT, "src", "adapters", "kilo.ts");
const HERMES_TOOLS = ["terminal", "read_file", "write_file", "patch", "search_files", "execute_code"] as const;
const HERMES_TIMEOUT_SECONDS = 30;
const AGY_TIMEOUT_SECONDS = 30;

function onPath(name: string): boolean {
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", [name], { encoding: "utf8" });
  return probe.status === 0;
}

function hookCommand(flag: string): string {
  return `"${process.execPath}" "${CLI_PATH}" hook ${flag}`;
}

// ---------------------------------------------------------------- Kilo

/** Directory Kilo reads global config from. */
export function kiloConfigDir(): string {
  return process.env.KILO_CONFIG_DIR || join(homedir(), ".config", "kilo");
}

function kiloShimPath(): string {
  return join(kiloConfigDir(), "plugin", `${GUARD_NAME}.ts`);
}

export function detectKilo(): boolean {
  return existsSync(kiloConfigDir()) || onPath("kilo");
}

/** Writes a one-line plugin that re-exports the guard from this checkout. */
export function installKilo(): InstallResult {
  const path = kiloShimPath();
  mkdirSync(dirname(path), { recursive: true });
  const body = `// ${MANAGED_MARK}. Reinstall with: agent-secret-guard install --kilo\nexport { default } from ${JSON.stringify(pathToFileURL(KILO_ADAPTER).href)};\n`;
  const changed = !existsSync(path) || readFileSync(path, "utf8") !== body;
  if (changed) writeFileSync(path, body);
  return { target: "kilo", changed, path, note: "Restart Kilo to load the plugin." };
}

export function uninstallKilo(): InstallResult {
  const path = kiloShimPath();
  if (!existsSync(path) || !readFileSync(path, "utf8").includes(MANAGED_MARK)) return { target: "kilo", changed: false, path };
  rmSync(path);
  return { target: "kilo", changed: true, path };
}

// ---------------------------------------------------------------- Hermes

/** Finds the Hermes home directory: `hermes config path`, then HERMES_HOME, then ~/.hermes. */
export function hermesHome(): string {
  const probe = spawnSync("hermes", ["config", "path"], { encoding: "utf8" });
  if (probe.status === 0) {
    const line = probe.stdout.split(/\r?\n/).map((item) => item.trim()).filter(Boolean).at(-1);
    if (line && existsSync(dirname(line))) return dirname(line);
  }
  return process.env.HERMES_HOME || join(homedir(), ".hermes");
}

export function detectHermes(): boolean {
  return onPath("hermes");
}

function hermesPluginSource(): string {
  const analyzer = JSON.stringify([process.execPath, CLI_PATH, "hook", "--hermes"]);
  return `# ${MANAGED_MARK}. Do not edit. Reinstall with: agent-secret-guard install --hermes
"""Guard for Hermes Agent: forwards pre_tool_call to the agent-secret-guard analyzer.

The analyzer prints nothing to allow and {"action": "block", "message": ...} to block.
Every transport failure is returned as a block that names its cause.
"""

import json
import os
import subprocess

SUPPORTED_TOOLS = ${JSON.stringify(HERMES_TOOLS)}
ANALYZER = ${analyzer}
TIMEOUT_SECONDS = ${HERMES_TIMEOUT_SECONDS}


def _block(detail):
    return {"action": "block", "message": "agent-secret-guard failed closed: " + detail}


def _cwd(tool_name, task_id):
    """Best-effort directory Hermes runs the call in; falls back to the process directory."""
    try:
        if tool_name == "terminal":
            from tools.approval import get_current_session_key
            from tools.terminal_tool import get_session_cwd

            return (
                get_session_cwd(get_current_session_key(default="") or (task_id or ""))
                or os.environ.get("TERMINAL_CWD")
                or os.getcwd()
            )
        from tools.file_tools import _resolve_base_dir

        return str(_resolve_base_dir(task_id or "default"))
    except Exception:
        return os.environ.get("TERMINAL_CWD") or os.getcwd()


def _pre_tool_call(tool_name="", args=None, session_id="", task_id="", **_):
    if tool_name not in SUPPORTED_TOOLS:
        return None
    if not os.path.exists(ANALYZER[0]) or not os.path.exists(ANALYZER[1]):
        return _block("analyzer not found: " + ANALYZER[1])

    payload = json.dumps(
        {
            "hook_event_name": "pre_tool_call",
            "tool_name": tool_name,
            "tool_input": args if isinstance(args, dict) else None,
            "session_id": session_id if isinstance(session_id, str) else "",
            "cwd": _cwd(tool_name, task_id),
        }
    )
    creation = 0x08000000 if os.name == "nt" else 0
    try:
        completed = subprocess.run(
            ANALYZER,
            input=payload,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=TIMEOUT_SECONDS,
            cwd=os.path.expanduser("~"),
            creationflags=creation,
        )
    except subprocess.TimeoutExpired:
        return _block("analysis timed out after %ss." % TIMEOUT_SECONDS)
    except OSError as error:
        return _block("analysis could not start (%s)." % error)

    if completed.returncode != 0:
        return _block("analysis exited with status %s." % completed.returncode)
    directive = (completed.stdout or "").strip()
    if not directive:
        return None
    try:
        parsed = json.loads(directive)
    except ValueError:
        return _block("analysis returned unreadable output.")
    if isinstance(parsed, dict) and parsed.get("action") == "block" and isinstance(parsed.get("message"), str):
        return parsed
    return _block("analysis returned an unexpected directive.")


def register(ctx):
    ctx.register_hook("pre_tool_call", _pre_tool_call)
`;
}

function hermesManifest(): string {
  return `# ${MANAGED_MARK}. Do not edit.
name: ${GUARD_NAME}
version: "0.1.0"
description: "Block reads and writes of secrets, sensitive config and git-ignored files before Hermes runs a tool."
author: "${GUARD_NAME}"
provides_hooks:
  - pre_tool_call
`;
}

export function installHermes(): InstallResult {
  const dir = join(hermesHome(), "plugins", GUARD_NAME);
  mkdirSync(dir, { recursive: true });
  const files: [string, string][] = [
    ["__init__.py", hermesPluginSource()],
    ["plugin.yaml", hermesManifest()],
  ];
  let changed = false;
  for (const [name, content] of files) {
    const file = join(dir, name);
    if (existsSync(file) && !readFileSync(file, "utf8").includes(MANAGED_MARK)) {
      return { target: "hermes", changed: false, path: dir, note: `Refusing to overwrite unmanaged file ${file}.` };
    }
    if (!existsSync(file) || readFileSync(file, "utf8") !== content) {
      writeFileSync(file, content);
      changed = true;
    }
  }
  const enable = spawnSync("hermes", ["plugins", "enable", GUARD_NAME, "--no-allow-tool-override"], { encoding: "utf8" });
  const note =
    enable.status === 0
      ? "Enabled. Restart Hermes to load the plugin."
      : `Run \`hermes plugins enable ${GUARD_NAME}\` yourself (automatic enable failed: ${(enable.stderr || enable.stdout || "").trim().split("\n")[0]}).`;
  return { target: "hermes", changed, path: dir, note };
}

export function uninstallHermes(): InstallResult {
  const dir = join(hermesHome(), "plugins", GUARD_NAME);
  const init = join(dir, "__init__.py");
  if (!existsSync(init) || !readFileSync(init, "utf8").includes(MANAGED_MARK)) return { target: "hermes", changed: false, path: dir };
  spawnSync("hermes", ["plugins", "disable", GUARD_NAME], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  return { target: "hermes", changed: true, path: dir, note: "Restart Hermes." };
}

// ---------------------------------------------------------------- Antigravity CLI

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function agyHooksPath(): string {
  return join(homedir(), ".gemini", "config", "hooks.json");
}

export function detectAgy(): boolean {
  return onPath("agy") || onPath("antigravity-cli");
}

function readAgyConfig(path: string): JsonObject {
  if (!existsSync(path)) return {};
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isObject(parsed)) throw new Error(`${path} must hold a JSON object`);
  return parsed;
}

export function installAgy(): InstallResult {
  const path = agyHooksPath();
  const command = hookCommand("--agy");
  const config = readAgyConfig(path);
  const existing = config[GUARD_NAME];
  const desired = {
    PreToolUse: [{ hooks: [{ type: "command", command, timeout: AGY_TIMEOUT_SECONDS }] }],
  };
  const changed = JSON.stringify(existing) !== JSON.stringify(desired);
  if (changed) {
    config[GUARD_NAME] = desired;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  }
  return { target: "antigravity", changed, path, note: "Hook registered in ~/.gemini/config/hooks.json." };
}

export function uninstallAgy(): InstallResult {
  const path = agyHooksPath();
  if (!existsSync(path)) return { target: "antigravity", changed: false, path };
  const config = readAgyConfig(path);
  if (config[GUARD_NAME] === undefined) return { target: "antigravity", changed: false, path };
  delete config[GUARD_NAME];
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  return { target: "antigravity", changed: true, path };
}

export const TARGETS = {
  kilo: { detect: detectKilo, install: installKilo, uninstall: uninstallKilo },
  hermes: { detect: detectHermes, install: installHermes, uninstall: uninstallHermes },
  agy: { detect: detectAgy, install: installAgy, uninstall: uninstallAgy },
} as const;

export type TargetName = keyof typeof TARGETS;
