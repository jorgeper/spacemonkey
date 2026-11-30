/**
 * Every C0 control but line feed and tab, DEL, every C1 control, and the characters that reorder text (the
 * bidirectional controls: U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069).
 */
const UNSAFE = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * `text` made safe to print to a terminal: each control character (but `\n` and `\t`) and each bidirectional
 * control becomes U+FFFD, so nothing an app stored (a name someone typed) can move the cursor, clear the
 * screen, set the clipboard or reorder what is shown. Emoji and the joiners that build them are kept.
 */
export function inert(text: string): string {
  return text.replace(UNSAFE, "�");
}

/** Characters that JSON.stringify leaves as they are but a terminal may act on: DEL, C1, bidi controls, U+2028/9. */
const JSON_UNSAFE = /[\x7f-\x9f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029]/g;

/**
 * `value` as one line of JSON that is safe to print: JSON.stringify already writes C0 controls as `\u00XX`;
 * the few it leaves raw that a terminal could act on are written as `\uXXXX` too. The line parses back to
 * exactly `value`.
 */
export function safeJson(value: unknown): string {
  return JSON.stringify(value ?? null).replace(JSON_UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
