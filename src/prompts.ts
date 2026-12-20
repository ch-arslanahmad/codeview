import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

export function folderCompleter(line: string): [string[], string] {
  const sep = Math.max(line.lastIndexOf("/"), line.lastIndexOf("\\"));
  const dirPart = sep >= 0 ? line.slice(0, sep) : "";
  const partial = sep >= 0 ? line.slice(sep + 1) : line;
  const baseDir = path.resolve(dirPart || ".");
  let candidates: string[];
  try {
    candidates = fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => `${d.name}/`);
  } catch {
    candidates = [];
  }
  const hits = candidates.filter((c) =>
    c.toLowerCase().startsWith(partial.toLowerCase()),
  );
  return [hits, partial];
}

export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

export class PromptSession {
  private rl: readline.Interface;

  constructor() {
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      completer: folderCompleter,
    });
  }

  private ask(prompt: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const onClose = () => {
        if (!settled) {
          settled = true;
          reject(new CancelledError());
        }
      };
      this.rl.once("close", onClose);
      this.rl.question(prompt, (answer) => {
        if (settled) return;
        settled = true;
        this.rl.removeListener("close", onClose);
        resolve(answer);
      });
    });
  }

  async askFolder(defaultDir: string): Promise<string> {
    const answer = await this.ask(
      `? Which folder should Codeview serve?  [default: ${defaultDir}]\n  > `,
    );
    return answer.trim() || defaultDir;
  }

  async askConfirm(question: string, defaultYes: boolean): Promise<boolean> {
    const answer = await this.ask(`? ${question}  [${defaultYes ? "Y/n" : "y/N"}] `);
    const trimmed = answer.trim().toLowerCase();
    if (!trimmed) return defaultYes;
    return trimmed === "y" || trimmed === "yes";
  }

  close(): void {
    this.rl.close();
  }
}
