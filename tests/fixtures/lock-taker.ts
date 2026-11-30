// Usage: bun lock-taker.ts <lock path> <start at ms> <hold ms>
// Waits until <start at>, tries the lock, prints "got" or "held <pid>", holds it for <hold ms>, releases it.
import { acquireLock, LockHeldError, releaseLock } from "../../src/lock.ts";

const [path, startAt, holdMs] = [process.argv[2]!, Number(process.argv[3]), Number(process.argv[4])];
while (Date.now() < startAt) {
  // spin so every taker starts together
}
try {
  acquireLock(path);
} catch (e) {
  if (e instanceof LockHeldError) {
    console.log(`held ${e.pid}`);
    process.exit(0);
  }
  throw e;
}
console.log("got");
await Bun.sleep(holdMs);
releaseLock(path);
