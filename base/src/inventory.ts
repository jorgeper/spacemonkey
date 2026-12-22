import { resolve } from "node:path";
import { z } from "zod";
import { method, RpcError } from "../../src/index.ts";
import { locations } from "./locations.ts";
import { Installation, InstallationId, readRegistry } from "./registry.ts";
import { releaseReads } from "./releases.ts";
import { sources } from "./source.ts";

const Summary = Installation.pick({ id: true, name: true, snapshot: true, runtime: true, sourceOnly: true }).strip();
const Finding = z.object({
  id: InstallationId,
  code: z.enum(["missing", "conflict", "mismatch", "unhealthy"]),
  message: z.string(),
});
type Finding = z.infer<typeof Finding>;

function folderKey(folder: string): string {
  const path = resolve(folder).normalize();
  return process.platform === "linux" ? path : path.toLowerCase();
}

export function diagnostics(rows: Installation[]): Finding[] {
  const findings: Finding[] = [];
  const claims = new Map<string, { id: string; field: string }>();
  for (const row of rows) {
    const { id, source, snapshot, runtime } = row;
    function report(code: Finding["code"], message: string) {
      findings.push({ id, code, message });
    }
    function claim(field: string, key: string) {
      const other = claims.get(key);
      if (!other) claims.set(key, { id, field });
      else if (field !== "source" || other.field !== "source") {
        report("conflict", `${field} conflicts with ${other.id}'s ${other.field}.`);
      }
    }
    if (row.sourceOnly && source && !snapshot && !row.home && !row.corePort && !row.pagePort && !row.origin) {
      claim("source", folderKey(source.folder));
      continue;
    }
    for (const [label, value] of Object.entries({
      "Installed snapshot": snapshot, "Persistent home": row.home,
      Startup: row.startup, "Core port": row.corePort, "Page port": row.pagePort, Network: row.network,
      "Last runtime observation": runtime, "Backup inventory": row.backups,
    })) {
      if (value === null) report("missing", `${label} is not recorded.`);
    }
    if (source) {
      claim("source", folderKey(source.folder));
      if (!source.declaredVersion) report("missing", "Source version is not recorded.");
    } else if (snapshot?.kind !== "preview" && !row.repository) {
      report("missing", "Source checkout is not recorded.");
    }
    if (snapshot) {
      claim("snapshot", folderKey(snapshot.folder));
      for (const field of ["kind", "version", "commit"] as const) {
        if (field === "commit" && snapshot.kind === "preview") continue;
        if (!snapshot[field]) report("missing", `Snapshot ${field} is not recorded.`);
      }
    }
    if (row.home) claim("home", folderKey(row.home));
    if (row.backupFolder) claim("backup folder", folderKey(row.backupFolder));
    if (row.corePort) claim("core port", `port:${row.corePort}`);
    if (row.pagePort) claim("page port", `port:${row.pagePort}`);
    if (row.origin) {
      claim("HTTPS origin", new URL(row.origin).origin);
      if (row.network === "local") report("mismatch", "A local-only installation has an HTTPS route.");
    } else if (row.network && row.network !== "local") {
      report("missing", "HTTPS origin is not recorded.");
    }
    if (runtime?.state === "running") {
      for (const field of ["version", "commit", "health"] as const) {
        if (field === "commit" && snapshot?.kind === "preview") continue;
        if (!runtime[field]) report("missing", `Last running ${field} is not recorded.`);
      }
      if (runtime.health === "unhealthy") report("unhealthy", "The last health check failed.");
      if (snapshot?.version && runtime.version && snapshot.version !== runtime.version) {
        report("mismatch", "Last running version differs from the snapshot.");
      }
      if (snapshot?.commit && runtime.commit && !snapshot.commit.startsWith(runtime.commit) && !runtime.commit.startsWith(snapshot.commit)) {
        report("mismatch", "Last running commit differs from the snapshot.");
      }
    } else if (runtime && (runtime.version || runtime.commit || runtime.health)) {
      report("mismatch", "A stopped app has running metadata.");
    }
  }
  return findings;
}

export function summary(row: z.infer<typeof Summary>): string {
  const { snapshot, runtime } = row;
  const installed = snapshot ? `${snapshot.kind ?? "unknown kind"} ${snapshot.version ?? "unknown version"}` : "unknown";
  const last = runtime ? `${runtime.state} at ${runtime.observedAt}` : "unknown";
  return `${row.id} (${row.name}) - snapshot: ${installed}; last observed: ${last}`;
}

function status(row: Installation): string {
  const { source, snapshot, runtime, backups } = row;
  return [
    summary(row),
    `Source: ${source ? `${source.folder} (declares ${source.declaredVersion ?? "unknown"})` : "unknown"}`,
    `Snapshot folder: ${snapshot?.folder ?? "unknown"}; commit: ${snapshot?.commit ?? "unknown"}`,
    ...(row.previous ? [`Rollback available: ${row.previous.version} (${row.previous.commit})`] : []),
    `Persistent home: ${row.home ?? "unknown"}`,
    `Startup: ${row.startup ?? "unknown"}`,
    `Core port: ${row.corePort ?? "unknown"}; page port: ${row.pagePort ?? "unknown"}`,
    `Network: ${row.network ?? "unknown"}; HTTPS origin: ${row.origin ?? (row.network === "local" ? "none" : "unknown")}`,
    ...(runtime?.state === "running" ? [
      `Last running version: ${runtime.version ?? "unknown"}; commit: ${runtime.commit ?? "unknown"}; health: ${runtime.health ?? "unknown"}`,
    ] : []),
    ...(row.backupFolder ? [`Backup folder: ${row.backupFolder}`] : []),
    `Recorded backups: ${backups === null ? "unknown" : backups.map((b) => `${b.id} (${b.createdAt})`).join(", ") || "none"}`,
  ].join("\n");
}

export const inventory = {
  ...releaseReads,
  ...sources,
  "app.locations": locations,
  "app.list": method({
    about: "List installations recorded on this computer.",
    output: z.array(Summary),
    run: ({ home }) => readRegistry(home),
    show: (rows: z.infer<typeof Summary>[]) => rows.map(summary).join("\n") || "No installations recorded.",
  }),
  "app.status": method({
    about: "Show one installation's recorded details, not a live check.",
    input: z.object({ id: InstallationId.describe("Installation ID from app list.") }),
    output: Installation,
    async run({ home }, { id }) {
      const row = (await readRegistry(home)).find((row) => row.id === id);
      if (!row) throw new RpcError("not_found", "No installation is recorded with that ID.");
      return row;
    },
    show: status,
  }),
  "app.diagnostics": method({
    about: "Find missing information and conflicts in the installation registry.",
    output: z.array(Finding),
    run: async ({ home }) => diagnostics(await readRegistry(home)),
    show: (rows: Finding[]) => rows.map((r) => `${r.id}: ${r.message}`).join("\n") || "No registry problems found.",
  }),
};
