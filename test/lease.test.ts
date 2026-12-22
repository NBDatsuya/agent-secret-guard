import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { runAgyHook } from "../src/adapters/hooks.ts";
import { evaluateToolCall } from "../src/guard.ts";
import { createLease, initAuth, leasePath, readActiveLease, revokeLease } from "../src/lease.ts";
import { slashes } from "../src/paths.ts";
import { defaultPolicy } from "../src/policy.ts";
import type { Policy, Runtime } from "../src/types.ts";

let root = "";
let homeDir = "";
let selfRoot = "";
let rt: Runtime;
let policy: Policy;

function write(rel: string, content = "x"): void {
  const file = join(root, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "asg-lease-")));
  homeDir = join(root, "home");
  mkdirSync(join(root, "repo-a", ".git"), { recursive: true });
  mkdirSync(join(root, "repo-b", ".git"), { recursive: true });
  mkdirSync(join(homeDir, ".ssh"), { recursive: true });
  mkdirSync(join(homeDir, ".codex"), { recursive: true });

  write("repo-a/.gitignore", "docs/story\n");
  write("repo-a/.env", "SECRET=a");
  write("repo-a/docs/story/draft.md", "draft");
  write("repo-b/.env", "SECRET=b");
  write("home/.ssh/id_rsa", "private-key");
  write("home/.codex/auth.json", '{"token":"secret"}');

  selfRoot = slashes(join(root, "self"));
  rt = { home: slashes(homeDir), platform: process.platform, env: {} };
  policy = defaultPolicy();
  initAuth("hunter2", homeDir);
});

after(() => rmSync(root, { recursive: true, force: true }));

const repoA = (): string => slashes(join(root, "repo-a"));
const repoB = (): string => slashes(join(root, "repo-b"));

function blocked(tool: string, args: unknown, cwd = repoA()): boolean {
  return !evaluateToolCall({ tool, args, cwd }, { rt, policy, selfRoot }).allow;
}

describe("temporary unlock lease", () => {
  it("rejects wrong passwords", () => {
    assert.throws(() => createLease({ password: "wrong", ttlMinutes: 15, scope: repoA(), home: homeDir }), /Invalid password/);
    assert.equal(readActiveLease(rt), null);
  });

  it("unlocks only the scoped repo and keeps home credentials and self-protection locked", () => {
    createLease({ password: "hunter2", ttlMinutes: 15, scope: repoA(), home: homeDir });

    assert.ok(!blocked("read", { filePath: ".env" }, repoA()));
    assert.ok(!blocked("read", { filePath: "docs/story/draft.md" }, repoA()));
    assert.ok(!blocked("bash", { command: "cat .env" }, repoA()));

    // Another repo outside scope stays locked.
    assert.ok(blocked("read", { filePath: ".env" }, repoB()));

    // Home credentials and coding-CLI credential stores stay locked by default.
    assert.ok(blocked("read", { filePath: "~/.ssh/id_rsa" }, repoA()));
    assert.ok(blocked("read", { filePath: "~/.codex/auth.json" }, repoA()));

    // Guard policy/auth/lease directory and own source tree remain locked.
    assert.ok(blocked("read", { filePath: "~/.config/agent-secret-guard/auth.json" }, repoA()));
    assert.ok(blocked("read", { filePath: "~/.config/agent-secret-guard/lease.json" }, repoA()));
    assert.ok(blocked("write", { filePath: `${selfRoot}/src/lease.ts` }, repoA()));

    assert.equal(revokeLease(homeDir), true);
    assert.ok(blocked("read", { filePath: ".env" }, repoA()));
  });

  it("keeps home credentials locked even on global unlock unless allowHome is explicitly enabled", () => {
    createLease({ password: "hunter2", ttlMinutes: 15, scope: "*", home: homeDir });
    assert.ok(!blocked("read", { filePath: ".env" }, repoA()));
    assert.ok(!blocked("read", { filePath: ".env" }, repoB()));
    assert.ok(blocked("read", { filePath: "~/.ssh/id_rsa" }, repoA()));
    assert.ok(blocked("read", { filePath: "~/.codex/auth.json" }, repoA()));

    // Explicit allowHome unlocks home credentials, but NEVER guard policy or self source writes.
    createLease({ password: "hunter2", ttlMinutes: 15, scope: "*", allowHome: true, home: homeDir });
    assert.ok(!blocked("read", { filePath: "~/.ssh/id_rsa" }, repoA()));
    assert.ok(blocked("read", { filePath: "~/.config/agent-secret-guard/auth.json" }, repoA()));
    assert.ok(blocked("write", { filePath: `${selfRoot}/src/guard.ts` }, repoA()));

    revokeLease(homeDir);
  });

  it("fails closed when lease.json is tampered with or expired", () => {
    const now = Math.floor(Date.now() / 1000);
    createLease({ password: "hunter2", ttlMinutes: 15, scope: repoA(), now, home: homeDir });

    const file = leasePath(homeDir);
    const original = JSON.parse(readFileSync(file, "utf8"));

    // Tamper allowHome without re-signing -> fails closed.
    writeFileSync(file, JSON.stringify({ ...original, allowHome: true }));
    assert.equal(readActiveLease(rt, now + 1), null);
    assert.ok(blocked("read", { filePath: ".env" }, repoA()));

    // Tamper scope -> fails closed.
    writeFileSync(file, JSON.stringify({ ...original, scope: "*" }));
    assert.equal(readActiveLease(rt, now + 1), null);

    // Restore valid lease and check expiration.
    writeFileSync(file, JSON.stringify(original));
    assert.notEqual(readActiveLease(rt, now + 1), null);
    assert.equal(readActiveLease(rt, original.expiresAt), null);

    revokeLease(homeDir);
  });

  it("antigravity hook respects top-level cwd field", () => {
    const prev = process.env.AGENT_SECRET_GUARD_NO_AUDIT;
    process.env.AGENT_SECRET_GUARD_NO_AUDIT = "1";
    try {
      const denied = JSON.parse(
        runAgyHook(
          JSON.stringify({
            toolCall: { name: "read_file", args: { Path: ".env" } },
            cwd: repoA(),
          }),
        ),
      );
      assert.equal(denied.decision, "deny");
    } finally {
      if (prev === undefined) delete process.env.AGENT_SECRET_GUARD_NO_AUDIT;
      else process.env.AGENT_SECRET_GUARD_NO_AUDIT = prev;
    }
  });
});
