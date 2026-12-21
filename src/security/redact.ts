const SECRET_NAME = String.raw`(?:password|passwd|pwd|secret|token|api[_-]?key|apikey)`;
const ENV_PLACEHOLDER = String.raw`\$\{[A-Z0-9_]+\}`;

// key: value / key=value (quoted or unquoted)
const KV_RE = new RegExp(
  String.raw`(\b${SECRET_NAME}\b\s*[:=]\s*)(["']?)(?!\$\{)([^\s"',;]+)(["']?)`,
  "gi",
);

const JSON_RE = new RegExp(String.raw`("(${SECRET_NAME})"\s*:\s*")((?:[^"\\]|\\.)*)(")`, "gi");

export function redactText(input: string): string {
  let out = input.replace(JSON_RE, (_m, p1: string, _name: string, value: string, p4: string) => {
    if (value.startsWith("${") && value.endsWith("}")) return `${p1}${value}${p4}`;
    return `${p1}[REDACTED]${p4}`;
  });
  out = out.replace(KV_RE, (_m, p1: string, q1: string, value: string, q2: string) => {
    if (new RegExp(`^${ENV_PLACEHOLDER}$`).test(value)) return `${p1}${q1}${value}${q2}`;
    return `${p1}${q1}[REDACTED]${q2}`;
  });
  return out;
}
