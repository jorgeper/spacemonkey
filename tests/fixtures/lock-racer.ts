// Usage: bun lock-racer.ts <dir> <rounds> <first at ms> <round ms> <hold ms>
// For each round r, at <first at> + r * <round ms>, tries the lock <dir>/lock-<r>. When it gets it, holds it for
// <hold ms> and releases it, printing "<r> got <from> <to>" (Date.now() just after taking it and just before
// releasing it); otherwise prints "<r> held".
import { join } from "node:path";
import { acquireLock, LockHeldError, releaseLock } from "../../src/lock.ts";

const [dir, rounds, firstAt, roundMs, holdMs] = [
  process.argv[2]!,
  Number(process.argv[3]),
  Number(process.argv[4]),
  Number(process.argv[5]),
  Number(process.argv[6]),
];
const lines: string[] = [];
for (let r = 0; r < rounds; r++) {
  const at = firstAt + r * roundMs;
  if (at - Date.now() > 5) await Bun.sleep(at - Date.now() - 5);
  while (Date.now() < at) {
    // spin so every racer starts together
  }
  const path = join(dir, `lock-${r}`);
  try {
    acquireLock(path);
  } catch (e) {
    if (!(e instanceof LockHeldError)) throw e;
    lines.push(`${r} held`);
    continue;
  }
  const from = Date.now();
  await Bun.sleep(holdMs);
  const to = Date.now();
  releaseLock(path);
  lines.push(`${r} got ${from} ${to}`);
}
console.log(lines.join("\n"));
