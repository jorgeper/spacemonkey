import { settings } from "spacemonkey/settings";
import { call, CallError, events } from "spacemonkey/web";
import type { Note } from "../methods.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// The top bar shows who is signed in, so it is told before tofu draws it.
const me = await call<{ kind: string; name?: string; id?: string; picture?: string }>("me").catch(() => null);
const shell = document.querySelector("tofu-shell")!;
if (me?.kind === "person") {
  shell.setAttribute("user", me.name ?? me.id ?? "");
  if (me.picture) shell.setAttribute("user-pic", me.picture);
}
const { toast } = await import("tofu");

// Settings are the kit's: the theme, the versions and the build, Administration for the administrator, and
// signing out. __Name__'s own pages go in `groups`, before them.
$("settings").onclick = async () => (await settings({ name: "__Name__" })).open();

/** What went wrong, said to the person. */
const say = (e: unknown) => toast(e instanceof CallError ? e.message : "Something went wrong.");

async function draw(): Promise<void> {
  const notes = await call<Note[]>("note.list");
  $("notes").replaceChildren(
    ...notes.map((note) => {
      const row = document.createElement("div");
      row.className = "t-card";
      const text = document.createElement("div");
      text.className = "t-card-body";
      text.textContent = note.text;
      const remove = document.createElement("button");
      remove.className = "t-btn small";
      remove.textContent = "Remove";
      remove.onclick = () => call("note.remove", { id: note.id }).catch(say);
      row.append(text, remove);
      return row;
    }),
  );
}

$<HTMLFormElement>("add").onsubmit = async (e) => {
  e.preventDefault();
  const text = $<HTMLInputElement>("text");
  await call("note.add", { text: text.value }).then(() => (text.value = ""), say);
};

// The core says when a note is added or removed, on this device or another: read the list again.
events(() => void draw(), () => void draw());
draw().catch(say);
