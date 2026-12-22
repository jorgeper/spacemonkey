import { z } from "zod";
import { RpcError } from "../../src/index.ts";
import type { Provider } from "./page-bridge.ts";

const command = (provider: Provider) => provider === "tailscale" ? "tailscale" : "devtunnel";
const unavailable = () => new RpcError("unavailable", "Cannot check the provider. Check its sign-in and permissions, then refresh Network.");

async function inspect(executable: string, ...args: string[]) {
  const child = Bun.spawn([executable, ...args], {
    stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 5000,
  });
  const text = await new Response(child.stdout).text();
  if (await child.exited !== 0) throw unavailable();
  return text;
}

export const TailnetHost = z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/i);
const Web = z.record(z.string(), z.object({
  Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })),
}));
const Config = z.object({
  TCP: z.record(z.string(), z.object({ HTTPS: z.boolean().optional() })).nullish(), Web: Web.nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});

export function tailRoute(host: string, config: unknown, pagePort: number) {
  const dns = TailnetHost.parse(host);
  const parsed = Config.extend({ Foreground: z.record(z.string(), Config).nullish() }).parse(config);
  const occupied = new Set<string>();
  for (const entry of [parsed, ...Object.values(parsed.Foreground ?? {})]) {
    for (const port of Object.keys(entry.TCP ?? {})) occupied.add(port);
    for (const [key, allowed] of Object.entries(entry.AllowFunnel ?? {})) {
      if (allowed) occupied.add(key.split(":").at(-1)!);
    }
    for (const [key, site] of Object.entries(entry.Web ?? {})) {
      const port = key.split(":").at(-1)!;
      occupied.add(port);
      for (const [path, handler] of Object.entries(site.Handlers)) {
        if (![`http://127.0.0.1:${pagePort}`, `http://localhost:${pagePort}`].includes(handler.Proxy?.replace(/\/$/, "") ?? "")) continue;
        if (key !== `${dns}:${port}` || !/^\d{1,5}$/.test(port) || !entry.TCP?.[port]?.HTTPS || path !== "/" ||
            entry.AllowFunnel?.[key] || parsed.AllowFunnel?.[key]) return { state: "conflict" as const };
        return { state: "external" as const, address: `https://${dns}${port === "443" ? "" : ":" + port}` };
      }
    }
  }
  // Never reuse a port with another handler, including a handler at another path.
  const port = ["443", "8443", "10000"].find(p => !occupied.has(p));
  return port ? { state: "ready" as const, address: `https://${dns}${port === "443" ? "" : ":" + port}` }
    : { state: "conflict" as const };
}

export async function providerStatus(provider: Provider, pagePort: number) {
  const executable = Bun.which(command(provider));
  if (!executable) return { state: "missing" as const };
  try {
    if (provider === "dev-tunnel") {
      const login = await inspect(executable, "user", "show");
      return { state: !login.trim() || /not (?:logged|signed) in/i.test(login) ? "sign-in" as const : "ready" as const };
    }
    const status = z.object({ BackendState: z.string(), Self: z.object({ DNSName: z.string() }).nullish() })
      .parse(JSON.parse(await inspect(executable, "status", "--json")));
    if (status.BackendState !== "Running" || !status.Self?.DNSName) return { state: "sign-in" as const };
    return tailRoute(status.Self.DNSName.replace(/\.$/, ""), JSON.parse(await inspect(executable, "serve", "status", "--json")), pagePort);
  } catch (error) {
    if (error instanceof RpcError || error instanceof SyntaxError || error instanceof z.ZodError || (error instanceof Error && "code" in error)) {
      return { state: "unknown" as const };
    }
    throw error;
  }
}

export function tunnelAddress(output: string, port: number) {
  return new RegExp(`https://[a-z0-9-]+-${port}(?:\\.[a-z0-9-]+)?\\.devtunnels\\.ms(?=[/\\s]|$)`, "i").exec(output)?.[0];
}

// Foreground processes own only their own routes. Never reset a Serve config or edit an existing tunnel.
export async function host(provider: Provider, port: number, expected?: string) {
  const executable = Bun.which(command(provider));
  if (!executable || (provider === "tailscale" && !expected)) throw unavailable();
  const args = provider === "tailscale"
    ? ["serve", "--bg=false", `--https=${new URL(expected!).port || "443"}`, `http://127.0.0.1:${port}`]
    : ["host", "-p", String(port), "--protocol", "http"];
  const child = Bun.spawn([executable, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
  const close = async () => {
    if (child.exitCode === null) child.kill();
    await child.exited;
  };
  const ready = Promise.withResolvers<string | null>();
  const read = async () => {
    let output = "";
    for await (const chunk of child.stdout) {
      output = (output + new TextDecoder().decode(chunk)).slice(-4096);
      if (provider === "dev-tunnel") {
        const address = tunnelAddress(output, port);
        if (address) ready.resolve(address);
      }
    }
    ready.resolve(null);
  };
  void read().catch(() => ready.resolve(null));
  const confirmServe = async (origin: string) => {
    for (let attempt = 0; attempt < 20 && child.exitCode === null; attempt++) {
      await Bun.sleep(250);
      const status = await inspect(executable, "serve", "status", "--json");
      const result = tailRoute(new URL(origin).hostname, JSON.parse(status), port);
      if (result.state === "external" && result.address === origin) {
        ready.resolve(origin);
        return;
      }
    }
    ready.resolve(null);
  };
  if (expected && provider === "tailscale") void confirmServe(expected).catch(() => ready.resolve(null));
  const timer = setTimeout(() => ready.resolve(null), 15_000);
  const address = await Promise.race([ready.promise, child.exited.then(() => null)]);
  clearTimeout(timer);
  if (!address || child.exitCode !== null) {
    await close();
    throw new RpcError("unavailable", "The provider did not confirm a private route. Check CLI sign-in and provider approvals.");
  }
  return { address, close, exited: child.exited };
}
