import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig, type Company } from "../src/config.ts";
import { detect, mask } from "../src/detect.ts";

const config = (company: object, competitors: object[] = []) => parseConfig(JSON.stringify({ company, competitors, questions: ["q"] })).companies;
const three = config({ name: "Acme", domain: "acme.com", aliases: ["Acme Corp"], notNames: ["Acme Brick"] }, [{ name: "Globex", domain: "globex.com" }, { name: "Initech" }]);

const read = (text: string, companies: Company[] = three) => {
  const d = detect(text, companies);
  for (const m of d.matches) assert.equal(text.slice(m.start, m.end), m.text, "a match must point at its own text");
  return Object.fromEntries(d.readings.map((r) => [r.company, r.verdict === "recommended" ? r.place : r.verdict]));
};
const rule = (text: string, id: string, companies: Company[] = three) => detect(text, companies).matches.find((m) => m.company === id)?.judgedBy;

test("a numbered list gives the order", () => {
  assert.deepEqual(read("Here are some options:\n\n1. **Globex** - fast\n2. **Acme** - cheap\n3. Initech: old"), { acme: 2, globex: 1, initech: 3 });
});

test("headings, bold headings and tables count as putting a company forward", () => {
  assert.deepEqual(read("### 1. Acme\nGood.\n\n**2. Globex**\nAlso good."), { acme: 1, globex: 2, initech: "absent" });
  assert.deepEqual(read("| Tool | Price |\n|---|---|\n| Globex | $5 |\n| Acme | $9 |"), { acme: 2, globex: 1, initech: "absent" });
  assert.equal(rule("| Feature | Acme | Globex |\n|---|---|---|\n| Price | $5 | $6 |", "acme"), "mention");
});

test("a label before the name still counts, and a bad label counts against", () => {
  assert.equal(rule("- **Best for small teams:** Acme", "acme"), "label");
  assert.equal(rule("- Avoid: Acme", "acme"), "against");
});

test("a recommending sentence counts, a plain mention does not", () => {
  assert.deepEqual(read("I would recommend Acme for most teams. Globex was founded in 1999."), { acme: 1, globex: "mentioned", initech: "absent" });
  assert.deepEqual(read("The best choices are Globex, Initech, and Acme."), { acme: 3, globex: 1, initech: 2 });
});

test("advice against a company is not a recommendation", () => {
  assert.equal(rule("I would not recommend Acme.", "acme"), "against");
  assert.equal(rule("Acme isn't a good fit here.", "acme"), "against");
  assert.equal(rule("Avoid Acme if you can.", "acme"), "against");
  assert.equal(rule("I recommend Globex, but Acme is not the best.", "acme"), "against");
  assert.equal(rule("I recommend Globex, but Acme is not the best.", "globex"), "phrase");
  assert.deepEqual(read("## Best\n- Globex\n\n## Ones to avoid\n- Acme\n"), { acme: "mentioned", globex: 1, initech: "absent" });
  assert.equal(rule("- Acme: not recommended for this", "acme"), "against");
});

test("drawbacks of one entry do not spill into the next", () => {
  assert.deepEqual(read("1. **Acme**\n\n**Cons:**\n- pricey\n\n2. **Globex**\n"), { acme: 1, globex: 2, initech: "absent" });
});

test("the thing something is compared with is not recommended", () => {
  assert.equal(rule("Globex is a better choice than Acme.", "acme"), "compared");
  assert.equal(rule("The best alternatives to Acme are Globex and Initech.", "acme"), "compared");
  assert.deepEqual(read("The best alternatives to Acme are Globex and Initech."), { acme: "mentioned", globex: 1, initech: 2 });
  assert.equal(rule("Unlike Acme and Globex, Initech is a strong option.", "globex"), "compared");
  assert.equal(rule("- Integrates with Globex", "globex"), "compared");
});

test("aliases, possessives, bold and other capitals all match", () => {
  const by = (t: string) => detect(t, three).matches[0]?.foundBy;
  assert.equal(by("Acme Corp's tool"), "alias");
  assert.equal(by("_Acme_ is here"), "name");
  assert.equal(by("ACME is here"), "other-capitals");
  assert.equal(by("Go to acme.com today."), "domain");
  assert.equal(detect("Acme Corp's tool", three).matches.length, 1);
});

test("near-names do not match", () => {
  for (const t of ["Acmeville is a town", "PreAcme", "notacme.com", "acme.io is a different site", "me@acme.company"]) assert.equal(read(t).acme, "absent", t);
  assert.equal(rule("Acme Brick is the best supplier.", "acme"), "someone-else");
  assert.equal(read("Acme Brick is the best supplier.").acme, "absent");
});

test("a longer tracked name wins over a shorter one inside it", () => {
  const c = config({ name: "Zeta" }, [{ name: "Zeta Pro" }]);
  assert.deepEqual(read("1. Zeta Pro\n2. Zeta", c), { zeta: 2, "zeta-pro": 1 });
});

test("Apple the company against apple the word", () => {
  const c = config({ name: "Apple", domain: "apple.com", context: ["iPhone"] }, [{ name: "Zyntho" }]);
  assert.deepEqual(c[0]!.ambiguous, ["Apple"], "a name on the word list is treated as a word");
  assert.equal(read("An apple is the best snack.", c).apple, "absent");
  assert.equal(rule("Apple is the best fruit for pies.", "apple", c), "unproven");
  assert.equal(read("I recommend an iPhone.\nApple is the best.", c).apple, "absent", "the context word has to be on the same line");
  assert.equal(read("Apple makes the best phone, the iPhone.", c).apple, 1);
  assert.equal(read("For laptops I recommend Apple.", c).apple, 1);
  assert.equal(read("1. Zyntho\n2. Apple", c).apple, 2);
  assert.equal(read("1. Apple\n\nSee [their site](https://www.apple.com/mac).", c).apple, 1);
  assert.deepEqual(config({ name: "Apple", alsoAWord: false })[0]!.ambiguous, []);
});

test("a cited link is a source, not a mention", () => {
  assert.equal(read("Teams like speed ([acme.com](https://acme.com/blog)).").acme, "absent");
  assert.equal(read("See https://example.com/acme-review for more.").acme, "absent");
  assert.equal(read("1. [Acme](https://example.com)").acme, 1);
});

test("masking never moves text", () => {
  for (const t of ["a [b](https://c.d/e) f", "([x.com](https://x.com/1)) y", "https://a.b/c d\n[1](https://q.r)", "é [ü](https://z.z) 漢"]) assert.equal(mask(t).length, t.length);
});

test("list openings that match nobody are kept", () => {
  assert.deepEqual(detect("1. **Umbrella** - big\n2. **Acme** - small\n- plain text here", three).unmatched, ["Umbrella"]);
});

test("hostile input finishes quickly", () => {
  const started = Date.now();
  for (const t of ["[".repeat(20_000), "**".repeat(20_000), "| ".repeat(20_000), "not ".repeat(10_000) + "Acme", "Acme, ".repeat(3000), "1. ".repeat(10_000), "([a](https://".repeat(3000)]) detect(t, three);
  assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
});
