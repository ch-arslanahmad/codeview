import fs from "node:fs";
import path from "node:path";
import { LIMITS, readTextFileBounded, resolveAllowedFile } from "./common.js";

export type ReadRangeOptions = {
  start?: number;
  end?: number;
  tail?: number;
};

export type ReadRangeLine = { number: number; text: string };
export type ReadRangeResult = {
  path: string;
  results: ReadRangeLine[];
  truncated: boolean;
  total: number;
  returned: number;
};

function assertPositiveInt(name: string, value: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer (>= 1).`);
  }
  return value;
}

export function readRange(
  root: string,
  inputPath: string,
  options: ReadRangeOptions = {},
): ReadRangeResult {
  if (typeof inputPath !== "string" || inputPath.trim() === "") {
    throw new Error("path is required.");
  }
  const hasStart = options.start !== undefined;
  const hasEnd = options.end !== undefined;
  const hasTail = options.tail !== undefined;

  if (hasTail && (hasStart || hasEnd)) {
    throw new Error("tail is mutually exclusive with start/end.");
  }
  if (hasEnd && !hasStart) {
    throw new Error("end requires start.");
  }

  const rootAbs = fs.realpathSync(path.resolve(root));
  const file = resolveAllowedFile(rootAbs, inputPath);
  const content = readTextFileBounded(file.abs, file.rel);

  // Split lines preserving empty last-line behavior reasonably.
  const allLines = content.split(/\r?\n/);
  // If file ends with newline, split produces a trailing empty string; drop it for line counting.
  if (allLines.length > 0 && allLines[allLines.length - 1] === "" && content.match(/(\r?\n)$/)) {
    allLines.pop();
  }

  const fileLineCount = allLines.length;
  let startLine: number;
  let endLine: number;

  if (hasTail) {
    const tail = assertPositiveInt("tail", options.tail as number);
    endLine = fileLineCount;
    startLine = Math.max(1, fileLineCount - tail + 1);
  } else {
    startLine = hasStart ? assertPositiveInt("start", options.start as number) : 1;
    endLine = hasEnd ? assertPositiveInt("end", options.end as number) : fileLineCount;
    if (endLine < startLine) {
      throw new Error("end must be at least start.");
    }
  }

  // Clamp end to file length (request beyond EOF is not an error; result is bounded).
  if (fileLineCount === 0) {
    return { path: file.rel, results: [], truncated: false, total: 0, returned: 0 };
  }
  if (startLine > fileLineCount) {
    return { path: file.rel, results: [], truncated: false, total: 0, returned: 0 };
  }
  const clampedEnd = Math.min(endLine, fileLineCount);
  const requestedTotal = clampedEnd - startLine + 1;
  const maxLines = LIMITS.maxRangeLines;
  const truncated = requestedTotal > maxLines;
  const actualEnd = truncated ? startLine + maxLines - 1 : clampedEnd;

  const results: ReadRangeLine[] = [];
  for (let n = startLine; n <= actualEnd; n++) {
    results.push({ number: n, text: allLines[n - 1] ?? "" });
  }

  return {
    path: file.rel,
    results,
    truncated,
    total: requestedTotal,
    returned: results.length,
  };
}

export function formatReadRange(result: ReadRangeResult): string {
  return JSON.stringify(result, null, 2);
}
