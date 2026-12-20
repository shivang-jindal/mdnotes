// Command handlers. Each takes parsed options plus an output stream and
// returns an exit code: 0 success, 1 soft failure (nothing found, broken
// notes), 2 usage error (thrown as UsageError and mapped by the CLI).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Store, type Note } from "./store.ts";
import { searchNotes, tokenize, highlight } from "./search.ts";
import { isoStamp, type Clock } from "./clock.ts";
import { exportHtml, exportJson } from "./export.ts";
import { suggestIds } from "./slug.ts";
import { decryptBytes, encryptText, isEncrypted } from "./crypto.ts";
import { confirm } from "./passphrase.ts";

export class UsageError extends Error {}

export interface Context {
  store: Store;
  clock: Clock;
  out: (line: string) => void;
  err: (line: string) => void;
  color: boolean;
  stdinIsTTY: boolean;
  editor?: string;
}

export type SortKey = "created" | "updated" | "title";

export function cmdNew(
  ctx: Context,
  title: string | undefined,
  options: { tag?: string[]; body?: string },
): number {
  if (!title || title.trim().length === 0) throw new UsageError('usage: mdnotes new "Title" [--tag t] [--body text]');
  const note = ctx.store.create(title, { tags: options.tag ?? [], body: options.body ?? "" });
  ctx.out(note.id);
  return 0;
}

export function cmdShow(ctx: Context, id: string | undefined): number {
  if (!id) throw new UsageError("usage: mdnotes show <id>");
  const note = ctx.store.get(id);
  if (!note) return notFound(ctx, id);
  ctx.out(`${dim(ctx, `# ${note.meta.title} (${note.id})`)}`);
  const meta = [`created ${note.meta.created || "?"}`, `updated ${note.meta.updated || "?"}`];
  if (note.meta.tags.length > 0) meta.push(`tags ${note.meta.tags.join(", ")}`);
  ctx.out(dim(ctx, meta.join("  |  ")));
  ctx.out("");
  ctx.out(note.body);
  return 0;
}

export function cmdList(
  ctx: Context,
  options: { tag?: string; sort?: SortKey },
): number {
  const { notes } = ctx.store.scan();
  const filtered = options.tag ? notes.filter((note) => note.meta.tags.includes(options.tag!)) : notes;
  const sort = options.sort ?? "updated";
  const sorted = [...filtered].sort((a, b) => {
    switch (sort) {
      case "title":
        return a.meta.title.localeCompare(b.meta.title);
      case "created":
        return compareStamp(a.meta.created, b.meta.created);
      case "updated":
        return compareStamp(a.meta.updated, b.meta.updated);
    }
  });
  if (sorted.length === 0) {
    ctx.out(options.tag ? `no notes tagged ${options.tag}` : "no notes yet");
    return 1;
  }
  const width = Math.max(...sorted.map((note) => note.id.length));
  for (const note of sorted) {
    const tags = note.meta.tags.length > 0 ? `  [${note.meta.tags.join(", ")}]` : "";
    ctx.out(`${note.id.padEnd(width)}  ${note.meta.title}${dim(ctx, tags)}`);
  }
  return 0;
}

export function cmdSearch(ctx: Context, query: string | undefined): number {
  if (!query || query.trim().length === 0) throw new UsageError("usage: mdnotes search <query>");
  const { notes, broken } = ctx.store.scan();
  const hits = searchNotes(notes, query);
  const tokens = tokenize(query);
  if (hits.length === 0) {
    ctx.out(`no matches for ${JSON.stringify(query)}`);
    if (broken.length > 0) ctx.err(`(${broken.length} unreadable file(s) skipped - run mdnotes doctor)`);
    return 1;
  }
  for (const hit of hits) {
    const tags = hit.tags.length > 0 ? dim(ctx, `  [${hit.tags.join(", ")}]`) : "";
    ctx.out(`${hit.id}  ${highlight(hit.title, tokens, ctx.color)}${tags}  ${dim(ctx, `(${hit.total})`)}`);
    for (const snippet of hit.snippets) {
      ctx.out(`    ${highlight(snippet, tokens, ctx.color)}`);
    }
  }
  return 0;
}

export function cmdTag(ctx: Context, id: string | undefined, changes: string[]): number {
  if (!id || changes.length === 0) throw new UsageError("usage: mdnotes tag <id> +tag/-tag [...]");
  const note = ctx.store.get(id);
  if (!note) return notFound(ctx, id);
  const add: string[] = [];
  const remove: string[] = [];
  for (const change of changes) {
    if (change.startsWith("+") && change.length > 1) add.push(change.slice(1));
    else if (change.startsWith("-") && change.length > 1) remove.push(change.slice(1));
    else throw new UsageError(`tag change must start with + or -: ${JSON.stringify(change)}`);
  }
  let updated: Note = note;
  if (add.length > 0) updated = ctx.store.addTags(id, add);
  if (remove.length > 0) updated = ctx.store.removeTags(id, remove);
  ctx.out(updated.meta.tags.length > 0 ? updated.meta.tags.join(", ") : "(no tags)");
  return 0;
}

export function cmdRm(ctx: Context, id: string | undefined, options: { yes?: boolean }): number {
  if (!id) throw new UsageError("usage: mdnotes rm <id> [--yes]");
  const note = ctx.store.get(id);
  if (!note) return notFound(ctx, id);
  if (!options.yes) {
    ctx.out(`would remove ${note.id} (${JSON.stringify(note.meta.title)}) - pass --yes to delete`);
    return 1;
  }
  ctx.store.remove(id);
  ctx.out(`removed ${note.id}`);
  return 0;
}

export function cmdEdit(
  ctx: Context,
  id: string | undefined,
  options: { editor?: boolean; title?: string; body?: string; append?: string },
): number {
  if (!id) throw new UsageError("usage: mdnotes edit <id> [--editor] [--title t] [--body text] [--append text]");
  const note = ctx.store.get(id);
  if (!note) return notFound(ctx, id);
  let changed = false;

  const inline = options.title !== undefined || options.body !== undefined || options.append !== undefined;
  if (options.editor || !inline) {
    // Encrypted notes are decrypted to a temp file, then re-encrypted.
    const target = ctx.store.editTarget(id);
    const exit = openEditor(ctx, target.path);
    if (exit !== 0) {
      target.cleanup();
      ctx.err(`editor exited with code ${exit}`);
      return 1;
    }
    target.commit();
    ctx.out(`edited ${id}`);
    return 0;
  }

  if (options.title !== undefined) {
    note.meta.title = options.title.trim();
    if (note.meta.title.length === 0) throw new UsageError("--title cannot be empty");
    changed = true;
  }
  if (options.body !== undefined) {
    note.body = options.body.replace(/\s+$/, "");
    changed = true;
  }
  if (options.append !== undefined) {
    note.body = `${note.body.replace(/\s+$/, "")}\n\n${options.append.trim()}`.trim();
    changed = true;
  }
  if (!changed) return 0;
  ctx.store.write(note);
  ctx.out(`updated ${id}`);
  return 0;
}

export function cmdDoctor(ctx: Context): number {
  const { notes, broken } = ctx.store.scan();
  ctx.out(`home: ${ctx.store.home}`);
  ctx.out(`encryption: ${ctx.store.encrypted ? "on (NEX_MDNOTES_PASSPHRASE is set)" : "off (plain Markdown)"}`);
  ctx.out(`notes: ${notes.length}`);
  const tagCount = new Map<string, number>();
  for (const note of notes) {
    for (const tag of note.meta.tags) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
  }
  ctx.out(`tags: ${tagCount.size}`);
  if (broken.length === 0) {
    ctx.out("no problems found");
    return 0;
  }
  ctx.out(`broken: ${broken.length}`);
  for (const item of broken) {
    ctx.out(`  ${item.id}.md: ${item.error}`);
    ctx.out(`    fix the front matter by hand or delete the file: ${item.file}`);
  }
  return 1;
}

export function cmdExport(
  ctx: Context,
  options: { format: "json" | "html"; out?: string; encrypt?: boolean },
): number {
  if (options.encrypt && options.out === undefined) {
    throw new UsageError("--encrypt needs --out <file>: an encrypted export has nowhere else to go");
  }
  const { notes, broken } = ctx.store.scan();
  const content = options.format === "json" ? exportJson(notes, ctx.clock) : exportHtml(notes, ctx.clock);
  if (options.out) {
    const target = path.resolve(options.out);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const data = options.encrypt ? encryptText(content, ctx.store.requirePassphrase()) : Buffer.from(content, "utf8");
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, target);
    ctx.out(`wrote ${notes.length} note(s) to ${target}${options.encrypt ? " (encrypted)" : ""}`);
  } else {
    if (ctx.store.encrypted) {
      ctx.err(`warning: stdout is not encrypted - pass --out <file> --encrypt to keep the export protected`);
    }
    ctx.out(content);
  }
  if (broken.length > 0) ctx.err(`(${broken.length} unreadable file(s) skipped - run mdnotes doctor)`);
  return 0;
}

/** Convert the whole notes directory, printing what changed. */
function convert(ctx: Context, direction: "encrypt" | "decrypt", options: { yes?: boolean }): number {
  // Resolve the passphrase first: no point asking for confirmation without a key.
  ctx.store.requirePassphrase();
  const pending = ctx.store.convertible(direction);
  if (pending.length === 0) {
    ctx.out(direction === "encrypt" ? "every note is already encrypted" : "no encrypted notes found");
    return 0;
  }
  const verb = direction === "encrypt" ? "Encrypt" : "Decrypt";
  const keep = direction === "encrypt" ? "plaintext original" : "encrypted original";
  const question = `${verb} ${pending.length} note file(s) in ${ctx.store.home}? Each ${keep} is kept as <file>.bak. [y/N] `;
  if (!options.yes && !(ctx.stdinIsTTY && confirm(question))) {
    ctx.err("aborted, nothing changed (pass --yes to convert without confirmation)");
    return 1;
  }
  const result = direction === "encrypt" ? ctx.store.encryptHome() : ctx.store.decryptHome();
  ctx.out(`${direction === "encrypt" ? "encrypted" : "decrypted"} ${result.converted.length} note file(s)`);
  if (result.skipped.length > 0) {
    ctx.out(`already ${direction === "encrypt" ? "encrypted" : "plain"}: ${result.skipped.length} file(s) left untouched`);
  }
  if (direction === "encrypt") {
    ctx.out("remember: the .bak files still hold the plaintext originals - delete them once you are satisfied");
  } else {
    ctx.out("the .bak files still hold the encrypted originals");
  }
  return 0;
}

export function cmdEncrypt(ctx: Context, options: { yes?: boolean } = {}): number {
  return convert(ctx, "encrypt", options);
}

export function cmdDecrypt(ctx: Context, options: { yes?: boolean } = {}): number {
  return convert(ctx, "decrypt", options);
}

function notFound(ctx: Context, id: string): number {
  ctx.err(`no note with id ${JSON.stringify(id)}`);
  const suggestions = suggestIds(id, ctx.store.ids());
  if (suggestions.length > 0) ctx.err(`did you mean: ${suggestions.join(", ")}?`);
  return 1;
}

/** One ISO timestamp from an imported file, or undefined when it is unusable. */
function importedStamp(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "" || Number.isNaN(Date.parse(value))) return undefined;
  return new Date(value).toISOString();
}

export function cmdImport(ctx: Context, file: string | undefined): number {
  if (!file) throw new UsageError("usage: mdnotes import <backup.json>");
  let parsed: unknown;
  try {
    const data = fs.readFileSync(file);
    const text = isEncrypted(data) ? decryptBytes(data, ctx.store.requirePassphrase()).toString("utf8") : data.toString("utf8");
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const notes = Array.isArray(parsed) ? parsed : (parsed as { notes?: unknown }).notes;
  if (!Array.isArray(notes)) throw new Error(`${file} is not an mdnotes JSON export`);

  let imported = 0;
  let skipped = 0;
  for (const item of notes) {
    if (typeof item !== "object" || item === null || typeof (item as { title?: unknown }).title !== "string") {
      skipped += 1;
      continue;
    }
    const record = item as { id?: unknown; title: string; created?: unknown; updated?: unknown; tags?: unknown; body?: unknown };
    ctx.store.importNote({
      id: typeof record.id === "string" ? record.id : undefined,
      title: record.title,
      created: importedStamp(record.created),
      updated: importedStamp(record.updated),
      tags: Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : [],
      body: typeof record.body === "string" ? record.body : "",
    });
    imported += 1;
  }
  ctx.out(`imported ${imported} note(s)${skipped > 0 ? `, skipped ${skipped}` : ""}`);
  return 0;
}

function compareStamp(a: string, b: string): number {
  return (Date.parse(a) || 0) - (Date.parse(b) || 0) || a.localeCompare(b);
}

function dim(ctx: Context, text: string): string {
  return ctx.color ? `\u001b[2m${text}\u001b[22m` : text;
}

function openEditor(ctx: Context, file: string): number {
  const editor = ctx.editor ?? process.env.VISUAL ?? process.env.EDITOR ?? defaultEditor();
  if (!editor) {
    ctx.err("no editor found: set $EDITOR or pass --editor with $EDITOR set");
    return 1;
  }
  const result = spawnSync(editor, [file], { stdio: "inherit", shell: true });
  return result.status ?? 1;
}

function defaultEditor(): string | undefined {
  const platform = os.platform();
  if (platform === "win32") return "notepad";
  if (platform === "darwin") return "open -t";
  return "nano";
}

/** Human summary shared by list and doctor output. */
export function summarize(notes: Note[]): string {
  const latest = notes.reduce<string>((acc, note) => (note.meta.updated > acc ? note.meta.updated : acc), "");
  return `${notes.length} note(s)${latest ? `, latest update ${isoStamp(new Date(latest))}` : ""}`;
}
