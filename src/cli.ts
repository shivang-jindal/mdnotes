#!/usr/bin/env node
// mdnotes - dependency-free Markdown note capture.
// Runs directly on Node 24's native TypeScript type stripping.

import os from "node:os";
import path from "node:path";
import { Store } from "./store.ts";
import { systemClock, type Clock } from "./clock.ts";
import { UsageError, cmdDecrypt, cmdDoctor, cmdEdit, cmdEncrypt, cmdExport, cmdImport, cmdList, cmdNew, cmdRm, cmdSearch, cmdShow, cmdTag, type Context, type SortKey } from "./commands.ts";
import { completionScript } from "./completions.ts";
import { PASSPHRASE_ENV, promptPassphrase } from "./passphrase.ts";

export const VERSION = "0.1.0";

export interface MainOptions {
  argv: string[];
  env: Record<string, string | undefined>;
  cwd: string;
  clock?: Clock;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  color?: boolean;
}

export function main(options: MainOptions): number {
  const clock = options.clock ?? systemClock;
  const out = options.stdout ?? ((line: string) => console.log(line));
  const err = options.stderr ?? ((line: string) => console.error(line));
  const color = options.color ?? Boolean(process.stdout.isTTY && !options.env.NO_COLOR);

  const [command = "help", ...rest] = options.argv;

  try {
    switch (command) {
      case "help":
      case "--help":
      case "-h":
        out(helpText());
        return 0;
      case "version":
      case "--version":
      case "-v":
        out(`mdnotes ${VERSION}`);
        return 0;
      case "new": {
        const parsed = parseFlags(rest, { "--tag": "many", "--body": "one" });
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdNew(ctx, parsed.positionals.join(" "), { tag: parsed.many["--tag"], body: parsed.one["--body"] });
      }
      case "show": {
        const parsed = parseFlags(rest, {});
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdShow(ctx, parsed.positionals[0]);
      }
      case "list":
      case "ls": {
        const parsed = parseFlags(rest, { "--tag": "one", "--sort": "one" });
        const sort = parsed.one["--sort"];
        if (sort !== undefined && sort !== "created" && sort !== "updated" && sort !== "title") {
          throw new UsageError(`--sort must be created, updated or title (got ${JSON.stringify(sort)})`);
        }
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdList(ctx, { tag: parsed.one["--tag"], sort: sort as SortKey | undefined });
      }
      case "search": {
        const parsed = parseFlags(rest, {});
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdSearch(ctx, parsed.positionals.join(" "));
      }
      case "tag": {
        // `+tag` / `-tag` changes must survive option parsing.
        const parsed = parseFlags(rest, {}, {}, { dashPositionals: true });
        const [id, ...changes] = parsed.positionals;
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdTag(ctx, id, changes);
      }
      case "edit": {
        const parsed = parseFlags(rest, { "--title": "one", "--body": "one", "--append": "one" }, { "--editor": "bool" });
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdEdit(ctx, parsed.positionals[0], {
          editor: parsed.flags["--editor"],
          title: parsed.one["--title"],
          body: parsed.one["--body"],
          append: parsed.one["--append"],
        });
      }
      case "rm":
      case "remove":
      case "delete": {
        const parsed = parseFlags(rest, {}, { "--yes": "bool", "-y": "bool" });
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdRm(ctx, parsed.positionals[0], { yes: parsed.flags["--yes"] || parsed.flags["-y"] });
      }
      case "doctor": {
        const parsed = parseFlags(rest, {});
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdDoctor(ctx);
      }
      case "import": {
        const parsed = parseFlags(rest, {});
        const ctx = makeContext(parsed, options, clock, out, err, color);
        const file = parsed.positionals[0];
        return cmdImport(ctx, file === undefined ? undefined : path.resolve(options.cwd, file));
      }
      case "export": {
        const parsed = parseFlags(rest, { "--out": "one" }, { "--json": "bool", "--html": "bool", "--encrypt": "bool" });
        const json = parsed.flags["--json"];
        const html = parsed.flags["--html"];
        if (json === html) throw new UsageError("export needs exactly one of --json or --html");
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdExport(ctx, {
          format: json ? "json" : "html",
          out: parsed.one["--out"] === undefined ? undefined : path.resolve(options.cwd, parsed.one["--out"]),
          encrypt: parsed.flags["--encrypt"],
        });
      }
      case "encrypt": {
        const parsed = parseFlags(rest, {}, { "--yes": "bool", "-y": "bool" });
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdEncrypt(ctx, { yes: parsed.flags["--yes"] || parsed.flags["-y"] });
      }
      case "decrypt": {
        const parsed = parseFlags(rest, {}, { "--yes": "bool", "-y": "bool" });
        const ctx = makeContext(parsed, options, clock, out, err, color);
        return cmdDecrypt(ctx, { yes: parsed.flags["--yes"] || parsed.flags["-y"] });
      }
      case "completions": {
        const parsed = parseFlags(rest, {});
        const [shell, extra] = parsed.positionals;
        if (shell === undefined) throw new UsageError("usage: mdnotes completions <bash|zsh|fish|powershell>");
        if (extra !== undefined) throw new UsageError(`unexpected argument: ${JSON.stringify(extra)}`);
        out(completionScript(shell).trimEnd());
        return 0;
      }
      default:
        err(`unknown command ${JSON.stringify(command)}`);
        err("run mdnotes --help for the command list");
        return 2;
    }
  } catch (error) {
    if (error instanceof UsageError) {
      err(error.message);
      return 2;
    }
    err(`mdnotes: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

interface Parsed {
  positionals: string[];
  one: Record<string, string>;
  many: Record<string, string[]>;
  flags: Record<string, boolean>;
  home?: string;
}

const GLOBAL = { "--home": "one" } as const;

function parseFlags(
  args: string[],
  valued: Record<string, "one" | "many">,
  booleans: Record<string, "bool"> = {},
  settings: { dashPositionals?: boolean } = {},
): Parsed {
  const result: Parsed = { positionals: [], one: {}, many: {}, flags: {} };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") {
      result.positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      result.positionals.push(arg);
      continue;
    }
    if (settings.dashPositionals && !arg.startsWith("--") && !(arg in booleans)) {
      result.positionals.push(arg);
      continue;
    }
    const [name, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];

    if (name in booleans) {
      if (inline !== undefined) throw new UsageError(`${name} does not take a value`);
      result.flags[name] = true;
      continue;
    }
    const kind = (valued as Record<string, "one" | "many">)[name] ?? (GLOBAL as Record<string, "one">)[name as "--home"];
    if (kind === undefined) throw new UsageError(`unknown option ${JSON.stringify(name)}`);
    const value = inline ?? args[i + 1];
    // A following option is a forgotten value, not a value.
    if (value === undefined || (inline === undefined && value.startsWith("--"))) {
      throw new UsageError(`${name} needs a value`);
    }
    if (inline === undefined) i += 1;
    if (name === "--home") {
      result.home = value;
    } else if (kind === "many") {
      (result.many[name] ??= []).push(value);
    } else {
      result.one[name] = value;
    }
  }
  return result;
}

function makeContext(
  parsed: Parsed,
  options: MainOptions,
  clock: Clock,
  out: (line: string) => void,
  err: (line: string) => void,
  color: boolean,
): Context {
  const home = parsed.home
    ? path.resolve(options.cwd, parsed.home)
    : options.env.MDNOTES_HOME
      ? path.resolve(options.env.MDNOTES_HOME)
      : path.join(os.homedir(), ".mdnotes");
  const stdinIsTTY = Boolean(process.stdin.isTTY);
  return {
    store: new Store({
      home,
      clock,
      passphrase: options.env[PASSPHRASE_ENV]?.trim() || undefined,
      prompt: (question) => promptPassphrase(question),
      stdinIsTTY,
    }),
    clock,
    out,
    err,
    color,
    stdinIsTTY,
  };
}

export function helpText(): string {
  return `mdnotes ${VERSION} - Markdown notes from the terminal, no dependencies.

Usage: mdnotes <command> [options]

Notes live as plain Markdown files in $MDNOTES_HOME (default ~/.mdnotes).
Override per call with --home <dir>.

Encryption at rest (optional): set NEX_MDNOTES_PASSPHRASE and every note
file is written AES-256-GCM encrypted. Without it, files stay plain Markdown.

Commands:
  new "Title" [--tag t] [--body text]     create a note, print its id
  edit <id> [--editor]                    edit a note
       [--title t] [--body text] [--append text]
  show <id>                              print a note
  list [--tag t] [--sort created|updated|title]
  search <query>                         ranked search, AND across words
  tag <id> +tag/-tag [...]                add or remove tags
  rm <id> [--yes]                        remove a note (dry run without --yes)
  export --json|--html [--out file] [--encrypt]
                                         dump all notes
  import <backup.json>                   restore notes from a JSON export
  encrypt [--yes]                       convert every note file to encrypted form
  decrypt [--yes]                       convert every note file back to plain Markdown
  doctor                                 check for corrupt files
  completions <bash|zsh|fish|powershell>  print a shell completion script
  help, version

Options:
  --home <dir>   notes directory for this call
  --help, -h     this help
  --version, -v  version

Exit codes: 0 success, 1 nothing found / broken files, 2 usage error.
`;
}

// Entry point when run as a script (not imported by tests).
const invokedDirectly = process.argv[1] !== undefined && /(^|[\\/])cli\.ts$/.test(process.argv[1]);
if (invokedDirectly) {
  process.exitCode = main({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() });
}
