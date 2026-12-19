import { existsSync } from "node:fs";
import { join, normalize, sep } from "node:path";

/** The page's files as they are served: by path, `/` being `index.html`. */
export type Page = { get(path: string): Response | null };

const SECURE = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin" };

/**
 * Builds the page in `dir` once, in memory: `index.html` with every script and stylesheet it names bundled,
 * TypeScript and packages (a shared stylesheet, the kit's own `spacemonkey/web`) included. What the page
 * does not import (an icon, a manifest) is served from `dir` as it is. With no `index.html` there is no page.
 */
export async function buildPage(dir: string): Promise<Page> {
  if(process.platform==="win32") dir=dir.replace(/^\/([a-z]:\/)/i,"$1");
  const entry = join(dir, "index.html");
  const built = new Map<string, Blob>();
  if (existsSync(entry)) {
    const result = await Bun.build({ entrypoints: [entry], minify: true, target: "browser" });
    if (!result.success) throw new AggregateError(result.logs, `The page in ${dir} did not build.`);
    for (const out of result.outputs) built.set(`/${out.path.replaceAll("\\","/").replace(/^\.?\/+/, "")}`, out);
  }
  const root = normalize(dir + sep);
  return {
    get(path) {
      const made = built.get(path === "/" ? "/index.html" : path);
      if (made !== undefined) {
        // A bundled file's name carries a mark of what is in it; the page itself is asked for afresh.
        const cache = path === "/" || path === "/index.html" ? "no-cache" : "public, max-age=31536000, immutable";
        return new Response(made, { headers: { ...SECURE, "cache-control": cache } });
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(path);
      } catch {
        return null;
      }
      const file = normalize(join(dir, decoded));
      // Only what is inside the folder, and never a source file the bundle was made from.
      if (!file.startsWith(root) || decoded.includes("\0") || /\.(ts|tsx|html)$/.test(file) || /(^|\/)\./.test(decoded)) return null;
      const f = Bun.file(file);
      return f.size > 0 && existsSync(file) ? new Response(f, { headers: { ...SECURE, "cache-control": "no-cache" } }) : null;
    },
  };
}
