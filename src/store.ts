// Note storage: one Markdown file per note under MDNOTES_HOME (or --home).
// Writes are atomic (temp file + rename) so a crash never leaves half a note.

import fs from "node:fs";
import path from "node:path";
import { parseNote, serializeNote, type FrontMatter } from "./frontmatter.ts";
import { isValidId, slugify, uniqueId } from "./slug.ts";
import type { Clock } from "./clock.ts";
import { isoStamp } from "./clock.ts";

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
  private readonly clock: Clock;

  constructor(options: StoreOptions) {
    this.home = path.resolve(options.home);
    this.clock = options.clock;
  }

  ensureHome(): void {
    fs.mkdirSync(this.home, { recursive: true });
  }

  fileFor(id: string): string {
    if (!isValidId(id)) throw new Error(`invalid note id: ${JSON.stringify(id)}`);
    return path.join(this.home, `${id}.md`);
  }

  /** Read every note. Corrupt files are collected, never thrown away. */
  scan(): ScanResult {
    this.ensureHome();
    const notes: Note[] = [];
    const broken: BrokenNote[] = [];
    const entries = fs.readdirSync(this.home, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const file = path.join(this.home, entry.name);
      const id = entry.name.slice(0, -3);
      const source = fs.readFileSync(file, "utf8");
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
    const source = fs.readFileSync(file, "utf8");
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
    this.ensureHome();
    return fs
      .readdirSync(this.home)
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3));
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
    const content = serializeNote(note.meta, note.body);
    const tmp = path.join(this.home, `.${note.id}.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(tmp, content, "utf8");
    try {
      fs.renameSync(tmp, note.file);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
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
