/** Shared types for the guard. */

export type Verdict =
  | { allow: true }
  | { allow: false; ruleId: string; reason: string; path?: string; token?: string };

export type Access = "read" | "write";

export type Platform = NodeJS.Platform;

/** Where a guarded process runs: home directory, environment and OS flavor. */
export interface Runtime {
  home: string;
  platform: Platform;
  env: Record<string, string | undefined>;
}

export interface ConfigFilesPolicy {
  /** "sensitive" blocks yml/toml/json config files by name tokens; "all" blocks every yml/yaml/toml. */
  mode: "sensitive" | "all";
  /** Globs that stay readable when mode is "all", or when a name token would otherwise match. */
  allow: string[];
}

export interface GitignorePolicy {
  enabled: boolean;
  /** Path segments (globs allowed) that are never treated as git-ignored, e.g. build and dependency dirs. */
  exempt: string[];
}

export interface Policy {
  configFiles: ConfigFilesPolicy;
  gitignore: GitignorePolicy;
  /** Always-blocked globs. Nothing relaxes these. */
  denyPaths: string[];
  /** Globs exempt from name-based rules and the gitignore rule. Home-directory and CLI credential rules ignore this. */
  allowPaths: string[];
  /** Rule id (or `family.*`) to "on" / "off". */
  rules: Record<string, "on" | "off">;
  /** Block writes into this package's own source tree. */
  protectSelf: boolean;
}

export const GUARD_NAME = "agent-secret-guard";

export const DENY_SUFFIX =
  "Do not work around this block with another tool or command. If you need the value or access, ask the user.";
