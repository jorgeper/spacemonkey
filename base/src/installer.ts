import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pack } from "./pack.ts";

async function run(command: string[], cwd: string) {
  const process = Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" });
  if (await process.exited !== 0) throw new Error(`Windows build failed: ${command[0]}`);
}

export async function installer(output: string) {
  if (process.platform !== "win32") throw new Error("Build the Windows installer on Windows.");
  const destination = resolve(output);
  if (await Bun.file(destination).exists()) throw new Error("Choose a new installer file.");
  const scratch = await mkdtemp(join(tmpdir(), "base-installer-"));
  try {
    const folder = join(scratch, "app");
    const commit = await pack(folder);
    const windows = process.env.SystemRoot!;
    const compiler = join(windows, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const compile = [compiler, "/nologo", "/target:winexe", "/optimize+", "/warnaserror+"];
    const source = join(folder, "base", "src", "windows");
    await run([...compile, "/reference:System.Web.Extensions.dll",
      "/out:app\\Space Monkey Base Engine.exe", join(source, "Engine.cs")], scratch);
    await run([join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory((Resolve-Path app).Path, (Join-Path $PWD Base.zip))"], scratch);
    await run([...compile, "/reference:System.IO.Compression.dll", "/reference:System.IO.Compression.FileSystem.dll",
      "/resource:Base.zip,Base.zip", `/out:${destination}`, join(source, "Setup.cs")], scratch);
    return { commit, bytes: (await stat(destination)).size };
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("Use installer.ts <new setup.exe>.");
  const { commit, bytes } = await installer(process.argv[2]!);
  console.log(`Built the Windows ${process.arch} installer for ${commit} (${bytes} bytes). Nothing was installed or published.`);
}
