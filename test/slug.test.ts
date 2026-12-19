import { test } from "node:test";
import assert from "node:assert/strict";
import { isValidId, levenshtein, slugify, suggestIds, uniqueId } from "../src/slug.ts";

test("slugify lowercases and joins words with dashes", () => {
  assert.equal(slugify("My First Note"), "my-first-note");
});

test("slugify strips diacritics", () => {
  assert.equal(slugify("Café résumé"), "cafe-resume");
});

test("slugify falls back to 'note' for symbol-only titles", () => {
  assert.equal(slugify("!!! ???"), "note");
});

test("slugify caps the length and never ends with a dash", () => {
  const slug = slugify("a".repeat(40) + " " + "b".repeat(40));
  assert.ok(slug.length <= 48);
  assert.ok(!slug.endsWith("-"));
});

test("uniqueId returns the bare slug when free", () => {
  assert.equal(uniqueId("idea", []), "idea");
});

test("uniqueId appends a counter when taken", () => {
  assert.equal(uniqueId("idea", ["idea"]), "idea-2");
});

test("uniqueId skips suffixes that are already taken", () => {
  assert.equal(uniqueId("idea", ["idea", "idea-2", "idea-3"]), "idea-4");
});

test("isValidId accepts slug-shaped ids only", () => {
  assert.equal(isValidId("good-id-2"), true);
  assert.equal(isValidId("Bad Id"), false);
  assert.equal(isValidId("-leading"), false);
  assert.equal(isValidId(""), false);
});

test("levenshtein measures edit distance", () => {
  assert.equal(levenshtein("kitten", "sitting"), 3);
  assert.equal(levenshtein("same", "same"), 0);
  assert.equal(levenshtein("", "abc"), 3);
});

test("suggestIds proposes close ids and drops distant ones", () => {
  assert.deepEqual(suggestIds("aple", ["apple", "banana"]), ["apple"]);
  assert.deepEqual(suggestIds("zzz", ["apple"]), []);
});

test("suggestIds ignores case when measuring distance", () => {
  assert.deepEqual(suggestIds("My Note", ["my-note"]), ["my-note"]);
});
