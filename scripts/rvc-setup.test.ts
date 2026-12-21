import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const worker = resolve(import.meta.dirname, "rvc-worker");
const homes: string[] = [];
afterEach(() => homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true })));

function install(launcher?: string) {
  const home = mkdtempSync(join(tmpdir(), "requena-rvc-setup-"));
  homes.push(home);
  const voice = join(home, ".requena-bots", "voice");
  const write = (path: string, body: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  };
  write(join(home, "bin", "uv"), "#!/bin/sh\nexit 0\n");
  write(join(voice, "rvc-venv", "bin", "python"), '#!/bin/sh\n[ "$1" = "-" ] || exit 0\nexec python3 "$@"\n');
  write(
    join(home, "stubs", "huggingface_hub.py"),
    `import os
import zipfile

def hf_hub_download(_repo, name):
    path = os.path.join(os.environ["HOME"], name)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("voice/old.index/", "")
        archive.writestr("voice/azusa.pth", "model")
        archive.writestr("voice/readme.txt", "text")
    return path
`
  );
  const run = join(voice, "rvc", "run");
  if (launcher !== undefined) write(run, launcher);
  const setup = () =>
    execFileSync("bash", [join(worker, "setup.sh")], {
      encoding: "utf8",
      env: { HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH ?? ""}`, PYTHONPATH: join(home, "stubs") }
    });
  return { run, setup, models: join(voice, "models", "rvc", "azusa") };
}

it("extracts only model files and links the launcher, also when it runs again", () => {
  const { run, setup, models } = install();
  setup();
  setup();
  expect(readdirSync(models)).toEqual(["azusa.pth"]);
  expect(readlinkSync(run)).toBe(join(worker, "run"));
  expect(existsSync(run)).toBe(true);
});

it("keeps a launcher the owner wrote", () => {
  const { run, setup } = install("#!/bin/sh\necho mine\n");
  expect(setup()).toContain(`Keeping existing launcher at ${run}`);
  expect(lstatSync(run).isSymbolicLink()).toBe(false);
  expect(readFileSync(run, "utf8")).toContain("mine");
});
