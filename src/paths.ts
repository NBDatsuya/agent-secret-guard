import { existsSync, realpathSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { Runtime } from "./types.ts";

/** Converts every backslash to a forward slash. */
export function slashes(path: string): string {
  return path.replace(/\\/g, "/");
}

/** True when path comparison ignores case, as on Windows and macOS file systems. */
export function isCaseInsensitive(platform: NodeJS.Platform): boolean {
  return platform === "win32" || platform === "darwin";
}

/** Lowercases text on case-insensitive platforms. */
export function fold(text: string, platform: NodeJS.Platform): string {
  return isCaseInsensitive(platform) ? text.toLowerCase() : text;
}

function lookupEnv(rt: Runtime, name: string): string | undefined {
  const upper = name.toUpperCase();
  if (upper === "HOME" || upper === "USERPROFILE") return rt.home;
  if (rt.platform === "win32") {
    const key = Object.keys(rt.env).find((candidate) => candidate.toUpperCase() === upper);
    return key ? rt.env[key] : undefined;
  }
  return rt.env[name];
}

/** Expands `~`, `$VAR`, `${VAR}`, `$env:VAR` and `%VAR%` using the runtime environment. Unknown variables stay as written. */
export function expandVars(raw: string, rt: Runtime): string {
  let text = raw;
  if (text === "~" || text.startsWith("~/") || text.startsWith("~\\")) {
    text = rt.home + text.slice(1);
  }
  const replace = (match: string, name: string): string => lookupEnv(rt, name) ?? match;
  return text
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, replace)
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, replace)
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, replace)
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, replace);
}

/** Maps MSYS (`/c/Users`) and WSL (`/mnt/c/Users`) drive paths to Windows drive paths. */
function fromUnixDrive(path: string): string {
  const match = /^\/(?:mnt\/|cygdrive\/)?([a-zA-Z])(?:\/|$)(.*)$/.exec(path);
  return match ? `${(match[1] as string).toUpperCase()}:/${match[2] ?? ""}` : path;
}

/**
 * Resolves a raw path against a working directory into an absolute forward-slash path.
 * Returns null when the directory is not absolute.
 */
export function resolvePath(raw: string, cwd: string, rt: Runtime): string | null {
  const flavor = rt.platform === "win32" ? win32 : posix;
  let expanded = expandVars(raw.trim(), rt);
  if (rt.platform === "win32") expanded = fromUnixDrive(slashes(expanded));
  if (!flavor.isAbsolute(cwd) && !flavor.isAbsolute(expanded)) return null;
  return slashes(flavor.resolve(cwd, expanded));
}

/** Returns the path plus its symlink-resolved form when they differ. */
export function realCandidates(abs: string, rt: Runtime): string[] {
  const flavor = rt.platform === "win32" ? win32 : posix;
  const found = [abs];
  try {
    const target = existsSync(abs)
      ? realpathSync.native(abs)
      : existsSync(flavor.dirname(abs))
        ? flavor.join(realpathSync.native(flavor.dirname(abs)), flavor.basename(abs))
        : undefined;
    if (target) {
      const normalized = slashes(target).replace(/^\/\/\?\//, "");
      if (fold(normalized, rt.platform) !== fold(abs, rt.platform)) found.push(normalized);
    }
  } catch {
    // Unreadable or racing paths are checked in their literal form only.
  }
  return found;
}

/** Splits an absolute path into non-empty segments. */
export function segments(abs: string): string[] {
  return abs.split("/").filter((part) => part !== "");
}

/** Last path segment. */
export function baseName(abs: string): string {
  return abs.slice(abs.lastIndexOf("/") + 1);
}

/** Segments below the home directory, or null when the path is outside it. */
export function relativeToHome(abs: string, rt: Runtime): string[] | null {
  const home = fold(slashes(rt.home).replace(/\/+$/, ""), rt.platform);
  const target = fold(abs, rt.platform);
  if (target !== home && !target.startsWith(`${home}/`)) return null;
  return segments(abs.slice(home.length));
}

/** True when `child` equals `parent` or lies below it. */
export function isInside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const c = fold(child, platform);
  const p = fold(parent.replace(/\/+$/, ""), platform);
  return c === p || c.startsWith(`${p}/`);
}
