import { join, resolve } from "node:path";
import { z } from "zod";
import { method, RpcError } from "../../src/index.ts";
import { scaffold } from "../../src/new.ts";
import { track } from "./activity.ts";
import { installLocalTrial } from "./install.ts";
import { Installation } from "./registry.ts";
import { checkoutHead, copyCommit } from "./snapshot.ts";

const kit = resolve(import.meta.dir, "..", "..");

function git(folder: string, ...args: string[]) {
  const result = Bun.spawnSync([
    "git", "-c", "core.autocrlf=false", "-c", "core.hooksPath=disabled",
    "-c", "user.name=Rehearsal", "-c", "user.email=rehearsal@example.net", ...args,
  ], {
    cwd: folder, timeout: 10_000, stdin: "ignore", stderr: "ignore",
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" },
  });
  if (!result.success) throw new RpcError("invalid", "Cannot prepare the disposable checkout. Check Git and the temporary folder.");
  return result.stdout.toString();
}

// Give the generated app a self-contained copy of the committed kit. A link to this
// worktree would hide problems with the offline install or a deleted checkout.
export async function rehearsalInstall(home: string) {
  const folder = scaffold("notes", join(home, "checkout"), "file:./vendor/spacemonkey");
  const vendor = join(folder, "vendor", "spacemonkey");
  await copyCommit(kit, vendor, await checkoutHead(kit), ["package.json", "bun.lock", "src", "bin"], "src/index.ts");
  const entries = z.record(z.string(), z.unknown());
  const lock = z.looseObject({ workspaces: entries, packages: entries })
    .parse(Bun.JSONC.parse(await Bun.file(join(vendor, "bun.lock")).text()));
  const { dependencies, devDependencies, bin } = await Bun.file(join(vendor, "package.json")).json();
  const manifest = join(folder, "package.json");
  const pkg = await Bun.file(manifest).json();
  pkg.dependencies.tofu = dependencies.tofu;
  lock.workspaces[""] = { name: pkg.name, dependencies: pkg.dependencies, devDependencies: pkg.devDependencies };
  lock.packages.spacemonkey = ["spacemonkey@file:vendor/spacemonkey", { dependencies, devDependencies, bin }];
  await Bun.write(join(folder, "bun.lock"), JSON.stringify(lock, null, 2) + "\n");
  const definition = join(folder, "src", "app.ts");
  const source = await Bun.file(definition).text();
  git(folder, "init", "-q", "-b", "main");
  for (const version of ["0.1.0", "0.2.0"]) {
    await Bun.write(manifest, JSON.stringify({ ...pkg, version }, null, 2) + "\n");
    // Only the throwaway checkout gets a local test member. Never change a real trial's sign-in.
    await Bun.write(definition, `${source}
def.version = "${version}";
def.identify = () => ({ id: "rehearsal", role: "member" });
def.permissions = {
  admin: "rehearsal", provider: "Local rehearsal", actions: [], resources: () => [],
  facts: () => ({ member: true }),
};
`);
    git(folder, "add", "--", ".gitignore", "package.json", "bun.lock", "tsconfig.json", "src/app.ts", "src/main.ts",
      "src/methods.ts", "src/web/app.ts", "src/web/app.css", "src/web/index.html", "tests/methods.test.ts", "vendor");
    const diff = git(folder, "diff", "--cached");
    if (!diff || /^\+.*(?:BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|gh[pousr]_[\w]{30,}|github_pat_[\w]{30,})/m.test(diff)) {
      throw new RpcError("invalid", "Unexpected contents in the disposable checkout.");
    }
    git(folder, "commit", "--no-gpg-sign", "-qm", `Disposable Notes ${version}`);
  }
  git(folder, "switch", "--detach", "HEAD~1");
  git(folder, "worktree", "add", "-q", "-b", "work/12-search", join(home, "checkout-work", "12-search"), "main");
  const commit = await checkoutHead(folder);
  return method({
    about: "Install the generated trial in this temporary Base home.",
    changes: true, input: z.strictObject({ id: z.literal("notes"), confirm: z.literal(true) }), output: Installation,
    async run(ctx, { id }) {
      const row = await track(ctx, id, "install", () => installLocalTrial(ctx.home, ctx.clock, { id, folder, ...ports() }, commit));
      git(folder, "switch", "main");
      return row;
    },
  });
}

function ports() {
  const options = { hostname: "127.0.0.1", port: 0, socket: { data() {} } };
  const core = Bun.listen(options);
  try {
    const page = Bun.listen(options);
    const pair = { corePort: core.port, pagePort: page.port };
    page.stop(true);
    return pair;
  } finally {
    core.stop(true);
  }
}
