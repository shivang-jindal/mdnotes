import { test } from "node:test";
import assert from "node:assert/strict";
import { highlight, searchNotes, snippetFor, tokenize } from "../src/search.ts";
import type { Note } from "../src/store.ts";

function note(title: string, tags: string[], body: string): Note {
  const id = title.toLowerCase().replace(/\s+/g, "-");
  return {
    id,
    file: `${id}.md`,
    meta: { title, created: "", updated: "", tags, extra: [] },
    body,
  };
}

const notes = [
  note("Apple pie recipe", ["food"], "A simple apple dessert."),
  note("Garden plan", ["food", "spring"], "Plant apple trees in March."),
  note("Meeting notes", ["work"], "discuss the budget and the roadmap"),
];

test("tokenize lowercases, splits and dedupes", () => {
  assert.deepEqual(tokenize("Apple  apple PIE"), ["apple", "pie"]);
  assert.deepEqual(tokenize("   "), []);
});

test("searchNotes returns nothing for an empty query", () => {
  assert.deepEqual(searchNotes(notes, ""), []);
  assert.deepEqual(searchNotes(notes, "   "), []);
});

test("searchNotes is case-insensitive", () => {
  const hits = searchNotes(notes, "APPLE");
  assert.equal(hits.length, 2);
});

test("searchNotes requires every token (AND semantics)", () => {
  const hits = searchNotes(notes, "apple march");
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.id, "garden-plan");
});

test("searchNotes ranks title matches above body matches", () => {
  const hits = searchNotes(notes, "apple");
  assert.equal(hits[0]!.id, "apple-pie-recipe");
  assert.ok(hits[0]!.total > hits[1]!.total);
});

test("searchNotes counts tag matches", () => {
  const hits = searchNotes(notes, "spring");
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.scores.tags > 0, true);
  assert.equal(hits[0]!.scores.title, 0);
});

test("searchNotes sums repeated tokens once per field", () => {
  const hits = searchNotes(notes, "budget");
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.scores.body, 2);
});

test("searchNotes attaches a snippet for body matches", () => {
  const hits = searchNotes(notes, "roadmap");
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.snippets.length, 1);
  assert.match(hits[0]!.snippets[0]!, /roadmap/);
});

test("snippetFor adds ellipses when the match is in the middle", () => {
  const text = "a".repeat(100) + "needle" + "b".repeat(100);
  const snippet = snippetFor(text, "needle");
  assert.ok(snippet);
  assert.ok(snippet.startsWith("…"));
  assert.ok(snippet.endsWith("…"));
  assert.ok(snippet.includes("needle"));
});

test("snippetFor collapses whitespace and returns null when missing", () => {
  assert.equal(snippetFor("line one\n\nline   two", "two"), "line one line two");
  assert.equal(snippetFor("nothing here", "absent"), null);
});

test("highlight wraps every occurrence of every token", () => {
  const marked = highlight("apple and Apple pie", ["apple"], true);
  assert.equal(marked, "\u001b[1mapple\u001b[22m and \u001b[1mApple\u001b[22m pie");
});

test("highlight is a no-op when disabled or without tokens", () => {
  assert.equal(highlight("apple", ["apple"], false), "apple");
  assert.equal(highlight("apple", [], true), "apple");
});

test("highlight escapes regex characters in tokens", () => {
  assert.equal(highlight("cost is $5 (approx)", ["$5", "(approx)"], true), "cost is \u001b[1m$5\u001b[22m \u001b[1m(approx)\u001b[22m");
});
