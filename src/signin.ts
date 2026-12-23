// The kit's own sign-in, for a page reached on this computer or through a Dev Tunnel, where nothing in front
// of the page says who is looking. Whoever can run the app's command line (the person who installed it) asks
// for a link, good once and for five minutes; the browser that opens it is signed in from then on.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserSessions } from "./browser-sessions.ts";
import type { Identify } from "./core.ts";
import { installer, type Network, titleOf } from "./home.ts";

const LINK_MS = 5 * 60 * 1000;
const KEY = /^[a-f0-9]{64}$/;
const digest = (s: string) => createHash("sha256").update(s).digest();
const linkFile = (home: string) => join(home, "state", "link");

/** The app as its sign-in names it: what it is run by, and what people read. */
type App = { name: string; title?: string };

/** Where a request reached the page, and whose sessions count there; null for one that came another way. */
type Via = { address: string; owner: string };

function via(req: Request, net: Network): Via | null {
  const url = new URL(req.url);
  const h = req.headers;
  const forwardedHost = h.get("x-forwarded-host");
  const proxied = [...h.keys()].some((k) => k === "forwarded" || k.startsWith("x-forwarded-") || k.startsWith("tailscale-"));
  // A tunnel passes the name it was asked for under on: as the request's own host when it is set up to leave
  // that as it was, or beside it. Both are only as true as what can reach this port, which is this computer.
  if (net.mode === "dev-tunnel" && net.host !== null && (forwardedHost ?? url.hostname) === net.host) return { address: `https://${net.host}`, owner: installer() };
  if (!proxied && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return { address: url.origin, owner: "" };
  return null;
}

/**
 * Makes a sign-in link for the page at `address` (`http://127.0.0.1:4901`, or the tunnel's `https://…`) and
 * returns it. Only its hash is kept, in the home's state folder; a link made before it stops working.
 */
export function makeLink(home: string, address: string, now = Date.now): string {
  const key = randomBytes(32).toString("hex");
  writeFileSync(linkFile(home), `${now() + LINK_MS} ${digest(`${address}#${key}`).toString("hex")}`, { mode: 0o600 });
  // After the #, so the key is in no request's address and no referrer.
  return `${address}/_signin#${key}`;
}

/** Whether `key` is the link last made for `address`; a link is spent by being asked about, right or not. */
function spend(home: string, address: string, key: string, now: () => number): boolean {
  const file = linkFile(home);
  if (!KEY.test(key) || !existsSync(file)) return false;
  const [until, hash] = readFileSync(file, "utf8").split(" ");
  rmSync(file, { force: true });
  const want = Buffer.from(hash ?? "", "hex");
  const got = digest(`${address}#${key}`);
  return Number(until) > now() && want.length === got.length && timingSafeEqual(want, got);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * How to sign in, for a browser that is not. It is the same page wherever it is shown: at `/_signin`, where a
 * link leads, it spends the link's key; anywhere else it keeps the address that was asked for, in the browser,
 * and the browser is taken back there once a link has signed it in.
 */
function signInPage(app: App): Response {
  const title = esc(titleOf(app));
  const nonce = randomBytes(16).toString("base64");
  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><link rel="stylesheet" href="/admin.css"><title>Sign in</title>
<body><main class="t-page t-stack"><h1>Sign in to ${title}</h1>
<p id="how">On the computer ${title} is installed on, run <code>${esc(app.name)} web link</code> and open the link it prints in this browser.</p>
<p id="said" role="status"></p></main>
<script nonce="${nonce}">
const key = location.hash.slice(1);
const KEPT = "spacemonkey-asked";
// The page that was asked for, for ten minutes: an address of this app's own, and nothing else.
function asked() {
  try {
    const [at, to] = JSON.parse(localStorage.getItem(KEPT) || "[]");
    localStorage.removeItem(KEPT);
    if (Date.now() - at < 600000 && typeof to === "string" && to.startsWith("/") && !to.startsWith("//") && !to.includes("\\\\")) return to;
  } catch {}
  return "/";
}
if (/^[a-f0-9]{64}$/.test(key)) {
  history.replaceState(null, "", "/_signin");
  fetch("/_login", { method: "POST", body: key }).then((r) => {
    if (r.ok) location.replace(asked());
    else document.getElementById("said").textContent = "This link has expired or was already used. Ask for a new one.";
  });
} else if (location.pathname !== "/_signin") {
  try { localStorage.setItem(KEPT, JSON.stringify([Date.now(), location.pathname + location.search])); } catch {}
}
</script></body></html>`;
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

/**
 * What a browser is shown on a tailnet when Tailscale names no one for it: a device with no user, or a request
 * that did not come through the tailnet. There is nothing to sign in with, so it says why nothing is shown.
 */
export function noOnePage(title: string): Response {
  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><link rel="stylesheet" href="/admin.css"><title>Not signed in</title>
<body><main class="t-page t-stack"><h1>You are not signed in to ${esc(title)}</h1>
<p>${esc(title)} is reached over a tailnet, where Tailscale says who is looking, and it named no one for this request. Open ${esc(title)} at its tailnet address, from a device that is signed in to Tailscale as a person.</p></main></body></html>`;
  return new Response(body, {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

const plain = (status: number, words = "") => new Response(words || null, { status, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });

/** The sign-in as the page port uses it. */
export type SignIn = {
  /** Who is looking: the installer when the browser is signed in, else nobody. */
  identify: Identify;
  /** The sign-in's own addresses; undefined for anything else. */
  route(req: Request): Promise<Response | undefined>;
  /** What a browser that is not signed in is shown in place of a page: how to sign in. */
  shown(): Response;
  close(): void;
};

/**
 * The link sign-in for `app` in `home`. `pagePort` only names the cookie, so two apps on one computer
 * keep apart. `who` is the id the person it signs in has: the installer's, whatever this computer calls them.
 */
export function linkSignIn(app: App, home: string, net: Network, pagePort: number, who: string = installer(), now = Date.now): SignIn {
  const sessions = new BrowserSessions(home, app.name, pagePort, now);
  const session = (req: Request) => {
    const at = via(req, net);
    return at === null ? null : sessions.read(req, at.address, at.owner);
  };
  return {
    identify: (req) => (session(req) ? { id: who, role: "member", name: installer() } : null),
    async route(req) {
      const path = new URL(req.url).pathname;
      const at = via(req, net);
      // Reached some other way than this app is set up for: nothing is answered, signed in or not.
      if (at === null) return plain(403, "This address is not one the app is set up to be reached at.");
      if (path === "/_signin" && req.method === "GET") return signInPage(app);
      if (path === "/_login" && req.method === "POST") {
        if (req.headers.get("origin") !== at.address) return plain(403);
        if (!spend(home, at.address, (await req.text()).trim(), now)) return plain(401);
        return new Response(null, { status: 204, headers: { "cache-control": "no-store", "set-cookie": sessions.issue(req, at.address, at.owner, true) } });
      }
      if (path === "/_logout" && req.method === "POST") {
        if (req.headers.get("origin") !== at.address) return plain(403);
        const mine = session(req);
        if (mine) sessions.revoke(mine.id);
        return plain(204);
      }
      return undefined;
    },
    shown: () => signInPage(app),
    close: () => sessions.close(),
  };
}
