import { UsageError } from './commands.ts';

export const SHELLS = ['bash', 'zsh', 'fish', 'powershell'] as const;
export type Shell = (typeof SHELLS)[number];

interface CommandSpec {
  name: string;
  aliases?: string[];
  description: string;
  flags?: string[];
}

/** The completion surface; keep in sync with the commands in cli.ts. */
export const COMMANDS: readonly CommandSpec[] = [
  { name: 'new', description: 'Create a note', flags: ['--tag', '--body', '--home'] },
  { name: 'edit', description: 'Edit a note', flags: ['--editor', '--title', '--body', '--append', '--home'] },
  { name: 'show', description: 'Print a note', flags: ['--home'] },
  { name: 'list', aliases: ['ls'], description: 'List notes', flags: ['--tag', '--sort', '--home'] },
  { name: 'search', description: 'Ranked full-text search', flags: ['--home'] },
  { name: 'tag', description: 'Add or remove tags', flags: ['--home'] },
  { name: 'rm', aliases: ['remove', 'delete'], description: 'Remove a note', flags: ['--yes', '-y', '--home'] },
  { name: 'export', description: 'Dump all notes', flags: ['--json', '--html', '--out', '--encrypt', '--home'] },
  { name: 'import', description: 'Restore notes from a JSON export', flags: ['--home'] },
  { name: 'encrypt', description: 'Encrypt every note file at rest', flags: ['--yes', '-y', '--home'] },
  { name: 'decrypt', description: 'Convert every note file back to plain Markdown', flags: ['--yes', '-y', '--home'] },
  { name: 'doctor', description: 'Check for corrupt files', flags: ['--home'] },
  { name: 'completions', description: 'Print a shell completion script' },
  { name: 'help', description: 'Show help' },
  { name: 'version', description: 'Show the version' },
];

const PROGRAM = 'mdnotes';

export function isShell(value: string): value is Shell {
  return (SHELLS as readonly string[]).includes(value);
}

function commandWords(): string[] {
  const words: string[] = [];
  for (const command of COMMANDS) {
    words.push(command.name);
    if (command.aliases) words.push(...command.aliases);
  }
  return words;
}

function flagsFor(command: CommandSpec): string[] {
  return [...(command.flags ?? []), '--help'];
}

function bash(): string {
  const cases = COMMANDS.map((command) => {
    const names = [command.name, ...(command.aliases ?? [])].join('|');
    return `    ${names}) COMPREPLY=( $(compgen -W "${flagsFor(command).join(' ')}" -- "$cur") ) ;;`;
  }).join('\n');
  return `# bash completion for ${PROGRAM}
_${PROGRAM}() {
  local cur cmd
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  cmd="\${COMP_WORDS[1]}"

  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "${commandWords().join(' ')}" -- "$cur") )
    return 0
  fi

  case "$cmd" in
${cases}
  esac
  return 0
}
complete -F _${PROGRAM} ${PROGRAM}
`;
}

function zsh(): string {
  const commandList = COMMANDS.map((command) => {
    const aliases = command.aliases ? ` (${command.aliases.join(', ')})` : '';
    return `    '${command.name}${aliases}:${command.description.replace(/'/g, '')}'`;
  }).join('\n');
  const cases = COMMANDS.map((command) => {
    const words = [command.name, ...(command.aliases ?? [])].join('|');
    const flags = flagsFor(command).map((flag) => `'${flag}[${flag.replace(/^--?/, '')}]'`).join(' ');
    return `    ${words}) _arguments ${flags} ;;`;
  }).join('\n');
  return `#compdef ${PROGRAM}
# zsh completion for ${PROGRAM}

_${PROGRAM}() {
  local -a commands
  commands=(
${commandList}
  )

  if (( CURRENT == 2 )); then
    _describe 'command' commands
    return
  fi

  case "$words[2]" in
${cases}
  esac
}

_${PROGRAM} "$@"
`;
}

const BOOLEAN_FLAGS = new Set(['--editor', '--yes', '-y', '--json', '--html', '--encrypt', '--help']);

function fish(): string {
  const lines = [`# fish completion for ${PROGRAM}`, `complete -c ${PROGRAM} -f`];
  for (const command of COMMANDS) {
    lines.push(
      `complete -c ${PROGRAM} -n '__fish_use_subcommand' -a ${command.name} -d '${command.description.replace(/'/g, '')}'`,
    );
    for (const alias of command.aliases ?? []) {
      lines.push(`complete -c ${PROGRAM} -n '__fish_use_subcommand' -a ${alias} -d 'Alias for ${command.name}'`);
    }
  }
  for (const command of COMMANDS) {
    const names = [command.name, ...(command.aliases ?? [])].join(' ');
    for (const flag of flagsFor(command)) {
      if (flag.startsWith('-') && !flag.startsWith('--')) {
        lines.push(`complete -c ${PROGRAM} -n '__fish_seen_subcommand_from ${names}' -s ${flag.slice(1)}`);
        continue;
      }
      const short = flag.replace(/^--/, '');
      const takesValue = !BOOLEAN_FLAGS.has(flag);
      lines.push(
        `complete -c ${PROGRAM} -n '__fish_seen_subcommand_from ${names}' -l ${short}${takesValue ? ' -r' : ''} -d '${short}'`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

function powershell(): string {
  const cases = COMMANDS.map((command) => {
    const names = [command.name, ...(command.aliases ?? [])].map((name) => `'${name}'`).join(', ');
    return `    ${names} { @('${flagsFor(command).join("', '")}') }`;
  }).join('\n');
  return `# powershell completion for ${PROGRAM}
Register-ArgumentCompleter -Native -CommandName ${PROGRAM} -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $elements = @($commandAst.CommandElements | ForEach-Object { $_.ToString() })

  if ($elements.Count -le 2) {
    @('${commandWords().join("', '")}') |
      Where-Object { $_ -like "$wordToComplete*" } |
      ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
    return
  }

  $flags = switch ($elements[1]) {
${cases}
    default { @() }
  }

  $flags |
    Where-Object { $_ -like "$wordToComplete*" } |
    ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterName', $_) }
}
`;
}

/** Returns a completion script for `shell`, or throws a UsageError for an unknown shell. */
export function completionScript(shell: string): string {
  if (!isShell(shell)) {
    throw new UsageError(`unknown shell ${JSON.stringify(shell)} (expected ${SHELLS.join(', ')})`);
  }
  switch (shell) {
    case 'bash':
      return bash();
    case 'zsh':
      return zsh();
    case 'fish':
      return fish();
    case 'powershell':
      return powershell();
  }
}
