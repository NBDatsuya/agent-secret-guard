import { existsSync, readFileSync, statSync } from "node:fs";
import type { Runtime } from "./types.ts";
import { escapeRegex } from "./glob.ts";
import { isCaseInsensitive, segments } from "./paths.ts";

interface IgnoreRule {
  negate: boolean;
  dirOnly: boolean;
  regex: RegExp;
  line: string;
}

export interface IgnoreStatus {
  ignored: boolean;
  /** Path segments below the repository root. */
  relativeSegments: string[];
  /** The matching pattern line, when ignored. */
  rule?: string;
  /** The ignore file that holds the pattern. */
  file?: string;
}

interface CachedFile {
  mtimeMs: number;
  rules: IgnoreRule[];
}

const fileCache = new Map<string, CachedFile>();

/** Converts the glob body of a gitignore pattern to a RegExp source. */
function globBody(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] as string;
    if (ch === "\\" && i + 1 < pattern.length) {
      out += escapeRegex(pattern[++i] as string);
    } else if (ch === "*") {
      const starts = i === 0 || pattern[i - 1] === "/";
      if (pattern[i + 1] === "*" && starts && (pattern[i + 2] === "/" || i + 2 === pattern.length)) {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        while (pattern[i + 1] === "*") i++;
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "[") {
      const close = pattern.indexOf("]", i + 2);
      if (close === -1) {
        out += "\\[";
      } else {
        let body = pattern.slice(i + 1, close);
        if (body.startsWith("!")) body = `^${body.slice(1)}`;
        out += `[${body.replace(/\\/g, "\\\\")}]`;
        i = close;
      }
    } else {
      out += escapeRegex(ch);
    }
  }
  return out;
}

/** Parses one gitignore line. Returns null for blanks and comments. */
export function parseIgnoreLine(raw: string, caseInsensitive: boolean): IgnoreRule | null {
  let line = raw.replace(/\r$/, "").replace(/(?<!\\)[ \t]+$/, "");
  if (line === "" || line.startsWith("#")) return null;

  let negate = false;
  if (line.startsWith("!")) {
    negate = true;
    line = line.slice(1);
  } else if (line.startsWith("\\!") || line.startsWith("\\#")) {
    line = line.slice(1);
  }

  let dirOnly = false;
  if (line.endsWith("/")) {
    dirOnly = true;
    line = line.replace(/\/+$/, "");
  }
  if (line === "") return null;

  const anchored = line.includes("/");
  if (line.startsWith("/")) line = line.slice(1);

  const body = globBody(line);
  const source = anchored ? `^${body}$` : `^(?:.*/)?${body}$`;
  return { negate, dirOnly, regex: new RegExp(source, caseInsensitive ? "i" : ""), line: raw.trim() };
}

/** Loads and caches the rules of one ignore file by modification time. */
function loadRules(file: string, caseInsensitive: boolean): IgnoreRule[] {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return [];
  }
  const key = `${caseInsensitive ? "i" : "s"}:${file}`;
  const cached = fileCache.get(key);
  if (cached && cached.mtimeMs === mtimeMs) return cached.rules;
  let rules: IgnoreRule[] = [];
  try {
    rules = readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line) => {
        const rule = parseIgnoreLine(line, caseInsensitive);
        return rule ? [rule] : [];
      });
  } catch {
    rules = [];
  }
  fileCache.set(key, { mtimeMs, rules });
  return rules;
}

/** Walks up from a path to the nearest directory that holds `.git`. */
export function findGitRoot(abs: string): string | null {
  let dir = abs.includes("/") ? abs.slice(0, abs.lastIndexOf("/")) : abs;
  for (let guard = 0; guard < 64; guard++) {
    if (dir !== "" && existsSync(`${dir}/.git`)) return dir;
    const slash = dir.lastIndexOf("/");
    if (slash <= 0) return null;
    dir = dir.slice(0, slash);
  }
  return null;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

interface IgnoreSource {
  file: string;
  baseSegments: number;
  rules: IgnoreRule[];
}

/** Collects ignore files that apply to a path, from lowest to highest precedence. */
function sourcesFor(root: string, relSegments: string[], upTo: number, ci: boolean): IgnoreSource[] {
  const sources: IgnoreSource[] = [];
  const exclude = `${root}/.git/info/exclude`;
  sources.push({ file: exclude, baseSegments: 0, rules: loadRules(exclude, ci) });
  for (let depth = 0; depth < upTo; depth++) {
    const dir = [root, ...relSegments.slice(0, depth)].join("/");
    const file = `${dir}/.gitignore`;
    sources.push({ file, baseSegments: depth, rules: loadRules(file, ci) });
  }
  return sources;
}

/**
 * Reports whether git ignores a path. A path is ignored when it, or any parent directory,
 * matches an ignore rule. Parent directories cannot be re-included by later negations.
 */
export function gitIgnoreStatus(abs: string, rt: Runtime): IgnoreStatus {
  const root = findGitRoot(abs);
  if (!root) return { ignored: false, relativeSegments: [] };
  const ci = isCaseInsensitive(rt.platform);
  const rootFolded = ci ? root.toLowerCase() : root;
  const absFolded = ci ? abs.toLowerCase() : abs;
  if (!absFolded.startsWith(`${rootFolded}/`)) return { ignored: false, relativeSegments: [] };

  const relativeSegments = segments(abs.slice(root.length));
  if (relativeSegments[0] === ".git") return { ignored: false, relativeSegments };

  for (let end = 1; end <= relativeSegments.length; end++) {
    const prefix = relativeSegments.slice(0, end);
    const isDir = end < relativeSegments.length || isDirectory(abs);
    let state: { ignored: boolean; rule?: string; file?: string } = { ignored: false };

    for (const source of sourcesFor(root, relativeSegments, end, ci)) {
      if (source.rules.length === 0) continue;
      const rel = prefix.slice(source.baseSegments).join("/");
      for (const rule of source.rules) {
        if (rule.dirOnly && !isDir) continue;
        if (rule.regex.test(rel)) {
          state = rule.negate ? { ignored: false } : { ignored: true, rule: rule.line, file: source.file };
        }
      }
    }
    if (state.ignored) return { ...state, relativeSegments };
  }
  return { ignored: false, relativeSegments };
}

/** True when any path segment matches one of the exempt names or `*.ext` globs. */
export function isExemptSegment(relativeSegments: readonly string[], exempt: readonly string[], ci: boolean): boolean {
  const compiled = exempt.map((pattern) => new RegExp(`^${pattern.split("*").map(escapeRegex).join("[^/]*")}$`, ci ? "i" : ""));
  return relativeSegments.some((part) => compiled.some((regex) => regex.test(part)));
}
