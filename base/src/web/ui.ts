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

export function load(draw: () => Promise<Node[]>) {
  const panel = node("div", "t-stack");
  const read = async () => {
    const progress = node("progress", "t-progress thin");
    progress.setAttribute("aria-label", "Loading page");
    panel.replaceChildren(progress);
    try { panel.replaceChildren(...await draw()); }
    catch (error) {
      const alert = node("p", "problem", error instanceof CallError ? error.message : "Unable to load this page.");
      alert.role = "alert";
      panel.replaceChildren(alert, button("Try again", read));
    }
  };
  void read();
  return panel;
}
