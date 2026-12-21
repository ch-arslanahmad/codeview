import path from "node:path";
import { loadConfig } from "../config.js";

export type ConfigResult = {
  projectName: string;
  port: number;
};

export function getConfig(): ConfigResult {
  const raw = loadConfig();
  if (!raw)
    throw new Error("No project folder configured. Run `codeview init <project-path>` first.");
  return {
    projectName: path.basename(raw.projectRoot),
    port: raw.port,
  };
}

export async function runConfig(): Promise<{ ok: boolean }> {
  try {
    getConfig();
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
