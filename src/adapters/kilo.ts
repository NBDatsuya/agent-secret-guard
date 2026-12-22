import { failOpen, recordDenial } from "../audit.ts";
import { evaluateToolCall, formatDenial } from "../guard.ts";
import { GUARD_NAME } from "../types.ts";

interface KiloPluginInput {
  directory: string;
  worktree?: string;
}

/**
 * Kilo / OpenCode plugin. `tool.execute.before` runs before every tool call, and throwing
 * from it blocks the call with the thrown message shown to the agent.
 */
async function server(input: KiloPluginInput) {
  return {
    "tool.execute.before": async (hook: { tool: string }, output: { args: unknown }): Promise<void> => {
      let verdict;
      try {
        verdict = evaluateToolCall({ tool: hook.tool, args: output.args, cwd: input.directory });
      } catch (error) {
        if (failOpen()) return;
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`[${GUARD_NAME}] failed closed: ${detail}`);
      }
      if (verdict.allow) return;
      recordDenial("kilo", hook.tool, verdict);
      throw new Error(formatDenial(hook.tool, verdict));
    },
  };
}

export default { id: GUARD_NAME, server };
