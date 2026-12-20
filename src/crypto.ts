// Encryption at rest for note files, built on node:crypto only.
//
// Format: MAGIC | salt (16) | iv (12) | tag (16) | ciphertext
// AES-256-GCM with a key derived from the passphrase via scrypt. The magic
// makes encrypted files recognisable, and GCM authentication means a wrong
// passphrase or an edited file fails closed instead of decoding to garbage.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

export const MAGIC = Buffer.from("NEXENC1", "ascii");
export const SALT_LENGTH = 16;
export const IV_LENGTH = 12;
export const TAG_LENGTH = 16;
export const KEY_LENGTH = 32;
const HEADER_LENGTH = MAGIC.length + SALT_LENGTH + IV_LENGTH + TAG_LENGTH;

// scrypt's interactive-login cost: N=2^14 (~16 MiB), r=8, p=1.
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

// scrypt is deliberately slow, so a process pays for it once per salt. One
// entry is enough: a notes directory normally shares a single salt.
let cached: { salt: string; passphrase: string; key: Buffer } | undefined;

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  const id = salt.toString("hex");
  if (cached !== undefined && cached.salt === id && cached.passphrase === passphrase) return cached.key;
  const key = scryptSync(passphrase, salt, KEY_LENGTH, SCRYPT);
  cached = { salt: id, passphrase, key };
  return key;
}

export function isEncrypted(data: Buffer): boolean {
  return data.length >= MAGIC.length && data.subarray(0, MAGIC.length).equals(MAGIC);
}

/** A fresh random salt for a new encrypted store. */
export function newSalt(): Buffer {
  return randomBytes(SALT_LENGTH);
}

/** The salt from an encrypted file's header, or null when it is not encrypted. */
export function saltOf(data: Buffer): Buffer | null {
  if (!isEncrypted(data) || data.length < MAGIC.length + SALT_LENGTH) return null;
  return data.subarray(MAGIC.length, MAGIC.length + SALT_LENGTH);
}

/** Encrypt bytes. The salt is random unless a caller reuses one from the store. */
export function encryptBytes(plaintext: Buffer, passphrase: string, salt?: Buffer): Buffer {
  if (passphrase.length === 0) throw new Error("the encryption passphrase cannot be empty");
  const usedSalt = salt ?? randomBytes(SALT_LENGTH);
  if (usedSalt.length !== SALT_LENGTH) throw new Error(`salt must be ${SALT_LENGTH} bytes`);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(passphrase, usedSalt), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, usedSalt, iv, cipher.getAuthTag(), ciphertext]);
}

/** Decrypt bytes, authenticating them first. Throws on a wrong key or tampering. */
export function decryptBytes(data: Buffer, passphrase: string): Buffer {
  if (!isEncrypted(data)) throw new Error("file is not encrypted (missing the NEXENC1 header)");
  if (data.length < HEADER_LENGTH) throw new Error("encrypted file is truncated: the header is incomplete");
  const salt = data.subarray(MAGIC.length, MAGIC.length + SALT_LENGTH);
  const iv = data.subarray(MAGIC.length + SALT_LENGTH, MAGIC.length + SALT_LENGTH + IV_LENGTH);
  const tag = data.subarray(MAGIC.length + SALT_LENGTH + IV_LENGTH, HEADER_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(data.subarray(HEADER_LENGTH)), decipher.final()]);
  } catch {
    throw new Error("decryption failed: wrong passphrase, or the file was tampered with");
  }
}

export function encryptText(text: string, passphrase: string, salt?: Buffer): Buffer {
  return encryptBytes(Buffer.from(text, "utf8"), passphrase, salt);
}

export function decryptText(data: Buffer, passphrase: string): string {
  return decryptBytes(data, passphrase).toString("utf8");
}
