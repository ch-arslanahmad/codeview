import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PORT = 17860;

export type CodeviewConfig = {
  projectRoot: string;
  port: number;
};

export function getConfigDir(): string {
  const override = process.env.CODEVIEW_CONFIG_DIR?.trim();
  if (override) return path.resolve(override);

  if (process.platform === "win32") {
    const appData = process.env.APPDATA?.trim();
    if (appData) return path.join(appData, "codeview");
    return path.join(os.homedir(), "AppData", "Roaming", "codeview");
  }

  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "codeview");
  }

  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? xdg : path.join(os.homedir(), ".config");
  return path.join(base, "codeview");
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), "config.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseConfig(raw: unknown): CodeviewConfig {
  if (!isRecord(raw)) {
    throw new Error("Config must be a JSON object.");
  }
  const projectRoot = raw.projectRoot;
  if (typeof projectRoot !== "string" || projectRoot.trim() === "") {
    throw new Error("Config field 'projectRoot' must be a non-empty string.");
  }
  const portRaw = raw.port ?? DEFAULT_PORT;
  if (
    typeof portRaw !== "number" ||
    !Number.isInteger(portRaw) ||
    portRaw < 1 ||
    portRaw > 65535
  ) {
    throw new Error("Config field 'port' must be an integer between 1 and 65535.");
  }
  return { projectRoot: path.resolve(projectRoot), port: portRaw };
}

export function loadConfig(): CodeviewConfig | null {
  const configPath = getConfigPath();
  let text: string;
  try {
    text = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw err;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Config file is not valid JSON: ${configPath}`);
  }
  return parseConfig(raw);
}

export function saveConfig(config: CodeviewConfig): string {
  const dir = getConfigDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Best-effort on platforms/filesystems that don't support chmod.
  }
  const configPath = getConfigPath();
  const normalized: CodeviewConfig = {
    projectRoot: path.resolve(config.projectRoot),
    port: config.port,
  };
  const payload = `${JSON.stringify(normalized, null, 2)}\n`;
  const tmp = `${configPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, payload, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, configPath);
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // Best-effort.
  }
  return configPath;
}

export function resolveProjectRoot(input: string): string {
  return path.resolve(input);
}

export function configExists(): boolean {
  return fs.existsSync(getConfigPath());
}
