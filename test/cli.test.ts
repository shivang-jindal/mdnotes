import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main } from "../src/cli.ts";
import { fixedClock } from "../src/clock.ts";

function harness(env: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mdnotes-cli-"));
  const clock = fixedClock("2026-01-01T00:00:00.000Z");
  const runWith = (extraEnv: Record<string, string>, ...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main({
      argv,
      env: { MDNOTES_HOME: home, ...env, ...extraEnv },
      cwd: home,
      clock,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      color: false,
    });
    return { code, out, err, text: out.join("\n") };
  };
  const run = (...argv: string[]) => runWith({}, ...argv);
  const cleanup = () => fs.rmSync(home, { recursive: true, force: true });
  return { home, clock, run, runWith, cleanup };
}

test("--help exits 0 and lists every command", () => {
  const { run, cleanup } = harness();
  try {
    const { code, text } = run("--help");
    assert.equal(code, 0);
    for (const command of ["new", "edit", "show", "list", "search", "tag", "rm", "export", "doctor"]) {
      assert.ok(text.includes(command), `help should mention ${command}`);
    }
  } finally {
    cleanup();
  }
});

test("version prints the package version", () => {
  const { run, cleanup } = harness();
  try {
    const { code, out } = run("version");
    assert.equal(code, 0);
    assert.match(out[0]!, /^mdnotes \d+\.\d+\.\d+$/);
  } finally {
    cleanup();
  }
});

test("new prints the id and list shows the note", () => {
  const { run, cleanup } = harness();
  try {
    const created = run("new", "My First Note");
    assert.equal(created.code, 0);
    assert.deepEqual(created.out, ["my-first-note"]);
    const listed = run("list");
    assert.equal(listed.code, 0);
    assert.match(listed.text, /my-first-note\s+My First Note/);
  } finally {
    cleanup();
  }
});

test("new without a title is a usage error", () => {
  const { run, cleanup } = harness();
  try {
    const { code, err } = run("new");
    assert.equal(code, 2);
    assert.match(err.join("\n"), /usage: mdnotes new/);
  } finally {
    cleanup();
  }
});

test("new accepts repeated --tag and --body", () => {
  const { run, cleanup } = harness();
  try {
    const created = run("new", "Multi", "--tag", "a", "--tag", "b", "--body", "the body");
    assert.equal(created.code, 0);
    const shown = run("show", created.out[0]!);
    assert.equal(shown.code, 0);
    assert.match(shown.text, /tags a, b/);
    assert.ok(shown.text.includes("the body"));
  } finally {
    cleanup();
  }
});

test("show on a missing id exits 1 with a suggestion when close", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Apple");
    const { code, err } = run("show", "aple");
    assert.equal(code, 1);
    assert.match(err.join("\n"), /did you mean: apple\?/);
  } finally {
    cleanup();
  }
});

test("list with no notes exits 1", () => {
  const { run, cleanup } = harness();
  try {
    const { code, text } = run("list");
    assert.equal(code, 1);
    assert.match(text, /no notes yet/);
  } finally {
    cleanup();
  }
});

test("list --sort title orders alphabetically", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Beta");
    run("new", "Alpha");
    const { out } = run("list", "--sort", "title");
    assert.match(out[0]!, /^alpha\s/);
    assert.match(out[1]!, /^beta\s/);
  } finally {
    cleanup();
  }
});

test("list --sort rejects unknown keys", () => {
  const { run, cleanup } = harness();
  try {
    const { code, err } = run("list", "--sort", "size");
    assert.equal(code, 2);
    assert.match(err.join("\n"), /--sort must be created, updated or title/);
  } finally {
    cleanup();
  }
});

test("list --tag filters by exact tag", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Work item", "--tag", "work");
    run("new", "Home item", "--tag", "home");
    const { code, text } = run("list", "--tag", "work");
    assert.equal(code, 0);
    assert.match(text, /Work item/);
    assert.ok(!text.includes("Home item"));
  } finally {
    cleanup();
  }
});

test("search finds by body and prints a snippet", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Recipe", "--body", "the quick brown fox jumps");
    const { code, text } = run("search", "quick fox");
    assert.equal(code, 0);
    assert.match(text, /recipe/);
    assert.match(text, /quick brown fox/);
  } finally {
    cleanup();
  }
});

test("search with no match exits 1", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Something");
    const { code, text } = run("search", "absent");
    assert.equal(code, 1);
    assert.match(text, /no matches/);
  } finally {
    cleanup();
  }
});

test("tag adds and removes tags", () => {
  const { run, cleanup } = harness();
  try {
    const id = run("new", "Taggable").out[0]!;
    const added = run("tag", id, "+work", "+ideas");
    assert.equal(added.code, 0);
    assert.equal(added.out[0], "work, ideas");
    const removed = run("tag", id, "-work");
    assert.equal(removed.out[0], "ideas");
    const bad = run("tag", id, "work");
    assert.equal(bad.code, 2);
  } finally {
    cleanup();
  }
});

test("rm is a dry run without --yes and deletes with it", () => {
  const { home, run, cleanup } = harness();
  try {
    const id = run("new", "Doomed").out[0]!;
    const dry = run("rm", id);
    assert.equal(dry.code, 1);
    assert.match(dry.text, /pass --yes/);
    assert.equal(fs.existsSync(path.join(home, `${id}.md`)), true);
    const real = run("rm", id, "--yes");
    assert.equal(real.code, 0);
    assert.equal(fs.existsSync(path.join(home, `${id}.md`)), false);
  } finally {
    cleanup();
  }
});

test("edit updates title, body and appends text", () => {
  const { run, cleanup } = harness();
  try {
    const id = run("new", "Original", "--body", "first").out[0]!;
    assert.equal(run("edit", id, "--title", "Renamed").code, 0);
    assert.equal(run("edit", id, "--body", "replaced").code, 0);
    assert.equal(run("edit", id, "--append", "more").code, 0);
    const shown = run("show", id);
    assert.match(shown.text, /Renamed/);
    assert.match(shown.text, /replaced/);
    assert.match(shown.text, /more/);
    assert.ok(!shown.text.includes("first"));
  } finally {
    cleanup();
  }
});

test("edit rejects an empty --title", () => {
  const { run, cleanup } = harness();
  try {
    const id = run("new", "NotEmpty").out[0]!;
    const { code, err } = run("edit", id, "--title", "");
    assert.equal(code, 2);
    assert.match(err.join("\n"), /--title cannot be empty/);
  } finally {
    cleanup();
  }
});

test("export --json dumps structured notes", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Exportable", "--tag", "x", "--body", "payload");
    const { code, text } = run("export", "--json");
    assert.equal(code, 0);
    const parsed = JSON.parse(text);
    assert.equal(parsed.format, "mdnotes");
    assert.equal(parsed.notes.length, 1);
    assert.equal(parsed.notes[0].id, "exportable");
    assert.deepEqual(parsed.notes[0].tags, ["x"]);
  } finally {
    cleanup();
  }
});

test("export --html --out writes a standalone file", () => {
  const { home, run, cleanup } = harness();
  try {
    run("new", "Page", "--body", "<script>alert(1)</script>");
    const target = path.join(home, "dist", "notes.html");
    const { code, text } = run("export", "--html", "--out", target);
    assert.equal(code, 0);
    assert.match(text, /wrote 1 note/);
    const html = fs.readFileSync(target, "utf8");
    assert.match(html, /<!doctype html>/);
    assert.match(html, /&lt;script&gt;/);
    assert.ok(!html.includes("<script>alert"));
  } finally {
    cleanup();
  }
});

test("export needs exactly one format flag", () => {
  const { run, cleanup } = harness();
  try {
    assert.equal(run("export").code, 2);
    assert.equal(run("export", "--json", "--html").code, 2);
  } finally {
    cleanup();
  }
});

test("doctor reports broken files and exits 1", () => {
  const { home, run, cleanup } = harness();
  try {
    run("new", "Fine");
    fs.writeFileSync(path.join(home, "broken.md"), "---\ntitle: X\n", "utf8");
    const { code, text } = run("doctor");
    assert.equal(code, 1);
    assert.match(text, /notes: 1/);
    assert.match(text, /broken: 1/);
    assert.match(text, /broken\.md/);
  } finally {
    cleanup();
  }
});

test("doctor on a clean home exits 0", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Fine");
    const { code, text } = run("doctor");
    assert.equal(code, 0);
    assert.match(text, /no problems found/);
  } finally {
    cleanup();
  }
});

test("unknown commands and options are usage errors", () => {
  const { run, cleanup } = harness();
  try {
    const command = run("frobnicate");
    assert.equal(command.code, 2);
    assert.match(command.err.join("\n"), /unknown command/);
    const option = run("list", "--bogus");
    assert.equal(option.code, 2);
    assert.match(option.err.join("\n"), /unknown option/);
  } finally {
    cleanup();
  }
});

test("--home overrides MDNOTES_HOME for a single call", () => {
  const { home, run, cleanup } = harness();
  try {
    const other = path.join(home, "elsewhere");
    const created = run("new", "Elsewhere", "--home", other);
    assert.equal(created.code, 0);
    assert.equal(fs.existsSync(path.join(other, "elsewhere.md")), true);
    // The default home was untouched.
    const listed = run("list");
    assert.equal(listed.code, 1);
  } finally {
    cleanup();
  }
});

test("new joins unquoted title words instead of dropping them", () => {
  const { run, cleanup } = harness();
  try {
    const created = run("new", "Standup", "notes");
    assert.equal(created.code, 0);
    assert.match(run("show", created.out[0]!).text, /# Standup notes/);
  } finally {
    cleanup();
  }
});

test("an option value is not taken from the next option", () => {
  const { run, cleanup } = harness();
  try {
    const { code, err } = run("new", "Task", "--tag", "--body", "text");
    assert.equal(code, 2);
    assert.match(err.join("\n"), /--tag needs a value/);
  } finally {
    cleanup();
  }
});

test("show with a non-slug id suggests a close id", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "My Note");
    const { code, err } = run("show", "My Note");
    assert.equal(code, 1);
    assert.match(err.join("\n"), /no note with id/);
    assert.match(err.join("\n"), /did you mean: my-note\?/);
  } finally {
    cleanup();
  }
});

test("export --out resolves relative to the working directory", () => {
  const { home, run, cleanup } = harness();
  try {
    run("new", "Relative");
    const { code } = run("export", "--json", "--out", path.join("backup", "notes.json"));
    assert.equal(code, 0);
    assert.equal(fs.existsSync(path.join(home, "backup", "notes.json")), true);
  } finally {
    cleanup();
  }
});

test("import restores notes from a JSON export", () => {
  const { home, run, cleanup } = harness();
  try {
    run("new", "Alpha", "--tag", "x", "--body", "one");
    const exported = run("export", "--json").text;
    fs.writeFileSync(path.join(home, "backup.json"), exported);
    run("rm", "alpha", "--yes");

    const imported = run("import", "backup.json");
    assert.equal(imported.code, 0);
    assert.match(imported.text, /imported 1 note/);
    const shown = run("show", "alpha");
    assert.equal(shown.code, 0);
    assert.match(shown.text, /Alpha/);
    assert.match(shown.text, /one/);
    assert.match(shown.text, /tags x/);
  } finally {
    cleanup();
  }
});

test("import keeps ids and timestamps from the export", () => {
  const { home, run, cleanup } = harness();
  try {
    const backup = JSON.stringify({
      format: "mdnotes",
      version: 1,
      notes: [
        {
          id: "keep-me",
          title: "Kept",
          created: "2026-01-02T03:04:05.000Z",
          updated: "2026-01-03T03:04:05.000Z",
          tags: ["t"],
          body: "hello",
        },
      ],
    });
    fs.writeFileSync(path.join(home, "backup.json"), backup);
    assert.equal(run("import", "backup.json").code, 0);
    const shown = run("show", "keep-me");
    assert.match(shown.text, /created 2026-01-02T03:04:05.000Z/);
    assert.match(shown.text, /updated 2026-01-03T03:04:05.000Z/);
    assert.match(shown.text, /hello/);
  } finally {
    cleanup();
  }
});

test("import renames ids that already exist", () => {
  const { home, run, cleanup } = harness();
  try {
    run("new", "Taken");
    fs.writeFileSync(path.join(home, "backup.json"), JSON.stringify([{ id: "taken", title: "Other", body: "x" }]));
    assert.equal(run("import", "backup.json").code, 0);
    assert.match(run("list").text, /taken-2/);
  } finally {
    cleanup();
  }
});

test("import rejects a file that is not an mdnotes export", () => {
  const { home, run, cleanup } = harness();
  try {
    fs.writeFileSync(path.join(home, "junk.json"), '{"hello": 1}');
    const { code, err } = run("import", "junk.json");
    assert.equal(code, 1);
    assert.match(err.join("\n"), /not an mdnotes JSON export/);
  } finally {
    cleanup();
  }
});

const PASSPHRASE_ENV = { NEX_MDNOTES_PASSPHRASE: "test passphrase" };

test("encrypt --yes converts notes and decrypt --yes converts them back", () => {
  const { home, run, runWith, cleanup } = harness();
  try {
    run("new", "Private", "--body", "hidden");
    const converted = runWith(PASSPHRASE_ENV, "encrypt", "--yes");
    assert.equal(converted.code, 0);
    assert.match(converted.text, /encrypted 1 note file/);
    const raw = fs.readFileSync(path.join(home, "private.md"));
    assert.notEqual(raw.toString("utf8").slice(0, 3), "---");
    assert.equal(fs.existsSync(path.join(home, "private.md.bak")), true);
    // Reads work while the passphrase is configured.
    assert.match(runWith(PASSPHRASE_ENV, "show", "private").text, /hidden/);
    const again = runWith(PASSPHRASE_ENV, "encrypt", "--yes");
    assert.match(again.text, /already encrypted/);
    // A .bak is never overwritten; clear the one from the encrypt step.
    fs.rmSync(path.join(home, "private.md.bak"));
    const back = runWith(PASSPHRASE_ENV, "decrypt", "--yes");
    assert.equal(back.code, 0);
    assert.match(back.text, /decrypted 1 note file/);
    assert.match(fs.readFileSync(path.join(home, "private.md"), "utf8"), /hidden/);
  } finally {
    cleanup();
  }
});

test("encrypt refuses to convert without confirmation", () => {
  const { home, run, runWith, cleanup } = harness();
  try {
    run("new", "Keep Me Plain");
    const { code, err } = runWith(PASSPHRASE_ENV, "encrypt");
    assert.equal(code, 1);
    assert.match(err.join("\n"), /aborted/);
    assert.match(fs.readFileSync(path.join(home, "keep-me-plain.md"), "utf8"), /---/);
  } finally {
    cleanup();
  }
});

test("an encrypted home is unreadable without the passphrase", () => {
  const { home, run, cleanup } = harness(PASSPHRASE_ENV);
  try {
    run("new", "Locked");
    run("encrypt", "--yes");
    const err: string[] = [];
    const code = main({
      argv: ["list"],
      env: { MDNOTES_HOME: home },
      cwd: home,
      clock: fixedClock("2026-01-01T00:00:00.000Z"),
      stdout: () => {},
      stderr: (line) => err.push(line),
      color: false,
    });
    assert.equal(code, 1);
    assert.match(err.join("\n"), /no passphrase: set NEX_MDNOTES_PASSPHRASE/);
  } finally {
    cleanup();
  }
});

test("export --encrypt writes a file that import can restore", () => {
  const { home, run, cleanup } = harness(PASSPHRASE_ENV);
  try {
    run("new", "Backup", "--tag", "t", "--body", "payload");
    const target = path.join(home, "backup.enc");
    const exported = run("export", "--json", "--out", target, "--encrypt");
    assert.equal(exported.code, 0);
    assert.match(exported.text, /\(encrypted\)/);
    assert.ok(!fs.readFileSync(target, "utf8").includes("payload"));
    run("rm", "backup", "--yes");
    const imported = run("import", target);
    assert.equal(imported.code, 0);
    assert.match(run("show", "backup").text, /payload/);
  } finally {
    cleanup();
  }
});

test("export --encrypt needs --out and a passphrase", () => {
  const { run, cleanup } = harness();
  try {
    run("new", "Thing");
    const noOut = run("export", "--json", "--encrypt");
    assert.equal(noOut.code, 2);
    assert.match(noOut.err.join("\n"), /--encrypt needs --out/);
    const noPass = run("export", "--json", "--out", "x.enc", "--encrypt");
    assert.equal(noPass.code, 1);
    assert.match(noPass.err.join("\n"), /no passphrase/);
  } finally {
    cleanup();
  }
});
