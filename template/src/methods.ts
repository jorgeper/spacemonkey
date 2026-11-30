import { method, RpcError, type Table } from "spacemonkey";
import { z } from "zod";

/** The store's tables. Never change one that has been run: add the change as a new one at the end. */
export const migrations = [
  "CREATE TABLE note (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL) STRICT",
];

export type Note = { id: number; text: string; by: string; at: number };

/**
 * Everything __Name__ can do. Each method is at once a call from the page, a command (`__name__ note add
 * "milk"`) and, with "agent" in `who`, a tool. The owner may call all of them; `who` says who else may.
 * Start by replacing these three.
 */
export const methods: Table = {
  "note.list": method({
    about: "The notes, newest first.",
    who: ["member", "agent"],
    run: ({ db }) => db.query<Note, []>("SELECT id, text, by, at FROM note ORDER BY id DESC").all(),
    show: (notes: Note[]) => (notes.length === 0 ? "No notes yet." : notes.map((n) => `${n.id}  ${n.text}`).join("\n")),
  }),

  "note.add": method({
    about: "Add a note.",
    who: ["member", "agent"],
    changes: true,
    input: z.object({ text: z.string().trim().min(1).max(2000).describe("What the note says.") }),
    run({ db, caller, clock, emit }, { text }) {
      const by = caller.kind === "person" ? caller.person.id : caller.kind;
      const note = db.query<Note, [string, string, number]>("INSERT INTO note (text, by, at) VALUES (?, ?, ?) RETURNING id, text, by, at").get(text, by, clock.now())!;
      emit({ type: "note", note });
      return note;
    },
    show: (n: Note) => `Added note ${n.id}.`,
  }),

  // No "agent" here: an agent can read and add notes, and only a person can remove one.
  "note.remove": method({
    about: "Remove a note for good.",
    who: ["member"],
    changes: true,
    input: z.object({ id: z.number().int().describe("The note's number.") }),
    run({ db, emit }, { id }) {
      if (db.run("DELETE FROM note WHERE id = ?", [id]).changes === 0) throw new RpcError("not_found", `There is no note ${id}.`);
      emit({ type: "note_gone", id });
      return { id };
    },
    show: (r: { id: number }) => `Removed note ${r.id}.`,
  }),
};
