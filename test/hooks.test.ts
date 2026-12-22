import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAgyHook, runHermesHook } from "../src/adapters/hooks.ts";

const base = process.cwd().replace(/\\/g, "/");

describe("host hooks", () => {
  it("hermes: prints nothing when allowed and a block directive when denied", () => {
    const env = process.env.AGENT_SECRET_GUARD_NO_AUDIT;
    process.env.AGENT_SECRET_GUARD_NO_AUDIT = "1";
    try {
      assert.equal(runHermesHook(JSON.stringify({ tool_name: "read_file", tool_input: { path: "package.json" }, cwd: base })), "");
      const denied = JSON.parse(runHermesHook(JSON.stringify({ tool_name: "terminal", tool_input: { command: "cat .env" }, cwd: base })));
      assert.equal(denied.action, "block");
      assert.match(denied.message, /agent-secret-guard/);
    } finally {
      if (env === undefined) delete process.env.AGENT_SECRET_GUARD_NO_AUDIT;
      else process.env.AGENT_SECRET_GUARD_NO_AUDIT = env;
    }
  });

  it("hermes: fails closed on unreadable input", () => {
    assert.equal(JSON.parse(runHermesHook("not json")).action, "block");
  });

  it("antigravity: denies with decision/reason and allows silently", () => {
    process.env.AGENT_SECRET_GUARD_NO_AUDIT = "1";
    const denied = JSON.parse(runAgyHook(JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: "type .env", Cwd: base } }, workspacePaths: [base] })));
    assert.equal(denied.decision, "deny");
    assert.equal(runAgyHook(JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: "git status", Cwd: base } }, workspacePaths: [base] })), "");
    assert.equal(JSON.parse(runAgyHook("{}")).decision, "deny");
  });
});
