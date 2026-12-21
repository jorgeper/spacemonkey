import { writeFile } from "node:fs/promises";
import { ensureHome, ensureToken, paths, RpcError } from "../../src/index.ts";

export function checkPort(port: number) {
  try {
    const listener = Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } });
    listener.stop(true);
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    throw new RpcError("taken", `Cannot use loopback port ${port}.`);
  }
}

export async function prepareHome(home: string, name: string, corePort: number, pagePort: number) {
  // Setup applies the Windows account ACL before creating the owner's token.
  ensureHome(home);
  ensureToken(home, name);
  const config = `[core]\nport = ${corePort}\n\n[page]\nport = ${pagePort}\n`;
  await writeFile(paths(home, name).config, config, { flag: "wx", mode: 0o600 });
}
