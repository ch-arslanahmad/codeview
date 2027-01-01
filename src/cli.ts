#!/usr/bin/env node
import { runDoctor } from "./commands/doctor.js";
import { runInit } from "./commands/init.js";
import { runUninstall } from "./commands/uninstall.js";
import { runServe } from "./commands/serve.js";
import { getServerRuntimeStatus, startDetachedServer, stopServer } from "./commands/server.js";
import { getTip } from "./commands/tip.js";
import { getCompletionScript, isCompletionShell, supportedShells } from "./commands/completion.js";
import { isInteractive, PromptSession } from "./prompts.js";
import { makeEnvelope } from "./envelope.js";
import {
  getOAuthClientStatus,
  normalizeOAuthClientId,
  revokeOAuthClient,
  rotateOAuthClientSecret,
} from "./auth/clients.js";
import { ensureAuthBootstrap } from "./auth/bootstrap.js";
import { startStdioServer } from "./server/mcp.js";

type ParsedArgs = {
  command: string | undefined;
  positionals: string[];
  json: boolean;
  noInstall: boolean;
  host: string | undefined;
  port: number | undefined;
  detach: boolean;
  yes: boolean;
};

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  let json = false;
  let noInstall = false;
  let host: string | undefined;
  let port: number | undefined;
  let detach = false;
  let yes = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--no-install") {
      noInstall = true;
      continue;
    }
    if (arg === "--yes" || arg === "-y") {
      yes = true;
      continue;
    }
    if (arg === "-d" || arg === "--detach") {
      detach = true;
      continue;
    }
    if (arg === "--host") {
      host = argv[++i];
      continue;
    }
    if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
      continue;
    }
    if (arg === "--port" || arg === "-p") {
      const v = argv[++i];
      port = v ? Number(v) : undefined;
      continue;
    }
    if (arg.startsWith("--port=")) {
      port = Number(arg.slice("--port=".length));
      continue;
    }
    positionals.push(arg);
  }
  return {
    command: positionals[0],
    positionals: positionals.slice(1),
    json,
    noInstall,
    host,
    port,
    detach,
    yes,
  };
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
  return `  ${color("codeview", "1;36", enabled)} ${color(command, "1;90", enabled)}`;
}

function label(text: string): string {
  return color(text.padEnd(12), "1", useColor());
}

function kv(text: string, value: string): string {
  return `  ${label(text)}${value}`;
}

function section(title: string): string {
  return `  ${color(title, "1", useColor())}`;
}

function dim(text: string): string {
  return color(text, "2", useColor());
}

function errorLine(message: string): string {
  const enabled = useColor();
  return `  ${color("✖", "31", enabled)} ${color(message, "33", enabled)}`;
}

function pathValue(value: string | null, fallback = "not set"): string {
  const enabled = useColor();
  if (!value) return color(fallback, "33", enabled);
  return color(value, "1;36", enabled);
}

function statusValue(text: string, ok: boolean): string {
  return color(text, ok ? "1;32" : "1;33", useColor());
}

function statusLine(ok: boolean): string {
  return kv("Status", statusValue(ok ? "Ready" : "Setup needed", ok));
}

function checkLine(name: string, ok: boolean, detail: string): string {
  const enabled = useColor();
  const mark = ok ? color("✔", "32", enabled) : color("✖", "33", enabled);
  const nameText = color(name.padEnd(9), "1", enabled);
  const text = ok ? dim(detail) : color(detail, "33", enabled);
  return `  ${mark} ${nameText} ${text}`;
}

function hintLine(message: string): string {
  const pad = " ".repeat(12);
  return wrapLine(message, 60)
    .map((line, index) =>
      index === 0 ? kv("Hint", color(line, "1;33", useColor())) : `  ${pad}${dim(line)}`,
    )
    .join("\n");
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

function tipBlock(title: string, lines: string[]): string {
  const enabled = useColor();
  const body = (lines.length > 0 ? lines : [""]).flatMap((line) => wrapLine(line, 68));
  return [
    `  ${color(title, "1;33", enabled)}`,
    ...body.map((line) => (line ? `  ${dim(line)}` : "")),
  ].join("\n");
}

function formatChecks(checks: Array<{ name: string; ok: boolean; detail: string }>): string[] {
  return [
    section("Checks"),
    ...checks.map((check) => checkLine(check.name, check.ok, check.detail)),
  ];
}

function formatInitHuman(data: Awaited<ReturnType<typeof runInit>>): string {
  const enabled = useColor();
  const lines: string[] = [];
  lines.push(header("init"));
  lines.push("");
  lines.push(statusLine(data.ok));
  lines.push(kv("Project", pathValue(data.projectRoot)));
  lines.push(kv("Config", dim(data.configPath)));
  lines.push("");
  lines.push(...formatChecks(data.checks));
  lines.push("");
  lines.push(`  ${color(data.message, data.ok ? "32" : "33", enabled)}`);
  if (!data.install.ok && data.install.attempted) {
    lines.push("");
    lines.push(
      `  ${color("Tip", "1;33", enabled)} run \`npm run build\` in the repo, then re-run \`codeview init\`.`,
    );
  }
  return lines.join("\n");
}

function formatDoctorHuman(data: ReturnType<typeof runDoctor>, command = "doctor"): string {
  const lines: string[] = [];
  lines.push(header(command));
  lines.push("");
  lines.push(statusLine(data.ok));
  lines.push(
    kv(
      "Configured",
      data.configured ? color("yes", "32", useColor()) : color("no", "33", useColor()),
    ),
  );
  lines.push(kv("Project", pathValue(data.projectRoot, "none (run codeview init)")));
  lines.push(kv("Config", dim(data.configPath)));
  lines.push("");
  lines.push(...formatChecks(data.checks));
  lines.push("");
  if (data.ok) {
    lines.push(`  ${dim("Ready to run.")}`);
  } else if (!data.configured) {
    lines.push(
      tipBlock("TIP · Setup", [
        "Run: codeview init",
        "",
        "Pick a project folder to serve. Config is stored locally in your OS",
        "app-config directory (no secrets).",
      ]),
    );
  } else {
    lines.push(`  ${color("Fix the issues above, then run 'codeview doctor'.", "33", useColor())}`);
  }
  return lines.join("\n");
}

function formatStatusHuman(data: ReturnType<typeof runDoctor>): string {
  const runtime = getServerRuntimeStatus();
  const lines = [
    header("status"),
    "",
    statusLine(data.ok),
    kv("Project", pathValue(data.projectRoot, "none (run codeview init)")),
    kv("Config", dim(data.configPath)),
    "",
    section("Runtime"),
    kv(
      "Server",
      statusValue(
        runtime.serverRunning ? `Running${runtime.pid ? ` (PID ${runtime.pid})` : ""}` : "Stopped",
        runtime.serverRunning,
      ),
    ),
    kv(
      "Tunnel",
      runtime.tunnelRunning === null
        ? color("Unknown", "1;31", useColor())
        : runtime.tunnelOrphaned
          ? statusValue("Orphaned (Funnel on, no server)", false)
          : statusValue(runtime.tunnelRunning ? "Running" : "Stopped", runtime.tunnelRunning),
    ),
  ];
  if (runtime.tunnelUrl) lines.push(kv("Cloud URL", pathValue(runtime.tunnelUrl)));
  if (runtime.tunnelOrphaned && runtime.orphanTunnelUrl) {
    lines.push(kv("Cloud URL", `${dim(runtime.orphanTunnelUrl)} ${dim("(inactive)")}`));
  }
  if (runtime.tunnelOrphaned) {
    lines.push("");
    lines.push(hintLine(runtime.tunnelDetail));
  } else if (runtime.tunnelRunning === null) {
    lines.push("");
    lines.push(`  ${dim(runtime.tunnelDetail)}`);
  } else if (data.ok && !runtime.serverRunning && runtime.tunnelRunning === false) {
    lines.push("");
    lines.push(hintLine("Run 'codeview server start' to start the server and tunnel."));
  }
  lines.push("");
  lines.push(...formatChecks(data.checks));
  return lines.join("\n");
}

function formatUninstallHuman(data: ReturnType<typeof runUninstall>): string {
  return [
    header("uninstall"),
    "",
    kv("Status", statusValue(data.ok ? "Done" : "Needs attention", data.ok)),
    "",
    `  ${dim(data.detail)}`,
  ].join("\n");
}

function formatTipHuman(data: ReturnType<typeof getTip>): string {
  return [header("tip"), "", tipBlock("TIP", [data.tip])].join("\n");
}

function printHelp(): void {
  const enabled = useColor();
  const section = (title: string, entries: Array<[string, string]>): string[] => {
    const commandWidth = Math.max(34, ...entries.map(([command]) => command.length + 2));
    return [
      "",
      `  ${color(title, "1", enabled)}`,
      ...entries.map(
        ([command, description]) =>
          `  ${color(command.padEnd(commandWidth), "36", enabled)}${description}`,
      ),
    ];
  };
  printHuman(
    [
      header("help"),
      "",
      `  ${color("Usage", "1;90", enabled)}  codeview <command> [options]`,
      ...section("Project", [
        [
          "init [project-path] [--no-install]",
          "Configure the folder to serve and add Codeview to PATH.",
        ],
        ["doctor", "Check local configuration and prerequisites."],
        ["status", "Show setup checks and server/tunnel runtime."],
      ]),
      ...section("Server & remote access", [
        [
          "server start [-d|--detach] [-p|--port PORT]",
          "Start MCP and Tailscale Funnel; detach to background.",
        ],
        ["server stop", "Stop the MCP server and Funnel."],
        ["serve [-d|--detach] [-p|--port PORT]", "Alias for server start."],
        ["stdio", "Start the MCP server over stdio for local MCP clients."],
      ]),
      ...section("Utilities", [
        ["oauth status|list", "Show active OAuth connections."],
        ["oauth revoke <client> [--yes]", "Revoke one OAuth client's access."],
        ["oauth rotate <client> [--yes]", "Rotate one OAuth client secret."],
        ["tip", "Show a usage tip."],
        ["completion [bash|zsh|fish]", "Print a shell completion script."],
        ["uninstall", "Remove the CLI link, completions, and local config."],
      ]),
      "",
      `  ${dim("Options: --port / -p selects the local server port; --json emits JSON output.")}`,
    ].join("\n"),
  );
}

async function main(argv: string[]): Promise<number> {
  const { command, positionals, json, noInstall, host, port, detach, yes } = parseArgs(argv);

  if (!command || command === "help" || command === "--help" || command === "-h") {
    if (json) {
      printJson(
        makeEnvelope("help", 200, {
          message: "Codeview CLI command reference.",
          commands: [
            "init",
            "doctor",
            "status",
            "server",
            "serve",
            "stdio",
            "oauth",
            "tip",
            "completion",
            "uninstall",
          ],
          usage: [
            "codeview init [project-path] [--no-install] [--json]",
            "codeview doctor [--json]",
            "codeview status [--json]",
            "codeview server start [-d|--detach] [-p|--port PORT]",
            "codeview server stop",
            "codeview serve [-d|--detach] [-p|--port PORT]",
            "codeview stdio",
            "codeview oauth status|list [--json]",
            "codeview oauth revoke <claude|chatgpt|gemini> [--yes] [--json]",
            "codeview oauth rotate <claude|chatgpt|gemini> [--yes] [--json]",
            "codeview tip [--json]",
            "codeview completion [bash|zsh|fish]",
            "codeview uninstall",
          ],
          notes: [
            "init adds the CLI to PATH (idempotent), installs shell completion, and configures the project folder.",
            "Bare 'init' asks which folder to serve (with tab completion), then saves it.",
            "An explicit path (including '.') is always honored without prompting.",
            "status shows setup checks and server/tunnel runtime.",
            "uninstall removes the CLI symlink, completion files, and configuration file.",
          ],
        }),
      );
    } else {
      printHelp();
      const cfg = runDoctor();
      if (!cfg.configured) {
        printHuman("");
        printHuman(
          tipBlock("TIP · Setup", [
            "Run: codeview init",
            "",
            "Pick a project folder to serve. Config is stored locally in your OS",
            "app-config directory (no secrets).",
          ]),
        );
      }
    }
    return 0;
  }

  if (command === "init") {
    const projectArg = positionals[0];
    const data =
      projectArg === undefined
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
      printJson(makeEnvelope(command, 200, data));
    } else {
      printHuman(formatDoctorHuman(data, command));
    }
    return data.ok ? 0 : 1;
  }

  if (command === "status") {
    const data = runDoctor();
    const runtime = getServerRuntimeStatus();
    if (json) {
      printJson(makeEnvelope("status", 200, { ...data, runtime }));
    } else {
      printHuman(formatStatusHuman(data));
    }
    return data.ok ? 0 : 1;
  }

  if (command === "oauth") {
    const action = positionals[0];
    const clientId = positionals[1];
    try {
      const bootstrap = await ensureAuthBootstrap();
      if ((action === "status" || action === "list") && !clientId) {
        const clients = getOAuthClientStatus();
        if (json) {
          printJson(makeEnvelope("oauth status", 200, { clients }));
        } else {
          printHuman(header("oauth status"));
          printHuman("");
          for (const client of clients) {
            const state = statusValue(
              client.connected ? "Connected" : "Not connected",
              client.connected,
            );
            printHuman(
              kv(
                client.name,
                `${state} ${dim(`(${client.activeAccessTokens} access, ${client.activeRefreshTokens} refresh)`)}`,
              ),
            );
            if (client.expiresAt)
              printHuman(
                `  ${" ".repeat(12)}${dim(`refresh expires ${client.expiresAt.slice(0, 10)}`)}`,
              );
          }
        }
        return 0;
      }
      if ((action === "revoke" || action === "rotate") && clientId) {
        const resolvedClientId = normalizeOAuthClientId(clientId);
        if (!resolvedClientId) {
          const message = `Unknown OAuth client: ${clientId}`;
          if (json) {
            printJson(
              makeEnvelope(`oauth ${action}`, 400, {
                error: message,
                clients: ["claude", "chatgpt", "gemini"],
              }),
            );
          } else {
            printHuman(errorLine(message));
          }
          return 1;
        }
        let confirmed = yes;
        if (!confirmed && isInteractive()) {
          const prompts = new PromptSession();
          try {
            confirmed = await prompts.askConfirm(
              action === "revoke"
                ? `Revoke all Codeview tokens for ${resolvedClientId}?`
                : `Rotate the ${resolvedClientId} secret and revoke its existing tokens?`,
              false,
            );
          } finally {
            prompts.close();
          }
        }
        if (!confirmed) {
          const message = isInteractive()
            ? "Cancelled."
            : "Confirmation required. Re-run with --yes.";
          if (json) printJson(makeEnvelope(`oauth ${action}`, 409, { error: message }));
          else printHuman(errorLine(message));
          return 1;
        }
        const ok =
          action === "revoke"
            ? revokeOAuthClient(resolvedClientId)
            : rotateOAuthClientSecret(resolvedClientId);
        if (!ok) {
          if (json) {
            printJson(
              makeEnvelope(`oauth ${action}`, 400, {
                error: `Unknown client: ${clientId}`,
                clients: ["claude", "chatgpt", "gemini"],
              }),
            );
          } else {
            printHuman(errorLine(`Unknown OAuth client: ${clientId}`));
          }
          return 1;
        }
        const data = {
          ok: true,
          clientId: resolvedClientId,
          message:
            action === "revoke"
              ? `Revoked all grants and tokens for ${resolvedClientId}.`
              : `Rotated the ${resolvedClientId} client secret and revoked its existing grants and tokens.`,
          ...(action === "rotate" ? { credentialsPath: bootstrap.credentialsPath } : {}),
        };
        if (json) {
          printJson(makeEnvelope(`oauth ${action}`, 200, data));
        } else {
          printHuman(header(`oauth ${action}`));
          printHuman("");
          printHuman(kv("Status", statusValue("Done", true)));
          printHuman(`  ${dim(data.message)}`);
          if (data.credentialsPath) printHuman(kv("Credentials", pathValue(data.credentialsPath)));
        }
        return 0;
      }
      const message =
        "Use `codeview oauth status`, `codeview oauth revoke <client>`, or `codeview oauth rotate <client>`.";
      if (json) printJson(makeEnvelope("oauth", 400, { error: message }));
      else printHuman(errorLine(message));
      return 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (json) printJson(makeEnvelope(`oauth ${action ?? "command"}`, 500, { error: message }));
      else printHuman(errorLine(message));
      return 1;
    }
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
        printJson(
          makeEnvelope("completion", 400, { error: "Missing shell. Use: bash, zsh, or fish." }),
        );
      } else {
        printHuman(errorLine(`Missing shell. Use: ${supportedShells().join(", ")}`));
      }
      return 1;
    }
    if (!isCompletionShell(shellArg)) {
      if (json) {
        printJson(makeEnvelope("completion", 400, { error: `Unsupported shell: ${shellArg}` }));
      } else {
        printHuman(errorLine(`Unsupported shell: ${shellArg}`));
      }
      return 1;
    }
    process.stdout.write(getCompletionScript(shellArg));
    return 0;
  }

  if (command === "stdio") {
    try {
      await startStdioServer();
      return 0;
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  if ((command === "server" || command === "serve") && positionals[0] === "stop") {
    const data = await stopServer();
    if (json) {
      printJson(makeEnvelope("server stop", data.ok ? 200 : 409, data));
    } else {
      printHuman(header("server stop"));
      printHuman("");
      printHuman(kv("Status", statusValue(data.ok ? "Stopped" : "Not running", data.ok)));
      if (data.pid) printHuman(kv("PID", dim(String(data.pid))));
      printHuman(kv("Message", dim(data.message)));
    }
    return data.ok ? 0 : 1;
  }

  if (
    ((command === "server" && positionals[0] === "start") ||
      (command === "serve" && positionals.length === 0)) &&
    detach
  ) {
    const data = await startDetachedServer({ host, port });
    if (json) {
      printJson(makeEnvelope("server start", data.ok ? 200 : 500, data));
    } else {
      printHuman(header("server start --detach"));
      printHuman("");
      const status = !data.ok ? "Failed" : data.alreadyRunning ? "Already running" : "Running";
      printHuman(kv("Status", statusValue(status, data.ok && !data.alreadyRunning)));
      if (data.pid) printHuman(kv("PID", dim(String(data.pid))));
      if (data.localUrl) printHuman(kv("Local URL", pathValue(data.localUrl)));
      if (data.tunnelUrl) printHuman(kv("Cloud URL", pathValue(data.tunnelUrl)));
      if (data.credentialsPath) printHuman(kv("OAuth", pathValue(data.credentialsPath)));
      printHuman(`  ${dim(data.message)}`);
    }
    return data.ok ? 0 : 1;
  }

  if (
    (command === "serve" && positionals.length === 0 && !detach) ||
    (command === "server" && (positionals[0] === "start" || positionals[0] === "run") && !detach)
  ) {
    const action = command === "serve" ? "serve" : "server start";
    const data = await runServe({ host, port });
    if (json) {
      printJson(makeEnvelope(action, data.ok ? 200 : 500, { ...data, close: undefined }));
    } else if (!data.ok) {
      printHuman(errorLine(data.error ?? data.message));
      return 1;
    } else {
      printHuman(header(action));
      printHuman("");
      printHuman(kv("Status", statusValue("Running", true)));
      printHuman(kv("Local URL", pathValue(data.url ?? null)));
      printHuman(kv("Cloud URL", pathValue(data.tunnelUrl ?? null)));
      printHuman(kv("OAuth", pathValue(data.credentialsPath ?? null)));
      printHuman(kv("Host", dim(data.host)));
      printHuman(kv("Port", dim(String(data.port))));
      printHuman("");
      printHuman(
        `  ${dim("OAuth protection is active. Press Ctrl+C to stop the server and tunnel.")}`,
      );
    }
    if (!data.ok) return 1;
    const shutdown = async () => {
      try {
        await data.close?.();
      } finally {
        process.exit(0);
      }
    };
    process.on("SIGINT", () => {
      void shutdown();
    });
    process.on("SIGTERM", () => {
      void shutdown();
    });
    await new Promise(() => {
      // keep process alive until signal
    });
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
    printHuman([errorLine(data.error), `  ${dim("Run 'codeview --help' for usage.")}`].join("\n"));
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
