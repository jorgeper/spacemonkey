// What a command that starts an app does, with a small program in place of the app: `apart` as the commands
// start one, `beside` as a core starts what runs beside it. Prints its process id, and what was said of it.
import { join } from "node:path";
import { realSys } from "../../src/system.ts";

const [folder, how] = process.argv.slice(2) as [string, string];
const said: string[] = [];
const sys = realSys(folder, "crates", how === "apart" ? (line) => void said.push(line) : undefined);
// It says what it was given, and ends by itself, whatever the test does.
const program = "console.log(process.env.CRATES_HOME + ' in ' + process.cwd()); setTimeout(() => {}, 60000)";
const pid = sys.spawnDetached([process.execPath, "-e", program], folder, join(folder, "logs", "serve.log"), { CRATES_HOME: "Zoë’s crates" });
console.log(JSON.stringify({ pid, said }));
