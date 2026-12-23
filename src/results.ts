/* Works out every number the report and the web app show, from one run. */
import { ENGINE_IDS, type Company, type EngineId } from "./config.ts";
import { call, holm, median, pairedP, separateP, share, type Call, type Share } from "./stats.ts";
import type { Answer, Run, Store, StoredReading } from "./store.ts";

/**
 * How your site figures in the sources of a question you lose. It says what to
 * work on: a page AI never found, one it found and passed over, or one it used
 * while putting somebody else forward.
 */
export type Reach = "cited" | "read" | "unseen" | "unknown";

/** What is counted. The demo has no text, so there it can only be "named". */
export type Measure = "recommended" | "named";

export interface Row {
  company: Company;
  share: Share;
  /** Named at all, recommended or not. */
  named: Share;
  engines: Map<EngineId, Share>;
  /** The middle place when it is recommended. */
  place: number | null;
  /** Position in the table. Companies with the same count share it. */
  rank: number;
  /** Against you: "ahead" means this company comes up more often than you, beyond luck. */
  against: Call | null;
  /** Answers that recommend only them, and only you. */
  onlyThem: number;
  onlyYou: number;
}

export interface QuestionRow {
  id: string;
  text: string;
  you: Share;
  /** Other companies, most often first. */
  others: Array<{ company: Company; n: number }>;
}

export interface SourceRow {
  domain: string;
  owner: Company | null;
  cited: number;
  read: number;
  pages: number;
  /** Of the answers citing it, how many recommend you. */
  withYou: number;
}

export class Results {
  readonly measure: Measure;
  /** Every stored answer, failed ones included. */
  readonly all: Answer[];
  /** The ones that finished. Every percentage is out of these. */
  readonly counted: Answer[];
  readonly engines: EngineId[];
  readonly you: Company;
  readonly others: Company[];
  readonly readings: Map<number, Map<string, StoredReading>>;
  readonly store: Store;
  readonly run: Run;

  constructor(store: Store, run: Run) {
    this.store = store;
    this.run = run;
    this.measure = run.kind === "demo" ? "named" : "recommended";
    this.all = store.answers(run.id);
    this.counted = this.all.filter((a) => a.status === "complete");
    this.engines = ENGINE_IDS.filter((e) => this.all.some((a) => a.engine === e));
    this.you = store.companies.find((c) => c.you)!;
    this.others = store.companies.filter((c) => !c.you);
    this.readings = new Map();
    for (const r of store.readings(run.id)) {
      if (!this.readings.has(r.answerId)) this.readings.set(r.answerId, new Map());
      this.readings.get(r.answerId)!.set(r.company, r);
    }
  }

  reading(answer: Answer, company: string): StoredReading | null {
    return this.readings.get(answer.id)?.get(company) ?? null;
  }
  named(answer: Answer, company: string): boolean {
    return (this.reading(answer, company)?.verdict ?? "absent") !== "absent";
  }
  /** Does this answer count for this company? */
  hit(answer: Answer, company: string): boolean {
    return this.measure === "named" ? this.named(answer, company) : this.reading(answer, company)?.verdict === "recommended";
  }
  hits(answers: Answer[], company: string): number {
    return answers.reduce((n, a) => n + Number(this.hit(a, company)), 0);
  }
  /** Companies an answer puts forward, in its order. */
  putForward(answer: Answer): Company[] {
    const place = (c: Company) => this.reading(answer, c.id)?.place ?? 999;
    return this.store.companies.filter((c) => this.hit(answer, c.id)).sort((a, b) => place(a) - place(b));
  }

  rows(answers = this.counted): Row[] {
    const n = answers.length;
    const yours = answers.map((a) => this.hit(a, this.you.id));
    const split = this.others.map((c) => {
      let onlyThem = 0;
      let onlyYou = 0;
      answers.forEach((a, i) => {
        const them = this.hit(a, c.id);
        if (them && !yours[i]) onlyThem++;
        if (!them && yours[i]) onlyYou++;
      });
      return { onlyThem, onlyYou };
    });
    const ps = holm(split.map((s) => pairedP(s.onlyThem, s.onlyYou)));
    const best = Math.min(1, pairedP(0, n) * Math.max(1, this.others.length));

    const rows = this.store.companies.map((company): Row => {
      const i = this.others.indexOf(company);
      const places = answers.map((a) => this.reading(a, company.id)).filter((r) => r?.verdict === "recommended" && r.place !== null);
      return {
        company,
        share: share(this.hits(answers, company.id), n),
        named: share(answers.filter((a) => this.named(a, company.id)).length, n),
        engines: new Map(
          this.engines.map((e) => {
            const of = answers.filter((a) => a.engine === e);
            return [e, share(this.hits(of, company.id), of.length)];
          }),
        ),
        place: median(places.map((r) => r!.place!)),
        rank: 0,
        against: i === -1 ? null : call(split[i]!.onlyThem - split[i]!.onlyYou, ps[i]!, best),
        onlyThem: split[i]?.onlyThem ?? 0,
        onlyYou: split[i]?.onlyYou ?? 0,
      };
    });
    rows.sort((a, b) => b.share.n - a.share.n || b.named.n - a.named.n || a.company.name.localeCompare(b.company.name));
    for (const r of rows) r.rank = 1 + rows.filter((x) => x.share.n > r.share.n).length;
    return rows;
  }

  questions(): QuestionRow[] {
    const byQuestion = Map.groupBy(this.all, (a) => a.questionId);
    return [...byQuestion].map(([id, all]) => {
      const answers = all.filter((a) => a.status === "complete");
      return {
        id,
        text: all[0]!.question,
        you: share(this.hits(answers, this.you.id), answers.length),
        others: this.others
          .map((company) => ({ company, n: this.hits(answers, company.id) }))
          .filter((o) => o.n > 0)
          .sort((a, b) => b.n - a.n),
      };
    });
  }

  /** Questions where somebody else is put forward and you never are, the most one-sided first. */
  missing(): QuestionRow[] {
    return this.questions()
      .filter((q) => q.you.of > 0 && q.you.n === 0 && q.others.length > 0)
      .sort((a, b) => b.others[0]!.n / b.you.of - a.others[0]!.n / a.you.of);
  }

  reach(questionId: string): Reach {
    const ids = new Set(this.counted.filter((a) => a.questionId === questionId).map((a) => a.id));
    const sources = this.sourcePages().filter((s) => ids.has(s.answerId));
    if (!this.you.domain || !sources.length) return "unknown";
    const mine = sources.filter((s) => this.owner(s.domain)?.you);
    return mine.some((s) => s.kind === "cited") ? "cited" : mine.length ? "read" : "unseen";
  }

  owner(domain: string): Company | null {
    return this.store.companies.find((c) => c.domain && (domain === c.domain || domain.endsWith(`.${c.domain}`))) ?? null;
  }

  private pages?: ReturnType<Store["sources"]>;
  sourcePages() {
    const ids = new Set(this.counted.map((a) => a.id));
    return (this.pages ??= this.store.sources(this.run.id).filter((s) => ids.has(s.answerId)));
  }

  sources(): SourceRow[] {
    const byId = new Map(this.counted.map((a) => [a.id, a]));
    return [...Map.groupBy(this.sourcePages(), (s) => s.domain)]
      .map(([domain, list]) => {
        const cited = new Set(list.filter((s) => s.kind === "cited").map((s) => s.answerId));
        const read = new Set(list.map((s) => s.answerId));
        return {
          domain,
          owner: this.owner(domain),
          cited: cited.size,
          read: read.size,
          pages: new Set(list.map((s) => s.url)).size,
          withYou: [...cited].filter((id) => this.hit(byId.get(id)!, this.you.id)).length,
        };
      })
      .sort((a, b) => b.cited - a.cited || b.read - a.read || a.domain.localeCompare(b.domain));
  }

  /** Answers that cite at least one page. */
  get citing(): number {
    return new Set(this.sourcePages().filter((s) => s.kind === "cited").map((s) => s.answerId)).size;
  }

  /** What was asked, of which models. Two runs can be compared only when these are the same. */
  get setup(): string {
    const questions = [...new Set(this.all.map((a) => a.questionId))].sort();
    const engines = [...new Set(this.all.map((a) => `${a.engine}:${a.modelAsked}:${a.webSearch}`))].sort();
    return JSON.stringify([this.run.kind, questions, engines]);
  }

  /** The latest earlier run with the same questions and models, and whether you moved. */
  since(): { run: Run; before: Share; call: Call } | null {
    for (const run of this.store.runs()) {
      if (run.id >= this.run.id || run.kind !== this.run.kind) continue;
      const earlier = new Results(this.store, run);
      if (!earlier.counted.length || earlier.setup !== this.setup) continue;
      const a = share(this.hits(this.counted, this.you.id), this.counted.length);
      const b = share(earlier.hits(earlier.counted, this.you.id), earlier.counted.length);
      return { run, before: b, call: call((a.share ?? 0) - (b.share ?? 0), separateP(b.n, b.of, a.n, a.of), separateP(0, b.of, a.of, a.of)) };
    }
    return null;
  }

  /** Answers where the model check lists different companies than the rules do. */
  disagreements(): Answer[] {
    const checks = new Map(this.store.modelChecks(this.run.id).filter((c) => !c.error).map((c) => [c.answerId, c.recommended]));
    return this.counted.filter((a) => {
      const check = checks.get(a.id);
      return check && this.store.companies.some((c) => check.includes(c.id) !== this.hit(a, c.id));
    });
  }
}

/** The run to open first: the latest real one, then the latest practice one. */
export const latestRun = (store: Store): Run | null => {
  const runs = store.runs().filter((r) => store.answers(r.id).length > 0);
  return runs.find((r) => r.kind === "live") ?? runs[0] ?? null;
};
