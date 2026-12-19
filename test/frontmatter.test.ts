import { test } from "node:test";
import assert from "node:assert/strict";
import { parseNote, serializeNote, type FrontMatter } from "../src/frontmatter.ts";

const base: FrontMatter = {
  title: "Hello",
  created: "2026-01-01T00:00:00.000Z",
  updated: "2026-01-02T00:00:00.000Z",
  tags: ["work", "ideas"],
  extra: [],
};

test("parseNote round-trips through serializeNote", () => {
  const source = serializeNote(base, "Some body\nwith two lines");
  const parsed = parseNote(source);
  assert.ok(parsed.ok);
  assert.equal(parsed.meta.title, "Hello");
  assert.equal(parsed.meta.created, base.created);
  assert.deepEqual(parsed.meta.tags, ["work", "ideas"]);
  assert.equal(parsed.body.trim(), "Some body\nwith two lines");
});

test("parseNote reads inline tag lists", () => {
  const parsed = parseNote("---\ntitle: T\ntags: [alpha, beta]\n---\nbody\n");
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.meta.tags, ["alpha", "beta"]);
});

test("parseNote reads comma-separated tags without brackets", () => {
  const parsed = parseNote("---\ntitle: T\ntags: one, two three\n---\n");
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.meta.tags, ["one", "two", "three"]);
});

test("parseNote treats an empty tag list as no tags", () => {
  const parsed = parseNote("---\ntitle: T\ntags: []\n---\n");
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.meta.tags, []);
});

test("parseNote unquotes titles containing a colon", () => {
  const source = serializeNote({ ...base, title: "Foo: bar" }, "x");
  assert.match(source, /title: "Foo: bar"/);
  const parsed = parseNote(source);
  assert.ok(parsed.ok);
  assert.equal(parsed.meta.title, "Foo: bar");
});

test("parseNote returns body-only content when there is no front matter", () => {
  const parsed = parseNote("# Just markdown\n\ntext", "fallback");
  assert.ok(parsed.ok);
  assert.equal(parsed.meta.title, "fallback");
  assert.equal(parsed.body, "# Just markdown\n\ntext");
});

test("parseNote reports an unclosed front matter block", () => {
  const parsed = parseNote("---\ntitle: Broken\nno close\n");
  assert.ok(!parsed.ok);
  assert.match(parsed.error, /never closed/);
});

test("parseNote reports a line that is not key: value", () => {
  const parsed = parseNote("---\ntitle: T\nthis is junk\n---\n");
  assert.ok(!parsed.ok);
  assert.match(parsed.error, /line 3/);
});

test("parseNote rejects an empty title", () => {
  const parsed = parseNote("---\ntitle:\n---\n");
  assert.ok(!parsed.ok);
  assert.match(parsed.error, /title is empty/);
});

test("parseNote rejects an invalid created timestamp", () => {
  const parsed = parseNote("---\ntitle: T\ncreated: not-a-date\n---\n");
  assert.ok(!parsed.ok);
  assert.match(parsed.error, /created is not a timestamp/);
});

test("parseNote preserves unknown keys through a round trip", () => {
  const first = parseNote("---\ntitle: T\nsource: web\npriority: 2\n---\nbody\n");
  assert.ok(first.ok);
  assert.deepEqual(first.meta.extra, [
    ["source", "web"],
    ["priority", "2"],
  ]);
  const second = parseNote(serializeNote(first.meta, first.body));
  assert.ok(second.ok);
  assert.deepEqual(second.meta.extra, [
    ["source", "web"],
    ["priority", "2"],
  ]);
});

test("parseNote normalizes CRLF and strips a BOM", () => {
  const parsed = parseNote("\uFEFF---\r\ntitle: Win\r\n---\r\nBody line\r\n");
  assert.ok(parsed.ok);
  assert.equal(parsed.meta.title, "Win");
  assert.equal(parsed.body.trim(), "Body line");
});

test("parseNote dedupes repeated tags", () => {
  const parsed = parseNote("---\ntitle: T\ntags: [a, a, b]\n---\n");
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.meta.tags, ["a", "b"]);
});

test("serializeNote quotes tags that contain spaces", () => {
  const source = serializeNote({ ...base, tags: ["hello world"] }, "");
  assert.match(source, /tags: \["hello world"\]/);
  const parsed = parseNote(source);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.meta.tags, ["hello world"]);
});
