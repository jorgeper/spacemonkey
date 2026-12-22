import { crc32, deflateSync } from "node:zlib";

/**
 * The icons a new app starts with, until it has a drawing of its own: the first letter of its name, in
 * squares, on a colour that comes from the name. The same picture at every size, so the file names an app
 * is expected to have are all there from the first commit.
 */

/** Each letter on a grid five squares wide and seven tall, a row to a number, the left square the high bit. */
const LETTERS: Record<string, readonly number[]> = {
  a: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  b: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  c: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  d: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  e: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  f: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  g: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01111],
  h: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  i: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  j: [0b00111, 0b00010, 0b00010, 0b00010, 0b00010, 0b10010, 0b01100],
  k: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  l: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  m: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  n: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  o: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  p: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  q: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
  r: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  s: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  t: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  u: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  v: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
  w: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  x: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
};

/** The colours a letter is put on: each dark enough for the pale letter to be read on it. */
const FIELDS = ["#0f6b6f", "#6d3b6e", "#c8402a", "#23507a", "#2f6b3f", "#b85a1e"];
const LETTER = "#fffaf0";

/** The whole picture is fourteen squares a side; the letter sits in the middle of it, clear of any mask. */
const SIDE = 14;
const LEFT = 4.5;
const TOP = 3.5;

/** The colour an app's first icon and its manifest use, from its name: the same on every computer. */
export function colorFor(name: string): string {
  let h = 2166136261;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return FIELDS[h % FIELDS.length]!;
}

const glyph = (name: string): readonly number[] => LETTERS[name[0]!.toLowerCase()] ?? LETTERS.o!;
const lit = (rows: readonly number[], col: number, row: number): boolean => col >= 0 && col < 5 && row >= 0 && row < 7 && (rows[row]! & (1 << (4 - col))) !== 0;

function svg(name: string): string {
  const rows = glyph(name);
  const squares: string[] = [];
  for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) if (lit(rows, col, row)) squares.push(`M${LEFT + col} ${TOP + row}h1v1h-1z`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIDE} ${SIDE}">\n  <rect width="${SIDE}" height="${SIDE}" fill="${colorFor(name)}"/>\n  <path d="${squares.join("")}" fill="${LETTER}"/>\n</svg>\n`;
}

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** The picture as a PNG `size` pixels a side, with no transparency. */
function png(name: string, size: number): Buffer {
  const rows = glyph(name);
  const field = rgb(colorFor(name));
  const letter = rgb(LETTER);
  const cell = size / SIDE;
  // Each line starts with the byte that says it is written as it is, with no filter.
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / cell - TOP);
    for (let x = 0; x < size; x++) {
      const [r, g, b] = lit(rows, Math.floor(x / cell - LEFT), row) ? letter : field;
      const at = y * (size * 3 + 1) + 1 + x * 3;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8); // eight bits a colour, red green blue, nothing interlaced
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array())]);
}

/** The picture files every app's page has, by name, with the size each is drawn at. A check reads the names. */
export const ICON_FILES: Record<string, number | "svg"> = {
  "icon.svg": "svg",
  "icon-192.png": 192,
  "icon-512.png": 512,
  "icon-maskable.png": 512,
  "apple-touch-icon.png": 180,
};

/** A new app's first icons, by file name. */
export function firstIcons(name: string): Record<string, string | Buffer> {
  return Object.fromEntries(Object.entries(ICON_FILES).map(([file, size]) => [file, size === "svg" ? svg(name) : png(name, size)]));
}
