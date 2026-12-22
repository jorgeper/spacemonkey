import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkoutHead, copyCommit, installDependencies } from "./snapshot.ts";

// Build a private, movable Windows folder, never a copy of a configured home.
const kit = resolve(import.meta.dir, "..", "..");
const files = ["LICENSE", "package.json", "bun.lock", "src", "template", "base/package.json", "base/src", "base/skills", "base/README.md"];

export async function pack(destination: string) {
  if (process.platform !== "win32") throw new Error("Prepare the Windows folder on Windows.");
  const commit = await checkoutHead(kit);
  await mkdir(destination);
  try {
    await copyCommit(kit, destination, commit, files, "base/src/main.ts");
    await installDependencies(destination);
    await copyFile(process.execPath, join(destination, "bun.exe"));
    await writeFile(join(destination, "base.cmd"), '@echo off\r\n"%~dp0bun.exe" --no-install "%~dp0base\\src\\main.ts" %*\r\n');
    await writeFile(join(destination, "build.txt"), `${commit} windows-${process.arch}\r\n`);
    return commit;
  } catch (error) {
    await rm(destination, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("Use pack.ts <new folder>.");
  const destination = resolve(process.argv[2]!);
  console.log(`Prepared Base ${await pack(destination)} at ${destination}. Nothing was installed or published.`);
}
