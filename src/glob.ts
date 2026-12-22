/** Minimal glob helpers used by the policy and the gitignore matcher. */

const REGEX_SPECIALS = /[.+^${}()|[\]\\]/g;

/** Escapes a literal string for use inside a RegExp source. */
export function escapeRegex(text: string): string {
  return text.replace(REGEX_SPECIALS, "\\$&");
}

/**
 * Converts a policy glob to a RegExp. `**` crosses directories, `*` and `?` stay inside one
 * path segment. The glob is matched against a full forward-slash path.
 */
export function globToRegExp(glob: string, caseInsensitive: boolean): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] as string;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += escapeRegex(ch);
    }
  }
  return new RegExp(`^${source}$`, caseInsensitive ? "i" : "");
}

/** True when the text has shell or glob wildcard characters. */
export function hasWildcard(text: string): boolean {
  return /[*?[]/.test(text);
}
