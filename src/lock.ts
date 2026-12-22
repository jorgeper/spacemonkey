import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** The lock is held by a live process. */
export class LockHeldError extends Error {
  constructor(
    public path: string,
    public pid: number,
  ) {
    super(`${path} is held by pid ${pid}`);
  }
}

/**
 * A live process as the system tells it: when it started and its command line. The start is `ps`'s `lstart`
 * text on Unix and a count of seconds since 1970 on Windows; a lock only ever compares two of the same computer.
 */
export type ProcInfo = { start: string; command: string };
/** Reads a process; null when it cannot be told (gone, or the system could not be asked). */
export type ProcOf = (pid: number) => ProcInfo | null;
/**
 * How a lock's holder is checked: `procOf` reads a process, `isOurs` says whether a command line is the program
 * that takes the lock. With a check the lock also records its holder's start time, so a pid reused by another
 * process is not taken for the holder.
 */
export type LockCheck = { procOf: ProcOf; isOurs: (command: string) => boolean };

const PS_TIMEOUT_MS = 2_000;
/** PowerShell takes about a second to start, and longer on a computer that is busy. */
const POWERSHELL_TIMEOUT_MS = 10_000;

/** One `ps -o <field>= -p <pid>` (an argv array), in the C locale and UTC so every caller reads the same text. */
function psField(pid: number, field: string): string | null {
  try {
    const r = Bun.spawnSync(["/bin/ps", "-o", `${field}=`, "-p", String(pid)], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: PS_TIMEOUT_MS,
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC" },
    });
    const out = r.stdout.toString().trim();
    return r.exitCode === 0 && out !== "" ? out : null;
  } catch {
    return null;
  }
}

// Keep one stable value for this process even if the system clock changes.
const ownStart = String(Math.round((Date.now() - process.uptime() * 1000) / 1000));

/**
 * What Windows was asked about a process, as a `ProcInfo`: the first line is when it was made, in seconds
 * since 1970, and the rest is its command line (empty when Windows does not show it). Null when it said nothing.
 */
export function windowsProcFrom(said: string): ProcInfo | null {
  const [first = "", ...rest] = said.trim().split(/\r?\n/);
  return /^\d+$/.test(first.trim()) ? { start: first.trim(), command: rest.join(" ").trim() } : null;
}

/** Windows has no /bin/ps: another process is read through PowerShell, which knows when it was made and how. */
function windowsProc(pid: number): ProcInfo | null {
  const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { [Console]::Out.WriteLine([Math]::Round(([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() / 1000)); [Console]::Out.WriteLine($p.CommandLine) }`;
  try {
    const r = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: POWERSHELL_TIMEOUT_MS,
      windowsHide: true,
    });
    return r.exitCode === 0 ? windowsProcFrom(r.stdout.toString()) : null;
  } catch {
    return null;
  }
}

/** Reads a process as the system tells it. This process is known without asking, the same on every read. */
export const systemProc: ProcOf = (pid) => {
  if (process.platform === "win32") {
    return pid === process.pid ? { start: ownStart, command: process.argv.join(" ") } : windowsProc(pid);
  }
  const start = psField(pid, "lstart");
  const command = start === null ? null : psField(pid, "command");
  return start === null || command === null ? null : { start: start.replace(/\s+/g, " "), command };
};

/** The check a core's lock uses: its holder is the core when its command line ends in `serve`. */
export const CORE_LOCK: LockCheck = { procOf: systemProc, isOurs: (command) => /\sserve(\s|$)/.test(command) };

const errno = (e: unknown) => (e as NodeJS.ErrnoException).code;
const unique = (path: string, what: string) => `${path}.${process.pid}.${randomBytes(4).toString("hex")}.${what}`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errno(e) === "EPERM";
  }
}

/**
 * The lock file's inode, pid (null when empty or not a pid) and holder's start time (null in a lock from before
 * start times were recorded), read through one descriptor; null when absent.
 */
function readLock(path: string): { ino: number; pid: number | null; start: string | null } | null {
  let fd: number;
  for (let attempt = 0; ; attempt++) {
    try {
      fd = openSync(path, "r");
      break;
    } catch (e) {
      if (errno(e) === "ENOENT") return null;
      // On Windows a competing release can leave a file pending deletion for a
      // moment. Retry the open, but never treat a denied read as a stale lock.
      if (process.platform !== "win32" || errno(e) !== "EPERM" || attempt >= 5) throw e;
      Bun.sleepSync(2 ** attempt);
    }
  }
  try {
    const ino = fstatSync(fd).ino;
    const [first = "", second = ""] = readFileSync(fd, "utf8").trim().split("\n");
    const pid = /^\d+$/.test(first.trim()) && Number(first) > 0 ? Number(first) : null;
    const start = second.trim() === "" ? null : second.trim();
    return { ino, pid, start };
  } finally {
    closeSync(fd);
  }
}

/** `ps lstart` can shift by a second between reads: start times this close are the same process. */
const START_TOLERANCE_MS = 1_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** An `lstart` text ("Thu Nov 19 09:00:00 2026", read in UTC) as ms; null when it is not one. */
function startMs(s: string): number | null {
  const m = /^\w{3} (\w{3}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})$/.exec(s.trim().replace(/\s+/g, " "));
  const month = m === null ? -1 : MONTHS.indexOf(m[1]!);
  if (m === null || month < 0) return null;
  return Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
}

/**
 * On Windows a start time is a count of seconds. A process works its own out from its clock and Windows gives
 * another's from when it was made: the two are rounded apart and a moment apart, never more than this.
 */
const SECONDS_TOLERANCE = 2;

/**
 * Whether two start times are the same process's: within `START_TOLERANCE_MS` (or `SECONDS_TOLERANCE`, for
 * counts of seconds), or the same text when unparsed.
 */
function sameStart(a: string, b: string): boolean {
  if (/^\d+$/.test(a.trim()) && /^\d+$/.test(b.trim())) return Math.abs(Number(a) - Number(b)) <= SECONDS_TOLERANCE;
  const [x, y] = [startMs(a), startMs(b)];
  return x === null || y === null ? a.trim() === b.trim() : Math.abs(x - y) <= START_TOLERANCE_MS;
}

/**
 * The holder of a lock read as `cur`, or null when there is none. The rule:
 * - a dead pid, or one with no pid, holds nothing;
 * - with a recorded start time, a live pid whose start time matches (see `sameStart`) holds it, whatever its
 *   command; only another start time (the pid was reused) makes the lock stale;
 * - a pid that cannot be read holds it (never taken on a guess);
 * - a lock from before start times (a pid alone) is held while the pid lives and runs the program. It is
 *   stale when it names this very process, which did not write it, or a process that is read and runs
 *   something else (the pid was reused, say after a reboot).
 * `verified` only when the process is the one that wrote the lock, by its start time, and the system confirms
 * it runs the program (`isOurs`): what may be called "the core", and the only process that is ever stopped
 * for it. A pid alone never shows that: another program of the same kind may have been given the number.
 */
function holderOf(cur: { pid: number | null; start: string | null }, check?: LockCheck): { pid: number; verified: boolean } | null {
  if (cur.pid === null || !alive(cur.pid)) return null;
  if (check === undefined) return { pid: cur.pid, verified: false };
  if (cur.start === null && cur.pid === process.pid) return null;
  const info = check.procOf(cur.pid);
  if (info === null) return { pid: cur.pid, verified: false };
  if (cur.start === null) return check.isOurs(info.command) ? { pid: cur.pid, verified: false } : null;
  if (!sameStart(info.start, cur.start)) return null;
  return { pid: cur.pid, verified: check.isOurs(info.command) };
}

/** Publishes our pid (and start time) at `path` atomically: the file appears whole or not at all. False when `path` exists. */
function tryLink(path: string, start: string | null): boolean {
  const tmp = unique(path, "new");
  writeFileSync(tmp, start === null ? String(process.pid) : `${process.pid}\n${start}`, { mode: 0o600 });
  try {
    linkSync(tmp, path);
    return true;
  } catch (e) {
    if (errno(e) === "EEXIST") return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Every removal of the lock file (taking over a stale one, or releasing our own) is done holding the right to
 * remove that very file: the break file `<path>.break.<inode>.<n>`, published whole with `link`, so only one
 * process can create it. Holding it, the lock is re-read and removed only if it is still that inode and still
 * judged removable. Only the holder of an inode's break file removes that inode, so the lock cannot change between
 * that re-read and the removal: two processes never both remove, and a fresh lock is never removed for a stale one.
 *
 * A break file is never taken from a live process, however long it holds it: it is abandoned only when its
 * writer died, by the lock's own rule (`holderOf`: a dead pid, or a reused one per its start time), not by its
 * age, so a slow holder (asleep, stopped, waiting on the system) is not overtaken. An abandoned one is not removed (that
 * removal would race exactly as a stale lock's did); the next number is used instead. The abandoned ones are
 * cleared once the lock file they guarded is removed: after that no break holder for it can find it again.
 */
const BREAK_TRIES = 100;

/**
 * Runs `remove` holding the right to remove the lock file whose inode is `ino`; `remove` says whether it did.
 * False when a live process holds that right now (try again later).
 */
function withBreak(path: string, ino: number, start: string | null, check: LockCheck | undefined, remove: () => boolean): boolean {
  const name = (n: number) => `${path}.break.${ino}.${n}`;
  for (let n = 0; n < BREAK_TRIES; n++) {
    if (!tryLink(name(n), start)) {
      const cur = readLock(name(n));
      if (cur === null) return false; // released meanwhile
      if (cur.pid !== null && holderOf(cur, check) !== null) return false; // a live process is at it
      continue; // abandoned by a process that died holding it
    }
    try {
      if (remove()) for (let k = 0; k < n; k++) rmSync(name(k), { force: true });
    } finally {
      rmSync(name(n), { force: true });
    }
    return true;
  }
  return false;
}

/** Removes the lock file if it is still inode `ino` and `removable` says so of what it holds now. Only under `withBreak`. */
function removeIf(path: string, ino: number, removable: (cur: { pid: number | null; start: string | null }) => boolean): boolean {
  const cur = readLock(path);
  if (cur === null || cur.ino !== ino || !removable(cur)) return false;
  try {
    unlinkSync(path);
    return true;
  } catch (e) {
    if (errno(e) === "ENOENT") return false;
    throw e;
  }
}

/**
 * Takes the lock file at `path` for this process, replacing one left by a dead process (or, with `check`, by a
 * process whose pid was reused: see `holderOf`). Throws `LockHeldError` when a live holder has it. An empty or
 * unreadable file is treated as being written and re-read for up to `settleMs`; only after that is it replaced.
 */
export function acquireLock(path: string, opts: { settleMs?: number; check?: LockCheck } = {}): void {
  const settleMs = opts.settleMs ?? 1000;
  mkdirSync(dirname(path), { recursive: true });
  const start = opts.check === undefined ? null : (opts.check.procOf(process.pid)?.start ?? null);
  let unreadable = null as { ino: number; since: number } | null;
  for (let i = 0; i < 10_000; i++) {
    if (tryLink(path, start)) return;
    const cur = readLock(path);
    if (cur === null) continue; // removed meanwhile: try again
    if (cur.pid === null) {
      if (unreadable?.ino !== cur.ino) unreadable = { ino: cur.ino, since: Date.now() };
      if (Date.now() - unreadable.since < settleMs) {
        Bun.sleepSync(20);
        continue;
      }
    } else if (holderOf(cur, opts.check) !== null) throw new LockHeldError(path, cur.pid);
    // Stale (or empty past `settleMs`): removed only if it still is, once we hold the right to remove it.
    const stale = (now: { pid: number | null; start: string | null }) => now.pid === null || holderOf(now, opts.check) === null;
    if (!withBreak(path, cur.ino, start, opts.check, () => removeIf(path, cur.ino, stale))) Bun.sleepSync(5);
  }
  throw new Error(`could not take the lock ${path}`);
}

/**
 * The live holder of the lock at `path` (see `holderOf`: `verified` when `check` confirmed it is the program), or
 * null (none, empty, left by a dead process, or a reused pid). Only reads.
 */
export function lockHolder(path: string, check?: LockCheck): { pid: number; verified: boolean } | null {
  const cur = readLock(path);
  return cur === null ? null : holderOf(cur, check);
}

/**
 * Removes the lock file if it holds this process's pid; leaves anyone else's alone. Waits (up to about ten
 * seconds) while another process holds the right to remove it, judging it; after that it is left, to be found
 * stale once this process has ended.
 */
export function releaseLock(path: string): void {
  for (let i = 0; i < 2_000; i++) {
    const cur = readLock(path);
    if (cur === null || cur.pid !== process.pid) return;
    if (withBreak(path, cur.ino, null, undefined, () => removeIf(path, cur.ino, (now) => now.pid === process.pid))) return;
    Bun.sleepSync(5);
  }
}
