import fs from "node:fs";
import path from "node:path";
import { LIMITS, readTextFileBounded, resolveAllowedFile } from "./common.js";

export type ReadFileResult = {
  path: string;
  content: string;
  size: number;
};

export function readFile(root: string, inputPath: string): ReadFileResult {
  if (typeof inputPath !== "string" || inputPath.trim() === "") {
    throw new Error("path is required.");
  }
  const rootAbs = fs.realpathSync(path.resolve(root));
  const file = resolveAllowedFile(rootAbs, inputPath);
  const st = fs.statSync(file.abs);
  if (st.size > LIMITS.maxReadableBytes) {
    throw new Error(
      `File is too large to read (${st.size} bytes). Maximum readable size is ${LIMITS.maxReadableBytes} bytes: ${file.rel}`,
    );
  }
  const content = readTextFileBounded(file.abs, file.rel);
  return { path: file.rel, content, size: st.size };
}

export function formatReadFile(result: ReadFileResult): string {
  return JSON.stringify(result, null, 2);
}
