import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TailscaleStatusSchema, type TailscaleStatus } from "@requena-bots/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTailscaleRunner,
  createTailscaleServe,
  type TailscaleCommandResult,
  type TailscaleServe
} from "./tailscale.js";

const PORT = 4781;
const HOST = "macbook-pro-de-requena.tail698c6e.ts.net";
const URL_OF_MAC = `https://${HOST}`;
const OURS = `http://127.0.0.1:${PORT}`;
const ENABLE = ["serve", "--bg", "--yes", "4781"];
const DISABLE = ["serve", "--yes", "--https=443", "--set-path=/", "off"];
const SECRET = "tskey-auth-secret";

const NODE = {
  BackendState: "Running",
  Self: { DNSName: `${HOST}.` },
  CurrentTailnet: { MagicDNSEnabled: true },
  CertDomains: [HOST]
};

function web(handlers: unknown, port = "443"): Record<string, unknown> {
  return {
    TCP: { [port]: { HTTPS: true } },
    Web: { [`${HOST}:${port}`]: { Handlers: handlers } }
  };
}

function background(proxy: string): Record<string, unknown> {
  return web({ "/": { Proxy: proxy } });
}

function foreground(proxy: string): Record<string, unknown> {
  return { Foreground: { e41e77371d2b22d4: background(proxy) } };
}

class FakeTailscale {
  readonly mutations: (readonly string[])[] = [];
  readonly serve: TailscaleServe;
  isInstalled = true;
  node: unknown = NODE;
  nodeResult: Partial<TailscaleCommandResult> = {};
  config: unknown = {};
  configResult: Partial<TailscaleCommandResult> = {};
  mutationResult: Partial<TailscaleCommandResult> = {};
  onMutation: () => void = () => undefined;

  constructor() {
    this.serve = createTailscaleServe(async (args) => {
      if (!this.isInstalled) {
        return undefined;
      }
      const command = args.join(" ");
      if (command === "status --json") {
        return { exitCode: 0, stdout: JSON.stringify(this.node), stderr: "", ...this.nodeResult };
      }
      if (command === "serve status --json") {
        const stdout = JSON.stringify(this.config);
        return { exitCode: 0, stdout, stderr: "", ...this.configResult };
      }
      this.mutations.push(args);
      this.onMutation();
      return { exitCode: 0, stdout: "", stderr: "", ...this.mutationResult };
    });
  }

  async status(): Promise<TailscaleStatus> {
    return TailscaleStatusSchema.parse(await this.serve.getStatus(PORT));
  }
}

let tailscale: FakeTailscale;

beforeEach(() => {
  tailscale = new FakeTailscale();
});

describe("Tailscale status", () => {
  it.each([
    ["foreground", foreground(OURS)],
    ["background", background(OURS)]
  ])("recognizes a %s proxy to the daemon", async (serveMode, config) => {
    tailscale.config = config;
    expect(await tailscale.status()).toEqual({
      status: "ready",
      installed: true,
      running: true,
      serving: true,
      url: URL_OF_MAC,
      daemonPort: PORT,
      proxiedTarget: OURS,
      serveMode
    });
  });

  it("accepts localhost and the default HTTP port as the daemon", async () => {
    tailscale.config = background(`http://localhost:${PORT}/`);
    expect((await tailscale.status()).status).toBe("ready");
    tailscale.config = background("http://127.0.0.1");
    expect((await tailscale.serve.getStatus(80)).status).toBe("ready");
  });

  it.each([
    ["another port", background("http://127.0.0.1:3000"), "http://127.0.0.1:3000"],
    ["another foreground port", foreground("http://127.0.0.1:3000"), "http://127.0.0.1:3000"],
    ["another machine", background(`http://10.0.0.2:${PORT}`), `http://10.0.0.2:${PORT}`],
    ["a path of the daemon", background(`${OURS}/api`), `${OURS}/api`],
    ["another scheme", background(`https+insecure://127.0.0.1:${PORT}`), `https+insecure://127.0.0.1:${PORT}`],
    ["credentials", background(`http://me:${SECRET}@127.0.0.1:${PORT}?k=${SECRET}`), OURS],
    ["a file", web({ "/": { Path: "/Users/me/site" } }), undefined],
    ["raw TCP", { TCP: { "443": { TCPForward: "127.0.0.1:5432" } } }, "tcp://127.0.0.1:5432"],
    ["a foreground path", { Foreground: { a: web({ "/docs": { Proxy: OURS } }) } }, undefined]
  ])("reports %s as the wrong target", async (_label, config, proxiedTarget) => {
    tailscale.config = config;
    const status = await tailscale.status();
    expect(status).toMatchObject({ status: "serve_wrong_target", serving: false, url: URL_OF_MAC });
    expect(status.proxiedTarget).toBe(proxiedTarget);
    expect(JSON.stringify(status)).not.toContain(SECRET);
  });

  it.each([
    ["an empty config", {}],
    ["a null config", null],
    ["another HTTPS port", web({ "/": { Proxy: "http://127.0.0.1:3000" } }, "8443")],
    ["another background path", web({ "/docs": { Proxy: "http://127.0.0.1:3000" } })]
  ])("reports %s as inactive", async (_label, config) => {
    tailscale.config = config;
    expect(await tailscale.status()).toMatchObject({
      status: "serve_inactive",
      url: URL_OF_MAC,
      serveMode: "none"
    });
  });

  it.each([
    ["NeedsLogin", "logged_out"],
    ["Stopped", "not_running"],
    ["NoState", "not_running"],
    ["Starting", "not_running"],
    ["NeedsMachineAuth", "not_running"]
  ])("maps the %s backend to %s", async (BackendState, status) => {
    tailscale.node = { ...NODE, BackendState };
    expect(await tailscale.status()).toMatchObject({ status, installed: true, running: false });
  });

  it("reports a missing CLI, or a wrapper whose app was deleted, as not installed", async () => {
    tailscale.nodeResult = { exitCode: 127 };
    expect((await tailscale.status()).status).toBe("not_installed");
    tailscale.isInstalled = false;
    expect(await tailscale.status()).toMatchObject({
      status: "not_installed",
      installed: false,
      running: false
    });
  });

  it.each([
    ["no certificate domains", { ...NODE, CertDomains: null }],
    ["a certificate for another name", { ...NODE, CertDomains: ["old.tail698c6e.ts.net"] }],
    ["MagicDNS off", { ...NODE, CurrentTailnet: { MagicDNSEnabled: false } }]
  ])("reports %s as HTTPS disabled", async (_label, node) => {
    tailscale.node = node;
    const status = await tailscale.status();
    expect(status).toMatchObject({ status: "https_disabled", running: true });
    expect(status.url).toBeUndefined();
  });

  it("normalizes the case and trailing dot of the hostname", async () => {
    tailscale.node = { ...NODE, Self: { DNSName: "Mac.Tail1.TS.net." }, CertDomains: ["mac.tail1.ts.net"] };
    expect((await tailscale.status()).url).toBe("https://mac.tail1.ts.net");
  });

  it.each([
    "",
    "ts.net",
    "mac.example.com",
    "mac.ts.net.evil.com",
    "mac.ts.net:8443",
    "mac.ts.net/path",
    "me:pass@mac.ts.net",
    "-mac.ts.net",
    "mac..ts.net",
    "mac.ts.net..",
    "mac.ts.net\n",
    `${"a".repeat(64)}.ts.net`,
    42
  ])("rejects %j as a hostname", async (DNSName) => {
    tailscale.node = { ...NODE, Self: { DNSName }, CertDomains: [DNSName] };
    const status = await tailscale.status();
    expect(status.status).toBe("error");
    expect(status.url).toBeUndefined();
  });

  it("tells a stopped app from other failures and never repeats their output", async () => {
    tailscale.nodeResult = {
      exitCode: 1,
      stderr: `failed to connect to local Tailscale service; is Tailscale running? ${SECRET}`
    };
    const stopped = await tailscale.status();
    tailscale.nodeResult = { exitCode: -1, stderr: SECRET };
    const failed = await tailscale.status();
    tailscale.nodeResult = { stdout: SECRET };
    const garbled = await tailscale.status();
    tailscale.nodeResult = {};
    tailscale.configResult = { exitCode: 1, stderr: SECRET };
    const unreadable = await tailscale.status();
    expect([stopped, failed, garbled, unreadable].map(({ status }) => status)).toEqual([
      "not_running",
      "error",
      "error",
      "error"
    ]);
    expect(JSON.stringify([stopped, failed, garbled, unreadable])).not.toContain(SECRET);
  });
});

describe("Tailscale Serve", () => {
  it("starts the background proxy with exact arguments and reads it back", async () => {
    tailscale.onMutation = () => {
      tailscale.config = background(OURS);
    };
    expect(await tailscale.serve.enableServe(PORT)).toMatchObject({
      status: "ready",
      serveMode: "background"
    });
    expect(tailscale.mutations).toEqual([ENABLE]);
    await tailscale.serve.enableServe(PORT);
    expect(tailscale.mutations).toEqual([ENABLE]);
  });

  it.each([
    ["the same foreground proxy", { config: foreground(OURS) }, "ready"],
    ["another target", { config: background("http://127.0.0.1:3000") }, "serve_wrong_target"],
    ["another foreground target", { config: foreground("http://127.0.0.1:3000") }, "serve_wrong_target"],
    ["no CLI", { isInstalled: false }, "not_installed"],
    ["a stopped backend", { node: { ...NODE, BackendState: "Stopped" } }, "not_running"],
    ["a signed out backend", { node: { ...NODE, BackendState: "NeedsLogin" } }, "logged_out"],
    ["HTTPS disabled", { node: { ...NODE, CertDomains: [] } }, "https_disabled"],
    ["an unreadable config", { configResult: { exitCode: 1 } }, "error"]
  ])("changes nothing when enabling with %s", async (_label, state, status) => {
    Object.assign(tailscale, state);
    expect((await tailscale.serve.enableServe(PORT)).status).toBe(status);
    expect(tailscale.mutations).toEqual([]);
  });

  it.each([0, -1, 65_536, 47.5, Number.NaN])("rejects port %d before any command", async (port) => {
    await expect(tailscale.serve.enableServe(port)).rejects.toThrow(RangeError);
    await expect(tailscale.serve.disableServe(port)).rejects.toThrow(RangeError);
    expect(tailscale.mutations).toEqual([]);
  });

  it.each([
    ["stdout", 0],
    ["stderr", -1]
  ])("recognizes the prompt to enable HTTPS on %s", async (stream, exitCode) => {
    tailscale.mutationResult = {
      exitCode,
      [stream]: `Serve is not enabled on your tailnet.\nTo enable, visit:\n\n https://login.tailscale.com/f/serve?node=${SECRET}`
    };
    const status = TailscaleStatusSchema.parse(await tailscale.serve.enableServe(PORT));
    expect(status.status).toBe("https_disabled");
    expect(JSON.stringify(status)).not.toMatch(/tskey|login\.tailscale\.com/);
  });

  it("reports a failed start without its output", async () => {
    tailscale.mutationResult = { exitCode: 1, stderr: SECRET };
    const status = TailscaleStatusSchema.parse(await tailscale.serve.enableServe(PORT));
    expect(status).toMatchObject({ status: "error", serving: false });
    expect(JSON.stringify(status)).not.toContain(SECRET);
  });

  it("removes only the background proxy of the daemon", async () => {
    tailscale.config = background(OURS);
    tailscale.onMutation = () => {
      tailscale.config = {};
    };
    expect((await tailscale.serve.disableServe(PORT)).status).toBe("serve_inactive");
    expect(tailscale.mutations).toEqual([DISABLE]);
  });

  it("reports a proxy that did not stop", async () => {
    tailscale.config = background(OURS);
    tailscale.mutationResult = { exitCode: 1, stderr: SECRET };
    const status = TailscaleStatusSchema.parse(await tailscale.serve.disableServe(PORT));
    expect(status).toMatchObject({ status: "ready", detail: expect.stringContaining("did not stop") });
  });

  it.each([
    ["the foreground proxy of the daemon", foreground(OURS), "ready"],
    ["a foreign background target", background("http://127.0.0.1:3000"), "serve_wrong_target"],
    ["a foreign foreground target", foreground("http://127.0.0.1:3000"), "serve_wrong_target"],
    ["an empty config", {}, "serve_inactive"]
  ])("leaves %s alone when disabling", async (_label, config, status) => {
    tailscale.config = config;
    expect((await tailscale.serve.disableServe(PORT)).status).toBe(status);
    expect(tailscale.mutations).toEqual([]);
  });
});

describe("Tailscale runner", () => {
  let directory = "";

  function script(name: string, body: string): string {
    const path = join(directory, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "requena-tailscale-"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  it("passes arguments without a shell and hides the environment of the daemon", async () => {
    vi.stubEnv("REQUENA_DAEMON_TOKEN", SECRET);
    const binary = script("cli", 'printf "%s|" "$@"; echo; /usr/bin/env');
    const run = createTailscaleRunner({ candidates: [binary], searchPath: "" });
    const result = await run(["serve", "$(id); echo pwned", "*"]);
    expect(result?.exitCode).toBe(0);
    expect(result?.stdout.split("\n")[0]).toBe("serve|$(id); echo pwned|*|");
    expect(result?.stdout).toContain("TAILSCALE_BE_CLI=1");
    expect(result?.stdout).not.toContain(SECRET);
  });

  it("prefers the candidates and searches only absolute directories after them", async () => {
    script("tailscale", "echo path");
    const candidate = script("cli", "echo candidate");
    const output = async (candidates: readonly string[], searchPath: string) =>
      (await createTailscaleRunner({ candidates, searchPath })([]))?.stdout.trim();
    expect(await output([candidate], directory)).toBe("candidate");
    expect(await output([join(directory, "missing")], `.:relative:${directory}`)).toBe("path");
    expect(await output([], "")).toBeUndefined();
  });

  it("skips directories and files that are not executable", async () => {
    const folder = join(directory, "folder");
    mkdirSync(folder);
    const plain = join(directory, "plain");
    writeFileSync(plain, "");
    expect(
      await createTailscaleRunner({ candidates: [folder, plain], searchPath: "" })([])
    ).toBeUndefined();
  });

  it("reports exit codes and stops commands that hang or print too much", async () => {
    const run = (body: string, timeoutMs = 5_000) =>
      createTailscaleRunner({ candidates: [script("cli", body)], searchPath: "", timeoutMs })([]);
    expect(await run("echo no >&2; exit 3")).toEqual({ exitCode: 3, stdout: "", stderr: "no\n" });
    expect(await run("echo early; exec sleep 30", 300)).toMatchObject({
      exitCode: -1,
      stdout: "early\n"
    });
    expect((await run("exec yes"))?.exitCode).toBe(-1);
  });
});
