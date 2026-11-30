import type { Caller, To } from "./methods.ts";

type Subscription = { caller: Caller; send: (event: object) => void; ended?: () => void };

/** The open connections. A listener that throws is dropped (its `ended` called) and the others still get the event. */
export class Hub {
  private readonly subs = new Set<Subscription>();

  /** Adds a listener for `caller`; `ended` is called if the hub ends it. Returns what removes it. */
  subscribe(caller: Caller, send: (event: object) => void, ended?: () => void): () => void {
    const sub: Subscription = { caller, send, ended };
    this.subs.add(sub);
    return () => void this.subs.delete(sub);
  }

  /** `event` to everyone listening, or with `to` to that person's connections only. */
  send(event: object, to?: To): void {
    for (const sub of [...this.subs]) {
      if (to !== undefined && !(sub.caller.kind === "person" && sub.caller.person.id === to.person)) continue;
      if (!this.subs.has(sub)) continue; // ended while this event was going out
      try {
        sub.send(event);
      } catch {
        this.end(sub);
      }
    }
  }

  /** Ends every listener. */
  closeAll(): void {
    for (const sub of [...this.subs]) this.end(sub);
  }

  private end(sub: Subscription): void {
    if (!this.subs.delete(sub)) return;
    try {
      sub.ended?.();
    } catch {
      // the connection is gone either way
    }
  }
}
