#!/usr/bin/env node
import { runDoctor } from "./commands/doctor.js";
import { runInit } from "./commands/init.js";
import { runUninstall } from "./commands/uninstall.js";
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
  return color(text.padEnd(9), "1", useColor());
}

function statusLine(ok: boolean): string {
  const enabled = useColor();
  const text = ok ? "OK" : "NEEDS ATTENTION";
  const code = ok ? "1;32" : "1;31";
  return `  ${label("Status")}  ${color(text, code, enabled)}`;
}

function checkLine(name: string, ok: boolean, detail: string): string {
  const enabled = useColor();
  const mark = ok ? color("✔", "32", enabled) : color("✖", "31", enabled);
  const label = color(name.padEnd(8), "1", enabled);
  const text = ok ? detail : color(detail, "33", enabled);
  return `  ${mark} ${label} ${text}`;
}

function formatInitHuman(data: Awaited<ReturnType<typeof runInit>>): string {
  const enabled = useColor();
  const lines: string[] = [];
  lines.push(header("init"));
  lines.push("");
  lines.push(statusLine(data.ok));
  lines.push(`  ${label("Project")}  ${data.projectRoot ?? color("none", "33", enabled)}`);
  lines.push(`  ${label("Config")}   ${data.configPath}`);
  lines.push("");
  for (const check of data.checks) {
    lines.push(checkLine(check.name, check.ok, check.detail));
  }
  lines.push("");
  lines.push(`  ${color(data.message, data.ok ? "1;32" : "1;31", enabled)}`);
  if (!data.install.ok && data.install.attempted) {
    lines.push("");
    lines.push(`  ${color("Tip", "1;33", enabled)}  run \`npm run build\` in the repo, then re-run \`codeview init\`.`);
  }
  return lines.join("\n");
}

function formatDoctorHuman(data: ReturnType<typeof runDoctor>): string {
  const enabled = useColor();
  const lines: string[] = [];
  lines.push(header("doctor"));
  lines.push("");
  lines.push(statusLine(data.ok));
  lines.push(`  ${label("Configured")}  ${data.configured ? "yes" : "no"}`);
  lines.push(
    `  ${label("Project")}  ${data.projectRoot ?? color("none (no project folder configured)", "33", enabled)}`,
  );
  lines.push("");
  for (const check of data.checks) {
    lines.push(checkLine(check.name, check.ok, check.detail));
  }
  lines.push("");
  lines.push(
    `  ${color(data.ok ? "Everything looks good." : "Fix the failing checks above.", "1;90", enabled)}`,
  );
  return lines.join("\n");
}

function formatUninstallHuman(data: ReturnType<typeof runUninstall>): string {
  const enabled = useColor();
  const lines: string[] = [];
  lines.push(header("uninstall"));
  lines.push("");
  lines.push(
    `  ${label("Status")}  ${data.ok ? color("OK", "1;32", enabled) : color("FAILED", "1;31", enabled)}`,
  );
  lines.push("");
  lines.push(`  ${color(data.detail, "2", enabled)}`);
  return lines.join("\n");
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
      "    codeview uninstall",
      "",
      `  ${color("Notes", "1;90", enabled)}`,
      "    init      Adds the CLI to PATH and configures the project folder.",
      "              Bare `init` asks which folder to serve (with tab completion) and,",
      "              if a config exists, asks whether to change it.",
      "              An explicit path (including '.') is always honored, no questions.",
      "    doctor    Checks local setup.",
      "    uninstall Removes the CLI symlink and configuration files.",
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
          commands: ["init", "doctor", "uninstall"],
          usage: [
            "codeview init [project-path] [--no-install] [--json]",
            "codeview doctor [--json]",
            "codeview uninstall",
          ],
          notes: [
            "init adds the CLI to PATH (idempotent) and configures the project folder.",
            "Bare 'init' asks which folder to serve (with tab completion) and, if a config exists, asks whether to change it.",
            "An explicit path (including '.') is always honored without prompting.",
            "uninstall removes the CLI symlink and configuration files.",
          ],
        }),
      );
    } else {
      printHelp();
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

  if (command === "doctor") {
    const data = runDoctor();
    if (json) {
      printJson(makeEnvelope("doctor", 200, data));
    } else {
      printHuman(formatDoctorHuman(data));
    }
    return data.ok ? 0 : 1;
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
