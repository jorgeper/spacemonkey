import { randomBytes } from "node:crypto";
import { z } from "zod";
import { type Ctx, method, readEnv, RpcError, setEnv, type Table } from "../../src/index.ts";
import { hash } from "./package.ts";
import { InstallationId } from "./registry.ts";

const Address = z.string().regex(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net(?::(?:8443|10000))?$/i);
const Computer = z.object({ computer: InstallationId, address: Address });
const confirmed = Computer.extend({ confirm: z.literal(true) });
const token = () => randomBytes(32).toString("hex");
const key = (id: string) => `BASE_PEER_${id.replaceAll("-", "_").toUpperCase()}`;
const controller = "base-controller";
const offline = () => new RpcError("unavailable", "Cannot reach the paired computer. Check its Base host, Tailscale address and access.");
const denied = () => new RpcError("forbidden", "This computer is not paired or its permission was revoked.");

async function remote(address: string, credential: string, method: string, params: object) {
  let response: Response;
  try {
    response = await fetch(`${address}/rpc`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
      headers: { origin: address, "content-type": "application/json", authorization: `Bearer base_${credential}` },
      body: JSON.stringify({ method, params }),
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw offline();
  }
  if (response.status === 401 || response.status === 403) throw denied();
  const reply = z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), result: z.unknown() }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
  ]).safeParse(await response.json());
  if (!reply.success) throw offline();
  if (!reply.data.ok) throw new RpcError(reply.data.error.code, reply.data.error.message);
  return reply.data.result;
}

export function checkAgent(ctx: Ctx) {
  if (ctx.caller.kind !== "agent") return;
  const grant = z.object({ agents: z.array(z.string()) }).safeParse(ctx.config.automation);
  if (!grant.success || !grant.data.agents.includes(ctx.caller.name)) throw new RpcError("forbidden", "Automation is not enabled for this agent.");
}

// A computer accepts one controller at a time. A pair grants only the station's named management methods.
export function pairing(table: Table, origin: () => string) {
  let invitation: { proof: string; expires: number } | undefined;
  let busy = false;
  function identify(ctx: Pick<Ctx, "db">, req: Request, login: string) {
    const credential = req.headers.get("authorization")?.match(/^Bearer base_([a-f0-9]{64})$/)?.[1];
    if (!credential) return null;
    if (invitation && Date.now() < invitation.expires && hash(credential) === invitation.proof) {
      return { role: "invited", id: hash(login) };
    }
    const match = ctx.db.query("SELECT 1 FROM spacemonkey_meta WHERE key = ? AND value = ?")
      .get(controller, hash(`${hash(login)}:${credential}`));
    return match ? { role: "paired", id: "controller" } : null;
  }
  function list(ctx: Ctx) {
    return z.array(Computer).parse(ctx.db.query("SELECT substr(key, 11) AS computer, value AS address FROM spacemonkey_meta WHERE key GLOB 'base-peer-*' ORDER BY key").all());
  }
  function secret(ctx: Ctx, id: string) {
    const credential = readEnv(ctx.home)[key(id)];
    if (!credential) throw denied();
    return credential;
  }
  const methods = {
    "computer.list": method({
      about: "List the computers this Base can manage.", who: ["operator", "agent"], output: z.array(Computer),
      input: z.object({ address: Address.optional() }),
      run(ctx, { address }) { checkAgent(ctx); return list(ctx).filter(row => !address || row.address === address); },
    }),
    "computer.invite": method({
      about: "Allow another Base to manage this computer. Pair within five minutes. With --resume return just the address if already connected.", changes: true,
      input: z.object({ confirm: z.literal(true), resume: z.boolean().optional() }), output: z.string(),
      run(ctx, { resume }) {
        const address = Address.safeParse(origin());
        if (!address.success) throw new RpcError("unsupported", "Start the computer's Base host on Tailscale first.");
        if (ctx.db.query("SELECT 1 FROM spacemonkey_meta WHERE key = ?").get(controller)) {
          if (resume) return address.data;
          throw new RpcError("taken", "Revoke the existing controller first.");
        }
        const code = token();
        invitation = { proof: hash(code), expires: Date.now() + 300_000 };
        return `${address.data}/#pair=${code}`;
      },
    }),
    "computer.accept": method({
      about: "Redeem a single-use invitation from this computer.", who: ["invited"], changes: true,
      input: z.object({ credential: z.string().regex(/^[a-f0-9]{64}$/) }), output: z.boolean(),
      run(ctx, input) {
        if (ctx.caller.kind !== "person" || !invitation || invitation.expires <= Date.now()) throw denied();
        invitation = undefined;
        ctx.db.run("INSERT INTO spacemonkey_meta (key, value) VALUES (?, ?)", [controller, hash(`${ctx.caller.person.id}:${input.credential}`)]);
        return true;
      },
    }),
    "computer.revoke": method({
      about: "Cancel invitations and revoke this computer's controller.", who: ["paired"], changes: true,
      input: z.object({ confirm: z.literal(true) }), output: z.boolean(),
      run(ctx) {
        invitation = undefined;
        ctx.db.run("DELETE FROM spacemonkey_meta WHERE key = ?", [controller]);
        return true;
      },
    }),
    "computer.pair": method({
      about: "Connect a trusted Tailscale Base host using its one-time invitation.", who: ["operator"], changes: true,
      input: confirmed.extend({ code: z.string().regex(/^[a-f0-9]{64}$/) }), output: Computer,
      async run(ctx, { computer, address, code }) {
        if (busy || address === origin() || list(ctx).some(row => row.address === address || row.computer === computer)) {
          throw new RpcError("taken", "Choose a new computer and address.");
        }
        busy = true;
        try {
          const credential = token();
          if (await remote(address, code, "computer.accept", { credential }) !== true) throw denied();
          setEnv(ctx.home, key(computer), credential);
          ctx.db.run("INSERT INTO spacemonkey_meta (key, value) VALUES (?, ?)", [`base-peer-${computer}`, address]);
          return { computer, address };
        } finally { busy = false; }
      },
    }),
    "computer.unpair": method({
      about: "Revoke management and forget a paired computer, keeping its installations.", who: ["operator"], changes: true,
      input: confirmed.extend({ forget: z.boolean().optional() }), output: z.boolean(),
      async run(ctx, { computer, address, forget }) {
        if (busy || !list(ctx).some(row => row.address === address && row.computer === computer)) throw denied();
        busy = true;
        try {
          if (!forget && await remote(address, secret(ctx, computer), "computer.revoke", { confirm: true }) !== true) throw denied();
          ctx.db.run("DELETE FROM spacemonkey_meta WHERE key = ?", [`base-peer-${computer}`]);
          setEnv(ctx.home, key(computer), "");
          return true;
        } finally { busy = false; }
      },
    }),
    "computer.call": method({
      about: "Call a management method on a paired computer using its ID, method and parameters.", who: ["operator", "agent"], changes: true,
      input: z.object({ computer: InstallationId, address: Address.optional(), method: z.string(), params: z.record(z.string(), z.unknown()) }),
      async run(ctx, { computer, address, method, params }) {
        checkAgent(ctx);
        const peer = list(ctx).find(row => row.computer === computer);
        if (address && address !== peer?.address) throw denied();
        const operation = Object.hasOwn(table, method) && table[method];
        if (!peer || !operation || !operation.who?.includes("paired") || method === "computer.revoke" || !operation.output ||
            (ctx.caller.kind === "agent" && !operation.who.includes("agent"))) throw denied();
        const result = await remote(peer.address, secret(ctx, computer), method, params);
        const parsed = operation.output.safeParse(result);
        if (!parsed.success) throw offline();
        return parsed.data;
      },
    }),
  };
  return { methods, identify };
}
