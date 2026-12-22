import { type Frame, pageRow, type PageRef, sameRef, settingsGroup, type SettingsPage } from "tofu";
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

export function statusRow(page: Omit<SettingsPage, "draw">, status: HTMLSpanElement, go: () => void) {
  const row = pageRow(page, go);
  const heading = row.querySelector(".t-row-main > :first-child")!;
  heading.classList.add("t-cluster");
  heading.append(status);
  return row;
}

export function table(label: string, columns: string[]) {
  const list = node("table", "records");
  list.setAttribute("aria-label", label);
  const header = list.createTHead().insertRow();
  for (const column of columns) header.append(node("th", "", column));
  list.createTBody();
  return list;
}

export function skeleton(width: string, height?: string) {
  const shape = node("span", height ? "t-skeleton" : "t-skeleton line");
  shape.style.width = width;
  shape.style.maxWidth = "100%";
  if (height) shape.style.height = height;
  return shape;
}

function rows(count: number, list = false) {
  const items = Array.from({ length: count }, (_, i) => {
    const row = node(list ? "li" : "div", list ? "t-item" : "t-row");
    const main = node("span", list ? "t-item-main" : "t-row-main");
    main.append(skeleton(i % 2 ? "32%" : "45%"), skeleton(i % 2 ? "65%" : "52%"));
    row.append(main, skeleton("3.5rem", "1.25rem"));
    return row;
  });
  if (!list) return settingsGroup(undefined, items);
  const group = node("ul", "t-list");
  group.append(...items);
  return group;
}

function records(widths: string[]) {
  const list = node("table", "records");
  const body = list.createTBody();
  for (let i = 0; i < 3; i++) {
    const row = body.insertRow();
    for (const width of widths) row.insertCell().append(skeleton(width));
  }
  return list;
}

export function placeholders(kind: string) {
  const panel = node("div", "t-stack");
  panel.setAttribute("aria-hidden", "true");
  const toolbar = node("div", "t-cluster heading");
  toolbar.append(skeleton(kind === "apps" ? "15%" : "48%", "2rem"), node("div", "t-spacer"), skeleton("25%", "2rem"));
  switch (kind) {
    case "apps": panel.append(skeleton("65%"), toolbar, records(["5rem", "13rem", "4rem", "7rem"])); break;
    case "app": panel.append(skeleton("100%", "10rem"), rows(3), rows(2)); break;
    case "network": panel.append(rows(3), toolbar, rows(1)); break;
    case "releases": panel.append(rows(1), toolbar, rows(4)); break;
    case "source": panel.append(toolbar, rows(2), skeleton("30%"), records(["6rem", "10rem", "5rem"])); break;
    case "issues": panel.append(skeleton("45%"), toolbar, skeleton("25%"), records(["10rem", "4rem", "5rem"])); break;
    case "backups": panel.append(rows(1), toolbar, skeleton("80%"), rows(3, true)); break;
    default: panel.append(skeleton("30%"), rows(5));
  }
  return panel;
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
    if (!content.childElementCount) content.append(placeholders(ref.kind));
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
