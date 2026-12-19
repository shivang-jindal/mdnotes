import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/store.ts";
import { fixedClock } from "../src/clock.ts";

function tempStore() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mdnotes-store-"));
  const clock = fixedClock("2026-01-01T00:00:00.000Z");
  const store = new Store({ home, clock });
  const cleanup = () => fs.rmSync(home, { recursive: true, force: true });
  return { home, clock, store, cleanup };
}

test("create writes a Markdown file with canonical front matter", () => {
  const { home, store, cleanup } = tempStore();
  try {
    const note = store.create("First Note", { tags: ["work"], body: "hello" });
    assert.equal(note.id, "first-note");
    const raw = fs.readFileSync(path.join(home, "first-note.md"), "utf8");
    assert.match(raw, /^---\ntitle: First Note\n/);
    assert.match(raw, /tags: \[work\]/);
    assert.match(raw, /hello\n$/);
  } finally {
    cleanup();
  }
});

test("create gives duplicate titles a counter suffix", () => {
  const { store, cleanup } = tempStore();
  try {
    assert.equal(store.create("Same Title").id, "same-title");
    assert.equal(store.create("Same Title").id, "same-title-2");
    assert.equal(store.create("Same Title").id, "same-title-3");
  } finally {
    cleanup();
  }
});

test("create rejects an empty title", () => {
  const { store, cleanup } = tempStore();
  try {
    assert.throws(() => store.create("   "), /non-empty title/);
  } finally {
    cleanup();
  }
});

test("get round-trips a created note", () => {
  const { store, cleanup } = tempStore();
  try {
    const created = store.create("Round Trip", { tags: ["a", "b"], body: "body text" });
    const loaded = store.get(created.id);
    assert.ok(loaded);
    assert.equal(loaded.meta.title, "Round Trip");
    assert.deepEqual(loaded.meta.tags, ["a", "b"]);
    assert.equal(loaded.body.trim(), "body text");
  } finally {
    cleanup();
  }
});

test("get returns null for a missing id and require throws", () => {
  const { store, cleanup } = tempStore();
  try {
    assert.equal(store.get("nope"), null);
    assert.throws(() => store.require("nope"), /no note with id "nope"/);
  } finally {
    cleanup();
  }
});

test("fileFor rejects ids that are not slug-shaped", () => {
  const { store, cleanup } = tempStore();
  try {
    assert.throws(() => store.fileFor("Bad Id"), /invalid note id/);
    assert.throws(() => store.fileFor("../escape"), /invalid note id/);
  } finally {
    cleanup();
  }
});

test("addTags and removeTags update the note", () => {
  const { store, cleanup } = tempStore();
  try {
    const note = store.create("Tagged");
    store.addTags(note.id, ["one", "two", "one"]);
    assert.deepEqual(store.require(note.id).meta.tags, ["one", "two"]);
    store.removeTags(note.id, ["one"]);
    assert.deepEqual(store.require(note.id).meta.tags, ["two"]);
  } finally {
    cleanup();
  }
});

test("retitle changes the front matter but keeps the id and file name", () => {
  const { home, store, cleanup } = tempStore();
  try {
    const note = store.create("Old Name");
    const renamed = store.retitle(note.id, "New Name");
    assert.equal(renamed.id, "old-name");
    assert.equal(store.require("old-name").meta.title, "New Name");
    assert.equal(fs.existsSync(path.join(home, "old-name.md")), true);
    assert.equal(fs.existsSync(path.join(home, "new-name.md")), false);
  } finally {
    cleanup();
  }
});

test("remove deletes the file", () => {
  const { home, store, cleanup } = tempStore();
  try {
    const note = store.create("Doomed");
    store.remove(note.id);
    assert.equal(fs.existsSync(path.join(home, "doomed.md")), false);
    assert.equal(store.get(note.id), null);
  } finally {
    cleanup();
  }
});

test("write is atomic and leaves no temp files behind", () => {
  const { home, store, cleanup } = tempStore();
  try {
    const note = store.create("Atomic");
    store.addTags(note.id, ["x"]);
    const leftovers = fs.readdirSync(home).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
  } finally {
    cleanup();
  }
});

test("updated advances with the injected clock", () => {
  const { clock, store, cleanup } = tempStore();
  try {
    const note = store.create("Clocky");
    const first = store.require(note.id).meta.updated;
    clock.advance(60_000);
    store.addTags(note.id, ["later"]);
    const second = store.require(note.id).meta.updated;
    assert.ok(Date.parse(second) > Date.parse(first));
  } finally {
    cleanup();
  }
});

test("scan reports corrupt front matter and skips that file", () => {
  const { home, store, cleanup } = tempStore();
  try {
    store.create("Healthy");
    fs.writeFileSync(path.join(home, "bad.md"), "---\ntitle: Broken\nno close\n", "utf8");
    const { notes, broken } = store.scan();
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.id, "healthy");
    assert.equal(broken.length, 1);
    assert.equal(broken[0]!.id, "bad");
    assert.match(broken[0]!.error, /never closed/);
    // The corrupt file is reported, never deleted or overwritten.
    assert.equal(fs.existsSync(path.join(home, "bad.md")), true);
  } finally {
    cleanup();
  }
});

test("scan ignores non-Markdown files", () => {
  const { home, store, cleanup } = tempStore();
  try {
    fs.writeFileSync(path.join(home, "notes.txt"), "not a note", "utf8");
    assert.deepEqual(store.scan(), { notes: [], broken: [] });
  } finally {
    cleanup();
  }
});

test("scan on a fresh home returns empty results and creates the dir", () => {
  const { home, store, cleanup } = tempStore();
  try {
    fs.rmSync(home, { recursive: true, force: true });
    assert.deepEqual(store.scan(), { notes: [], broken: [] });
    assert.equal(fs.existsSync(home), true);
  } finally {
    cleanup();
  }
});

test("create never overwrites an unreadable note file", () => {
  const { home, store, cleanup } = tempStore();
  try {
    const original = "---\ntitle: Broken\nno close\n";
    fs.writeFileSync(path.join(home, "broken.md"), original, "utf8");
    const note = store.create("Broken");
    assert.equal(note.id, "broken-2");
    assert.equal(fs.readFileSync(path.join(home, "broken.md"), "utf8"), original);
  } finally {
    cleanup();
  }
});

test("titles and tags are collapsed to one line so the note stays readable", () => {
  const { store, cleanup } = tempStore();
  try {
    const note = store.create("  two\nlines  ", { tags: ["a\nb"] });
    const loaded = store.require(note.id);
    assert.equal(loaded.meta.title, "two lines");
    assert.deepEqual(loaded.meta.tags, ["a b"]);
  } finally {
    cleanup();
  }
});

test("get treats a non-slug id as missing instead of throwing", () => {
  const { store, cleanup } = tempStore();
  try {
    assert.equal(store.get("Not An Id"), null);
    assert.equal(store.get("../escape"), null);
    assert.throws(() => store.fileFor("../escape"), /invalid note id/);
  } finally {
    cleanup();
  }
});
