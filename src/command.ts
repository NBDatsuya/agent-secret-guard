import { resolvePath } from "./paths.ts";
import type { Runtime } from "./types.ts";

/** A path-like token found in a command. */
export interface PathRef {
  raw: string;
  /** True when the command reads the file, so the git-ignore rule applies. */
  reader: boolean;
  /** True when the command modifies the file (redirect target or mutating program). */
  write: boolean;
  /** Working directory in effect where the token appeared. */
  cwd: string;
}

export interface ScanState {
  cwd: string;
  rt: Runtime;
  refs: PathRef[];
  depth: number;
}

const MAX_DEPTH = 6;
const MAX_COMMAND_LENGTH = 200_000;
const MAX_LITERAL_LENGTH = 260;

interface Tok {
  text: string;
  op?: boolean;
}

const READERS = new Set([
  "cat", "type", "tac", "head", "tail", "less", "more", "most", "bat", "batcat", "nl", "sed", "awk", "gawk", "nawk",
  "grep", "egrep", "fgrep", "rg", "ag", "ack", "sort", "uniq", "cut", "tr", "paste", "join", "comm", "diff", "cmp",
  "od", "xxd", "hexdump", "strings", "base64", "openssl", "cp", "copy", "xcopy", "robocopy", "rsync", "scp", "tar",
  "zip", "unzip", "7z", "7za", "gzip", "gunzip", "get-content", "gc", "select-string", "sls", "import-csv",
  "convertfrom-json", "get-filehash", "jq", "yq", "source", ".", "dotenv", "curl", "wget", "code", "notepad",
  "vim", "nvim", "vi", "nano", "emacs", "copy-item", "cpi", "xargs", "tee", "iconv", "file",
]);

const METADATA_ONLY = new Set([
  "ls", "dir", "stat", "test", "[", "[[", "test-path", "resolve-path", "get-childitem", "gci", "get-item", "gi",
  "wc", "realpath", "readlink", "basename", "dirname", "du", "pwd", "which", "where", "whereis", "tree",
]);

/** Programs whose operands are modified, so self-protection applies to them. */
const MUTATORS = new Set([
  "rm", "del", "erase", "rmdir", "rd", "remove-item", "ri", "mv", "move", "move-item", "mi", "rename-item", "rni", "cp",
  "copy", "copy-item", "cpi", "tee", "touch", "set-content", "sc", "add-content", "ac", "out-file", "new-item", "ni",
  "truncate", "chmod", "chown", "ln", "install", "patch", "dd",
]);

const TEXT_ONLY = new Set(["echo", "printf", "write-host", "write-output", "write-error", "write-warning", "write-verbose", "write-information"]);

const WRAPPERS = new Set(["sudo", "doas", "env", "command", "builtin", "exec", "time", "nohup", "nice", "ionice", "stdbuf", "timeout", "call", "start", "xargs", "setsid", "chroot", "winpty"]);
const WRAPPER_VALUE_FLAGS = new Set(["-u", "-g", "-h", "-p", "-c", "-d", "-n", "-s", "-k", "-o"]);

const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "ash", "busybox"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const CD_PROGRAMS = new Set(["cd", "chdir", "pushd", "set-location", "sl"]);

const INTERPRETERS = new Map<string, readonly string[]>([
  ["python", ["-c"]], ["python3", ["-c"]], ["py", ["-c"]], ["pypy", ["-c"]],
  ["node", ["-e", "--eval", "-p", "--print"]], ["nodejs", ["-e", "--eval", "-p", "--print"]],
  ["deno", ["eval"]], ["bun", ["-e", "--eval", "-p", "--print"]],
  ["ruby", ["-e"]], ["perl", ["-e", "-E"]], ["php", ["-r"]], ["lua", ["-e"]], ["rscript", ["-e"]],
]);

const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "select-string", "sls", "sed", "awk", "gawk", "nawk", "jq", "yq"]);
const PATTERN_OPTIONS = new Set(["-e", "--regexp", "-pattern"]);
/** Options whose value is a number, glob or separator and never a file to read. Case-sensitive. */
const SEARCH_VALUE_OPTIONS = new Set([
  "-m", "-A", "-B", "-C", "-g", "--glob", "-t", "--type", "--type-not", "-T", "--include", "--exclude",
  "--exclude-dir", "-j", "--max-count", "--context", "--after-context", "--before-context", "--max-depth", "-d",
]);
const AWK_VALUE_OPTIONS = new Set(["-F", "-v"]);
/** PowerShell Select-String parameters that name files, so the following value is not a pattern. */
const POWERSHELL_PATH_PARAMS = new Set(["-path", "-literalpath"]);
/** PowerShell operators whose right-hand side is a pattern or value, never a file. */
const POWERSHELL_OPERATORS = new Set([
  "-replace", "-ireplace", "-creplace", "-match", "-imatch", "-cmatch", "-notmatch", "-like", "-ilike", "-clike", "-notlike",
  "-split", "-isplit", "-csplit", "-eq", "-ne", "-ieq", "-ceq", "-contains", "-notcontains", "-in", "-notin", "-join",
]);
const TEXT_VALUE_PROGRAMS = new Set(["git", "gh", "hub", "glab"]);
const TEXT_VALUE_OPTIONS = new Set(["--message", "--body", "--title", "--notes", "--description", "--subject", "-b", "--author", "--cleanup"]);
const FIND_SKIP_VALUE = new Set(["-name", "-iname", "-path", "-ipath", "-regex", "-iregex", "-type", "-maxdepth", "-mindepth", "-newer", "-size", "-mtime", "-atime", "-ctime", "-user", "-group", "-perm", "-lname"]);

/** Removes heredoc bodies and returns bodies that execute as code. */
function stripHeredocs(source: string): { text: string; code: { body: string; shell: boolean }[]; substitutions: string[] } {
  const code: { body: string; shell: boolean }[] = [];
  const substitutions: string[] = [];
  // PowerShell here-strings are data. Expandable ones can still run $(...) inside.
  let text = source.replace(/@(['"])\r?\n([\s\S]*?)\r?\n\1@/g, (_match, quote: string, body: string) => {
    if (quote === '"') substitutions.push(body);
    return `""`;
  });
  const marker = /<<(-?)[ \t]*(["']?)([A-Za-z_][\w-]*)\2/g;
  for (let guard = 0; guard < 32; guard++) {
    let match = marker.exec(text);
    while (match && (text[match.index - 1] === "<" || text[match.index + 2] === "<")) match = marker.exec(text);
    if (!match) break;
    const index = match.index;
    marker.lastIndex = 0;
    const lineEnd = text.indexOf("\n", index);
    if (lineEnd === -1) {
      text = text.slice(0, index) + text.slice(index + match[0].length);
      break;
    }
    const delimiter = match[3] as string;
    const stripTabs = match[1] === "-";
    const quoted = match[2] !== "";
    const lines = text.slice(lineEnd + 1).split("\n");
    let used = 0;
    const body: string[] = [];
    for (const line of lines) {
      used += line.length + 1;
      const comparable = (stripTabs ? line.replace(/^\t+/, "") : line).replace(/\r$/, "");
      if (comparable === delimiter) break;
      body.push(line);
    }
    const lineText = text.slice(text.lastIndexOf("\n", index) + 1, index);
    const consumer = /\b(python3?|py|node|nodejs|deno|bun|ruby|perl|php|lua)\b/i.exec(lineText);
    const shell = /\b(bash|sh|zsh|dash|ksh|pwsh|powershell)\b/i.exec(lineText);
    const bodyText = body.join("\n");
    if (consumer) code.push({ body: bodyText, shell: false });
    else if (shell) code.push({ body: bodyText, shell: true });
    else if (!quoted) substitutions.push(bodyText);
    text = text.slice(0, index) + text.slice(index + match[0].length, lineEnd + 1) + text.slice(lineEnd + 1 + used);
  }
  return { text, code, substitutions };
}

/** Finds the inner text of `$( ... )` and backtick substitutions (top level only). */
export function extractSubstitutions(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "$" && text[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      for (; j < text.length && depth > 0; j++) {
        if (text[j] === "(") depth++;
        else if (text[j] === ")") depth--;
      }
      found.push(text.slice(i + 2, depth === 0 ? j - 1 : j));
      i = j - 1;
    } else if (text[i] === "`") {
      const close = text.indexOf("`", i + 1);
      if (close === -1) break;
      found.push(text.slice(i + 1, close));
      i = close;
    }
  }
  return found;
}

/** Splits a command line into segments of word and operator tokens. */
export function tokenize(command: string): Tok[][] {
  const segments: Tok[][] = [];
  let segment: Tok[] = [];
  let buf = "";
  let started = false;
  let quote: '"' | "'" | null = null;

  const flush = (): void => {
    if (started) segment.push({ text: buf });
    buf = "";
    started = false;
  };
  const endSegment = (): void => {
    flush();
    if (segment.length > 0) segments.push(segment);
    segment = [];
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i] as string;
    const next = command[i + 1];

    if (quote === "'") {
      if (ch === "'") quote = null;
      else buf += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && next === '"') {
        buf += '"';
        i++;
      } else if (ch === '"') quote = null;
      else buf += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "\\" && next !== undefined && /[\s"';|&()<>$`]/.test(next)) {
      buf += next;
      started = true;
      i++;
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      flush();
    } else if (ch === "\n" || ch === ";" || ch === "|" || ch === "(" || ch === ")") {
      endSegment();
    } else if ((ch === "{" || ch === "}") && buf === "" && !started) {
      endSegment();
    } else if (ch === "&" && next !== ">") {
      endSegment();
    } else if (ch === "<" || ch === ">" || (ch === "&" && next === ">")) {
      flush();
      let op = ch;
      while (i + 1 < command.length && /[<>&|]/.test(command[i + 1] as string) && op.length < 4) {
        if (command[i + 1] === "|" && !op.endsWith(">")) break;
        op += command[++i];
      }
      segment.push({ text: op, op: true });
    } else if (ch === "#" && buf === "" && !started) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
    } else {
      buf += ch;
      started = true;
    }
  }
  endSegment();
  return segments;
}

function programName(word: string): string {
  const slash = Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\"));
  return word.slice(slash + 1).toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, "");
}

/** Converts a file:// URL to a path, or returns null for non-file URLs. */
function fileUrlPath(word: string): string | null {
  if (!/^file:\/\//i.test(word)) return null;
  let path = word.replace(/^file:\/\//i, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep raw text
  }
  return path.replace(/^\/([A-Za-z]:)/, "$1");
}

/** Path candidates that one argument word can carry. */
export function argCandidates(word: string): string[] {
  if (word.length > MAX_LITERAL_LENGTH || /[\r\n]/.test(word)) return [];
  let text = word;
  if (text.startsWith("-")) {
    const eq = /^--?[\w-]+=(.+)$/s.exec(text);
    if (eq) text = eq[1] as string;
    else {
      const colon = /^-[A-Za-z]+:(.+)$/s.exec(text);
      if (!colon) return [];
      text = colon[1] as string;
    }
  } else if (text.startsWith("@") && text.length > 1) {
    text = text.slice(1);
  } else {
    const assign = /^([\w.-]+)=(.+)$/s.exec(text);
    if (assign && !/^[A-Za-z]:/.test(text)) text = assign[2] as string;
  }
  text = text.replace(/^["']|["']$/g, "");
  if (text === "") return [];
  const url = fileUrlPath(text);
  if (url !== null) return [url];
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return [];
  const colonName = /^[A-Za-z0-9_.-]+:(.+)$/.exec(text);
  const found = [text];
  if (colonName && !/^[A-Za-z]:[\\/]/.test(text)) found.push(colonName[1] as string);
  if (text.includes(",") && !/\s/.test(text)) found.push(...text.split(",").filter((part) => part !== ""));
  return found;
}

function addRef(state: ScanState, raw: string, reader: boolean, write = false): void {
  state.refs.push({ raw, reader, write, cwd: state.cwd });
}

/** Scans quoted literals inside inline interpreter code. */
function scanInlineCode(body: string, state: ScanState): void {
  const literal = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/gs;
  for (const match of body.matchAll(literal)) {
    const text = (match[2] as string).replace(/\\(.)/g, "$1");
    if (text === "" || text.length > MAX_LITERAL_LENGTH || text.includes("\n")) continue;
    for (const candidate of argCandidates(text)) addRef(state, candidate, true);
    if (/\s/.test(text)) scanCommandInto(text, state);
  }
}

function decodePowerShellBase64(value: string): string | null {
  try {
    return Buffer.from(value, "base64").toString("utf16le");
  } catch {
    return null;
  }
}

/** Handles `-c` style shell wrappers and inline interpreter code. Returns true when the segment is fully handled. */
function handleCodeWrapper(program: string, words: string[], state: ScanState): boolean {
  const rest = words.slice(1);
  if (POSIX_SHELLS.has(program)) {
    const index = rest.findIndex((word) => /^-[a-zA-Z]*c$/.test(word));
    if (index !== -1 && rest[index + 1] !== undefined) {
      scanCommandInto(rest[index + 1] as string, state);
      return true;
    }
    return false;
  }
  if (POWERSHELLS.has(program)) {
    const index = rest.findIndex((word) => /^-(c|command|encodedcommand|ec|e)$/i.test(word));
    if (index !== -1) {
      const encoded = /^-(encodedcommand|ec|e)$/i.test(rest[index] as string);
      const body = rest.slice(index + 1).join(" ");
      scanCommandInto(encoded ? (decodePowerShellBase64(body) ?? "") : body, state);
      return true;
    }
    return false;
  }
  if (program === "cmd") {
    const index = rest.findIndex((word) => /^\/[ckCK]$/.test(word));
    if (index !== -1) {
      scanCommandInto(rest.slice(index + 1).join(" "), state);
      return true;
    }
    return false;
  }
  const flags = INTERPRETERS.get(program);
  if (flags) {
    const index = rest.findIndex((word) => flags.includes(word));
    if (index !== -1 && rest[index + 1] !== undefined) {
      scanInlineCode(rest.slice(index + 1).join(" "), state);
      return true;
    }
  }
  return false;
}

/** Walks the remaining words of an ordinary program and records path candidates. */
function scanArguments(program: string, words: string[], state: ScanState, reader: boolean): void {
  const write = MUTATORS.has(program);
  const textValues = TEXT_VALUE_PROGRAMS.has(program);
  const patterned = PATTERN_FIRST.has(program);
  let patternPending = patterned;
  let skipNext = false;

  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string;
    if (skipNext) {
      skipNext = false;
      continue;
    }
    const lower = word.toLowerCase();

    if (POWERSHELL_OPERATORS.has(lower)) {
      skipNext = true;
      continue;
    }
    if (program === "find") {
      if (FIND_SKIP_VALUE.has(lower)) {
        skipNext = true;
        continue;
      }
      if (lower === "-exec" || lower === "-execdir" || lower === "-ok") {
        let end = i + 1;
        while (end < words.length && words[end] !== ";" && words[end] !== "+") end++;
        scanCommandInto(words.slice(i + 1, end).join(" "), state);
        i = end;
        continue;
      }
    }
    if (textValues && (TEXT_VALUE_OPTIONS.has(lower) || /^-[a-zA-Z]*m$/.test(word))) {
      skipNext = true;
      continue;
    }
    if (textValues && /^--(message|body|title|notes|description|subject)=/.test(lower)) continue;
    if (patterned && PATTERN_OPTIONS.has(lower)) {
      skipNext = true;
      patternPending = false;
      continue;
    }
    if (patterned && POWERSHELL_PATH_PARAMS.has(lower)) {
      patternPending = false;
      continue;
    }
    const valueOptions = program === "awk" || program === "gawk" || program === "nawk" ? AWK_VALUE_OPTIONS : SEARCH_VALUE_OPTIONS;
    if (patterned && valueOptions.has(word)) {
      skipNext = true;
      continue;
    }
    if (patterned && patternPending && !word.startsWith("-")) {
      patternPending = false;
      continue;
    }
    for (const candidate of argCandidates(word)) addRef(state, candidate, reader, write);
  }
}

/** Handles one segment: redirections, wrappers, cd tracking, then dispatch by program. */
function scanSegment(tokens: Tok[], state: ScanState): void {
  const words: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as Tok;
    if (!token.op) {
      words.push(token.text);
      continue;
    }
    const target = tokens[i + 1];
    const op = token.text;
    if (op === "<<" || op === "<<<") {
      i++;
    } else if (target && !target.op) {
      i++;
      if (op.startsWith("<")) addRef(state, target.text, true);
      else if (!/^&?\d+$|^&$|^-$/.test(target.text)) addRef(state, target.text, false, true);
    }
  }

  // A segment that starts with a PowerShell operator is the tail of an expression such as `(...) -replace 'a', 'b'`.
  if (words.length > 0 && POWERSHELL_OPERATORS.has((words[0] as string).toLowerCase())) return;

  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index] as string)) index++;
  let program = programName(words[index] ?? "");
  index++;

  for (let guard = 0; guard < 8 && WRAPPERS.has(program); guard++) {
    while (index < words.length) {
      const word = words[index] as string;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || /^\d+[smhd]?$/.test(word)) index++;
      else if (word.startsWith("-") || (program === "start" && word.startsWith("/"))) {
        const takesValue = WRAPPER_VALUE_FLAGS.has(word) && program !== "xargs";
        index += takesValue ? 2 : 1;
      } else break;
    }
    program = programName(words[index] ?? "");
    index++;
  }
  if (program === "") {
    for (const word of words) for (const candidate of argCandidates(word)) addRef(state, candidate, false);
    return;
  }

  const full = words.slice(index - 1);
  const args = words.slice(index);

  if (CD_PROGRAMS.has(program)) {
    const target = args.find((word) => !word.startsWith("-"));
    const resolved = target ? resolvePath(target, state.cwd, state.rt) : null;
    if (resolved) state.cwd = resolved;
    return;
  }
  if (handleCodeWrapper(program, full, state)) return;
  if (TEXT_ONLY.has(program) || METADATA_ONLY.has(program)) return;
  if (program === "git" && args[0] === "check-ignore") return;

  scanArguments(program, args, state, READERS.has(program));
}

/** Scans a command string and appends the path candidates it mentions to the state. */
export function scanCommandInto(command: string, state: ScanState): void {
  if (state.depth >= MAX_DEPTH || command.trim() === "") return;
  const text = command.length > MAX_COMMAND_LENGTH ? command.slice(0, MAX_COMMAND_LENGTH) : command;
  const stripped = stripHeredocs(text);
  const next: ScanState = { ...state, depth: state.depth + 1, refs: state.refs };

  for (const substitution of [...extractSubstitutions(stripped.text), ...stripped.substitutions.flatMap(extractSubstitutions)]) {
    scanCommandInto(substitution, { ...next, cwd: state.cwd });
  }
  for (const block of stripped.code) {
    if (block.shell) scanCommandInto(block.body, { ...next });
    else scanInlineCode(block.body, { ...next });
  }
  for (const segment of tokenize(stripped.text)) scanSegment(segment, next);
  state.cwd = next.cwd;
}

/** Returns path candidates found in the string literals of inline interpreter code. */
export function scanCode(code: string, cwd: string, rt: Runtime): PathRef[] {
  const state: ScanState = { cwd, rt, refs: [], depth: 0 };
  scanInlineCode(code, state);
  return state.refs;
}

/** Entry point: returns all path candidates a command string refers to. */
export function scanCommand(command: string, cwd: string, rt: Runtime): PathRef[] {
  const state: ScanState = { cwd, rt, refs: [], depth: 0 };
  scanCommandInto(command, state);
  return state.refs;
}
