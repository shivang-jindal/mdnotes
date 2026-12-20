import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main } from "../src/cli.ts";
import { fixedClock } from "../src/clock.ts";
import { COMMANDS, completionScript, SHELLS } from "../src/completions.ts";

function harness() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mdnotes-completions-"));
  const run = (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main({
      argv,
      env: { MDNOTES_HOME: home },
      cwd: home,
      clock: fixedClock("2026-01-01T00:00:00.000Z"),
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      color: false,
    });
    return { code, out, err, text: out.join("\n") };
  };
  const cleanup = () => fs.rmSync(home, { recursive: true, force: true });
  return { run, cleanup };
}

const ALL_WORDS = COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])]);

test("every shell script names the program and every command", () => {
  for (const shell of SHELLS) {
    const script = completionScript(shell);
    assert.ok(script.includes("mdnotes"), `${shell} names the program`);
    for (const word of ALL_WORDS) assert.ok(script.includes(word), `${shell} completes "${word}"`);
    for (const command of COMMANDS) {
      for (const flag of command.flags ?? []) {
        const expected = shell === "fish" && !flag.startsWith("--") ? `-s ${flag.slice(1)}` : shell === "fish" ? `-l ${flag.slice(2)}` : flag;
        assert.ok(script.includes(expected), `${shell} completes ${flag} for ${command.name}`);
      }
    }
  }
});

test("each shell gets its own idiomatic script", () => {
  assert.match(completionScript("bash"), /^# bash completion for mdnotes\n_mdnotes\(\)/);
  assert.match(completionScript("bash"), /complete -F _mdnotes mdnotes\n$/);
  assert.match(completionScript("bash"), /rm\|remove\|delete\)/);
  assert.match(completionScript("zsh"), /^#compdef mdnotes\n/);
  assert.match(completionScript("fish"), /^# fish completion for mdnotes\n/);
  assert.match(completionScript("powershell"), /Register-ArgumentCompleter -Native -CommandName mdnotes/);
});

test("completions prints a script for every shell", () => {
  for (const shell of SHELLS) {
    const { run, cleanup } = harness();
    try {
      const result = run("completions", shell);
      assert.equal(result.code, 0, shell);
      assert.equal(result.err.length, 0);
      assert.ok(result.text.length > 0);
    } finally {
      cleanup();
    }
  }
});

test("an unknown shell is a usage error listing the supported shells", () => {
  const { run, cleanup } = harness();
  try {
    const result = run("completions", "tcsh");
    assert.equal(result.code, 2);
    assert.match(result.err[0]!, /unknown shell "tcsh" \(expected bash, zsh, fish, powershell\)/);
  } finally {
    cleanup();
  }
});

test("completions without a shell or with extras is a usage error", () => {
  const { run, cleanup } = harness();
  try {
    assert.equal(run("completions").code, 2);
    assert.equal(run("completions", "bash", "zsh").code, 2);
    assert.equal(run("completions", "bash", "--json").code, 2);
  } finally {
    cleanup();
  }
});

test("help lists the completions command", () => {
  const { run, cleanup } = harness();
  try {
    assert.match(run("--help").text, /completions <bash\|zsh\|fish\|powershell>/);
  } finally {
    cleanup();
  }
});
