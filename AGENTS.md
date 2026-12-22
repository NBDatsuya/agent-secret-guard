# AGENTS.md

> Behavior rules for AI agents on **agent-secret-guard**.
>
> Everyone **MUST** write in English only in `AGENTS.md`.
>
> Rule levels (RFC 2119): **MUST** / **MUST NOT** = mandatory requirement; **SHOULD** / **SHOULD NOT** = strong default (explain any deviation); plain prose / **MAY** = optional guidance.

---

## §0. General Rules

### 0.1 Work Loop and Interaction

> Work in a ReAct loop (reason, act, observe): verify against real code, tool output, and user feedback at each step, adjust dynamically instead of guessing everything up front, and stop per `0.1.7` when blocked.

- **0.1.1 Clarify before acting:** You **MUST** ask when requirements are unclear. On research- or explanation-only turns, you **MUST NOT** edit files ([§3.1.2](#31-scope-and-edit-safety)).
- **0.1.2 Session-start skill load:** You **MUST** load the humanizer skill matching the conversation language (`humanizer-zh` for Chinese, `humanizer` for English) via the native skill mechanism at session start. If loading fails or the skill is missing, you **MUST** report that instead of skipping silently.
- **0.1.3 Check WIP and iterative scope:** Before adding a feature or starting multi-turn work, you **SHOULD** check [docs/WIP.md](./docs/WIP.md) (if present) for active areas or iterative requirements carried over from earlier sessions, and note your claimed area in chat.
- **0.1.4 Direct implementation:** Translate clear technical or security requirements directly into clean implementation without over-engineering or introducing unnecessary abstractions.
- **0.1.5 File and directory lookup:** You **SHOULD** check [CODEBASE_STATE.md](./CODEBASE_STATE.md) (if present) first when locating existing files; search directories only if not found there.
- **0.1.6 Pre-write checks:**
  > **MUST** be copied to your plan before writing code.

  - [ ] Modification plan (exact existing files to edit, new files to create, planned changes, and dependencies) presented to the user and **explicitly approved** before any edit or write call, or a narrow exemption in [1.1.2](#11-coding-scope-and-verification) objectively verified.
  - [ ] Feature area and WIP checked ([0.1.3](#01-work-loop-and-interaction), [0.1.5](#01-work-loop-and-interaction)).
  - [ ] Existing rule IDs, CLI flags, and policy keys checked in code ([1.1.3](#11-coding-scope-and-verification)).
  - [ ] Past decisions checked in [docs/DECISION_LOG.md](./docs/DECISION_LOG.md) if present (raise contradictions in chat before re-deciding).
  - [ ] Existing target files read before editing ([§3.1.3](#31-scope-and-edit-safety)).
  - [ ] Edits strictly restricted to the approved file list and scope ([§3.1.1](#31-scope-and-edit-safety)); doc files left untouched during feature work ([§3.2.1](#32-docs-and-git-hygiene)).
- **0.1.7 Do not thrash:** If an error or blocker resists after 2 attempts in the same direction, you **MUST** stop and explain the situation.
- **0.1.8 Subagent usage:** Subagents are allowed, but you **SHOULD** avoid fork-style subagents whenever possible. When the user has not requested subagents and the workload calls for them, you **MUST** ask the user before spawning any (especially fork-style ones).
- **0.1.9 Post-task prompting:** After finishing a task that modifies files, you **SHOULD** proactively offer [CCC / 3C](#41-ccc--3c) instead of syncing silently or waiting passively. You **MUST NOT** prompt after research- or explanation-only turns.

### 0.2 Doc Edit and Sync Rules

- **0.2.1 Defer doc edits:** During feature work, you **MUST** obey [§3.2.1](#32-docs-and-git-hygiene); finish the code first and keep a short list of deferred doc updates for later sync.
- **0.2.2 Pre-commit doc sync (user-initiated only):** You **MUST** edit project docs only when explicitly asked. Phrasings that unlock doc edits:
  - `"update the codebase state"`
  - `"sync the docs"`
  - `"prep for commit"`
  - `"fill in the changelog"`

  Batch all deferred session updates into one coherent edit (when an item is skipped, briefly note it and continue):
  1. `CHANGELOG`: Follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Load `ccc-changelog` / `changelog-principle` skill if available and run its checklist; if missing, tell the user `"Cannot find <skill_name> skill"` and wait before proceeding. Skip when changes are invisible to users (e.g., docs-only or internal refactors).
  2. `CODEBASE_STATE.md`: Skip when project structure, module layout, and public CLI/policy APIs did not change. Otherwise update as needed (load `ccc-codebase` if available):
     - [docs/DECISION_LOG.md](./docs/DECISION_LOG.md): Append non-obvious security or design trade-offs; never silently re-decide past entries.
     - [CODEBASE_STATE.md](./CODEBASE_STATE.md): Update the folder-level Directory Map when folder structure changes.
     - [docs/WIP.md](./docs/WIP.md): Record ongoing iterative work or strikethrough completed rows.
- **0.2.3 Markdownlint:** You **SHOULD** ignore style-only markdownlint diagnostics (`MD0xx`) in `*.md` files unless explicitly asked to fix them.

### 0.3 Git Commit Rules

- **0.3.1 Format:** You **MUST** write all commit messages (subject and body) in English using [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/) (`type(scope): description`, imperative mood, lowercase, no trailing period). Load `ccc-commit` (when available) to classify, draft, and lint.
- **0.3.2 Body:** Non-trivial changes **SHOULD** carry a one-line summary followed by dense bullets (wrapped around 72 columns) explaining mechanisms, trade-offs, and deferrals, rather than listing modified files.
- **0.3.3 Atomic and split commits:** Keep one cohesive logical change per commit. Code changes and doc syncs (`AGENTS.md`, `CODEBASE_STATE.md`, `CHANGELOG`, `docs/*`) **MUST** land as separate commits (code first, then `docs:`; obey [§3.2.4](#32-docs-and-git-hygiene)).
- **0.3.4 Pre-commit grouping and confirmation:** Before staging, you **SHOULD** run `git status` and `git diff --stat`, group changed files by independent intent, and present one line per proposed commit. Before executing `git commit`, you **MUST** confirm via the built-in question tool (batching all proposed commits in one call), unless the user explicitly expressed certainty (e.g., `"just commit it"`) or only a few files changed. Load `ccc-commit` for the prompt format and options; write the prompt in the user's language.
- **0.3.5 Session-scoped status report:** You **MUST** stage by explicit path ([§3.2.5](#32-docs-and-git-hygiene)) and focus only on this session's files. Report using the format defined in `ccc-commit`, in the user's language.

### 0.4 Diagrams

- **0.4.1 Mermaid:** You **SHOULD** use **Mermaid** inline in the Markdown it illustrates **only** for box-and-line diagrams (flowcharts, architecture diagrams, sequence diagrams).
- **0.4.2 ASCII:** You **SHOULD** use ASCII diagrams **only** in directory trees.
- **0.4.3 SVG:** For anything else that Mermaid and ASCII cannot express, you **SHOULD** render simple SVG files (readable without a legend) in `assets/` and reference them from the doc.

### 0.5 Skills

- **0.5.1 Two-tier layout:** Keep `.agents/skills/<name>/SKILL.md` (with `name` and `description` YAML frontmatter) as the sole editable source when project-local skills are used.
- **0.5.2 Native loading:** You **MUST** load all matching skills via the agent's native discovery mechanism before acting ([§3.1.5](#31-scope-and-edit-safety)).

---

## §1. Language-Agnostic, General Coding Rules

### 1.1 Coding Scope and Verification

- **1.1.1 Allowed modes:** You **MUST** limit work to the modes below, and you **MUST NOT** refactor, optimize, or rewrite unrelated code unless the user explicitly asks ([§3.1.1](#31-scope-and-edit-safety)):
  - **confirming:** clarify requirements before coding
  - **coding:** feature implementation and requested fixes
  - **boilerplating:** scaffolding and template code
  - **first-glimpse review:** initial code review (read-only; [§3.1.2](#31-scope-and-edit-safety))
- **1.1.2 Pre-edit plan and mandatory user approval:** User approval of your solution plan is required by default before calling any edit or write tool (including creating new files). Always read relevant existing files first ([§3.1.3](#31-scope-and-edit-safety)) and output the block below:

  ```text
  MODE: <confirming | coding | boilerplating | first-glimpse review>
  FILES: <exact existing file(s) to modify and new file(s) to create: brief planned change>
  ```

  - **Default — present plan and wait:** Present the exact target file paths, planned changes per file, key design decisions, and any needed dependencies, then **STOP** and wait for explicit user approval (via the built-in question tool or a direct reply) before modifying or creating any files.
  - **Narrow exemptions (skip waiting only when ALL conditions in either case are objectively met):**
    1. *User-authored exact change:* The user explicitly named the target file(s) **and** specified the exact edit so no design choice, alternative implementation, missing detail, or unmentioned file is involved.
    2. *Explicit direct-execution instruction:* The user explicitly instructed immediate execution without waiting for plan approval, **and** the target file(s) and requested change require no unrequested design choices or edits to unmentioned files.
  - **Strict approved scope:** Edit or create **only** the files within the approved or explicitly instructed scope. If any additional file needs changes during implementation, pause and ask for approval again before touching it.
- **1.1.3 Canonical registry:** You **MUST** verify existing rule IDs, CLI flags, policy fields, and adapter names in the code itself before adding new ones (code wins over docs).
- **1.1.4 Dependencies and verification:** This package is intentionally zero-dependency; you **MUST** get explicit user approval and record a [docs/DECISION_LOG.md](./docs/DECISION_LOG.md) entry before introducing any external package ([§3.2.3](#32-docs-and-git-hygiene), [§3.4.2](#34-execution-and-tooling)). Running `node --test "test/*.test.ts"` to verify changes is allowed.

### 1.2 Code Structure and Quality

- **1.2.1 Immutable bindings and explicit types:** Default to `const`; use `let` only when reassignment is real. Give exported functions and non-trivial payloads explicit types, and **MUST** narrow `unknown` values before use ([§3.3.1](#33-code-and-architecture)).
- **1.2.2 Single responsibility and function layout:** Keep each function focused on one task; split multi-stage logic and separate distinct stages with blank lines.
- **1.2.3 Constants and modularity:** Define named constants rather than scattered magic numbers ([§3.3.2](#33-code-and-architecture)); keep rule tables, path resolution, command scanning, lease verification, and host adapters cleanly separated.
- **1.2.4 Loop hygiene:** Do not compile regexes or run redundant filesystem/crypto work inside hot loops. Pre-compute invariants outside loops.
- **1.2.5 Doc comments:** Give exported functions concise JSDoc comments describing their contract and edge-case behavior.

### 1.3 Iteration Conventions

- **1.3.1 Declarative collection operations:** Prefer `map`, `filter`, `some`, `every`, and `reduce` for clear transforms without side effects.
- **1.3.2 Safe object iteration:** Use `Object.keys`, `Object.entries`, or `Object.values` for plain-object iteration.
- **1.3.3 Plain `for` loops:** Use plain `for` loops when early exit, index arithmetic, or parser state machines require it.

---

## §2. Project and Stack-Specific Rules

### 2.1 Role and Context

You are an AI coding assistant maintaining **agent-secret-guard** — a zero-dependency pre-execution guard that blocks AI coding agents (Kilo, Hermes, Antigravity) from reading or writing secrets, sensitive config files, home credentials, and git-ignored files, with a cross-agent password-protected timed unlock lease.

- **Runtime:** Node.js `>= 22.18` using native TypeScript type stripping (`node bin/agent-secret-guard.mjs`, `node --test "test/*.test.ts"`). No build step, no bundler, no runtime npm dependencies.
- **License:** MITNC-1.0 (`Copyright (c) 2026 NBDatsuya`); retain `NOTICE` intact for the MIT-licensed `cc-safety-net` rule catalog derived in `src/rules.ts`.

### 2.2 Architecture and Security Rules

- **2.2.1 Native TypeScript compatibility:** All `.ts` files **MUST** remain directly runnable under Node.js native type stripping: use `import type` for type-only imports, explicit `.ts` extensions on relative imports, and avoid `enum`, `namespace`, or constructor parameter properties.
- **2.2.2 Zero runtime dependencies:** Production code under `bin/` and `src/` **MUST** import only Node.js built-ins (`node:*`) and local modules.
- **2.2.3 Centralized evaluation & fail-closed default:** Every host adapter in `src/adapters/` **MUST** delegate to `evaluateToolCall()` in `src/guard.ts` and fail closed on parse or runtime errors unless `AGENT_SECRET_GUARD_FAIL_OPEN=1`.
- **2.2.4 Non-bypassable boundaries:**
  - Self-protection (`secret.guard.policy`, `secret.guard.self`) **MUST NEVER** be relaxed by `policy.json` or any unlock lease.
  - Home and coding-CLI credentials (`secret.home.*`, `secret.cli.*`) **MUST** remain blocked during temporary unlock unless the signed lease explicitly sets `allowHome: true`.
  - Symlink targets **MUST** be resolved and checked individually against both rules and lease scope.
- **2.2.5 Human-only cryptographic unlock:** `auth init` and `unlock` **MUST** require an interactive TTY (`process.stdin.isTTY`), hash passwords with `scrypt`, and verify lease HMAC-SHA256 signatures with `timingSafeEqual`.
- **2.2.6 Test coverage:** Changes to rules, command parsing, lease verification, or adapters **SHOULD** include unit tests under `test/*.test.ts`.

### 2.3 Naming Conventions

- **2.3.1 Files:** `kebab-case` (e.g., `agent-secret-guard.mjs`, `lease.test.ts`).
- **2.3.2 Symbols:** `camelCase` for functions and variables, `PascalCase` for interfaces and type aliases, `UPPER_SNAKE_CASE` for module-level constants.
- **2.3.3 Rule IDs:** Dot-separated lowercase hierarchical IDs (`secret.home.*`, `secret.cli.*`, `secret.guard.*`, `gitignore.*`).

---

## §3. Forbidden

> Every item in §3 is a **MUST NOT** rule.

### 3.1 Scope and Edit Safety

- **3.1.1** Modifying, creating, or deleting any file outside the user-approved scope, or proactively refactoring unrelated code.
- **3.1.2** Editing code when asked only to research or explain.
- **3.1.3** Modifying or overwriting an existing file without reading it first (prefer `edit` over `write` for modifications).
- **3.1.4** Reading real user config or credential files (`.env`, `~/.config/agent-secret-guard/auth.json`, `~/.config/agent-secret-guard/lease.json`, etc.) except `*.example` samples and `package.json`.
- **3.1.5** Reading `SKILL.md` files directly via read/grep instead of the agent's native skill mechanism, or editing deployed skill copies directly.
- **3.1.6** Calling any edit or write tool before presenting the concrete modification plan and receiving explicit user approval, unless a narrow exemption in [1.1.2](#11-coding-scope-and-verification) objectively holds.
- **3.1.7** Attempting to bypass or work around `agent-secret-guard` denials (including `secret.guard.self` or `secret.guard.policy`) with alternative tools or shell commands.

### 3.2 Docs and Git Hygiene

- **3.2.1** Modifying `CODEBASE_STATE.md`, `CHANGELOG`, `docs/*`, or `AGENTS.md` during feature work without an explicit user request.
- **3.2.2** Compressing any documentation files.
- **3.2.3** Adding new dependencies without a [docs/DECISION_LOG.md](./docs/DECISION_LOG.md) entry.
- **3.2.4** Bundling code and doc syncs in the same commit.
- **3.2.5** Staging via blanket `git add .` or `git add -A`.
- **3.2.6** Adding `Co-authored-by:` trailers.

### 3.3 Code and Architecture

- **3.3.1** `var` declarations and `any` types.
- **3.3.2** Unnamed magic numbers scattered in code.
- **3.3.3** Blocking or non-deterministic behavior that causes hooks to fail open silently on malformed input.
- **3.3.4** Silent renames of CLI subcommands, policy JSON keys, rule IDs, or exported adapter entry points.

### 3.4 Execution and Tooling

- **3.4.1** Pushing to remote repositories, publishing packages, or running destructive git commands unless explicitly requested.
- **3.4.2** Auto-installing packages without user confirmation.

---

## §4. Quick Commands

### 4.1 CCC / 3C

The wrap-up command for updating `CHANGELOG` and `CODEBASE_STATE.md` docs and making the `git commit` for this session's changes.

Load `ccc` skill when available and follow [§0.2.2](#02-doc-edit-and-sync-rules) and [§0.3](#03-git-commit-rules).

---

## §5. Documentation Map

> Optional project state records (create on first use if needed).

- [CODEBASE_STATE.md](./CODEBASE_STATE.md): Living map of implemented architecture and codebase state.
- [docs/WIP.md](./docs/WIP.md): Active and multi-session work tracker.
- [docs/DECISION_LOG.md](./docs/DECISION_LOG.md): Append-only architectural decision log.
- [docs/TROUBLESHOOTING.md](./docs/TROUBLESHOOTING.md): Known issues and their fixes.
- [CHANGELOG](./CHANGELOG): Per-change history.
