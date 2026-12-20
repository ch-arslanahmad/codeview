#!/usr/bin/env node
import { runDoctor } from "./commands/doctor.js";
import { runInit } from "./commands/init.js";
import { runUninstall } from "./commands/uninstall.js";
import { getTip } from "./commands/tip.js";
import { getCompletionScript, isCompletionShell, supportedShells } from "./commands/completion.js";
import { isInteractive } from "./prompts.js";
import { makeEnvelope } from "./envelope.js";

type ParsedArgs = {
  command: string | undefined;
  positionals: string[];
  json: boolean;
  noInstall: boolean;
};

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  let json = false;
  let noInstall = false;
  for (const arg of argv) {
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--no-install") {
      noInstall = true;
      continue;
    }
    positionals.push(arg);
  }
  return { command: positionals[0], positionals: positionals.slice(1), json, noInstall };
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printHuman(text: string): void {
  process.stdout.write(`${text}\n`);
}

function useColor(): boolean {
  return Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
}

function color(text: string, code: string, enabled: boolean): string {
  if (!enabled) return text;
  return `\u001b[${code}m${text}\u001b[0m`;
}

function header(command: string): string {
  const enabled = useColor();
  return `  ${color("▎", "36", enabled)} ${color("codeview", "1;36", enabled)} ${color(command, "1;90", enabled)}`;
}

function label(text: string): string {
  return color(text.padEnd(10), "1", useColor());
}

function dim(text: string): string {
  return color(text, "2", useColor());
}

function pathValue(value: string | null, fallback = "not set"): string {
  const enabled = useColor();
  if (!value) return color(fallback, "33", enabled);
  return color(value, "1;36", enabled);
}

function statusLine(ok: boolean): string {
  const enabled = useColor();
  const text = ok ? "Ready" : "Setup needed";
  const code = ok ? "1;32" : "1;33";
  return `  ${label("Status")} ${color(text, code, enabled)}`;
}

function checkLine(name: string, ok: boolean, detail: string): string {
  const enabled = useColor();
  const mark = ok ? color("✔", "32", enabled) : color("✖", "33", enabled);
  const nameText = color(name.padEnd(8), "1", enabled);
  const text = ok ? dim(detail) : color(detail, "33", enabled);
  return `  ${mark} ${nameText} ${text}`;
}

function wrapLine(text: string, width: number): string[] {
  if (text.trim() === "") return [""];
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = "";
  for (const word of words) {
    if (word.length > width) {
      if (line) {
        out.push(line);
        line = "";
      }
      for (let i = 0; i < word.length; i += width) out.push(word.slice(i, i + width));
      continue;
    }
    const next = line ? `${line} ${word}` : word;
    if (next.length <= width) {
      line = next;
    } else {
      if (line) out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  return out.length > 0 ? out : [""];
}

function tipBox(title: string, lines: string[]): string {
  const enabled = useColor();
  const innerWidth = 62;
  const contentWidth = innerWidth - 2;
  const body = (lines.length > 0 ? lines : [""]).flatMap((line) => wrapLine(line, contentWidth));
  const top = `┌─ ${title} ${"─".repeat(Math.max(0, innerWidth - title.length - 4))}┐`;
  const bottom = `└${"─".repeat(innerWidth)}┘`;
  const rendered = body.map((line) => {
    const padded = line.padEnd(contentWidth, " ");
    return `│ ${padded} │`;
  });
  const box = [top, "│" + " ".repeat(innerWidth) + "│", ...rendered, "│" + " ".repeat(innerWidth) + "│", bottom];
  return box.map((line) => `  ${color(line, "36", enabled)}`).join("\n");
}

function formatInitHuman(data: Awaited<ReturnType<typeof runInit>>): string {
  const enabled = useColor();
  const lines: string[] = [];
  lines.push(header("init"));
  lines.push("");
  lines.push(statusLine(data.ok));
  lines.push(`  ${label("Project")} ${pathValue(data.projectRoot)}`);
  lines.push(`  ${label("Config")} ${dim(data.configPath)}`);
  lines.push("");
  for (const check of data.checks) {
    lines.push(checkLine(check.name, check.ok, check.detail));
  }
  lines.push("");
  lines.push(`  ${color(data.message, data.ok ? "32" : "33", enabled)}`);
  if (!data.install.ok && data.install.attempted) {
    lines.push("");
    lines.push(`  ${color("Tip", "1;33", enabled)} run \`npm run build\` in the repo, then re-run \`codeview init\`.`);
  }
  return lines.join("\n");
}

function formatDoctorHuman(data: ReturnType<typeof runDoctor>, command = "doctor"): string {
  const lines: string[] = [];
  lines.push(header(command));
  lines.push("");
  lines.push(statusLine(data.ok));
  lines.push(`  ${label("Configured")} ${data.configured ? color("yes", "32", useColor()) : color("no", "33", useColor())}`);
  lines.push(`  ${label("Project")} ${pathValue(data.projectRoot, "none (run codeview init)")}`);
  lines.push(`  ${label("Config")} ${dim(data.configPath)}`);
  lines.push("");
  for (const check of data.checks) {
    lines.push(checkLine(check.name, check.ok, check.detail));
  }
  lines.push("");
  if (data.ok) {
    lines.push(`  ${dim("Ready to run.")}`);
  } else if (!data.configured) {
    lines.push(
      tipBox("TIP · Setup", [
        "Run:  codeview init",
        "",
        "Pick a project folder to serve. Config is stored locally",
        "in your OS app-config directory (no secrets).",
      ]),
    );
  } else {
    lines.push(`  ${color("Fix the issues above, then run 'codeview doctor'.", "33", useColor())}`);
  }
  return lines.join("\n");
}

function formatUninstallHuman(data: ReturnType<typeof runUninstall>): string {
  const lines: string[] = [];
  lines.push(header("uninstall"));
  lines.push("");
  lines.push(`  ${label("Status")} ${data.ok ? color("Done", "1;32", useColor()) : color("Needs attention", "1;33", useColor())}`);
  lines.push("");
  lines.push(`  ${dim(data.detail)}`);
  return lines.join("\n");
}

function formatTipHuman(data: ReturnType<typeof getTip>): string {
  return [
    header("tip"),
    "",
    tipBox("TIP", [data.tip]),
  ].join("\n");
}

function printHelp(): void {
  const enabled = useColor();
  printHuman(
    [
      header(""),
      "",
      `  ${color("Usage", "1;90", enabled)}`,
      "    codeview init [project-path] [--no-install] [--json]",
      "    codeview doctor [--json]",
      "    codeview status [--json]      (alias of doctor)",
      "    codeview tip [--json]",
      "    codeview completion [bash|zsh|fish]",
      "    codeview uninstall",
      "",
      `  ${color("Notes", "1;90", enabled)}`,
      "    init       Adds the CLI to PATH, installs shell completion, and configures the project folder.",
      "               Bare `init` asks which folder to serve (with tab completion), then saves it.",
      "               An explicit path (including '.') is always honored, no questions.",
      "    doctor     Checks local setup.",
      "    status     Alias of doctor.",
      "    tip        Shows a random tip.",
      "    completion Prints a shell completion script.",
      "    uninstall  Removes the CLI symlink, completion files, and config.",
    ].join("\n"),
  );
}

async function main(argv: string[]): Promise<number> {
  const { command, positionals, json, noInstall } = parseArgs(argv);

  if (!command || command === "help" || command === "--help" || command === "-h") {
    if (json) {
      printJson(
        makeEnvelope("help", 200, {
          message: "Codeview CLI (scaffold).",
          commands: ["init", "doctor", "status", "tip", "completion", "uninstall"],
          usage: [
            "codeview init [project-path] [--no-install] [--json]",
            "codeview doctor [--json]",
            "codeview status [--json]",
            "codeview tip [--json]",
            "codeview completion [bash|zsh|fish]",
            "codeview uninstall",
          ],
          notes: [
            "init adds the CLI to PATH (idempotent), installs shell completion, and configures the project folder.",
            "Bare 'init' asks which folder to serve (with tab completion), then saves it.",
            "An explicit path (including '.') is always honored without prompting.",
            "status is an alias of doctor.",
            "uninstall removes the CLI symlink, completion files, and configuration file.",
          ],
        }),
      );
    } else {
      printHelp();
      const cfg = runDoctor();
      if (!cfg.configured) {
        printHuman("");
        printHuman(tipBox("TIP · Setup", [
          "Run:  codeview init",
          "",
          "Pick a project folder to serve. Config is stored locally",
          "in your OS app-config directory (no secrets).",
        ]));
      }
    }
    return 0;
  }

  if (command === "init") {
    const projectArg = positionals[0];
    const data = projectArg === undefined
      ? await runInit({ noInstall, interactive: !json && isInteractive() })
      : await runInit({ projectArg, noInstall, interactive: false });
    const status = data.ok ? 200 : 400;
    if (json) {
      printJson(makeEnvelope("init", status, data));
    } else {
      printHuman(formatInitHuman(data));
    }
    return data.ok ? 0 : 1;
  }

  if (command === "doctor" || command === "status") {
    const data = runDoctor();
    if (json) {
      printJson(makeEnvelope(command, 200, data));
    } else {
      printHuman(formatDoctorHuman(data, command));
    }
    return data.ok ? 0 : 1;
  }

  if (command === "tip") {
    const data = getTip();
    if (json) {
      printJson(makeEnvelope("tip", 200, data));
    } else {
      printHuman(formatTipHuman(data));
    }
    return 0;
  }

  if (command === "completion") {
    const shellArg = positionals[0];
    if (!shellArg) {
      if (json) {
        printJson(makeEnvelope("completion", 400, { error: "Missing shell. Use: bash, zsh, or fish." }));
      } else {
        printHuman(`  ${color("Error", "1;31", useColor())}  Missing shell. Use: ${supportedShells().join(", ")}`);
      }
      return 1;
    }
    if (!isCompletionShell(shellArg)) {
      if (json) {
        printJson(makeEnvelope("completion", 400, { error: `Unsupported shell: ${shellArg}` }));
      } else {
        printHuman(`  ${color("Error", "1;31", useColor())}  Unsupported shell: ${shellArg}`);
      }
      return 1;
    }
    process.stdout.write(getCompletionScript(shellArg));
    return 0;
  }

  if (command === "uninstall") {
    const data = runUninstall();
    if (json) {
      printJson(makeEnvelope("uninstall", 200, data));
    } else {
      printHuman(formatUninstallHuman(data));
    }
    return data.ok ? 0 : 1;
  }

  const data = { error: `Unknown command: ${command}` };
  if (json) {
    printJson(makeEnvelope(command, 400, data));
  } else {
    const enabled = useColor();
    printHuman(
      [
        `  ${color("Error", "1;31", enabled)}  ${data.error}`,
        "  Run 'codeview --help' for usage.",
      ].join("\n"),
    );
  }
  return 1;
}

(async () => {
  const code = await main(process.argv.slice(2));
  process.exitCode = code;
})().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
