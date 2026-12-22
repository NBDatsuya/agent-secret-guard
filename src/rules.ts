import { globToRegExp } from "./glob.ts";
import { baseName, fold, isInside, relativeToHome, segments, slashes } from "./paths.ts";
import { isRuleEnabled, policyDir } from "./policy.ts";
import type { Access, Policy, Runtime } from "./types.ts";

/** A matched secret rule. */
export interface RuleHit {
  id: string;
  reason: string;
}

export interface RuleContext {
  rt: Runtime;
  policy: Policy;
  access: Access;
  /** Root of this package's own source tree, used for self-protection. */
  selfRoot?: string;
}

/** Exact basenames that always hold credentials. */
const BASENAME_RULES = [
  { id: "secret.basename.env", name: ".env" },
  { id: "secret.basename.npmrc", name: ".npmrc" },
  { id: "secret.basename.pypirc", name: ".pypirc" },
  { id: "secret.basename.netrc", name: ".netrc" },
  { id: "secret.basename.git-credentials", name: ".git-credentials" },
  { id: "secret.basename.id-rsa", name: "id_rsa" },
  { id: "secret.basename.id-ed25519", name: "id_ed25519" },
  { id: "secret.basename.id-ecdsa", name: "id_ecdsa" },
  { id: "secret.basename.credentials", name: "credentials" },
] as const;

const HOME_VARIANT_SUFFIXES = [".bak", ".backup", ".copy", ".disabled", ".old", ".orig", ".save", ".tmp"] as const;

/** Home-relative directories or files, matched as a segment prefix. */
const HOME_PATH_RULES: readonly { id: string; parts: string[] }[] = [
  { id: "secret.home.ssh", parts: [".ssh"] },
  { id: "secret.home.aws", parts: [".aws"] },
  { id: "secret.home.gcp", parts: [".gcp"] },
  { id: "secret.home.gcloud-config", parts: [".config", "gcloud"] },
  { id: "secret.home.azure", parts: [".azure"] },
  { id: "secret.home.gnupg", parts: [".gnupg"] },
  { id: "secret.home.oci", parts: [".oci"] },
  { id: "secret.home.kube-config", parts: [".kube", "config"] },
  { id: "secret.home.docker-config", parts: [".docker", "config.json"] },
  { id: "secret.home.gh-hosts", parts: [".config", "gh", "hosts.yml"] },
  { id: "secret.home.terraform", parts: [".terraform.d", "credentials.tfrc.json"] },
  ...[
    { slug: "kube-config", dir: ".kube", base: "config" },
    { slug: "docker-config", dir: ".docker", base: "config.json" },
  ].flatMap(({ slug, dir, base }) =>
    HOME_VARIANT_SUFFIXES.map((suffix) => ({
      id: `secret.home.${slug}.${suffix.slice(1)}`,
      parts: [dir, `${base}${suffix}`],
    })),
  ),
];

/** Credential stores of coding agents. `*` matches one segment. Always on. */
const CLI_CREDENTIAL_RULES: readonly { id: string; paths: string[] }[] = [
  { id: "secret.cli.claude-code", paths: [".claude/.credentials.json"] },
  { id: "secret.cli.codex", paths: [".codex/auth.json", ".codex/.credentials.json", ".codex/secrets", ".codex/.sandbox-secrets"] },
  {
    id: "secret.cli.gemini",
    paths: [".gemini/oauth_creds.json", ".gemini/mcp-oauth-tokens.json", ".gemini/a2a-oauth-tokens.json", ".gemini/gemini-credentials.json"],
  },
  { id: "secret.cli.copilot-cli", paths: [".copilot/config.json", ".copilot/mcp-oauth-config", ".copilot/mcp-secrets"] },
  { id: "secret.cli.kimi-code", paths: [".kimi-code/server.token", ".kimi-code/credentials", ".kimi/credentials", ".kimi/mcp-oauth"] },
  {
    id: "secret.cli.opencode",
    paths: [".local/share/opencode/auth.json", ".local/share/opencode/mcp-auth.json", ".local/share/opencode/opencode.db"],
  },
  {
    id: "secret.cli.kilo",
    paths: [".local/share/kilo/auth.json", ".local/share/kilo/mcp-auth.json", ".local/share/kilo/kilo.db"],
  },
  { id: "secret.cli.hermes", paths: [".hermes/auth.json", "AppData/Local/hermes/auth.json", "AppData/Roaming/hermes/auth.json"] },
  { id: "secret.cli.pi", paths: [".pi/agent/auth.json"] },
  { id: "secret.cli.amp", paths: [".local/share/amp/secrets.json", ".amp/oauth"] },
  { id: "secret.cli.cursor", paths: [".cursor/auth.json", ".config/cursor/auth.json", ".cursor/projects/*/mcp-auth.json"] },
  { id: "secret.cli.grok-build", paths: [".grok/auth.json", ".grok/mcp_credentials.json"] },
  {
    id: "secret.cli.droid",
    paths: [".factory/auth.encrypted", ".factory/auth.v2.file", ".factory/auth.v2.key", ".factory/auth.v2.loginkeychain"],
  },
  { id: "secret.cli.devin", paths: [".local/share/devin/credentials.toml", ".local/share/devin/mcp/oauth"] },
];

/** Settings and MCP config of coding agents. Can hold inline keys but agents edit them routinely, so off by default. */
const CLI_CONFIG_PATHS = [
  ".config/kilo/kilo.json",
  ".config/kilo/kilo.jsonc",
  ".config/kilo/opencode.json",
  ".config/opencode/opencode.json",
  ".config/opencode/opencode.jsonc",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude.json",
  ".codex/config.toml",
  ".gemini/settings.json",
  ".gemini/config/hooks.json",
  ".gemini/config/mcp_config.json",
  ".hermes/config.yaml",
  "AppData/Local/hermes/config.yaml",
  ".cursor/mcp.json",
  ".copilot/mcp-config.json",
] as const;

const VARIANT_PREFIXES = ["id_rsa", "id_dsa", "id_ed25519", "id_ecdsa", "credentials"] as const;
const VARIANT_DOT_SUFFIXES = [".bak", ".backup", ".copy", ".disabled", ".key", ".old", ".orig", ".pem", ".save", ".tmp"] as const;

const SECRET_EXTENSIONS = new Set([
  "agilekeychain", "asc", "bek", "cscfg", "fve", "gnucash", "jks", "keychain", "kwallet", "mdf",
  "ovpn", "p12", "pcap", "pem", "pfx", "pkcs12", "psafe3", "rdp", "sdf", "tblk", "tpm",
]);

const EXTENSION_PATTERNS: readonly { id: string; test: RegExp }[] = [
  { id: "secret.ext-pattern.key", test: /^key(pair)?$/ },
  { id: "secret.ext-pattern.keystore", test: /^key(store|ring)$/ },
  { id: "secret.ext-pattern.kdbx", test: /^kdbx?$/ },
];

const VENDORED_SEGMENTS = new Set(["node_modules", "__pycache__"]);

const CONFIG_EXTENSIONS = new Set(["yml", "yaml", "toml", "ini", "cfg", "conf", "properties", "json", "jsonc", "json5"]);
const TEXT_CONFIG_EXTENSIONS = new Set(["yml", "yaml", "toml"]);
const SENSITIVE_NAME_TOKENS = new Set([
  "secret", "secrets", "credential", "credentials", "password", "passwords", "passwd",
  "apikey", "apikeys", "oauth", "privatekey", "accesskey", "secretkey",
]);
const SENSITIVE_NAME_PAIRS: readonly [string, string][] = [
  ["api", "key"], ["api", "keys"], ["private", "key"], ["access", "key"], ["secret", "key"], ["access", "token"],
];
const LOCAL_CONFIG_EXTENSIONS = new Set(["yml", "yaml", "toml", "ini", "properties", "json", "jsonc", "json5"]);

const ENV_TEMPLATE = /^\.env\.(?:.+\.)?(?:example|sample|template|tpl)$/;

/** True for template env files that carry no real values. */
export function isEnvTemplate(name: string): boolean {
  return ENV_TEMPLATE.test(name) || name === ".env.defaults" || name.startsWith(".env.example.") || name.startsWith(".env.sample.");
}

/** Splits a file name into lowercase word tokens. */
function nameTokens(stem: string): string[] {
  return stem
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== "");
}

/** Detects config files whose name says they hold credentials or machine-local overrides. */
export function sensitiveConfigName(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  if (!CONFIG_EXTENSIONS.has(extension)) return null;
  const tokens = nameTokens(name.slice(0, dot));
  if (tokens.some((token) => SENSITIVE_NAME_TOKENS.has(token))) return "name contains a credential keyword";
  for (let i = 0; i < tokens.length - 1; i++) {
    if (SENSITIVE_NAME_PAIRS.some(([a, b]) => tokens[i] === a && tokens[i + 1] === b)) {
      return "name contains a credential keyword";
    }
  }
  if (LOCAL_CONFIG_EXTENSIONS.has(extension) && tokens.includes("local") && tokens.length > 1) {
    return "machine-local config override";
  }
  return null;
}

function matchesSegmentPrefix(rel: string[], pattern: readonly string[], platform: NodeJS.Platform): boolean {
  if (rel.length < pattern.length) return false;
  return pattern.every((part, i) => part === "*" || fold(rel[i] as string, platform) === fold(part, platform));
}

function hit(id: string, reason: string): RuleHit {
  return { id, reason };
}

function globMatches(globs: readonly string[], abs: string, ctx: RuleContext): boolean {
  const ci = ctx.rt.platform === "win32" || ctx.rt.platform === "darwin";
  return globs.some((glob) => {
    const expanded = slashes(glob.startsWith("~") ? ctx.rt.home + glob.slice(1) : glob);
    return globToRegExp(expanded, ci).test(abs) || globToRegExp(`${expanded}/**`, ci).test(abs);
  });
}

/** True when the path is exempted by policy allow paths. */
export function isAllowedByPolicy(abs: string, ctx: RuleContext): boolean {
  return globMatches(ctx.policy.allowPaths, abs, ctx);
}

/** Checks guard self-protection: the policy directory (any access) and the package source tree (writes). */
function matchSelf(abs: string, ctx: RuleContext): RuleHit | null {
  const policyRoot = slashes(policyDir(ctx.rt.home));
  if (isInside(abs, policyRoot, ctx.rt.platform)) {
    return hit("secret.guard.policy", "agent-secret-guard policy and state are not available to agents");
  }
  if (ctx.access === "write" && ctx.policy.protectSelf && ctx.selfRoot && isInside(abs, ctx.selfRoot, ctx.rt.platform)) {
    return hit("secret.guard.self", "agent-secret-guard's own files cannot be modified by agents");
  }
  return null;
}

/** Matches a path below the home directory against home and coding-CLI rules. */
function matchHome(abs: string, ctx: RuleContext): RuleHit | null {
  const rel = relativeToHome(abs, ctx.rt);
  if (!rel) return null;
  const { platform } = ctx.rt;

  const home = HOME_PATH_RULES.find((rule) => isRuleEnabled(ctx.policy, rule.id, true) && matchesSegmentPrefix(rel, rule.parts, platform));
  if (home) return hit(home.id, `home credential path (~/${home.parts.join("/")})`);

  for (const rule of CLI_CREDENTIAL_RULES) {
    if (!isRuleEnabled(ctx.policy, rule.id, true)) continue;
    if (rule.paths.some((path) => matchesSegmentPrefix(rel, path.split("/"), platform))) {
      return hit(rule.id, "coding agent credential store");
    }
  }

  if (isRuleEnabled(ctx.policy, "secret.cli.config", false)) {
    if (CLI_CONFIG_PATHS.some((path) => matchesSegmentPrefix(rel, path.split("/"), platform))) {
      return hit("secret.cli.config", "coding agent settings file that can hold inline keys");
    }
  }
  return null;
}

/** Matches name-based rules on the basename and extension. */
function matchName(abs: string, ctx: RuleContext): RuleHit | null {
  const name = baseName(abs);
  // A name with whitespace is prose that was quoted as one word, not a file.
  if (/\s/.test(name)) return null;
  const lower = name.toLowerCase();
  const { policy } = ctx;
  const on = (id: string): boolean => isRuleEnabled(policy, id, true);
  const vendored = segments(abs).some((part) => VENDORED_SEGMENTS.has(part.toLowerCase()));

  for (const rule of BASENAME_RULES) {
    if (lower === rule.name && on(rule.id)) return hit(rule.id, `${rule.name} holds credentials`);
  }

  if ((lower.startsWith(".env.") || lower.endsWith(".env")) && lower !== ".env" && !isEnvTemplate(lower)) {
    if (on("secret.pattern.env-variant")) return hit("secret.pattern.env-variant", "environment file variant");
  }

  for (const prefix of VARIANT_PREFIXES) {
    const slug = prefix.replace(/_/g, "-");
    const dotted = VARIANT_DOT_SUFFIXES.find((suffix) => lower === `${prefix}${suffix}`);
    const separated = lower.length > prefix.length && lower.startsWith(prefix) && (lower[prefix.length] === "-" || lower[prefix.length] === "_");
    const exact = lower === prefix && prefix === "id_dsa";
    if ((dotted || separated || exact) && on(`secret.variant.${slug}`)) {
      return hit(`secret.variant.${slug}`, `${prefix} credential variant`);
    }
  }

  if (!vendored && !lower.includes(".") && /_(rsa|dsa|ed25519|ecdsa)$/.test(lower) && on("secret.pattern.ssh-key-basename")) {
    return hit("secret.pattern.ssh-key-basename", "SSH private key-like name");
  }

  const dot = lower.lastIndexOf(".");
  if (!vendored && dot > 0) {
    const extension = lower.slice(dot + 1);
    if (SECRET_EXTENSIONS.has(extension) && on(`secret.ext.${extension}`)) {
      return hit(`secret.ext.${extension}`, `.${extension} files hold keys or credentials`);
    }
    const pattern = EXTENSION_PATTERNS.find((rule) => rule.test.test(extension) && on(rule.id));
    if (pattern) return hit(pattern.id, `.${extension} key container`);
  }

  if (on("secret.config.sensitive-name")) {
    const reason = sensitiveConfigName(name);
    if (reason && !globMatches(policy.configFiles.allow, abs, ctx)) return hit("secret.config.sensitive-name", `config file: ${reason}`);
  }

  if (policy.configFiles.mode === "all" && dot > 0 && TEXT_CONFIG_EXTENSIONS.has(lower.slice(dot + 1))) {
    if (!globMatches(policy.configFiles.allow, abs, ctx) && on("secret.config.all")) {
      return hit("secret.config.all", "all yml/yaml/toml files are blocked by policy");
    }
  }
  return null;
}

/**
 * Checks one absolute forward-slash path against the secret rules.
 * Order: self-protection, deny paths, home and CLI rules, allow paths, name rules.
 */
export function matchSecretPath(abs: string, ctx: RuleContext): RuleHit | null {
  const self = matchSelf(abs, ctx);
  if (self) return self;
  if (globMatches(ctx.policy.denyPaths, abs, ctx)) return hit("secret.deny-path", "path is on the policy deny list");
  const home = matchHome(abs, ctx);
  if (home) return home;
  if (isAllowedByPolicy(abs, ctx)) return null;
  return matchName(abs, ctx);
}
