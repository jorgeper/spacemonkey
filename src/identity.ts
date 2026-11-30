import type { Identify } from "./core.ts";

/**
 * Who is asking, as a sign-in proxy in front of the page port says in headers it adds to each request.
 * `id` names the header with the person's login (without it nobody is asking); `name` and `picture` the
 * ones with what to show. `role` is what each person is: one word for everyone, or decided from the login.
 *
 * Only as true as the proxy: anything else that can reach the page port can write these headers itself. The
 * page port listens on 127.0.0.1 alone, so that is every program on the machine, and nothing off it.
 */
export function proxyIdentity(headers: { id: string; name?: string; picture?: string }, role: string | ((id: string) => string) = "member"): Identify {
  return (req) => {
    const id = req.headers.get(headers.id)?.trim();
    if (!id) return null;
    const name = headers.name === undefined ? undefined : req.headers.get(headers.name)?.trim() || undefined;
    const picture = headers.picture === undefined ? undefined : req.headers.get(headers.picture)?.trim() || undefined;
    return { id, role: typeof role === "string" ? role : role(id), name, picture };
  };
}

/** `proxyIdentity` for Tailscale Serve, which names the person in `Tailscale-User-Login` and two more. */
export const tailscaleIdentity = (role: string | ((id: string) => string) = "member"): Identify =>
  proxyIdentity({ id: "tailscale-user-login", name: "tailscale-user-name", picture: "tailscale-user-profile-pic" }, role);
