import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isInside, slashes } from "./paths.ts";
import { policyDir } from "./policy.ts";
import type { Runtime } from "./types.ts";

export interface AuthRecord {
  version: 1;
  salt: string;
  passwordHash: string;
  hmacKey: string;
}

export interface LeaseRecord {
  version: 1;
  expiresAt: number;
  scope: string;
  allowHome: boolean;
  sig: string;
}

export interface CreateLeaseOptions {
  password: string;
  ttlMinutes: number;
  scope: string;
  allowHome?: boolean;
  now?: number;
  home?: string;
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const FILE_MODE = 0o600;
const HEX_RE = /^[0-9a-f]+$/i;

/** Path to the password hash and HMAC signing key. */
export function authPath(home: string = homedir()): string {
  return join(policyDir(home), "auth.json");
}

/** Path to the active temporary unlock lease. */
export function leasePath(home: string = homedir()): string {
  return join(policyDir(home), "lease.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hashPassword(password: string, saltHex: string): string {
  return scryptSync(password, Buffer.from(saltHex, "hex"), KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  }).toString("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!HEX_RE.test(a) || !HEX_RE.test(b) || a.length !== b.length || a.length % 2 !== 0) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

function normalizeScope(scope: string): string {
  if (scope === "*") return "*";
  return slashes(resolve(scope)).replace(/\/+$/, "");
}

function signLease(hmacKeyHex: string, expiresAt: number, scope: string, allowHome: boolean): string {
  const payload = `v1|${expiresAt}|${scope}|${allowHome ? "1" : "0"}`;
  return createHmac("sha256", Buffer.from(hmacKeyHex, "hex")).update(payload, "utf8").digest("hex");
}

function parseAuth(raw: unknown): AuthRecord | null {
  if (!isRecord(raw)) return null;
  if (
    raw.version !== 1 ||
    typeof raw.salt !== "string" ||
    typeof raw.passwordHash !== "string" ||
    typeof raw.hmacKey !== "string" ||
    !HEX_RE.test(raw.salt) ||
    !HEX_RE.test(raw.passwordHash) ||
    !HEX_RE.test(raw.hmacKey)
  ) {
    return null;
  }
  return { version: 1, salt: raw.salt, passwordHash: raw.passwordHash, hmacKey: raw.hmacKey };
}

function parseLease(raw: unknown): LeaseRecord | null {
  if (!isRecord(raw)) return null;
  if (
    raw.version !== 1 ||
    typeof raw.expiresAt !== "number" ||
    !Number.isInteger(raw.expiresAt) ||
    typeof raw.scope !== "string" ||
    raw.scope === "" ||
    typeof raw.allowHome !== "boolean" ||
    typeof raw.sig !== "string" ||
    !HEX_RE.test(raw.sig)
  ) {
    return null;
  }
  return {
    version: 1,
    expiresAt: raw.expiresAt,
    scope: raw.scope,
    allowHome: raw.allowHome,
    sig: raw.sig,
  };
}

/** Initializes the password hash and HMAC signing key in the policy directory. */
export function initAuth(password: string, home: string = homedir()): string {
  if (password.length === 0) throw new Error("Password cannot be empty.");
  const dir = policyDir(home);
  mkdirSync(dir, { recursive: true });
  const salt = randomBytes(SALT_BYTES).toString("hex");
  const auth: AuthRecord = {
    version: 1,
    salt,
    passwordHash: hashPassword(password, salt),
    hmacKey: randomBytes(KEY_BYTES).toString("hex"),
  };
  const file = authPath(home);
  writeFileSync(file, `${JSON.stringify(auth, null, 2)}\n`, { mode: FILE_MODE });
  return file;
}

/** Verifies a plaintext password against a stored AuthRecord. */
export function verifyPassword(password: string, auth: AuthRecord): boolean {
  return timingSafeHexEqual(hashPassword(password, auth.salt), auth.passwordHash);
}

/** Validates the password and writes a signed, time-limited unlock lease. */
export function createLease(options: CreateLeaseOptions): LeaseRecord {
  if (!Number.isFinite(options.ttlMinutes) || options.ttlMinutes <= 0) {
    throw new Error("TTL must be a positive number of minutes.");
  }
  const home = options.home ?? homedir();
  const file = authPath(home);
  if (!existsSync(file)) {
    throw new Error("Auth is not initialized. Run `agent-secret-guard auth init` first.");
  }
  const auth = parseAuth(JSON.parse(readFileSync(file, "utf8")));
  if (!auth) throw new Error("Stored auth file is invalid. Re-run `agent-secret-guard auth init`.");
  if (!verifyPassword(options.password, auth)) throw new Error("Invalid password.");

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const expiresAt = now + Math.round(options.ttlMinutes * 60);
  const scope = normalizeScope(options.scope);
  const allowHome = Boolean(options.allowHome);
  const lease: LeaseRecord = {
    version: 1,
    expiresAt,
    scope,
    allowHome,
    sig: signLease(auth.hmacKey, expiresAt, scope, allowHome),
  };
  writeFileSync(leasePath(home), `${JSON.stringify(lease, null, 2)}\n`, { mode: FILE_MODE });
  return lease;
}

/** Immediately deletes the active lease file. Returns true if a lease was removed. */
export function revokeLease(home: string = homedir()): boolean {
  const file = leasePath(home);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

/**
 * Loads and cryptographically verifies the current unlock lease.
 * Returns null on missing, expired, malformed, or tampered files (fail-closed).
 */
export function readActiveLease(rt: Pick<Runtime, "home">, nowSeconds: number = Math.floor(Date.now() / 1000)): LeaseRecord | null {
  const aFile = authPath(rt.home);
  const lFile = leasePath(rt.home);
  if (!existsSync(aFile) || !existsSync(lFile)) return null;
  try {
    const auth = parseAuth(JSON.parse(readFileSync(aFile, "utf8")));
    const lease = parseLease(JSON.parse(readFileSync(lFile, "utf8")));
    if (!auth || !lease) return null;
    if (nowSeconds >= lease.expiresAt) return null;
    const expected = signLease(auth.hmacKey, lease.expiresAt, lease.scope, lease.allowHome);
    if (!timingSafeHexEqual(expected, lease.sig)) return null;
    return lease;
  } catch {
    return null;
  }
}

/** True when `abs` falls within the lease's authorized scope. */
export function isLeaseCoveringPath(lease: LeaseRecord, abs: string, platform: NodeJS.Platform): boolean {
  return lease.scope === "*" || isInside(abs, lease.scope, platform);
}

/** Reads a password from an interactive TTY without echoing characters. */
export function promptPassword(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return Promise.reject(new Error("Interactive TTY required. Agents cannot run auth or unlock commands."));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    const wasRaw = Boolean(stdin.isRaw);
    let value = "";

    const cleanup = (): void => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY) stdin.setRawMode(wasRaw);
      stdin.pause();
    };

    const onData = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stdout.write("\n");
          resolvePromise(value);
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          stdout.write("\n");
          rejectPromise(new Error("Cancelled."));
          return;
        }
        if (ch === "\u0004") {
          cleanup();
          stdout.write("\n");
          resolvePromise(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };

    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}
