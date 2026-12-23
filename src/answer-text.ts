/*
 * Shows a stored answer with its headings, lists, tables, bold and links, and
 * marks the matches. It works on positions in the original text, so a mark is
 * always on the exact characters the rules matched. Only a few kinds of
 * Markdown are understood. Anything else, HTML included, appears as plain text.
 */
import { html, outLink, type Part, type Raw } from "./html.ts";

export interface Mark {
  id: number;
  start: number;
  end: number;
  you: boolean;
  counts: boolean;
  title: string;
}

export function showAnswer(text: string, marks: Mark[]): Raw {
  const sorted = [...marks].sort((a, b) => a.start - b.start);

  /** Plain text from..to with marks laid over it. */
  function plain(from: number, to: number): Part[] {
    const out: Part[] = [];
    let at = from;
    for (const m of sorted) {
      if (m.end <= at || m.start >= to) continue;
      const s = Math.max(at, m.start);
      const e = Math.min(to, m.end);
      const id = m.start === s && html` id="m${m.id}"`;
      const name = [m.you && "you", !m.counts && "skipped"].filter(Boolean).join(" ");
      out.push(text.slice(at, s), html`<mark${id} class="${name}" title="${m.title}">${text.slice(s, e)}</mark>`);
      at = e;
    }
    out.push(text.slice(at, to));
    return out;
  }

  /** Bold, code and links inside one line. */
  function inline(from: number, to: number): Part[] {
    const out: Part[] = [];
    const token = /\*\*([^*\n]{1,2000}?)\*\*|`([^`\n]{1,2000}?)`|\[([^\]\n]{1,500})\]\((https?:\/\/[^)\s]{1,2000})(?:\s[^)\n]{0,300})?\)|(https?:\/\/[^\s<>)\]]{1,2000})|(?<![*\w])\*([^*\s][^*\n]{0,1000})\*(?![*\w])/g;
    let at = from;
    const line = text.slice(from, to);
    for (const t of line.matchAll(token)) {
      const s = from + t.index;
      const e = s + t[0].length;
      out.push(...plain(at, s));
      if (t[1] !== undefined) out.push(html`<strong>${inline(s + 2, e - 2)}</strong>`);
      else if (t[2] !== undefined) out.push(html`<code>${plain(s + 1, e - 1)}</code>`);
      else if (t[3] !== undefined) out.push(outLink(t[4]!, plain(s + 1, s + 1 + t[3].length)));
      else if (t[6] !== undefined) out.push(html`<em>${inline(s + 1, e - 1)}</em>`);
      else out.push(outLink(t[5]!, t[5]!));
      at = e;
    }
    out.push(...plain(at, to));
    return out;
  }

  const blocks: Raw[] = [];
  let table: Raw[] = [];
  const endTable = () => {
    if (table.length) blocks.push(html`<div class="scroll"><table class="plain">${table}</table></div>`);
    table = [];
  };
  let at = 0;
  for (const line of text.split("\n")) {
    const start = at;
    const end = at + line.length;
    at = end + 1;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^[\s|:-]+$/.test(line)) continue;
      const cells: Raw[] = [];
      let cell = start + line.indexOf("|") + 1;
      for (let i = cell; i < end; i++)
        if (text[i] === "|" && text[i - 1] !== "\\") {
          cells.push(table.length ? html`<td>${inline(cell, i)}</td>` : html`<th>${inline(cell, i)}</th>`);
          cell = i + 1;
        }
      table.push(html`<tr>${cells}</tr>`);
      continue;
    }
    endTable();
    if (!line.trim()) continue;
    const heading = /^\s{0,3}#{1,6}\s+/.exec(line);
    const item = /^(\s*)([-*+•]|\d{1,3}[.)])\s+/.exec(line);
    if (heading) blocks.push(html`<p class="h">${inline(start + heading[0].length, end)}</p>`);
    else if (item) blocks.push(html`<p class="li${item[1]!.length > 1 ? " deep" : ""}"><span>${/\d/.test(item[2]!) ? item[2] : "•"}</span><span>${inline(start + item[0].length, end)}</span></p>`);
    else blocks.push(html`<p>${inline(start, end)}</p>`);
  }
  endTable();
  return html`<div class="answer">${blocks}</div>`;
}
