import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { acquireLock, CORE_LOCK, type LockCheck, LockHeldError, lockHolder, type ProcInfo, systemProc, releaseLock, windowsProcFrom } from "../src/lock.ts";
import { tmpHome } from "./helpers.ts";

// The parent is a live process other than this one on both Windows and Unix.
const LIVE_PID = process.ppid;
const DEAD_PID = "99999999";
const lockIn = () => {
  const p = join(tmpHome(), "state", "core.lock");
  mkdirSync(join(p, ".."), { recursive: true });
  return p;
};
const read = (p: string) => readFileSync(p, "utf8");

test("takes a free lock with this pid, leaving no temp files", () => {
  const p = lockIn();
  acquireLock(p);
  expect(read(p)).toBe(String(process.pid));
  expect(readdirSync(join(p, ".."))).toEqual(["core.lock"]);
});

test("a lock held by a live process throws LockHeldError with its pid", () => {
  const p = lockIn();
  acquireLock(p);
  let err: unknown;
  try {
    acquireLock(p);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(LockHeldError);
  expect((err as LockHeldError).pid).toBe(process.pid);
  expect(read(p)).toBe(String(process.pid));
});

test("a lock left by a dead process is replaced", () => {
  const p = lockIn();
  acquireLock(p);
  writeFileSync(p, DEAD_PID);
  acquireLock(p);
  expect(read(p)).toBe(String(process.pid));
  expect(readdirSync(join(p, ".."))).toEqual(["core.lock"]);
});

test("an empty lock file is waited on, not treated as stale at once", () => {
  const p = lockIn();
  acquireLock(p);
  writeFileSync(p, "");
  const t0 = Date.now();
  acquireLock(p, { settleMs: 200 });
  expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
  expect(read(p)).toBe(String(process.pid));
});

test("release removes only a lock holding this pid", () => {
  const p = lockIn();
  acquireLock(p);
  writeFileSync(p, String(LIVE_PID)); // someone else's lock
  releaseLock(p);
  expect(read(p)).toBe(String(LIVE_PID));
  writeFileSync(p, String(process.pid));
  releaseLock(p);
  expect(existsSync(p)).toBe(false);
  releaseLock(p); // absent: nothing to do
});

test("many processes racing over a stale lock: exactly one takes it", async () => {
  const p = lockIn();
  acquireLock(p);
  writeFileSync(p, DEAD_PID);
  const fixture = resolve(import.meta.dir, "fixtures", "lock-taker.ts");
  const startAt = Date.now() + 800;
  const procs = Array.from({ length: 8 }, () =>
    Bun.spawn(["bun", fixture, p, String(startAt), "1500"], { stdout: "pipe", stderr: "pipe" }),
  );
  try {
    const outs = await Promise.all(procs.map(async (q) => (await new Response(q.stdout).text()).trim()));
    const codes = await Promise.all(procs.map((q) => q.exited));
    expect(codes.every((c) => c === 0)).toBe(true);
    const winners = outs.filter((o) => o === "got");
    expect(winners).toHaveLength(1);
    const winnerPid = procs[outs.indexOf("got")]!.pid;
    for (const o of outs.filter((o) => o !== "got")) expect(o).toBe(`held ${winnerPid}`);
    expect(existsSync(p)).toBe(false); // the winner released it
  } finally {
    for (const q of procs) if (q.exitCode === null) q.kill("SIGKILL");
  }
}, 15_000);

test("eight processes racing over a stale lock, 40 rounds: never two holders at once", async () => {
  const dir = join(tmpHome(), "race");
  mkdirSync(dir, { recursive: true });
  const ROUNDS = 40;
  for (let r = 0; r < ROUNDS; r++) writeFileSync(join(dir, `lock-${r}`), DEAD_PID);
  const fixture = resolve(import.meta.dir, "fixtures", "lock-racer.ts");
  const firstAt = Date.now() + 1000;
  const procs = Array.from({ length: 8 }, () =>
    Bun.spawn(["bun", fixture, dir, String(ROUNDS), String(firstAt), "120", "30"], { stdout: "pipe", stderr: "pipe" }),
  );
  try {
    const outs = await Promise.all(procs.map(async (q) => (await new Response(q.stdout).text()).trim()));
    const errs = await Promise.all(procs.map(async (q) => (await new Response(q.stderr).text()).trim()));
    expect(errs.filter((e) => e !== "")).toEqual([]);
    expect(await Promise.all(procs.map((q) => q.exited))).toEqual(procs.map(() => 0));
    const holds: [number, number][][] = Array.from({ length: ROUNDS }, () => []);
    for (const line of outs.flatMap((o) => o.split("\n"))) {
      const m = /^(\d+) (?:held|got (\d+) (\d+))$/.exec(line);
      expect(m).not.toBeNull();
      if (m![2] !== undefined) holds[Number(m![1])]!.push([Number(m![2]), Number(m![3])]);
    }
    const overlapping: number[] = [];
    holds.forEach((h, r) => {
      expect(h.length).toBeGreaterThanOrEqual(1); // a stale lock is always taken
      h.sort((x, y) => x[0] - y[0]);
      if (h.some(([from], i) => i > 0 && from < h[i - 1]![1])) overlapping.push(r);
    });
    expect(overlapping).toEqual([]);
    expect(readdirSync(dir)).toEqual([]); // every lock released, no temp or break file left
  } finally {
    for (const q of procs) if (q.exitCode === null) q.kill("SIGKILL");
  }
}, 30_000);

test("lockHolder names the live process holding the lock, and nothing for a missing, empty or dead one", () => {
  const p = lockIn();
  expect(lockHolder(p)).toBeNull();
  acquireLock(p);
  expect(lockHolder(p)).toEqual({ pid: process.pid, verified: false }); // no check given: alive, not confirmed
  writeFileSync(p, DEAD_PID);
  expect(lockHolder(p)).toBeNull();
  writeFileSync(p, "");
  expect(lockHolder(p)).toBeNull();
  // Only read: the file is left as it is.
  expect(read(p)).toBe("");
});

// --- the holder's start time and command (ps, injected) ---

const START = "Thu Nov 19 09:00:00 2026";
/** A check whose `ps` says each pid in `procs` started at that time with that command; others cannot be read. */
function check(procs: Record<number, ProcInfo>, asked: number[] = []): LockCheck {
  return {
    procOf: (pid) => {
      asked.push(pid);
      return procs[pid] ?? null;
    },
    isOurs: CORE_LOCK.isOurs,
  };
}
const core = (start = START): ProcInfo => ({ start, command: "/opt/bun/bin/bun /code/photos/src/main.ts serve" });

test("with a check, the lock records the holder's start time next to its pid", () => {
  const p = lockIn();
  acquireLock(p, { check: check({ [process.pid]: core() }) });
  expect(read(p)).toBe(`${process.pid}\n${START}`);
  expect(lockHolder(p, check({ [process.pid]: core() }))).toEqual({ pid: process.pid, verified: true });
});

test("a live pid that started at another time is a stale lock: taken over", () => {
  const p = lockIn();
  writeFileSync(p, `${LIVE_PID}\n${START}`); // live pid, different start time
  const reused = check({ [LIVE_PID]: core("Mon Nov 16 08:00:00 2026"), [process.pid]: core() });
  expect(lockHolder(p, reused)).toBeNull();
  acquireLock(p, { check: reused });
  expect(read(p)).toBe(`${process.pid}\n${START}`);
  // Two seconds apart is another process.
  writeFileSync(p, `${LIVE_PID}\n${START}`);
  acquireLock(p, { check: check({ [LIVE_PID]: core("Thu Nov 19 09:00:02 2026"), [process.pid]: core() }) });
  expect(read(p)).toBe(`${process.pid}\n${START}`);
});

test("the same start time is held whatever the command", () => {
  const p = lockIn();
  writeFileSync(p, `${LIVE_PID}\n${START}`);
  const other = check({ [LIVE_PID]: { start: START, command: "/usr/bin/vim notes.txt" }, [process.pid]: core() });
  expect(lockHolder(p, other)).toEqual({ pid: LIVE_PID, verified: false }); // held, but not confirmed as the core
  expect(() => acquireLock(p, { check: other })).toThrow(LockHeldError);
  expect(read(p)).toBe(`${LIVE_PID}\n${START}`);
  // ps lstart can shift by a second: still the same process.
  const shifted = check({ [LIVE_PID]: core("Thu Nov 19 09:00:01 2026") });
  expect(lockHolder(p, shifted)).toEqual({ pid: LIVE_PID, verified: true });
  expect(() => acquireLock(p, { check: shifted })).toThrow(LockHeldError);
});

test("a lock from before start times naming this very process was not written by it (a pid reused after a reboot): taken", () => {
  const p = lockIn();
  writeFileSync(p, String(process.pid));
  const c = check({ [process.pid]: core() });
  expect(lockHolder(p, c)).toBeNull();
  acquireLock(p, { check: c });
  expect(read(p)).toBe(`${process.pid}\n${START}`);
});

test("the same start time and the core's command: held. A pid ps cannot read is held too (never taken on a guess)", () => {
  const p = lockIn();
  writeFileSync(p, `${LIVE_PID}\n${START}`);
  const same = check({ [LIVE_PID]: core() });
  expect(lockHolder(p, same)).toEqual({ pid: LIVE_PID, verified: true });
  expect(() => acquireLock(p, { check: same })).toThrow(LockHeldError);
  const unreadable = check({});
  expect(lockHolder(p, unreadable)).toEqual({ pid: LIVE_PID, verified: false });
  expect(() => acquireLock(p, { check: unreadable })).toThrow(LockHeldError);
  expect(read(p)).toBe(`${LIVE_PID}\n${START}`);
});

test("a lock from before start times (a pid alone) is held while the pid runs the program, and never shown to be the core", () => {
  const p = lockIn();
  writeFileSync(p, String(LIVE_PID));
  // The program, as far as its command says: held, so no second core starts beside it. But nothing shows it
  // is the process that wrote the lock, so it is never the one that may be stopped.
  expect(lockHolder(p, check({ [LIVE_PID]: core() }))).toEqual({ pid: LIVE_PID, verified: false });
  expect(() => acquireLock(p, { check: check({ [LIVE_PID]: core() }) })).toThrow(LockHeldError);
  // A process that cannot be read: held, never taken on a guess.
  expect(lockHolder(p, check({}))).toEqual({ pid: LIVE_PID, verified: false });
  expect(read(p)).toBe(String(LIVE_PID));
  // Some other program has the number now: the lock is stale, and taken over.
  const other = check({ [LIVE_PID]: { start: START, command: "/sbin/launchd" }, [process.pid]: core() });
  expect(lockHolder(p, other)).toBeNull();
  acquireLock(p, { check: other });
  expect(read(p)).toBe(`${process.pid}\n${START}`);
});

test("the core's command ends in serve, run by bun or directly", () => {
  expect(CORE_LOCK.isOurs("/opt/bun/bin/bun /code/photos/src/main.ts serve")).toBe(true);
  expect(CORE_LOCK.isOurs("/code/photos/bin/photos serve --as ada")).toBe(true);
  expect(CORE_LOCK.isOurs("/code/photos/bin/photos note list")).toBe(false);
});

// --- start times as Windows gives them: a count of seconds ---

test("what Windows says of a process is read as when it was made and its command line", () => {
  expect(windowsProcFrom('1797965775\r\n"C:\\Tools\\bun.exe" "C:\\Users\\ada\\.photos\\app\\src\\main.ts" serve\r\n')).toEqual({
    start: "1797965775",
    command: '"C:\\Tools\\bun.exe" "C:\\Users\\ada\\.photos\\app\\src\\main.ts" serve',
  });
  // A process whose command line Windows does not show is still read: it is some program, not the core.
  expect(windowsProcFrom("1797965775\r\n\r\n")).toEqual({ start: "1797965775", command: "" });
  // Gone, or nothing said.
  expect(windowsProcFrom("")).toBeNull();
  expect(windowsProcFrom("Get-CimInstance : Access denied")).toBeNull();
});

test("start times counted in seconds are the same process within two seconds, and another one beyond", () => {
  const p = lockIn();
  writeFileSync(p, `${LIVE_PID}\n1797965775`);
  expect(lockHolder(p, check({ [LIVE_PID]: core("1797965775") }))).toEqual({ pid: LIVE_PID, verified: true });
  // The core works its own start out from its clock, and the system says when it was made: a moment apart.
  expect(lockHolder(p, check({ [LIVE_PID]: core("1797965774") }))).toEqual({ pid: LIVE_PID, verified: true });
  expect(lockHolder(p, check({ [LIVE_PID]: core("1797965777") }))).toEqual({ pid: LIVE_PID, verified: true });
  // The number went to a program that started later: the lock is stale, and taken over.
  const reused = check({ [LIVE_PID]: { start: "1797969999", command: "C:\\Windows\\notepad.exe" }, [process.pid]: core("1797970000") });
  expect(lockHolder(p, reused)).toBeNull();
  acquireLock(p, { check: reused });
  expect(read(p)).toBe(`${process.pid}\n1797970000`);
});

test("another live process is read, on every system: when it started and what it runs", () => {
  const info = systemProc(LIVE_PID);
  expect(info).not.toBeNull();
  expect(info!.start).not.toBe("");
  // The same process read twice started at the same time.
  expect(systemProc(LIVE_PID)!.start).toBe(info!.start);
  // A lock that names it with another start time is nobody's.
  const p = lockIn();
  writeFileSync(p, `${LIVE_PID}\n${process.platform === "win32" ? "1000000000" : "Mon Nov 16 08:00:00 2026"}`);
  expect(lockHolder(p, CORE_LOCK)).toBeNull();
}, 30_000);
