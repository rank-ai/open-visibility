/*
 * Every page is built with the html tag below, which escapes whatever is put
 * into it. Text from a model, a source title or a config can only ever be text.
 */
export class Raw {
  readonly html: string;
  constructor(html: string) {
    this.html = html;
  }
  toString() {
    return this.html;
  }
}

export type Part = Raw | string | number | null | undefined | false | Part[];

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

const show = (p: Part): string => (p instanceof Raw ? p.html : Array.isArray(p) ? p.map(show).join("") : p === null || p === undefined || p === false ? "" : escape(String(p)));

export const html = (strings: TemplateStringsArray, ...parts: Part[]) => new Raw(strings.reduce((out, s, i) => out + show(parts[i - 1]) + s));

/** A web address that is safe to link to, or null. Never "javascript:" or "data:". */
export function webLink(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export const outLink = (url: string, label: Part) => {
  const href = webLink(url);
  return href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>` : html`${label}`;
};
