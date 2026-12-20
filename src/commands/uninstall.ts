import fs from "node:fs";
import path from "node:path";
import { uninstallCompletion } from "./completion.js";
import { getConfigPath } from "../config.js";

function getBinDir(): string {
  const xdg = process.env.XDG_BIN_HOME?.trim();
  if (xdg) return path.resolve(xdg);
  return path.join(process.env.HOME ?? process.env.USERPROFILE ?? "", ".local", "bin");
}

export function runUninstall(): { ok: boolean; detail: string } {
  let ok = true;
  const details: string[] = [];

  // 1) Remove the PATH symlink
  const binDir = getBinDir();
  const target = path.join(binDir, "codeview");
  try {
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      ok = true;
      details.push(`Removed symlink at ${target}`);
    } else {
      ok = true;
      details.push(`No symlink found at ${target} (already uninstalled?)`);
    }
  } catch (err) {
    ok = false;
    details.push(`Failed to remove symlink at ${target}: ${(err as Error).message}`);
  }

  // 2) Remove shell completion files
  const comp = uninstallCompletion();
  details.push(comp.detail);
  if (!comp.ok) ok = false;

  // 3) Remove the local config file
  const configPath = getConfigPath();
  try {
    if (fs.existsSync(configPath)) {
      fs.unlinkSync(configPath);
      ok = true;
      details.push(`Removed config at ${configPath}`);
    } else {
      ok = true;
      details.push(`No config found at ${configPath}`);
    }
  } catch (err) {
    ok = false;
    details.push(`Failed to remove config at ${configPath}: ${(err as Error).message}`);
  }

  return {
    ok,
    detail: details.join("; "),
  };
}
