import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type AppDef, describe } from "./core.ts";
import { ADMINISTRATOR, inputSchema, outputSchema, toolName } from "./methods.ts";

type Schema = Record<string, unknown>;

/** What a caller can count on from one method. */
export type ApiMethod = {
  about: string;
  /** Who may call it besides the owner, in order: roles, "agent", and "administrator" for the person who administers the app. */
  who: string[];
  /** Its name as an MCP tool, when agents may call it. */
  tool?: string;
  input: Schema;
  /** What it gives, when the method says. */
  output?: Schema;
};

/** An app's API: every method, the kit's own included, by name. It is what the app's API file holds. */
export type Api = { app: string; methods: Record<string, ApiMethod> };

/** The API of an app as it is written now, its methods in the order of their names. */
export function apiOf(def: AppDef): Api {
  const table = describe(def);
  const methods: Record<string, ApiMethod> = {};
  for (const name of Object.keys(table).sort()) {
    const m = table[name]!;
    const who = [...(m.who ?? [])].sort();
    const output = outputSchema(m);
    methods[name] = {
      about: m.about,
      who,
      ...(who.includes("agent") || who.includes("*") ? { tool: toolName(name, m) } : {}),
      input: inputSchema(m),
      ...(output === undefined ? {} : { output }),
    };
  }
  return { app: def.name, methods };
}

/** Words of a schema that say nothing about which values fit. */
const SAYS_NOTHING = new Set(["description", "title", "examples", "default", "$schema"]);
/** Words `fits` looks into itself; every other one must be the same on both sides. */
const LOOKED_INTO = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf"]);

const isObject = (v: unknown): v is Schema => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (!isObject(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
}
/** The values a schema is held to, when it names them. */
const valuesOf = (s: Schema): unknown[] | null => (Array.isArray(s.enum) ? s.enum : "const" in s ? [s.const] : null);
const typeOfValue = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
/** Whether every kind of thing `narrow` names is one `wide` names: a schema's `type` is one kind or a list of them. */
function typeFits(narrow: unknown, wide: unknown): boolean {
  if (wide === undefined) return true;
  if (narrow === undefined) return false;
  const kinds = (t: unknown): unknown[] => (Array.isArray(t) ? t : [t]);
  return kinds(narrow).every((n) => kinds(wide).some((w) => n === w || (n === "integer" && w === "number")));
}
/** Limits from below and from above: one that is looser on the wide side still lets everything in. */
const FLOORS = new Set(["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"]);
const CEILINGS = new Set(["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"]);

/**
 * Why a value that fits `narrow` might not fit `wide`, as the ends of sentences ("is gone", "must now be
 * given"), each with where it is; none when every such value fits. `side` says which way is being asked, as
 * the two differ in one thing: a field a caller sends that the method no longer names is lost, while a field
 * the method gives that the caller never knew is ignored.
 *
 * It is careful, not clever: a smallest or largest (a length, a number, a count) may loosen, and anything
 * else it does not look into (a pattern, a format) is said to have changed when it is not the same on both sides.
 */
function misfits(narrow: Schema, wide: Schema, side: "input" | "output", at: string): string[] {
  const where = at === "" ? "" : ` "${at}"`;
  const field = (key: string) => (at === "" ? key : `${at}.${key}`);
  if (Array.isArray(wide.anyOf)) {
    const options = wide.anyOf.filter(isObject);
    const each = Array.isArray(narrow.anyOf) ? narrow.anyOf.filter(isObject) : [narrow];
    return each.every((n) => options.some((w) => misfits(n, w, side, at).length === 0)) ? [] : [`the ${side} field${where} is no longer the kind of thing it was`];
  }
  if (Array.isArray(narrow.anyOf)) return narrow.anyOf.filter(isObject).flatMap((n) => misfits(n, wide, side, at));

  const out: string[] = [];
  const narrowValues = valuesOf(narrow);
  const wideValues = valuesOf(wide);
  if (wideValues !== null) {
    const extra = narrowValues === null ? null : narrowValues.filter((v) => !wideValues.some((w) => same(v, w)));
    if (extra === null) out.push(`the ${side} field${where} ${side === "input" ? "now takes only some values" : "may now be any value"}`);
    else if (extra.length > 0) out.push(`the ${side} field${where} ${side === "input" ? "no longer takes" : "may now be"} ${extra.map((v) => JSON.stringify(v)).join(", ")}`);
    return out;
  }
  if (narrowValues !== null) {
    return narrowValues.every((v) => typeFits(typeOfValue(v), wide.type)) ? [] : [`the ${side} field${where} is no longer the kind of thing it was`];
  }
  if (!typeFits(narrow.type, wide.type)) {
    const [was, is] = (side === "input" ? [narrow.type, wide.type] : [wide.type, narrow.type]).map((t) => (t === undefined ? "anything" : JSON.stringify(t)));
    return [`the ${side} field${where} was ${was} and is now ${is}`];
  }

  const narrowProps = isObject(narrow.properties) ? narrow.properties : {};
  const wideProps = isObject(wide.properties) ? wide.properties : {};
  const narrowRequired = Array.isArray(narrow.required) ? narrow.required : [];
  const wideRequired = Array.isArray(wide.required) ? wide.required : [];
  for (const key of wideRequired) {
    if (typeof key !== "string" || narrowRequired.includes(key)) continue;
    if (side === "input") out.push(`the input field "${field(key)}" must now be given`);
    else out.push(`the output field "${field(key)}" ${Object.hasOwn(narrowProps, key) ? "may now be left out" : "is gone"}`);
  }
  for (const [key, n] of Object.entries(narrowProps)) {
    if (!isObject(n)) continue;
    const w = wideProps[key];
    if (isObject(w)) out.push(...misfits(n, w, side, field(key)));
    else if (side === "input") out.push(`the input field "${field(key)}" is gone`);
  }
  if (isObject(narrow.items) && isObject(wide.items)) out.push(...misfits(narrow.items, wide.items, side, at === "" ? "[]" : `${at}[]`));
  else if (!same(narrow.items, wide.items)) out.push(`the ${side} field${where} holds something else now`);
  if (isObject(narrow.additionalProperties) && isObject(wide.additionalProperties)) {
    out.push(...misfits(narrow.additionalProperties, wide.additionalProperties, side, at === "" ? "*" : `${at}.*`));
  }
  for (const key of new Set([...Object.keys(narrow), ...Object.keys(wide)])) {
    if (SAYS_NOTHING.has(key) || LOOKED_INTO.has(key)) continue;
    if (same(narrow[key], wide[key])) continue;
    const n = narrow[key];
    const w = wide[key];
    if (FLOORS.has(key) || CEILINGS.has(key)) {
      const looser = w === undefined || (typeof n === "number" && typeof w === "number" && (FLOORS.has(key) ? w <= n : w >= n));
      if (!looser) out.push(`the ${side} field${where} has a ${side === "input" ? "tighter" : "looser"} ${key}`);
    } else out.push(`the ${side} field${where} has a different ${key}`);
  }
  return out;
}

/**
 * What in `after` would stop a caller written against `before` from working, one sentence each; none when
 * the API only grew. A method may be added, be opened to more roles, take a new field that may be left out
 * and give a new field. It may not go away, be closed to a role, change its tool's name, ask for more, take
 * or give a different kind of thing, or stop giving what it gave.
 */
export function breaks(before: Api, after: Api): string[] {
  const out: string[] = [];
  for (const [name, was] of Object.entries(before.methods)) {
    const is = after.methods[name];
    if (is === undefined) {
      out.push(`${name} is gone.`);
      continue;
    }
    const say = (what: string) => void out.push(`${name}: ${what}.`);
    for (const role of was.who) {
      if (is.who.includes(role) || is.who.includes("*")) continue;
      // The administrator is always a member: a method opened to members is still theirs.
      if (role === ADMINISTRATOR && is.who.includes("member")) continue;
      say(`${role === ADMINISTRATOR ? "the administrator" : `"${role}"`} may no longer call it`);
    }
    if (was.tool !== undefined && is.tool !== undefined && was.tool !== is.tool) say(`its tool was "${was.tool}" and is now "${is.tool}"`);
    misfits(was.input, is.input, "input", "").forEach(say);
    if (was.output !== undefined) {
      if (is.output === undefined) say("it no longer says what it gives");
      else misfits(is.output, was.output, "output", "").forEach(say);
    }
  }
  return out;
}

const written = (api: Api): string => `${JSON.stringify(api, null, 2)}\n`;

/**
 * Holds an app to the API it has given out: `file` is that API, kept with the app's code, and this says what
 * is wrong between it and the app as written, one sentence each; none when they are the same. For one test:
 *
 *     expect(checkApi(def, "api.json")).toEqual([]);
 *
 * A file that is not there is written. After that the file is only written when asked, with `accept` (the
 * environment's `SPACEMONKEY_API` when left out): "write" takes the app's API as the new file when it only
 * grew, and "break" takes it whatever changed, for a break that is meant.
 */
export function checkApi(def: AppDef, file: string, accept: string | undefined = process.env.SPACEMONKEY_API): string[] {
  const now = apiOf(def);
  if (!existsSync(file)) {
    writeFileSync(file, written(now));
    return [];
  }
  const text = readFileSync(file, "utf8");
  if (text.replaceAll("\r\n","\n") === written(now)) return [];
  const broken = breaks(JSON.parse(text) as Api, now);
  if (accept === "break" || (accept === "write" && broken.length === 0)) {
    writeFileSync(file, written(now));
    return [];
  }
  if (broken.length === 0) return [`The API has grown since ${file} was written. Run the tests again with SPACEMONKEY_API=write to keep it.`];
  return [...broken, `A caller written against ${file} would stop working. If that is meant, run the tests again with SPACEMONKEY_API=break.`];
}
