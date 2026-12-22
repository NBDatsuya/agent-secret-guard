import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { globToRegExp, hasWildcard } from "./glob.ts";
import { gitIgnoreStatus, isExemptSegment } from "./gitignore.ts";
import { isLeaseCoveringPath, readActiveLease } from "./lease.ts";
import { baseName, isCaseInsensitive, realCandidates, resolvePath, slashes } from "./paths.ts";
import { isAllowedByPolicy, matchSecretPath } from "./rules.ts";
import type { Access, Policy, Runtime, Verdict } from "./types.ts";

/** Everything a path check needs besides the path itself. */
export interface CheckEnv {
  rt: Runtime;
  policy: Policy;
  selfRoot?: string;
}

export interface CheckOptions {
  access: Access;
  /** Apply the git-ignore rule. Set for reads, not for writes. */
  gitignore: boolean;
}

const MAX_GLOB_MATCHES = 5000;

const ALLOW: Verdict = { allow: true };

function isSelfRule(ruleId: string): boolean {
  return ruleId === "secret.guard.policy" || ruleId === "secret.guard.self";
}

function isHomeCredentialRule(ruleId: string): boolean {
  return ruleId.startsWith("secret.home.") || ruleId.startsWith("secret.cli.");
}

/** Checks one absolute forward-slash path, plus its symlink target. */
export function checkAbsolute(abs: string, options: CheckOptions, env: CheckEnv): Verdict {
  const ctx = { rt: env.rt, policy: env.policy, access: options.access, selfRoot: env.selfRoot };
  const lease = readActiveLease(env.rt);
  const candidates = realCandidates(abs, env.rt);

  for (const candidate of candidates) {
    const rule = matchSecretPath(candidate, ctx);
    if (!rule) continue;
    if (isSelfRule(rule.id)) {
      return { allow: false, ruleId: rule.id, reason: rule.reason, path: candidate };
    }
    if (lease && isLeaseCoveringPath(lease, candidate, env.rt.platform)) {
      if (!isHomeCredentialRule(rule.id) || lease.allowHome) continue;
    }
    return { allow: false, ruleId: rule.id, reason: rule.reason, path: candidate };
  }

  const unlockedAll = lease !== null && candidates.every((candidate) => isLeaseCoveringPath(lease, candidate, env.rt.platform));
  if (options.gitignore && env.policy.gitignore.enabled && !unlockedAll && !isAllowedByPolicy(abs, ctx)) {
    for (const candidate of candidates) {
      const status = gitIgnoreStatus(candidate, env.rt);
      if (!status.ignored) continue;
      const exempt = isExemptSegment(status.relativeSegments, env.policy.gitignore.exempt, isCaseInsensitive(env.rt.platform));
      if (exempt) continue;
      return {
        allow: false,
        ruleId: "gitignore.ignored",
        reason: `git-ignored file (matched \`${status.rule}\`)`,
        path: candidate,
      };
    }
  }
  return ALLOW;
}

/** Lists directory entries that match a wildcard basename, capped to keep scans bounded. */
function expandWildcard(abs: string, rt: Runtime): string[] {
  const dir = slashes(dirname(abs));
  if (hasWildcard(dir)) return [];
  const matcher = globToRegExp(baseName(abs), isCaseInsensitive(rt.platform));
  try {
    return readdirSync(dir)
      .filter((entry) => matcher.test(entry))
      .slice(0, MAX_GLOB_MATCHES)
      .map((entry) => `${dir}/${entry}`);
  } catch {
    return [];
  }
}

/**
 * Checks a raw path as an agent wrote it: expands `~` and variables, resolves it against the
 * working directory, expands wildcards against the file system and checks each result.
 */
export function checkRawPath(raw: string, cwd: string, options: CheckOptions, env: CheckEnv): Verdict {
  const abs = resolvePath(raw, cwd, env.rt);
  if (!abs) return ALLOW;

  const literal = checkAbsolute(abs, options, env);
  if (!literal.allow) return literal;

  if (hasWildcard(baseName(abs))) {
    for (const match of expandWildcard(abs, env.rt)) {
      const verdict = checkAbsolute(match, options, env);
      if (!verdict.allow) return verdict;
    }
  }
  return ALLOW;
}
