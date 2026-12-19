// Ranked, case-insensitive search with AND semantics and snippets.

import type { Note } from "./store.ts";

export interface SearchHit {
  id: string;
  title: string;
  tags: string[];
  /** Field scores: title beats tags beats body. */
  scores: { title: number; tags: number; body: number };
  total: number;
  /** One context line per token found in the body (title/tag hits noted too). */
  snippets: string[];
}

const WEIGHTS = { title: 10, tags: 6, body: 2 } as const;
const SNIPPET_RADIUS = 40;

export function tokenize(query: string): string[] {
  return [
    ...new Set(
      query
        .toLowerCase()
        .split(/\s+/)
        .map((token) => token.trim())
        .filter((token) => token.length > 0),
    ),
  ];
}

/**
 * Every token must appear somewhere in the note (AND). Each token is scored
 * once per field that contains it, so a token in the title outweighs the same
 * token buried in the body.
 */
export function searchNotes(notes: Note[], query: string): SearchHit[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const hits: SearchHit[] = [];
  for (const note of notes) {
    const title = note.meta.title.toLowerCase();
    const tagText = note.meta.tags.join(" ").toLowerCase();
    const body = note.body.toLowerCase();

    const scores = { title: 0, tags: 0, body: 0 };
    const snippets: string[] = [];
    let all = true;

    for (const token of tokens) {
      let found = false;
      if (title.includes(token)) {
        scores.title += WEIGHTS.title;
        found = true;
      }
      if (tagText.includes(token)) {
        scores.tags += WEIGHTS.tags;
        found = true;
      }
      if (body.includes(token)) {
        scores.body += WEIGHTS.body;
        const snippet = snippetFor(note.body, token);
        if (snippet) snippets.push(snippet);
        found = true;
      }
      if (!found) {
        all = false;
        break;
      }
    }

    if (!all) continue;
    const total = scores.title + scores.tags + scores.body;
    hits.push({ id: note.id, title: note.meta.title, tags: note.meta.tags, scores, total, snippets });
  }

  return hits.sort((a, b) => b.total - a.total || a.title.localeCompare(b.title));
}

/** The line around the first match, trimmed to a readable window. */
export function snippetFor(text: string, needle: string): string | null {
  const lower = text.toLowerCase();
  const index = lower.indexOf(needle.toLowerCase());
  if (index === -1) return null;
  const start = Math.max(0, index - SNIPPET_RADIUS);
  const end = Math.min(text.length, index + needle.length + SNIPPET_RADIUS);
  let snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
  if (start > 0) snippet = `…${snippet}`;
  if (end < text.length) snippet = `${snippet}…`;
  return snippet;
}

/** Wrap every occurrence of every token in ANSI bold (off when not a TTY). */
export function highlight(text: string, tokens: string[], enabled = true): string {
  if (!enabled || tokens.length === 0) return text;
  const escaped = tokens
    .filter((token) => token.length > 0)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .sort((a, b) => b.length - a.length);
  if (escaped.length === 0) return text;
  const pattern = new RegExp(`(${escaped.join("|")})`, "gi");
  return text.replace(pattern, "\u001b[1m$1\u001b[22m");
}
