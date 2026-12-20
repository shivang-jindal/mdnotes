import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/store.ts";
import { fixedClock } from "../src/clock.ts";
import { MAGIC, decryptText, encryptText, isEncrypted } from "../src/crypto.ts";

const PASSPHRASE = "correct horse battery staple";

function tempHome(): { home: string; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mdnotes-crypto-"));
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

function storeAt(home: string, passphrase?: string): Store {
  return new Store({ home, clock: fixedClock("2026-01-01T00:00:00.000Z"), passphrase });
}

test("crypto: encrypt then decrypt round-trips text", () => {
  const data = encryptText("hello, notes", PASSPHRASE);
  assert.equal(isEncrypted(data), true);
  assert.equal(decryptText(data, PASSPHRASE), "hello, notes");
});

test("crypto: the magic header marks encrypted files", () => {
  const data = encryptText("x", PASSPHRASE);
  assert.deepEqual(data.subarray(0, MAGIC.length), MAGIC);
  assert.equal(isEncrypted(Buffer.from("---\ntitle: plain\n")), false);
});

test("crypto: a wrong passphrase fails closed", () => {
  const data = encryptText("secret", PASSPHRASE);
  assert.throws(() => decryptText(data, "wrong"), /decryption failed: wrong passphrase/);
});

test("crypto: tampered ciphertext fails authentication", () => {
  const data = encryptText("secret", PASSPHRASE);
  const tampered = Buffer.from(data);
  const last = tampered.length - 1;
  tampered.writeUInt8(tampered.readUInt8(last) ^ 0xff, last);
  assert.throws(() => decryptText(tampered, PASSPHRASE), /decryption failed/);
  const flippedTag = Buffer.from(data);
  const tagByte = MAGIC.length + 16 + 12;
  flippedTag.writeUInt8(flippedTag.readUInt8(tagByte) ^ 0xff, tagByte);
  assert.throws(() => decryptText(flippedTag, PASSPHRASE), /decryption failed/);
});

test("crypto: every encryption uses a fresh IV", () => {
  const first = encryptText("same", PASSPHRASE);
  const second = encryptText("same", PASSPHRASE);
  assert.notDeepEqual(first, second);
});

test("store: without a passphrase notes stay plain Markdown", () => {
  const { home, cleanup } = tempHome();
  try {
    const store = storeAt(home);
    store.create("Plain Note", { body: "visible" });
    const raw = fs.readFileSync(path.join(home, "plain-note.md"), "utf8");
    assert.match(raw, /^---\ntitle: Plain Note\n/);
    assert.equal(store.encrypted, false);
    assert.equal(store.require("plain-note").body.trim(), "visible");
  } finally {
    cleanup();
  }
});

test("store: with a passphrase every write is encrypted and reads decrypt", () => {
  const { home, cleanup } = tempHome();
  try {
    const store = storeAt(home, PASSPHRASE);
    store.create("Secret Note", { tags: ["private"], body: "hidden body" });
    const data = fs.readFileSync(path.join(home, "secret-note.md"));
    assert.equal(isEncrypted(data), true);
    assert.ok(!data.toString("utf8").includes("hidden body"));
    const loaded = store.require("secret-note");
    assert.equal(loaded.meta.title, "Secret Note");
    assert.equal(loaded.body.trim(), "hidden body");
    assert.deepEqual(loaded.meta.tags, ["private"]);
    // A second store (fresh key derivation) still reads it.
    assert.equal(storeAt(home, PASSPHRASE).require("secret-note").body.trim(), "hidden body");
  } finally {
    cleanup();
  }
});

test("store: an encrypted file without a passphrase is an error, not plaintext", () => {
  const { home, cleanup } = tempHome();
  try {
    storeAt(home, PASSPHRASE).create("Locked");
    const plain = storeAt(home);
    assert.throws(() => plain.scan(), /no passphrase: set NEX_MDNOTES_PASSPHRASE/);
  } finally {
    cleanup();
  }
});

test("store: a plaintext file is refused while a passphrase is set", () => {
  const { home, cleanup } = tempHome();
  try {
    fs.writeFileSync(path.join(home, "old.md"), "---\ntitle: Old\n---\n\nplain\n");
    assert.throws(() => storeAt(home, PASSPHRASE).scan(), /is not encrypted but NEX_MDNOTES_PASSPHRASE is set/);
  } finally {
    cleanup();
  }
});

test("store: a wrong passphrase never falls back to plaintext", () => {
  const { home, cleanup } = tempHome();
  try {
    storeAt(home, PASSPHRASE).create("Locked");
    assert.throws(() => storeAt(home, "wrong").scan(), /decryption failed/);
  } finally {
    cleanup();
  }
});

test("store: encrypt converts existing notes and keeps .bak originals", () => {
  const { home, cleanup } = tempHome();
  try {
    storeAt(home).create("Legacy", { body: "before" });
    const migrator = storeAt(home, PASSPHRASE);
    assert.deepEqual(migrator.convertible("encrypt"), ["legacy.md"]);
    const result = migrator.encryptHome();
    assert.deepEqual(result.converted, ["legacy.md"]);
    assert.equal(isEncrypted(fs.readFileSync(path.join(home, "legacy.md"))), true);
    const backup = fs.readFileSync(path.join(home, "legacy.md.bak"), "utf8");
    assert.match(backup, /before/);
    assert.equal(migrator.require("legacy").body.trim(), "before");
    // Running it again is a no-op, not an error.
    assert.deepEqual(migrator.encryptHome().converted, []);
  } finally {
    cleanup();
  }
});

test("store: decrypt converts back and keeps the encrypted originals", () => {
  const { home, cleanup } = tempHome();
  try {
    const encrypted = storeAt(home, PASSPHRASE);
    encrypted.create("Locked", { body: "recover me" });
    const result = encrypted.decryptHome();
    assert.deepEqual(result.converted, ["locked.md"]);
    const raw = fs.readFileSync(path.join(home, "locked.md"), "utf8");
    assert.match(raw, /recover me/);
    assert.equal(isEncrypted(fs.readFileSync(path.join(home, "locked.md.bak"))), true);
    assert.equal(storeAt(home).require("locked").body.trim().trim(), "recover me");
  } finally {
    cleanup();
  }
});

test("store: conversion refuses to overwrite an existing .bak", () => {
  const { home, cleanup } = tempHome();
  try {
    storeAt(home).create("Legacy");
    fs.writeFileSync(path.join(home, "legacy.md.bak"), "keep me");
    assert.throws(() => storeAt(home, PASSPHRASE).encryptHome(), /backup already exists/);
    assert.equal(fs.readFileSync(path.join(home, "legacy.md.bak"), "utf8"), "keep me");
  } finally {
    cleanup();
  }
});

test("store: encrypt without a passphrase is an error", () => {
  const { home, cleanup } = tempHome();
  try {
    storeAt(home).create("Legacy");
    assert.throws(() => storeAt(home).encryptHome(), /no passphrase: set NEX_MDNOTES_PASSPHRASE/);
  } finally {
    cleanup();
  }
});
