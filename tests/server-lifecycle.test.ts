import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  clearServerState,
  startDetachedServer,
  getServerRuntimeStatus,
  stopServer,
  writeServerState,
} from "../src/commands/server.js";

const FAKE_TAILSCALE = `#!/bin/sh
case "$*" in
  "funnel status")
    if [ -f "$FAKE_FUNNEL_STATE" ]; then
      echo "# Funnel on:"
      echo "#     - https://example.ts.net"
      echo "https://example.ts.net (Funnel on)"
      echo "|-- / proxy http://127.0.0.1:$FAKE_FUNNEL_PORT"
    else
      echo "Funnel is off."
    fi
    ;;
  "funnel --https=443 off")
    if [ "$FAKE_FUNNEL_FAIL" = "1" ]; then
      echo "off failed" >&2
      exit 1
    fi
    rm -f "$FAKE_FUNNEL_STATE"
    ;;
  *) exit 1 ;;
esac
`;

type Harness = {
  dir: string;
  funnelState: string;
  restore: () => void;
};

function setupHarness(funnelPort = 17860, codeviewPort = funnelPort): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codeview-server-lifecycle-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const tailscale = path.join(bin, "tailscale");
  fs.writeFileSync(tailscale, FAKE_TAILSCALE, { mode: 0o755 });
  const funnelState = path.join(dir, "funnel-on");

  const saved = {
    PATH: process.env.PATH,
    CODEVIEW_CONFIG_DIR: process.env.CODEVIEW_CONFIG_DIR,
    FAKE_FUNNEL_STATE: process.env.FAKE_FUNNEL_STATE,
    FAKE_FUNNEL_PORT: process.env.FAKE_FUNNEL_PORT,
    FAKE_FUNNEL_FAIL: process.env.FAKE_FUNNEL_FAIL,
  };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ""}`;
  process.env.CODEVIEW_CONFIG_DIR = path.join(dir, "config");
  process.env.FAKE_FUNNEL_STATE = funnelState;
  process.env.FAKE_FUNNEL_PORT = String(funnelPort);
  delete process.env.FAKE_FUNNEL_FAIL;

  writeServerState({
    pid: 99999999,
    localUrl: `http://127.0.0.1:${codeviewPort}/mcp`,
    tunnelUrl: "https://example.ts.net/mcp",
  });
  fs.writeFileSync(funnelState, "on\n");

  return {
    dir,
    funnelState,
    restore: () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("status flags an orphaned funnel and hides its cloud URL", () => {
  const h = setupHarness();
  try {
    const status = getServerRuntimeStatus();
    assert.equal(status.serverRunning, false);
    assert.equal(status.tunnelRunning, true);
    assert.equal(status.tunnelOrphaned, true);
    assert.equal(status.tunnelUrl, null);
    assert.match(status.tunnelDetail, /codeview server stop/);
  } finally {
    h.restore();
  }
});

test("server stop cleans up an orphaned funnel", async () => {
  const h = setupHarness();
  try {
    const result = await stopServer();
    assert.equal(result.ok, true);
    assert.match(result.message, /orphaned Tailscale Funnel stopped/);
    assert.equal(fs.existsSync(h.funnelState), false);
    assert.equal(getServerRuntimeStatus().tunnelRunning, false);

    const again = await stopServer();
    assert.equal(again.ok, false);
    assert.match(again.message, /not running/);
  } finally {
    h.restore();
  }
});

test("server stop reports failure when the funnel stays on", async () => {
  const h = setupHarness();
  process.env.FAKE_FUNNEL_FAIL = "1";
  try {
    const result = await stopServer();
    assert.equal(result.ok, false);
    assert.match(result.message, /cleanup failed/);
    assert.equal(fs.existsSync(h.funnelState), true);
  } finally {
    h.restore();
  }
});

test("server stop leaves an unrelated funnel alone", async () => {
  const h = setupHarness(3000, 17860);
  try {
    const result = await stopServer();
    assert.equal(result.ok, false);
    assert.match(result.message, /not running/);
    assert.equal(fs.existsSync(h.funnelState), true);
  } finally {
    h.restore();
  }
});

test("invalid configuration blocks detached startup and orphan cleanup without changing Funnel", async () => {
  const h = setupHarness();
  try {
    clearServerState();
    fs.writeFileSync(path.join(h.dir, "config", "config.json"), "{");
    assert.equal((await startDetachedServer()).ok, false);
    assert.equal((await stopServer()).ok, false);
    assert.equal(getServerRuntimeStatus().tunnelOrphaned, true);
    assert.ok(fs.existsSync(h.funnelState));
  } finally {
    h.restore();
  }
});
