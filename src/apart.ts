// Starting a program on Windows so that it goes on when the terminal it was started from is closed. A terminal
// may keep all that is started in it in a job object, which Windows ends as a whole when the terminal closes:
// `detached` does not take a program out of one, and a job may let nothing leave. A program that Windows' own
// WMI service starts was never in it. No administrator rights are needed, and nothing is registered.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** What the starter is asked to run, and until when (ms since 1970) it may still do so. */
export type Asked = { argv: string[]; cwd: string; logFile: string; until: number };
/** What the starter did: the process id of what it started, or why there is none. */
export type Answer = { pid: number } | { why: string };

/** How long Windows is given to run the starter: a busy computer takes a few seconds to start two programs. */
const START_MS = 15_000;
/** The starter was just in time when it looked: how much longer its answer is waited for. */
const ANSWER_MS = 3_000;

// Read when the kit is: installing moves the folder this code is in before it starts the app.
const STARTER = process.platform === "win32" ? readFileSync(join(import.meta.dir, "apart-start.ts"), "utf8") : "";

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/** Whether a process is in a job object of any kind; null when Windows could not be asked. */
export function inJob(pid: number): boolean | null {
  try {
    const { symbols: windows, close } = dlopen("kernel32.dll", {
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
      IsProcessInJob: { args: [FFIType.u64, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    });
    try {
      const handle = windows.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
      if (handle === 0n) return null;
      const said = new Int32Array(1);
      const asked = windows.IsProcessInJob(handle, 0n, ptr(said));
      windows.CloseHandle(handle);
      return asked === 0 ? null : said[0] !== 0;
    } finally {
      close();
    }
  } catch {
    return null;
  }
}

/**
 * Asks WMI to run a command line with no console, so that no window can show. What it is asked is read from
 * standard input, since the environment may hold a secret and a command line is there for others to read.
 */
const CREATE = [
  "$ErrorActionPreference = 'Stop'",
  "try { $asked = [Console]::In.ReadToEnd() | ConvertFrom-Json",
  "$how = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ CreateFlags = [uint32]8; ShowWindow = [uint16]0; EnvironmentVariables = [string[]]$asked.env }",
  "$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $asked.command; CurrentDirectory = $asked.cwd; ProcessStartupInformation = $how }",
  "if ($made.ReturnValue -ne 0) { throw ('Windows answered ' + $made.ReturnValue) }",
  "exit 0 } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
].join("; ");

/** JSON in plain ASCII, which reads the same in whatever code page PowerShell takes its input to be. */
const ascii = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** Starts `argv` outside any job this process is in, what it says appended to `logFile`. */
export function startApart(bun: string, argv: string[], cwd: string, logFile: string, env: Record<string, string | undefined>): Answer {
  const beside = dirname(logFile);
  const folder = mkdtempSync(join(beside, "starting-"));
  try {
    const until = Date.now() + START_MS;
    writeFileSync(join(folder, "asked.json"), JSON.stringify({ argv, cwd, logFile, until } satisfies Asked));
    const starter = join(folder, "start.ts");
    writeFileSync(starter, STARTER);
    const asked = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", CREATE], {
      stdin: Buffer.from(
        ascii({
          command: `"${bun}" --no-env-file "${starter}" "${folder}"`,
          cwd: beside,
          env: Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value}`])),
        }),
      ),
      stdout: "ignore",
      stderr: "pipe",
      timeout: START_MS,
      windowsHide: true,
    });
    if (asked.exitCode !== 0) return { why: asked.stderr.toString().trim().split(/\r?\n/)[0] || "Windows did not answer" };
    const answer = join(folder, "answer.json");
    while (!existsSync(answer)) {
      if (Date.now() >= until + ANSWER_MS) return { why: "it took too long" };
      Bun.sleepSync(25);
    }
    return JSON.parse(readFileSync(answer, "utf8")) as Answer;
  } catch (e) {
    return { why: e instanceof Error ? e.message : String(e) };
  } finally {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // The starter still has it open. What it holds is no secret, and what was started is started.
    }
  }
}
