import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** A log line: a message and optional fields. Fields whose key looks secret are dropped. */
export type Log = (msg: string, fields?: Record<string, unknown>) => void;

const SECRET_KEY = /token|secret|authorization|password|passphrase|key/i;
const MAX_DEPTH = 6;

/** A copy safe to log: secret-looking keys dropped, errors as `{ name, message }`, cycles and depth cut. */
function scrub(v: unknown, depth: number, path: Set<object>): unknown {
  if (v instanceof Error) return { name: v.name, message: v.message };
  if (typeof v === "bigint") return v.toString();
  if (typeof v !== "object" || v === null) return v;
  if (path.has(v)) return "[cycle]";
  if (depth >= MAX_DEPTH) return "[too deep]";
  path.add(v);
  try {
    if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1, path));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = scrub(x, depth + 1, path);
    return out;
  } finally {
    path.delete(v);
  }
}

/** Appends JSON lines `{ time, msg, ...fields }` to `file` (mode 0600). Never throws into the caller. */
export function jsonLogger(file: string): Log {
  try {
    mkdirSync(dirname(file), { recursive: true });
  } catch {
    // reported by the first failed write, which is also swallowed
  }
  return (msg, fields = {}) => {
    try {
      const { time: _time, msg: _msg, ...rest } = scrub(fields, 0, new Set()) as Record<string, unknown>;
      appendFileSync(file, `${JSON.stringify({ time: new Date().toISOString(), msg, ...rest })}\n`, { mode: 0o600 });
    } catch {
      // logging must never take the core down
    }
  };
}
