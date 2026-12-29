// Everything installing, starting and the network commands do to the computer goes through a `Sys`, so the
// tests start no program, register no task and write no command.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { inJob, startApart } from "./apart.ts";
import { systemProc, type ProcInfo } from "./lock.ts";

/** What a program that was run to its end said. */
export type Ran = { code: number; stdout: string; stderr: string };

/** A name and password written into an address (`https://ada:secret@example.net/…`), taken out: for what is shown or kept. */
export const withoutLogin = (text: string): string => text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1");

/** The first line of what a program said went wrong, with no login in it. */
export const complaint = (r: Ran): string => withoutLogin((r.stderr.trim() || r.stdout.trim()).split("\n")[0]?.trim() ?? "");

export type Sys = {
  platform: string;
  /** The bun to run an app with: the one on the PATH, which stays where it is when bun is upgraded. */
  bun: string;
  /** The folder an app's command is written in, on the PATH. Null when no command is made. */
  binDir: string | null;
  /** Runs `argv` to its end, never through a shell. A program that is not there answers with code 127. */
  run(argv: string[], opts?: { cwd?: string; env?: Record<string, string | undefined>; timeout?: number }): Ran;
  /** Starts `argv` on its own, with no window, what it says appended to `logFile`. Its process id. See `realSys` for how long it goes on. */
  spawnDetached(argv: string[], cwd: string, logFile: string, env?: Record<string, string>): number;
  alive(pid: number): boolean;
  /** What the process `pid` runs: null when it is gone, or could not be read. */
  proc(pid: number): ProcInfo | null;
  kill(pid: number): void;
  sleep(ms: number): Promise<void>;
  /** Whether nothing listens on `port` of this computer. */
  portFree(port: number): boolean;
  /** The folder the command was typed in. */
  cwd(): string;
  /** Gives a file or a folder another name, or throws as the system does when it will not. */
  rename(from: string, to: string): void;
  /** Where the program `name` is, or null. */
  which(name: string): string | null;
  /**
   * The file a shell would run for the command `name`: the first on the PATH with that name, with an ending
   * Windows runs or with none (a script for a Unix shell, which Git Bash runs by its bare name). Null when none.
   */
  command(name: string): string | null;
};

/** Whether two paths are the same place: Windows does not tell capitals from small letters. */
export const samePath = (a: string, b: string) => {
  const [x, y] = [resolve(a), resolve(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/** A path as the system knows the place, through whatever links lead there; as written when nothing is there. */
const place = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

/** Whether `path` is the folder `dir` or anywhere inside it, by whatever links either is reached. */
export const within = (dir: string, path: string): boolean => {
  const inside = relative(place(dir), place(path));
  return inside === "" || (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
};

/** Whether `home` is where the app `name` lives when nothing says otherwise: only that one gets a command and a start at sign-in. */
export const isDefaultHome = (home: string, name: string): boolean => samePath(home, join(homedir(), `.${name}`));

/** The first folder on the PATH that is the person's own and made for commands. */
function commandFolder(bun: string): string | null {
  const onPath = (process.env.PATH ?? "").split(delimiter).filter((p) => p !== "");
  const own = [join(homedir(), ".bun", "bin"), join(homedir(), ".local", "bin"), join(homedir(), "bin"), dirname(bun)];
  return own.find((dir) => existsSync(dir) && onPath.some((p) => samePath(p, dir))) ?? null;
}

/**
 * The computer itself. `home` and `name` decide whether the app gets a command. With `tied`, what is started
 * detached goes on when the terminal it was started from closes, and `tied` is handed the sentence to say when
 * that could not be had. Without it, it ends with that terminal where the terminal ends all that is in it: as
 * it should for what runs beside a core that ends there too.
 */
export function realSys(home: string, name: string, tied?: (line: string) => void): Sys {
  const bun = Bun.which("bun") ?? process.execPath;
  // Said once, however many programs a command starts.
  let told = false;
  const sayTied = (why: string) => {
    if (!told) tied?.(`Windows ends what was started here when this terminal closes: it could not be started outside it (${why}). To have it go on, stop it and start it from another terminal.`);
    told = true;
  };
  return {
    platform: process.platform,
    bun,
    binDir: isDefaultHome(home, name) ? commandFolder(bun) : null,
    run(argv, opts = {}) {
      try {
        const p = Bun.spawnSync(argv, {
          cwd: opts.cwd,
          env: { ...process.env, ...opts.env },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          timeout: opts.timeout,
          windowsHide: true,
        });
        return { code: p.exitCode ?? 1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
      } catch (e) {
        return { code: 127, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
      }
    },
    spawnDetached(argv, cwd, logFile, env = {}) {
      mkdirSync(dirname(logFile), { recursive: true });
      let why = "";
      // Not known counts as in one: starting apart does no harm where it was not needed.
      if (tied !== undefined && process.platform === "win32" && inJob(process.pid) !== false) {
        const started = startApart(bun, argv, cwd, logFile, { ...process.env, ...env });
        if ("pid" in started) {
          if (inJob(started.pid) === true) sayTied("Windows still holds it to something that can end it");
          return started.pid;
        }
        why = started.why;
      }
      const fd = openSync(logFile, "a");
      try {
        const child = spawn(argv[0]!, argv.slice(1), { cwd, env: { ...process.env, ...env }, stdio: ["ignore", fd, fd], detached: true, windowsHide: true });
        child.on("error", () => {});
        child.unref();
        if (child.pid === undefined) throw new Error(`${argv[0]} could not be run.`);
        // A job may let go of what is started in it: said only of a program that is still in one.
        if (why !== "" && inJob(child.pid) !== false) sayTied(why);
        return child.pid;
      } finally {
        closeSync(fd);
      }
    },
    proc: systemProc,
    alive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
      }
    },
    kill(pid) {
      try {
        process.kill(pid);
      } catch {
        // Gone already.
      }
    },
    sleep: (ms) => Bun.sleep(ms),
    cwd: () => process.cwd(),
    rename: (from, to) => renameSync(from, to),
    portFree(port) {
      try {
        Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
        return true;
      } catch {
        return false;
      }
    },
    command(name) {
      const endings = process.platform === "win32" ? [".cmd", ".exe", ".bat", ".com", ""] : [""];
      for (const dir of (process.env.PATH ?? "").split(delimiter).filter((p) => p !== "")) {
        for (const end of endings) {
          const file = join(dir, name + end);
          try {
            if (statSync(file).isFile()) return file;
          } catch {
            // Not in this folder.
          }
        }
      }
      return null;
    },
    which(name) {
      // Tailscale's programs are installed on Windows without all of them being put on the PATH.
      const beside = join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", `${name}.exe`);
      return Bun.which(name) ?? (process.platform === "win32" && name.startsWith("tailscale") && existsSync(beside) ? beside : null);
    },
  };
}
