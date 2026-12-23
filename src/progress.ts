/*
 * Did the page work? For each page you say is live, the answers to its question
 * from before that day are set beside the answers since. Only the same models,
 * asked the same way, are compared.
 */
import { Results } from "./results.ts";
import { call, separateP, share, type Call, type Share } from "./stats.ts";
import type { LivePage, Run, Store } from "./store.ts";

export interface Progress {
  page: LivePage;
  question: string;
  before: Share;
  after: Share;
  /** Whether the question moved by more than luck. Null until there are answers on both sides. */
  change: Call | null;
  /** Your other questions over the same time. If they moved as much, the page may not be the reason. */
  others: { before: Share; after: Share } | null;
  /** Answers since that cite this very page, out of all of them. */
  cited: number;
  since: number;
}

const same = (url: string) => {
  const u = new URL(url);
  return u.host.replace(/^www\./, "") + u.pathname.replace(/\/$/, "");
};

export function progress(store: Store, kind: Run["kind"]): Progress[] {
  const runs = store.runs().filter((r) => r.kind === kind).map((r) => new Results(store, r));
  return store.livePages().map((page) => {
    const taken = runs.flatMap((r) => r.counted.map((a) => ({ a, r, how: `${a.engine}:${a.modelAsked}:${a.webSearch}`, late: a.askedAt >= page.liveAt })));
    const mine = taken.filter((t) => t.a.questionId === page.questionId);
    const both = (list: typeof taken) => {
      const ways = new Set(list.filter((t) => !t.late).map((t) => `${t.a.questionId}:${t.how}`));
      const later = new Set(list.filter((t) => t.late).map((t) => `${t.a.questionId}:${t.how}`));
      const fair = list.filter((t) => ways.has(`${t.a.questionId}:${t.how}`) && later.has(`${t.a.questionId}:${t.how}`));
      const of = (late: boolean) => {
        const side = fair.filter((t) => t.late === late);
        return share(side.filter((t) => t.r.hit(t.a, t.r.you.id)).length, side.length);
      };
      return { before: of(false), after: of(true) };
    };
    const { before, after } = both(mine);
    const rest = both(taken.filter((t) => t.a.questionId !== page.questionId));
    const late = taken.filter((t) => t.late);
    const here = same(page.url);
    return {
      page,
      question: mine[0]?.a.question ?? page.question,
      before,
      after,
      change: before.of && after.of ? call((after.share ?? 0) - (before.share ?? 0), separateP(before.n, before.of, after.n, after.of), separateP(0, before.of, after.of, after.of)) : null,
      others: rest.before.of && rest.after.of ? rest : null,
      cited: late.filter((t) => t.r.sourcePages().some((s) => s.answerId === t.a.id && s.kind === "cited" && same(s.url) === here)).length,
      since: late.length,
    };
  });
}
