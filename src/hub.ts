import type { Caller, Match, To } from "./methods.ts";

type Subscription = { caller: Caller; send: (event: object) => void; ended?: () => void };

/**
 * The open connections. A listener that throws is dropped (its `ended` called) and the others still get the
 * event. `personOf` says whose events a caller's connections hear, as a person's id.
 */
export class Hub {
  private readonly subs = new Set<Subscription>();
  private readonly byRemover = new WeakMap<() => void, Subscription>();

  constructor(private readonly personOf: (caller: Caller) => string | null = (c) => (c.kind === "person" ? c.person.id : null)) {}

  /** Adds a listener for `caller`; `ended` is called if the hub ends it. Returns what removes it. */
  subscribe(caller: Caller, send: (event: object) => void, ended?: () => void): () => void {
    const sub: Subscription = { caller, send, ended };
    this.subs.add(sub);
    const remove = () => void this.subs.delete(sub);
    this.byRemover.set(remove, sub);
    return remove;
  }

  /** `event` to the one listener `unsubscribe` was given for. */
  sendTo(unsubscribe: () => void, event: object): void {
    const sub = this.byRemover.get(unsubscribe);
    if (sub === undefined || !this.subs.has(sub)) return;
    try {
      sub.send(event);
    } catch {
      this.drop(sub);
    }
  }

  /** `event` to everyone listening, or with `to` to that person's connections only. */
  send(event: object, to?: To): void {
    for (const sub of [...this.subs]) {
      if (to !== undefined && this.personOf(sub.caller) !== to.person) continue;
      if (!this.subs.has(sub)) continue; // ended while this event was going out
      try {
        sub.send(event);
      } catch {
        this.drop(sub);
      }
    }
  }

  /** Ends the listeners whose caller `match` picks. */
  end(match: Match): void {
    for (const sub of [...this.subs]) if (match(sub.caller)) this.drop(sub);
  }

  /** Ends every listener. */
  closeAll(): void {
    for (const sub of [...this.subs]) this.drop(sub);
  }

  private drop(sub: Subscription): void {
    if (!this.subs.delete(sub)) return;
    try {
      sub.ended?.();
    } catch {
      // the connection is gone either way
    }
  }
}
