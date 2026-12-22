import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { runAgyHook, runHermesHook } from "./adapters/hooks.ts";
import { evaluateToolCall, formatDenial } from "./guard.ts";
import { TARGETS, type InstallResult, type TargetName } from "./install.ts";
import { createLease, initAuth, promptPassword, readActiveLease, revokeLease } from "./lease.ts";
import { slashes } from "./paths.ts";
import { defaultPolicy, policyPath } from "./policy.ts";

const DEFAULT_UNLOCK_TTL_MINUTES = 15;

const HELP = `agent-secret-guard

Usage:
  agent-secret-guard install [--kilo] [--hermes] [--agy] [--all]
  agent-secret-guard uninstall [--kilo] [--hermes] [--agy] [--all]
  agent-secret-guard check --path <file> [--write] [--cwd <dir>]
  agent-secret-guard check --command "<shell command>" [--cwd <dir>]
  agent-secret-guard policy init
  agent-secret-guard auth init
  agent-secret-guard unlock [-t|--ttl <minutes>] [-w|--cwd <dir> | --global] [--allow-home]
  agent-secret-guard lock
  agent-secret-guard status
  agent-secret-guard hook --hermes | --agy        (reads the tool call as JSON on stdin)

install without flags targets every agent detected on this machine.
check exits 0 when allowed and 2 when blocked.
unlock defaults to 15 minutes for the current directory, keeping home credentials locked.
`;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function selectTargets(args: string[], onlyDetected: boolean): TargetName[] {
  const names = Object.keys(TARGETS) as TargetName[];
  if (args.includes("--all")) return names;
  const chosen = names.filter((name) => args.includes(`--${name}`));
  if (chosen.length > 0) return chosen;
  return onlyDetected ? names.filter((name) => TARGETS[name].detect()) : names;
}

function report(results: InstallResult[]): void {
  for (const result of results) {
    const state = result.changed ? "updated" : "unchanged";
    console.log(`${result.target}: ${state}${result.path ? ` (${result.path})` : ""}${result.note ? `\n  ${result.note}` : ""}`);
  }
}

function runCheck(args: string[]): number {
  const cwd = option(args, "--cwd") ?? process.cwd();
  const path = option(args, "--path");
  const command = option(args, "--command");
  if (path === undefined && command === undefined) {
    console.error(HELP);
    return 1;
  }
  const call =
    command !== undefined
      ? { tool: "bash", args: { command }, cwd }
      : { tool: args.includes("--write") ? "write" : "read", args: { filePath: path }, cwd };
  const verdict = evaluateToolCall(call);
  if (verdict.allow) {
    console.log("allowed");
    return 0;
  }
  console.log(formatDenial(call.tool, verdict));
  return 2;
}

function initPolicy(): number {
  const file = policyPath();
  if (existsSync(file)) {
    console.log(`exists: ${file}`);
    return 0;
  }
  mkdirSync(dirname(file), { recursive: true });
  const policy = defaultPolicy();
  const template = {
    configFiles: policy.configFiles,
    gitignore: { enabled: policy.gitignore.enabled, exempt: [] },
    denyPaths: [],
    allowPaths: [],
    rules: { "secret.cli.config": "off" },
    protectSelf: true,
  };
  writeFileSync(file, `${JSON.stringify(template, null, 2)}\n`);
  console.log(`created: ${file}`);
  return 0;
}

async function runAuth(sub: string | undefined): Promise<number> {
  if (sub !== "init") {
    console.error("Usage: agent-secret-guard auth init");
    return 1;
  }
  try {
    const pw1 = await promptPassword("Set unlock password: ");
    const pw2 = await promptPassword("Confirm unlock password: ");
    if (!pw1 || pw1 !== pw2) {
      console.error("Password is empty or does not match.");
      return 1;
    }
    const file = initAuth(pw1);
    console.log(`initialized: ${file}`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function runUnlock(args: string[]): Promise<number> {
  const ttlRaw = option(args, "--ttl") ?? option(args, "-t");
  const ttlMinutes = ttlRaw === undefined ? DEFAULT_UNLOCK_TTL_MINUTES : Number(ttlRaw);
  const scope = args.includes("--global") ? "*" : (option(args, "--cwd") ?? option(args, "-w") ?? process.cwd());
  const allowHome = args.includes("--allow-home");
  try {
    const password = await promptPassword("Unlock password: ");
    const lease = createLease({ password, ttlMinutes, scope, allowHome });
    const homeNote = lease.allowHome ? "home credentials UNLOCKED" : "home credentials locked";
    console.log(`unlocked for ${ttlMinutes}m | scope: ${lease.scope} | ${homeNote}`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

function runLock(): number {
  console.log(revokeLease() ? "locked (lease removed)." : "already locked.");
  return 0;
}

function runStatus(): number {
  const now = Math.floor(Date.now() / 1000);
  const lease = readActiveLease({ home: slashes(homedir()) }, now);
  if (!lease) {
    console.log("status: LOCKED");
    return 0;
  }
  const remaining = Math.max(0, lease.expiresAt - now);
  const mins = Math.floor(remaining / 60);
  const secs = remaining % 60;
  const homeNote = lease.allowHome ? "home credentials UNLOCKED" : "home credentials locked";
  console.log(`status: UNLOCKED (${mins}m${secs}s left) | scope: ${lease.scope} | ${homeNote}`);
  return 0;
}

/** CLI entry. Sets the process exit code instead of exiting so stdout can flush. */
export async function main(args: string[]): Promise<void> {
  const [command, sub] = args;
  switch (command) {
    case "hook": {
      const input = await readStdin();
      const output = args.includes("--agy") ? runAgyHook(input) : args.includes("--hermes") ? runHermesHook(input) : "";
      if (output) process.stdout.write(`${output}\n`);
      return;
    }
    case "check":
      process.exitCode = runCheck(args.slice(1));
      return;
    case "install":
      report(selectTargets(args, true).map((name) => TARGETS[name].install()));
      return;
    case "uninstall":
      report(selectTargets(args, false).map((name) => TARGETS[name].uninstall()));
      return;
    case "policy":
      process.exitCode = sub === "init" ? initPolicy() : 1;
      return;
    case "auth":
      process.exitCode = await runAuth(sub);
      return;
    case "unlock":
      process.exitCode = await runUnlock(args.slice(1));
      return;
    case "lock":
      process.exitCode = runLock();
      return;
    case "status":
      process.exitCode = runStatus();
      return;
    default:
      process.stdout.write(HELP);
      process.exitCode = command === undefined || command === "help" || command === "--help" ? 0 : 1;
  }
}
