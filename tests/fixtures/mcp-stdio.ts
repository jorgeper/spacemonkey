// `albums mcp` as a program of its own, for the test that types to it. Its arguments are the app's home and
// the port its core listens on.
import { run } from "../../src/cli.ts";
import { albums } from "../helpers.ts";

const [home, port] = process.argv.slice(2);
process.exit(await run(albums, ["mcp"], { out: (s) => console.log(s), err: (s) => console.error(s) }, { home, port: Number(port) }));
