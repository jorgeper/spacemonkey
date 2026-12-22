import { type Frame, type PageRef, sameRef } from "tofu";
import { CallError } from "../../../src/web/client.ts";

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string) {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function button(text: string, click: () => void, style = "") {
  const b = node("button", `t-btn small ${style}`, text);
  b.onclick = click;
  return b;
}

export const chip = (text: string, tone = "muted") => node("span", `t-chip ${tone}`, text);

export function table(label: string, columns: string[]) {
  const list = node("table", "records");
  list.setAttribute("aria-label", label);
  const header = list.createTHead().insertRow();
  for (const column of columns) header.append(node("th", "", column));
  list.createTBody();
  return list;
}

function placeholders() {
  const list = node("ul", "t-list");
  list.setAttribute("aria-hidden", "true");
  for (const width of ["55%", "70%", "45%"]) {
    const row = node("li", "t-item");
    const main = node("span", "t-item-main");
    const title = node("span", "t-skeleton line");
    title.style.width = width;
    const sub = node("span", "t-skeleton line");
    sub.style.width = "30%";
    main.append(title, sub);
    row.append(main);
    list.append(row);
  }
  return list;
}

export function loadError(error: unknown, retry: () => void) {
  const panel = node("div", "t-stack");
  const alert = node("p", "problem", error instanceof CallError ? error.message : "Unable to load this page.");
  alert.role = "alert";
  panel.append(alert, button("Try again", retry));
  return panel;
}

// Tofu keeps the same nodes in place on redraw. A new page must never inherit the old one's content.
const loads = new WeakMap<Frame, { ref: PageRef; content: HTMLElement; progress: HTMLProgressElement }>();

export function load(frame: Frame, draw: () => Promise<Node[]>) {
  const ref = frame.top!;
  const previous = loads.get(frame);
  const { content, progress } = previous && sameRef(previous.ref, ref) ? previous : {
    content: node("div", "t-stack"), progress: node("progress", "t-progress thin"),
  };
  const current = { ref, content, progress };
  loads.set(frame, current);
  content.inert = true;
  content.setAttribute("aria-busy", "true");
  progress.setAttribute("aria-label", `Loading ${frame.view?.title ?? "page"}`);
  progress.hidden = true;
  const delay = setTimeout(() => {
    if (loads.get(frame) !== current) return;
    progress.hidden = false;
    if (!content.childElementCount) content.append(placeholders());
  }, 150);
  const read = async () => {
    let nodes: Node[];
    try {
      nodes = await draw();
    } catch (error) {
      nodes = [loadError(error, () => frame.redraw())];
    }
    clearTimeout(delay);
    if (loads.get(frame) !== current) return;
    content.replaceChildren(...nodes);
    progress.hidden = true;
    content.inert = false;
    content.removeAttribute("aria-busy");
  };
  void read();
  return [progress, content];
}
