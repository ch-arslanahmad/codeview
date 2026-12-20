import fs from "node:fs";
import { getConfigPath, loadConfig } from "../config.js";

export type DoctorCheck = {
  name: string;
  ok: boolean;
  detail: string;
};

export type DoctorData = {
  ok: boolean;
  configured: boolean;
  projectRoot: string | null;
  configPath: string;
  checks: DoctorCheck[];
};

function parseNodeMajor(version: string): number | null {
  const match = /^v?(\d+)/.exec(version);
  if (!match?.[1]) return null;
  return Number(match[1]);
}

function checkNode(): DoctorCheck {
  const major = parseNodeMajor(process.version);
  if (major === null) {
    return {
      name: "node",
      ok: false,
      detail: `Unable to parse Node.js version: ${process.version}`,
    };
  }
  if (major < 20) {
    return {
      name: "node",
      ok: false,
      detail: `Node.js ${process.version} detected; Node.js 20+ is required.`,
    };
  }
  return { name: "node", ok: true, detail: `Node.js ${process.version} (>= 20 required)` };
}

function checkProjectConfig(): { configured: boolean; projectRoot: string | null; check: DoctorCheck } {
  const configPath = getConfigPath();
  try {
    const config = loadConfig();
    if (!config) {
      return {
        configured: false,
        projectRoot: null,
        check: {
          name: "project",
          ok: false,
          detail: `No project folder configured. Run \`codeview init\` (or \`codeview init <folder-path>\`).`,
        },
      };
    }
    // Verify the configured path still exists.
    try {
      const st = fs.statSync(config.projectRoot);
      if (!st.isDirectory()) {
        return {
          configured: true,
          projectRoot: config.projectRoot,
          check: {
            name: "project",
            ok: false,
            detail: `Configured project path is not a directory: ${config.projectRoot}`,
          },
        };
      }
    } catch {
      return {
        configured: true,
        projectRoot: config.projectRoot,
        check: {
          name: "project",
          ok: false,
          detail: `Configured project path does not exist: ${config.projectRoot}`,
        },
      };
    }
    return {
      configured: true,
      projectRoot: config.projectRoot,
      check: {
        name: "project",
        ok: true,
        detail: `Project folder: ${config.projectRoot}`,
      },
    };
  } catch (err) {
    return {
      configured: false,
      projectRoot: null,
      check: {
        name: "project",
        ok: false,
        detail: `Config error (${configPath}): ${(err as Error).message}`,
      },
    };
  }
}

export function runDoctor(): DoctorData {
  const project = checkProjectConfig();
  const checks = [checkNode(), project.check];
  return {
    ok: checks.every((c) => c.ok),
    configured: project.configured,
    projectRoot: project.projectRoot,
    configPath: getConfigPath(),
    checks,
  };
}
