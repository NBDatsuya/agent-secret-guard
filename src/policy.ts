import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Policy } from "./types.ts";

/** Build, cache and dependency directories that stay readable even when git-ignored. */
export const DEFAULT_GITIGNORE_EXEMPT = [
  "node_modules",
  ".nuxt",
  ".output",
  ".nitro",
  ".cache",
  ".turbo",
  ".next",
  ".svelte-kit",
  ".vite",
  ".parcel-cache",
  "dist",
  "build",
  "out",
  "coverage",
  "target",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".venv",
  "venv",
  ".gradle",
  "logs",
  "*.log",
  ".DS_Store",
  "Thumbs.db",
] as const;

/** Directory of the global policy file. */
export function policyDir(home: string = homedir()): string {
  return join(home, ".config", "agent-secret-guard");
}

/** Path of the global policy file; `AGENT_SECRET_GUARD_POLICY` overrides it. */
export function policyPath(env: Record<string, string | undefined> = process.env, home?: string): string {
  return env.AGENT_SECRET_GUARD_POLICY || join(policyDir(home), "policy.json");
}

/** Returns the built-in policy. */
export function defaultPolicy(): Policy {
  return {
    configFiles: { mode: "sensitive", allow: [] },
    gitignore: { enabled: true, exempt: [...DEFAULT_GITIGNORE_EXEMPT] },
    denyPaths: [],
    allowPaths: [],
    rules: {},
    protectSelf: true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? (value as string[])
    : undefined;
}

/** Merges untrusted JSON into the default policy, ignoring fields with the wrong shape. */
export function mergePolicy(raw: unknown): Policy {
  const policy = defaultPolicy();
  if (!isRecord(raw)) return policy;

  const config = raw.configFiles;
  if (isRecord(config)) {
    if (config.mode === "all" || config.mode === "sensitive") policy.configFiles.mode = config.mode;
    policy.configFiles.allow = stringList(config.allow) ?? policy.configFiles.allow;
  }

  const gitignore = raw.gitignore;
  if (isRecord(gitignore)) {
    if (typeof gitignore.enabled === "boolean") policy.gitignore.enabled = gitignore.enabled;
    const extra = stringList(gitignore.exempt);
    if (extra) policy.gitignore.exempt = [...DEFAULT_GITIGNORE_EXEMPT, ...extra];
    const replace = stringList(gitignore.exemptOnly);
    if (replace) policy.gitignore.exempt = replace;
  }

  policy.denyPaths = stringList(raw.denyPaths) ?? policy.denyPaths;
  policy.allowPaths = stringList(raw.allowPaths) ?? policy.allowPaths;

  if (isRecord(raw.rules)) {
    for (const [id, state] of Object.entries(raw.rules)) {
      if (state === "on" || state === "off") policy.rules[id] = state;
    }
  }
  if (typeof raw.protectSelf === "boolean") policy.protectSelf = raw.protectSelf;
  return policy;
}

/** Loads the global policy. A missing or broken file falls back to the defaults. */
export function loadPolicy(
  env: Record<string, string | undefined> = process.env,
  home?: string,
): Policy {
  const file = policyPath(env, home);
  if (!existsSync(file)) return defaultPolicy();
  try {
    return mergePolicy(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return defaultPolicy();
  }
}

/** Decides whether a rule id is enabled. Exact ids win over `family.*` wildcards. */
export function isRuleEnabled(policy: Policy, id: string, defaultOn: boolean): boolean {
  const exact = policy.rules[id];
  if (exact) return exact === "on";
  const parts = id.split(".");
  for (let i = parts.length - 1; i > 0; i--) {
    const wildcard = policy.rules[`${parts.slice(0, i).join(".")}.*`];
    if (wildcard) return wildcard === "on";
  }
  return defaultOn;
}
