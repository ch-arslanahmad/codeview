import test from "node:test";
import assert from "node:assert/strict";
import { redactText } from "../src/security/redact.js";

test("redacts common secret assignments", () => {
  const input = "password=hunter2 api_key: abc123 token = \"xyz\" secret='s3cr3t'";
  const out = redactText(input);
  assert.match(out, /password=\[REDACTED\]/);
  assert.match(out, /api_key: \[REDACTED\]/);
  assert.match(out, /token = "\[REDACTED\]"/);
  assert.match(out, /secret='\[REDACTED\]'/);
  assert.doesNotMatch(out, /hunter2|abc123|xyz|s3cr3t/);
});

test("keeps safe env placeholders", () => {
  const input = "token=${API_TOKEN} password=${DB_PASSWORD}";
  const out = redactText(input);
  assert.equal(out, input);
});
