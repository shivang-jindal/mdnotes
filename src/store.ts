// Note storage: one Markdown file per note under MDNOTES_HOME (or --home).
// Writes are atomic (temp file + rename) so a crash never leaves half a note.
//
// With a passphrase set every file is encrypted at rest (see crypto.ts) and
// read back transparently. Without one, files stay plain Markdown exactly as
// before. A file that is encrypted is never treated as plain text, and a file
// that is plain text is refused while a passphrase is set: no silent fallback.

import fs from "node:fs";
import path from "node:path";
import { parseNote, serializeNote, type FrontMatter } from "./frontmatter.ts";
import { isValidId, slugify, uniqueId } from "./slug.ts";
import type { Clock } from "./clock.ts";
import { isoStamp } from "./clock.ts";
import { decryptBytes, encryptBytes, encryptText, isEncrypted, MAGIC, newSalt, SALT_LENGTH, saltOf } from "./crypto.ts";
import { PASSPHRASE_ENV } from "./passphrase.ts";

export interface Note {
  id: string;
  file: string;
  meta: FrontMatter;
  body: string;
}

export interface BrokenNote {
  file: string;
  id: string;
  error: string;
}

export interface ScanResult {
  notes: Note[];
  broken: BrokenNote[];
}

export interface StoreOptions {
  home: string;
  clock: Clock;
  /** Encrypt every write and decrypt every read when set. */
  passphrase?: string;
  /** Ask for a passphrase on a terminal when an encrypted file needs one. */
  prompt?: (question: string) => string;
  stdinIsTTY?: boolean;
}

/** Result of converting a whole notes directory to or from encrypted form. */
export interface ConversionResult {
  converted: string[];
  skipped: string[];
}

/** A file an editor can safely open, plus how to keep or drop the edit. */
export interface EditTarget {
  path: string;
  commit(): void;
  cleanup(): void;
}

/** One record from a JSON export (see export.ts), as accepted by importNote. */
export interface ImportedNote {
  id?: string;
  title: string;
  created?: string;
  updated?: string;
  tags?: string[];
  body?: string;
}

export class Store {
  readonly home: string;
  /** Set when files are encrypted at rest; shared with the CLI for exports. */
  passphrase: string | undefined;
  private readonly clock: Clock;
  private readonly prompt: ((question: string) => string) | undefined;
  private readonly stdinIsTTY: boolean;
  private saltCache: Buffer | null = null;

  constructor(options: StoreOptions) {
    this.home = path.resolve(options.home);
    this.clock = options.clock;
    this.passphrase = options.passphrase;
    this.prompt = options.prompt;
    this.stdinIsTTY = options.stdinIsTTY ?? false;
  }

  /** Whether writes are encrypted at rest. */
  get encrypted(): boolean {
    return this.passphrase !== undefined;
  }

  ensureHome(): void {
    fs.mkdirSync(this.home, { recursive: true });
  }

  fileFor(id: string): string {
    if (!isValidId(id)) throw new Error(`invalid note id: ${JSON.stringify(id)}`);
    return path.join(this.home, `${id}.md`);
  }

  /** Every note file name, readable or not. */
  private files(): string[] {
    this.ensureHome();
    return fs
      .readdirSync(this.home, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  }

  /**
   * The passphrase to use, asking on a terminal when none is configured.
   * Throws rather than guessing when there is no way to ask.
   */
  requirePassphrase(): string {
    if (this.passphrase !== undefined) return this.passphrase;
    if (this.prompt !== undefined && this.stdinIsTTY) {
      const answer = this.prompt("passphrase: ");
      if (answer.length > 0) {
        this.passphrase = answer;
        return answer;
      }
    }
    throw new Error(`no passphrase: set ${PASSPHRASE_ENV}${this.stdinIsTTY ? " or type one at the prompt" : ""}`);
  }

  /**
   * One salt per notes home: reused from any existing encrypted note so a
   * whole directory shares a key derivation, or freshly random on first use.
   */
  private salt(): Buffer {
    if (this.saltCache !== null) return this.saltCache;
    for (const name of this.files()) {
      const file = path.join(this.home, name);
      const fd = fs.openSync(file, "r");
      let salt: Buffer | null;
      try {
        const header = Buffer.alloc(MAGIC.length + SALT_LENGTH);
        const read = fs.readSync(fd, header, 0, header.length, 0);
        salt = saltOf(header.subarray(0, read));
      } finally {
        fs.closeSync(fd);
      }
      if (salt !== null) {
        this.saltCache = salt;
        return salt;
      }
    }
    this.saltCache = newSalt();
    return this.saltCache;
  }

  /** Encrypt a note for disk, or return plain UTF-8 when no passphrase is set. */
  private encode(content: string): Buffer {
    if (this.passphrase === undefined) return Buffer.from(content, "utf8");
    return encryptText(content, this.passphrase, this.salt());
  }

  /** Decode a note from disk, failing closed on encryption errors. */
  private decode(data: Buffer, file: string): string {
    if (!isEncrypted(data)) {
      if (this.passphrase !== undefined) {
        throw new Error(`${file} is not encrypted but ${PASSPHRASE_ENV} is set: run "mdnotes encrypt" first, or unset it`);
      }
      return data.toString("utf8");
    }
    try {
      return decryptBytes(data, this.requirePassphrase()).toString("utf8");
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Read every note. Corrupt files are collected, never thrown away. */
  scan(): ScanResult {
    const notes: Note[] = [];
    const broken: BrokenNote[] = [];
    for (const name of this.files()) {
      const file = path.join(this.home, name);
      const id = name.slice(0, -3);
      // Encryption errors propagate: a wrong passphrase must not look like
      // an empty notes directory.
      const source = this.decode(fs.readFileSync(file), file);
      const parsed = parseNote(source, id);
      if (!parsed.ok) {
        broken.push({ file, id, error: parsed.error });
        continue;
      }
      const meta = parsed.meta;
      if (meta.title === "" || meta.title === id) meta.title = titleFromBody(parsed.body) ?? meta.title ?? id;
      notes.push({ id, file, meta, body: parsed.body });
    }
    return { notes, broken };
  }

  get(id: string): Note | null {
    // A non-slug id can never name a file here, and treating it as missing
    // lets callers offer suggestions instead of a raw validation error.
    if (!isValidId(id)) return null;
    const file = this.fileFor(id);
    if (!fs.existsSync(file)) return null;
    const source = this.decode(fs.readFileSync(file), file);
    const parsed = parseNote(source, id);
    if (!parsed.ok) throw new Error(`${file}: ${parsed.error}`);
    return { id, file, meta: parsed.meta, body: parsed.body };
  }

  require(id: string): Note {
    const note = this.get(id);
    if (note === null) throw new Error(`no note with id ${JSON.stringify(id)}`);
    return note;
  }

  /** Every note file name, readable or not, so new ids never collide with a broken file. */
  ids(): string[] {
    return this.files().map((name) => name.slice(0, -3));
  }

  /** Create a note and return it. The ID is derived from the title. */
  create(title: string, options: { tags?: string[]; body?: string } = {}): Note {
    this.ensureHome();
    const cleanTitle = oneLine(title);
    if (cleanTitle.length === 0) throw new Error("a note needs a non-empty title");
    const now = isoStamp(this.clock.now());
    const id = uniqueId(slugify(cleanTitle), this.ids());
    const meta: FrontMatter = {
      title: cleanTitle,
      created: now,
      updated: now,
      tags: dedupe(options.tags ?? []),
      extra: [],
    };
    const note: Note = { id, file: this.fileFor(id), meta, body: (options.body ?? "").replace(/\s+$/, "") };
    this.write(note);
    return note;
  }

  /**
   * Create a note from an exported record, keeping its id and timestamps
   * when they are usable. A taken id gets the usual -2 suffix.
   */
  importNote(input: ImportedNote): Note {
    this.ensureHome();
    const cleanTitle = oneLine(input.title);
    if (cleanTitle.length === 0) throw new Error("a note needs a non-empty title");
    const now = isoStamp(this.clock.now());
    const wanted = input.id !== undefined && isValidId(input.id) ? input.id : slugify(cleanTitle);
    const id = uniqueId(wanted, this.ids());
    const meta: FrontMatter = {
      title: cleanTitle,
      created: input.created ?? now,
      updated: input.updated ?? input.created ?? now,
      tags: dedupe(input.tags ?? []),
      extra: [],
    };
    const note: Note = { id, file: this.fileFor(id), meta, body: (input.body ?? "").replace(/\s+$/, "") };
    this.write(note, { touch: false });
    return note;
  }

  /** Write a note atomically. Touches `updated` unless told otherwise. */
  write(note: Note, options: { touch?: boolean } = {}): void {
    this.ensureHome();
    if (options.touch !== false) note.meta.updated = isoStamp(this.clock.now());
    note.meta.title = oneLine(note.meta.title);
    note.meta.tags = dedupe(note.meta.tags);
    const content = this.encode(serializeNote(note.meta, note.body));
    const tmp = path.join(this.home, `.${note.id}.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(tmp, content);
    try {
      fs.renameSync(tmp, note.file);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
  }

  /** How many notes converting now would touch (already converted files are skipped). */
  convertible(direction: "encrypt" | "decrypt"): string[] {
    return this.files().filter((name) => {
      const data = fs.readFileSync(path.join(this.home, name));
      return direction === "encrypt" ? !isEncrypted(data) : isEncrypted(data);
    });
  }

  /** Encrypt every plain note file, keeping each original as <file>.bak. */
  encryptHome(): ConversionResult {
    const passphrase = this.requirePassphrase();
    const result: ConversionResult = { converted: [], skipped: [] };
    for (const name of this.files()) {
      const file = path.join(this.home, name);
      const data = fs.readFileSync(file);
      if (isEncrypted(data)) {
        result.skipped.push(name);
        continue;
      }
      this.replaceWithBackup(file, encryptBytes(data, passphrase, this.salt()));
      result.converted.push(name);
    }
    return result;
  }

  /** Decrypt every encrypted note file, keeping each original as <file>.bak. */
  decryptHome(): ConversionResult {
    const passphrase = this.requirePassphrase();
    const result: ConversionResult = { converted: [], skipped: [] };
    for (const name of this.files()) {
      const file = path.join(this.home, name);
      const data = fs.readFileSync(file);
      if (!isEncrypted(data)) {
        result.skipped.push(name);
        continue;
      }
      let plain: Buffer;
      try {
        plain = decryptBytes(data, passphrase);
      } catch (error) {
        throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.replaceWithBackup(file, plain);
      result.converted.push(name);
    }
    return result;
  }

  /** Swap a file's contents atomically, moving the original to <file>.bak. */
  private replaceWithBackup(file: string, contents: Buffer): void {
    const backup = `${file}.bak`;
    if (fs.existsSync(backup)) {
      throw new Error(`backup already exists: ${backup} - move it away first (it is never deleted automatically)`);
    }
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, contents);
    try {
      fs.renameSync(file, backup);
      fs.renameSync(tmp, file);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
  }

  /**
   * A path an editor can safely edit. Plain notes are edited in place; an
   * encrypted note is decrypted to a 0600 temp file and re-encrypted on
   * commit. `cleanup` drops the temp copy.
   */
  editTarget(id: string): EditTarget {
    const note = this.require(id);
    if (this.passphrase === undefined) {
      return {
        path: note.file,
        commit: () => {
          // Re-read so the front matter stays canonical (updated stamp, deduped tags).
          const reread = this.get(id);
          if (reread) this.write(reread);
        },
        cleanup: () => {},
      };
    }
    const temp = path.join(this.home, `.${id}.edit-${process.pid}.tmp`);
    fs.writeFileSync(temp, serializeNote(note.meta, note.body), { mode: 0o600 });
    return {
      path: temp,
      commit: () => {
        const source = fs.readFileSync(temp, "utf8");
        const parsed = parseNote(source, id);
        if (!parsed.ok) {
          throw new Error(`the edited note does not parse (${parsed.error}); your text is kept at ${temp}`);
        }
        this.write({ id, file: this.fileFor(id), meta: parsed.meta, body: parsed.body });
        fs.rmSync(temp, { force: true });
      },
      cleanup: () => fs.rmSync(temp, { force: true }),
    };
  }

  /** Rename a note's title. The file name (ID) stays put. */
  retitle(id: string, title: string): Note {
    const note = this.require(id);
    const clean = oneLine(title);
    if (clean.length === 0) throw new Error("a note needs a non-empty title");
    note.meta.title = clean;
    this.write(note);
    return note;
  }

  remove(id: string): void {
    fs.rmSync(this.fileFor(id));
  }

  addTags(id: string, tags: string[]): Note {
    const note = this.require(id);
    note.meta.tags = dedupe([...note.meta.tags, ...tags]);
    this.write(note);
    return note;
  }

  removeTags(id: string, tags: string[]): Note {
    const note = this.require(id);
    const drop = new Set(tags);
    note.meta.tags = note.meta.tags.filter((tag) => !drop.has(tag));
    this.write(note);
    return note;
  }
}

function dedupe(tags: string[]): string[] {
  return [...new Set(tags.map(oneLine).filter((tag) => tag.length > 0))];
}

/** Collapse any run of whitespace (including line breaks) into one space. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function titleFromBody(body: string): string | null {
  const heading = /^#\s+(.+)$/m.exec(body);
  return heading?.[1]?.trim() ?? null;
}
