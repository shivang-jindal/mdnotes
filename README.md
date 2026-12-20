# mdnotes

Markdown notes from the terminal, with no dependencies.

mdnotes is an open-source replacement for the note-capture slice of Evernote
and Notion: quick capture, tags, search and export. Every note is a plain
Markdown file with a small front matter block, in a directory you own. No
database, no account, no sync service, no lock-in - point `MDNOTES_HOME` at a
folder you already back up or sync and you are done.

Requires Node 24+ (it runs TypeScript directly via native type stripping).

## Install

Not on npm yet. From a checkout:

```sh
git clone https://github.com/shivang-jindal/mdnotes.git
cd mdnotes
npm link        # puts `mdnotes` on your PATH
```

Or run it without linking:

```sh
node src/cli.ts --help
```

Notes live in `$MDNOTES_HOME` (default `~/.mdnotes`, one `.md` file per note).
`--home <dir>` overrides it for a single call.

## Usage

```
mdnotes new "Title" [--tag t] [--body text]
mdnotes edit <id> [--editor] [--title t] [--body text] [--append text]
mdnotes show <id>
mdnotes list [--tag t] [--sort created|updated|title]
mdnotes search <query>
mdnotes tag <id> +tag/-tag [...]
mdnotes rm <id> [--yes]
mdnotes export --json|--html [--out file] [--encrypt]
mdnotes import <backup.json>
mdnotes encrypt [--yes]
mdnotes decrypt [--yes]
mdnotes doctor
mdnotes completions <bash|zsh|fish|powershell>
```

IDs are short slugs of the title (`my-first-note`), with a counter suffix
(`my-first-note-2`) when the slug is taken. Renaming changes the title in the
front matter - the file name, and therefore the ID, stays stable.

`rm` is a dry run by default; `--yes` deletes. `doctor` lists files whose
front matter no longer parses; `list` and `search` skip them but never touch
them.

### Shell completions

`mdnotes completions <shell>` prints a completion script for bash, zsh, fish
or PowerShell, covering every command, alias and option.

```sh
# bash
mdnotes completions bash > ~/.local/share/bash-completion/completions/mdnotes

# zsh (a directory on your $fpath)
mdnotes completions zsh > "${fpath[1]}/_mdnotes"

# fish
mdnotes completions fish > ~/.config/fish/completions/mdnotes.fish

# PowerShell (appended to your profile)
mdnotes completions powershell >> $PROFILE
```

Exit codes: `0` success, `1` nothing found / broken files, `2` usage error.

## Examples

```sh
# Capture
mdnotes new "Standup notes" --tag work --body "blocked on the deploy"
mdnotes new "Idea: notes CLI"

# Find
mdnotes list --tag work --sort updated
mdnotes search "deploy blocked"

# Triage
mdnotes tag standup-notes +urgent -work
mdnotes show standup-notes
mdnotes edit standup-notes --append "follow up tomorrow"

# Get your data out
mdnotes export --json --out backup.json
mdnotes export --html --out notes.html

# ...and back in
mdnotes import backup.json
```

A note on disk looks like this:

```markdown
---
title: Standup notes
created: 2026-12-19T10:00:00.000Z
updated: 2026-12-19T10:02:00.000Z
tags: [work]
---

blocked on the deploy
```

## Search

Queries are case-insensitive and every word must match (AND), somewhere in
the title, tags or body. Results are ranked: a title hit outweighs a tag hit,
which outweighs a body hit. Body hits come with a one-line snippet, with
matches bolded in a TTY.

## Encryption at rest

Notes are plain Markdown by default. Set `NEX_MDNOTES_PASSPHRASE` and every
note file is written AES-256-GCM encrypted instead, with the key derived from
the passphrase via scrypt. Reads decrypt transparently; nothing else changes.

```sh
export NEX_MDNOTES_PASSPHRASE="a long passphrase"
mdnotes encrypt --yes        # convert existing notes; each original is kept as <note>.md.bak
mdnotes new "Private note"   # written encrypted from now on
mdnotes show private-note

mdnotes decrypt --yes        # convert back to plain Markdown
mdnotes export --json --out backup.json --encrypt   # encrypted export
mdnotes import backup.json                         # detects it and asks for the passphrase
```

Encrypted files start with a `NEXENC1` header, so they are recognisable and
never mistaken for Markdown. A wrong passphrase or a modified file fails the
GCM authentication check and the command errors out - it never falls back to
reading the file as plaintext. `encrypt` and `decrypt` ask for confirmation,
keep the original as `.bak` (they never delete it), and refuse to overwrite an
existing `.bak`.

Honest limits:

- It protects a stolen file (a synced folder, a backup, a copied disk). It does
  not protect a compromised machine: while a command runs, the passphrase and
  the decrypted notes are in memory, and `edit --editor` writes a 0600
  decrypted temp file for the editor.
- The passphrase is not stored anywhere. If you lose it, the notes are gone -
  there is no recovery.
- File names are slugs of the titles, so titles still leak through file names,
  and file sizes and timestamps are visible.
- The `.bak` files left by `encrypt` hold the plaintext originals. Delete them
  once you have verified the conversion.
- `export` without `--encrypt` writes plaintext on purpose; it warns when a
  passphrase is configured.

## Limits

- YAML-lite front matter only: `title`, `created`, `updated`, `tags` are
  interpreted; unknown keys are preserved but not understood. No nested YAML.
- Search is an in-memory substring scan with AND semantics - no stemming, no
  fuzzy matching, no index. Fine for thousands of notes, not for millions.
- No attachments, images or built-in sync. Optional encryption at rest is
  available (see above). Use your own folder sync (Syncthing, Dropbox, git).
- One notes directory per invocation; there is no cross-vault view.
- IDs are never renamed, even when you retitle a note - by design.
- `import` reads a JSON export (or a bare array of notes). It keeps each note's id and timestamps when they are usable; a taken id gets the usual `-2` suffix, so importing the same backup twice creates copies rather than merging.

## Development

Zero runtime dependencies; `typescript` and `@types/node` are dev-only for
type checking.

```sh
node --test         # run the test suite
npm run typecheck   # tsc --noEmit (after npm install)
node src/cli.ts --help
```

Layout:

```
src/cli.ts          argument parsing, dispatch, help
src/commands.ts     command handlers
src/store.ts        note storage, atomic writes, encryption at rest
src/crypto.ts       AES-256-GCM + scrypt (node:crypto only)
src/passphrase.ts   passphrase from the environment or a hidden prompt
src/frontmatter.ts  YAML-lite front matter parse/serialize
src/search.ts       ranked search, snippets, highlighting
src/slug.ts         ID slugs and suggestions
src/export.ts       JSON / HTML export
src/clock.ts        injectable clock
test/               node:test suites (temp dirs, fixed clocks)
```

## License

MIT
