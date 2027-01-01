import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type CompletionShell = "bash" | "zsh" | "fish";

export type CompletionInstallResult = {
  attempted: boolean;
  ok: boolean;
  shell: CompletionShell | null;
  path: string | null;
  detail: string;
};

const BASH = `# codeview bash completion
_codeview_completions() {
  local cur prev
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  local cmds="init doctor status server serve stdio oauth uninstall completion tip help --help -h --json"
  if [[ \${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "\${cmds}" -- "\${cur}") )
    return 0
  fi
  case "\${prev}" in
    init)
      COMPREPLY=( $(compgen -d -- "\${cur}") )
      ;;
    completion)
      COMPREPLY=( $(compgen -W "bash zsh fish" -- "\${cur}") )
      ;;
    oauth)
      COMPREPLY=( $(compgen -W "status list revoke rotate" -- "\${cur}") )
      ;;
    revoke|rotate)
      if [[ \${COMP_WORDS[1]} == oauth ]]; then
        COMPREPLY=( $(compgen -W "claude chatgpt gemini" -- "\${cur}") )
      fi
      ;;
  esac
}
complete -F _codeview_completions codeview
`;

const ZSH = `#compdef codeview
# codeview zsh completion
_codeview() {
  local -a cmds
  cmds=(
    'init:Configure the project folder and add CLI to PATH'
    'doctor:Check local setup'
    'status:Check setup, server and tunnel status'
    'server:Start or stop MCP server and Tailscale Funnel'
    'serve:Start MCP server and Tailscale Funnel (foreground)'
    'stdio:Serve MCP tools over stdio'
    'oauth:Show status, revoke access, or rotate a client secret'
    'uninstall:Remove CLI symlink and config'
    'completion:Print or install shell completion'
    'tip:Show a random tip'
    'help:Show help'
  )
  _arguments -C \\
    '1:command:->cmd' \\
    '*::arg:->args'
  case $state in
    cmd)
      _describe 'command' cmds
      ;;
    args)
      case \${words[1]} in
        init) _files -/ ;;
        completion) _values 'shell' bash zsh fish ;;
        oauth)
          if [[ \${CURRENT} -eq 3 ]]; then
            _values 'action' status list revoke rotate
          else
            _values 'client' claude chatgpt gemini
          fi
          ;;
      esac
      ;;
  esac
}
_codeview "$@"
`;

const FISH = `# codeview fish completion
complete -c codeview -f
complete -c codeview -n "__fish_use_subcommand" -a "init" -d "Configure project folder and add CLI to PATH"
complete -c codeview -n "__fish_use_subcommand" -a "doctor" -d "Check local setup"
complete -c codeview -n "__fish_use_subcommand" -a "status" -d "Check setup, server and tunnel status"
complete -c codeview -n "__fish_use_subcommand" -a "server" -d "Start or stop MCP server and Tailscale Funnel"
complete -c codeview -n "__fish_use_subcommand" -a "serve" -d "Start MCP server and Tailscale Funnel (foreground)"
complete -c codeview -n "__fish_use_subcommand" -a "stdio" -d "Serve MCP tools over stdio"
complete -c codeview -n "__fish_use_subcommand" -a "oauth" -d "OAuth status, revocation, and secret rotation"
complete -c codeview -n "__fish_use_subcommand" -a "uninstall" -d "Remove CLI symlink and config"
complete -c codeview -n "__fish_use_subcommand" -a "completion" -d "Print or install shell completion"
complete -c codeview -n "__fish_use_subcommand" -a "tip" -d "Show a random tip"
complete -c codeview -n "__fish_use_subcommand" -a "help" -d "Show help"
complete -c codeview -n "__fish_seen_subcommand_from init" -a "(__fish_complete_directories)"
complete -c codeview -n "__fish_seen_subcommand_from completion" -a "bash zsh fish"
complete -c codeview -n "__fish_seen_subcommand_from oauth" -a "status list revoke rotate"
complete -c codeview -n "__fish_seen_subcommand_from oauth; and __fish_seen_subcommand_from revoke rotate" -a "claude chatgpt gemini"
`;

export function getCompletionScript(shell: CompletionShell): string {
  switch (shell) {
    case "bash":
      return BASH;
    case "zsh":
      return ZSH;
    case "fish":
      return FISH;
  }
}

export function detectShell(shellEnv = process.env.SHELL ?? ""): CompletionShell | null {
  const name = path.basename(shellEnv).toLowerCase();
  if (name === "bash") return "bash";
  if (name === "zsh") return "zsh";
  if (name === "fish") return "fish";
  return null;
}

function dataHome(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) return path.resolve(xdg);
  return path.join(process.env.HOME ?? process.env.USERPROFILE ?? os.homedir(), ".local", "share");
}

function configHome(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  if (xdg) return path.resolve(xdg);
  return path.join(process.env.HOME ?? process.env.USERPROFILE ?? os.homedir(), ".config");
}

export function completionPath(shell: CompletionShell): string {
  switch (shell) {
    case "bash":
      return path.join(dataHome(), "bash-completion", "completions", "codeview");
    case "zsh":
      return path.join(dataHome(), "zsh", "site-functions", "_codeview");
    case "fish":
      return path.join(configHome(), "fish", "completions", "codeview.fish");
  }
}

export function installCompletion(
  shell: CompletionShell | null = detectShell(),
): CompletionInstallResult {
  if (!shell) {
    return {
      attempted: false,
      ok: true,
      shell: null,
      path: null,
      detail:
        "Shell not detected; skipped completion install. Run `codeview completion <bash|zsh|fish>`.",
    };
  }
  const target = completionPath(shell);
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, getCompletionScript(shell), { mode: 0o644 });
    const note =
      shell === "zsh" ? `Installed ${target} (ensure it is on your fpath)` : `Installed ${target}`;
    return { attempted: true, ok: true, shell, path: target, detail: note };
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      shell,
      path: target,
      detail: `Failed to install ${shell} completion: ${(err as Error).message}`,
    };
  }
}

export function uninstallCompletion(): { ok: boolean; detail: string } {
  const shells: CompletionShell[] = ["bash", "zsh", "fish"];
  const details: string[] = [];
  let ok = true;
  for (const shell of shells) {
    const target = completionPath(shell);
    try {
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
        details.push(`Removed ${target}`);
      }
    } catch (err) {
      ok = false;
      details.push(`Failed to remove ${target}: ${(err as Error).message}`);
    }
  }
  if (details.length === 0) details.push("No completion files found");
  return { ok, detail: details.join("; ") };
}

export function supportedShells(): CompletionShell[] {
  return ["bash", "zsh", "fish"];
}

export function isCompletionShell(value: string): value is CompletionShell {
  return value === "bash" || value === "zsh" || value === "fish";
}
