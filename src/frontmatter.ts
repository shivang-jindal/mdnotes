// YAML-lite front matter: four known keys, parsed and written by us.
//
// Format:
//   ---
//   title: My note
//   created: 2026-01-01T00:00:00.000Z
//   updated: 2026-01-01T00:05:00.000Z
//   tags: [work, ideas]
//   ---
//
// Only `title`, `created`, `updated` and `tags` are interpreted. Any other
// key is preserved verbatim so hand-added metadata survives a rewrite.

export interface FrontMatter {
  title: string;
  created: string;
  updated: string;
  tags: string[];
  /** Unknown keys kept in file order so they round-trip. */
  extra: Array<[string, string]>;
}

export type ParseResult =
  | { ok: true; meta: FrontMatter; body: string }
  | { ok: false; error: string };

export const KNOWN_KEYS = ["title", "created", "updated", "tags"] as const;

const OPEN = /^---\s*$/;
const CLOSE = /^---\s*$/;

/**
 * Split a Markdown note into front matter and body.
 * A file with no leading `---` is treated as body-only with defaults.
 */
export function parseNote(source: string, fallbackTitle = "Untitled"): ParseResult {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = text.split("\n");

  if (lines.length === 0 || !OPEN.test(lines[0] ?? "")) {
    return {
      ok: true,
      meta: { title: fallbackTitle, created: "", updated: "", tags: [], extra: [] },
      body: text,
    };
  }

  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (CLOSE.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { ok: false, error: "front matter opened with '---' but never closed" };
  }

  const meta: FrontMatter = { title: "", created: "", updated: "", tags: [], extra: [] };
  let sawTitle = false;

  for (let i = 1; i < end; i += 1) {
    const line = lines[i] ?? "";
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) {
      return { ok: false, error: `line ${i + 1} is not 'key: value': ${JSON.stringify(line)}` };
    }
    const key = match[1]!;
    const raw = match[2] ?? "";
    switch (key) {
      case "title": {
        const value = unquote(raw);
        if (value.length === 0) return { ok: false, error: "title is empty" };
        meta.title = value;
        sawTitle = true;
        break;
      }
      case "created":
      case "updated": {
        const value = unquote(raw);
        if (value.length > 0 && Number.isNaN(Date.parse(value))) {
          return { ok: false, error: `${key} is not a timestamp: ${JSON.stringify(value)}` };
        }
        meta[key] = value;
        break;
      }
      case "tags": {
        const parsed = parseTags(raw);
        if (parsed === null) return { ok: false, error: `tags are malformed: ${JSON.stringify(raw)}` };
        meta.tags = parsed;
        break;
      }
      default:
        meta.extra.push([key, raw]);
    }
  }

  if (!sawTitle) meta.title = fallbackTitle;

  // Dedupe tags, keep order.
  meta.tags = [...new Set(meta.tags)];

  const body = lines.slice(end + 1).join("\n").replace(/^\n+/, "");
  return { ok: true, meta, body };
}

/** Serialize front matter + body back to a Markdown file. */
export function serializeNote(meta: FrontMatter, body: string): string {
  const lines = ["---", `title: ${quote(meta.title)}`];
  if (meta.created) lines.push(`created: ${meta.created}`);
  if (meta.updated) lines.push(`updated: ${meta.updated}`);
  if (meta.tags.length > 0) lines.push(`tags: [${meta.tags.map(quoteTag).join(", ")}]`);
  for (const [key, raw] of meta.extra) lines.push(`${key}: ${raw}`);
  lines.push("---", "");
  const trimmed = body.replace(/\s+$/, "");
  if (trimmed.length > 0) lines.push(trimmed);
  return lines.join("\n") + "\n";
}

function parseTags(raw: string): string[] | null {
  const value = raw.trim();
  if (value === "") return [];
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (inner === "") return [];
    return inner.split(",").map((t) => unquote(t.trim())).filter((t) => t.length > 0);
  }
  // Comma or whitespace separated fallback: `tags: work, ideas`
  return value
    .split(/[,\s]+/)
    .map((t) => unquote(t.trim()))
    .filter((t) => t.length > 0);
}

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function quote(value: string): string {
  // Quote only when the bare value would be ambiguous.
  if (/^[A-Za-z0-9][A-Za-z0-9 .,!?()'&/@%+-]*$/.test(value) && !value.includes(": ")) {
    return value;
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function quoteTag(tag: string): string {
  if (/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(tag)) return tag;
  return `"${tag.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
