import type { Identify } from "./core.ts";

/** What is decided about the people a proxy names. */
export type IdentityOptions = {
  /**
   * The role of a request the proxy names nobody for. Left out, such a request comes from nobody, and may
   * call nothing. Given, it comes from a person with this role and the id "": for an app that lets whoever
   * can reach it do some things without being known.
   */
  nobody?: string;
};

type Role = string | ((id: string) => string);

function fromHeaders(
  headers: { id: string; name?: string; picture?: string },
  role: Role,
  opts: IdentityOptions,
  fix: { id(s: string): string; name(s: string): string },
): Identify {
  return (req) => {
    const id = fix.id(req.headers.get(headers.id)?.trim() ?? "");
    if (!id) return opts.nobody === undefined ? null : { id: "", role: opts.nobody };
    const name = headers.name === undefined ? undefined : fix.name(req.headers.get(headers.name) ?? "").trim() || undefined;
    const picture = headers.picture === undefined ? undefined : req.headers.get(headers.picture)?.trim() || undefined;
    return { id, role: typeof role === "string" ? role : role(id), name, picture };
  };
}

const same = (s: string) => s;

/**
 * Who is asking, as a sign-in proxy in front of the page port says in headers it adds to each request.
 * `id` names the header with the person's login (without it nobody is asking); `name` and `picture` the
 * ones with what to show. `role` is what each person is: one word for everyone, or decided from the login.
 *
 * Only as true as the proxy: anything else that can reach the page port can write these headers itself. The
 * page port listens on 127.0.0.1 alone, so that is every program on the machine, and nothing off it.
 */
export function proxyIdentity(headers: { id: string; name?: string; picture?: string }, role: Role = "member", opts: IdentityOptions = {}): Identify {
  return fromHeaders(headers, role, opts, { id: same, name: same });
}

/**
 * A header's words as they were written. A header holds ASCII only, so a proxy sends a name with other
 * letters in the mail-header encoding (`=?utf-8?q?Ren=C3=A9e?=`, or `?b?` for base64).
 */
export function headerWords(value: string): string {
  return value.replace(/=\?utf-8\?([qb])\?([^?]*)\?=/gi, (whole, how: string, text: string) => {
    try {
      if (how.toLowerCase() === "b") return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text, "base64"));
      const bytes: number[] = [];
      for (let i = 0; i < text.length; i++) {
        const hex = text[i] === "=" ? /^[0-9a-f]{2}$/i.exec(text.slice(i + 1, i + 3)) : null;
        if (hex) i += 2;
        bytes.push(hex ? parseInt(hex[0], 16) : text[i] === "_" ? 32 : text.charCodeAt(i));
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
    } catch {
      return whole;
    }
  });
}

/**
 * `proxyIdentity` for Tailscale Serve, which names the person in `Tailscale-User-Login` and two more. The
 * login is given in lower case, as it is the same person however it is written, and a name with letters
 * outside ASCII is decoded.
 */
export const tailscaleIdentity = (role: Role = "member", opts: IdentityOptions = {}): Identify =>
  fromHeaders({ id: "tailscale-user-login", name: "tailscale-user-name", picture: "tailscale-user-profile-pic" }, role, opts, {
    id: (s) => s.toLowerCase(),
    name: headerWords,
  });
