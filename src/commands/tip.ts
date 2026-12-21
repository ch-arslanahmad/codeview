export type TipData = {
  tip: string;
};

const TIPS: string[] = [
  "Run `codeview init` from any folder to point Codeview at that project. Re-run it anytime to switch folders.",
];

export function getTip(index?: number): TipData {
  const i =
    typeof index === "number" && Number.isFinite(index)
      ? Math.abs(Math.floor(index)) % TIPS.length
      : Math.floor(Math.random() * TIPS.length);
  return { tip: TIPS[i] ?? TIPS[0] ?? "Run `codeview init` to configure a project folder." };
}

export function listTips(): string[] {
  return [...TIPS];
}
