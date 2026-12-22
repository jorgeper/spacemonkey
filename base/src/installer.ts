import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pack } from "./pack.ts";

async function run(command: string[], cwd: string) {
  const process = Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" });
  if (await process.exited !== 0) throw new Error(`Windows build failed: ${command[0]}`);
}

function compile(folder: string, args: string[]) {
  const compiler = join(process.env.SystemRoot!, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  return run([compiler, "/nologo", "/target:winexe", "/optimize+", "/warnaserror+", ...args], folder);
}

export async function engine(folder: string) {
  const commit = await pack(folder);
  await compile(folder, ["/reference:System.Web.Extensions.dll",
    "/out:Space Monkey Base Engine.exe", "base\\src\\windows\\Engine.cs"]);
  return commit;
}

export async function installer(output: string) {
  if (process.platform !== "win32") throw new Error("Build the Windows installer on Windows.");
  const destination = resolve(output);
  if (await Bun.file(destination).exists()) throw new Error("Choose a new installer file.");
  const scratch = await mkdtemp(join(tmpdir(), "base-installer-"));
  try {
    const folder = join(scratch, "app");
    const commit = await engine(folder);
    const windows = process.env.SystemRoot!;
    const source = join(folder, "base", "src", "windows");
    await run([join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory((Resolve-Path app).Path, (Join-Path $PWD Base.zip))"], scratch);
    await compile(scratch, ["/reference:System.IO.Compression.dll", "/reference:System.IO.Compression.FileSystem.dll",
      "/resource:Base.zip,Base.zip", `/out:${destination}`, join(source, "Setup.cs")]);
    return { commit, bytes: (await stat(destination)).size };
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.main) {
  if (process.argv.length === 4 && process.argv[2] === "--folder") {
    const folder = resolve(process.argv[3]!);
    console.log(`Built Base Engine ${await engine(folder)} in ${folder}. Run Space Monkey Base Engine.exe there.`);
  } else {
    if (process.argv.length !== 3 || process.argv[2] === "--folder") throw new Error("Use installer.ts <new setup.exe> or installer.ts --folder <new folder>.");
    const { commit, bytes } = await installer(process.argv[2]!);
    console.log(`Built the Windows ${process.arch} installer for ${commit} (${bytes} bytes). Nothing was installed or published.`);
  }
}
