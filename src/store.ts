/*
 * The SQLite file. Answers are written once and never changed. Everything
 * worked out from them (matches, readings) can be rebuilt from the text, and is,
 * whenever your companies or the rules change. Corrections are kept apart, so
 * rebuilding never loses one.
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Company, EngineId } from "./config.ts";
import { detect, DETECTOR_VERSION, type FoundBy, type JudgedBy, type Verdict } from "./detect.ts";
import type { Source } from "./engines/types.ts";

/** live: real answers. practice: made up by this tool. demo: the published Rank.ai data. */
export type RunKind = "live" | "practice" | "demo";
/** open: running, or it was killed. capped: the spending or call limit stopped it. */
export type RunStatus = "open" | "finished" | "capped" | "stopped";
export type AnswerStatus = "complete" | "cut" | "refused" | "failed";

export interface Run {
  id: number;
  kind: RunKind;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  plannedAnswers: number;
  estimateUsd: number;
  capUsd: number;
  calls: number;
  spentUsd: number;
  note: string | null;
}

export interface NewAnswer {
  runId: number;
  question: string;
  engine: EngineId;
  sample: number;
  status: AnswerStatus;
  modelAsked: string;
  modelAnswered: string | null;
  webSearch: boolean;
  /** Null when the text is not available, as in the demo. */
  text: string | null;
  textHash: string | null;
  error: string | null;
  askedAt: string;
  tookMs: number;
  tries: number;
  input: number;
  output: number;
  searches: number;
  costUsd: number;
  sources: Source[];
}

export interface Answer extends Omit<NewAnswer, "sources"> {
  id: number;
  questionId: string;
}

export interface StoredReading {
  answerId: number;
  company: string;
  verdict: Verdict;
  place: number | null;
  matchId: number | null;
  /** Set when a person changed it. */
  correctedAt: string | null;
  note: string | null;
  ruleVerdict: Verdict;
}

export interface StoredMatch {
  id: number;
  answerId: number;
  company: string;
  start: number;
  end: number;
  text: string;
  foundBy: FoundBy;
  judgedBy: JudgedBy;
  because: string | null;
}

export interface ModelCheck {
  answerId: number;
  model: string;
  recommended: string[];
  error: string | null;
  checkedAt: string;
}

/** A page of yours that went live to win one question. */
export interface LivePage {
  id: number;
  url: string;
  questionId: string;
  question: string;
  liveAt: string;
}

export const questionId = (question: string) => createHash("sha256").update(question).digest("hex").slice(0, 10);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, startedAt TEXT NOT NULL, finishedAt TEXT,
    plannedAnswers INTEGER NOT NULL, estimateUsd REAL NOT NULL, capUsd REAL NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0, spentUsd REAL NOT NULL DEFAULT 0, note TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS answers (
    id INTEGER PRIMARY KEY, runId INTEGER NOT NULL REFERENCES runs(id), questionId TEXT NOT NULL, question TEXT NOT NULL,
    engine TEXT NOT NULL, sample INTEGER NOT NULL, status TEXT NOT NULL, modelAsked TEXT NOT NULL, modelAnswered TEXT,
    webSearch INTEGER NOT NULL, text TEXT, textHash TEXT, error TEXT, askedAt TEXT NOT NULL, tookMs INTEGER NOT NULL,
    tries INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, searches INTEGER NOT NULL, costUsd REAL NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS answersByRun ON answers(runId);
  CREATE TABLE IF NOT EXISTS sources (
    answerId INTEGER NOT NULL REFERENCES answers(id), position INTEGER NOT NULL, url TEXT NOT NULL, domain TEXT NOT NULL,
    title TEXT, kind TEXT NOT NULL, PRIMARY KEY (answerId, position)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY, answerId INTEGER NOT NULL REFERENCES answers(id), company TEXT NOT NULL, start INTEGER NOT NULL,
    end INTEGER NOT NULL, text TEXT NOT NULL, foundBy TEXT NOT NULL, judgedBy TEXT NOT NULL, because TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS matchesByAnswer ON matches(answerId);
  CREATE TABLE IF NOT EXISTS readings (
    answerId INTEGER NOT NULL REFERENCES answers(id), company TEXT NOT NULL, verdict TEXT NOT NULL, place INTEGER,
    matchId INTEGER REFERENCES matches(id), PRIMARY KEY (answerId, company)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS unmatched (answerId INTEGER NOT NULL REFERENCES answers(id), name TEXT NOT NULL, PRIMARY KEY (answerId, name)) STRICT;
  CREATE TABLE IF NOT EXISTS corrections (
    answerId INTEGER NOT NULL REFERENCES answers(id), company TEXT NOT NULL, verdict TEXT NOT NULL, note TEXT,
    correctedAt TEXT NOT NULL, PRIMARY KEY (answerId, company)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS modelChecks (
    answerId INTEGER PRIMARY KEY REFERENCES answers(id), model TEXT NOT NULL, recommended TEXT NOT NULL, error TEXT, checkedAt TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS livePages (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, questionId TEXT NOT NULL, question TEXT NOT NULL, liveAt TEXT NOT NULL, UNIQUE (url, questionId)
  ) STRICT;
`;

export const domainOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

export class Store {
  readonly db: DatabaseSync;
  companies: Company[] = [];

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    this.companies = JSON.parse(this.setting("companies") ?? "[]") as Company[];
  }

  close() {
    this.db.close();
  }

  private all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...args) as T[];
  }
  private one<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }
  private setting(key: string): string | null {
    return this.one<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value ?? null;
  }
  private set(key: string, value: string) {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  private together<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = work();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Sets the companies to look for. If they or the rules changed, every stored answer is read again, for free. */
  track(companies: Company[]): number {
    const key = `${DETECTOR_VERSION}:${createHash("sha256").update(JSON.stringify(companies)).digest("hex")}`;
    this.companies = companies;
    if (this.setting("readWith") === key) return 0;
    return this.together(() => {
      const answers = this.all<{ id: number; text: string }>("SELECT id, text FROM answers WHERE text IS NOT NULL AND status IN ('complete', 'cut')");
      this.db.exec("UPDATE readings SET matchId = NULL; DELETE FROM readings; DELETE FROM matches; DELETE FROM unmatched;");
      for (const a of answers) this.read(a.id, a.text);
      this.set("companies", JSON.stringify(companies));
      this.set("readWith", key);
      return answers.length;
    });
  }

  private read(answerId: number, text: string) {
    const d = detect(text, this.companies);
    const addMatch = this.db.prepare("INSERT INTO matches (answerId, company, start, end, text, foundBy, judgedBy, because) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const ids = d.matches.map((m) => Number(addMatch.run(answerId, m.company, m.start, m.end, m.text, m.foundBy, m.judgedBy, m.because).lastInsertRowid));
    const addReading = this.db.prepare("INSERT INTO readings (answerId, company, verdict, place, matchId) VALUES (?, ?, ?, ?, ?)");
    for (const r of d.readings) addReading.run(answerId, r.company, r.verdict, r.place, r.decidedBy === null ? null : ids[r.decidedBy]!);
    const addName = this.db.prepare("INSERT OR IGNORE INTO unmatched (answerId, name) VALUES (?, ?)");
    for (const name of d.unmatched) addName.run(answerId, name);
  }

  startRun(run: { kind: RunKind; plannedAnswers: number; estimateUsd: number; capUsd: number; note?: string; startedAt?: string }): number {
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO runs (kind, status, startedAt, plannedAnswers, estimateUsd, capUsd, note) VALUES (?, 'open', ?, ?, ?, ?, ?)")
      .run(run.kind, run.startedAt ?? new Date().toISOString(), run.plannedAnswers, run.estimateUsd, run.capUsd, run.note ?? null);
    return Number(lastInsertRowid);
  }
  spend(runId: number, calls: number, spentUsd: number) {
    this.db.prepare("UPDATE runs SET calls = ?, spentUsd = ? WHERE id = ?").run(calls, spentUsd, runId);
  }
  finishRun(runId: number, status: RunStatus, note: string | null, at = new Date().toISOString()) {
    this.db.prepare("UPDATE runs SET status = ?, note = ?, finishedAt = ? WHERE id = ?").run(status, note, at, runId);
  }

  addAnswer(a: NewAnswer): number {
    return this.together(() => {
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO answers (runId, questionId, question, engine, sample, status, modelAsked, modelAnswered, webSearch, text, textHash, error, askedAt, tookMs, tries, input, output, searches, costUsd)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(a.runId, questionId(a.question), a.question, a.engine, a.sample, a.status, a.modelAsked, a.modelAnswered, a.webSearch ? 1 : 0, a.text, a.textHash, a.error, a.askedAt, Math.round(a.tookMs), a.tries, a.input, a.output, a.searches, a.costUsd).lastInsertRowid,
      );
      const add = this.db.prepare("INSERT INTO sources (answerId, position, url, domain, title, kind) VALUES (?, ?, ?, ?, ?, ?)");
      a.sources.forEach((s, i) => add.run(id, i + 1, s.url, domainOf(s.url), s.title, s.kind));
      if (a.text !== null && (a.status === "complete" || a.status === "cut")) this.read(id, a.text);
      return id;
    });
  }

  /** For the demo, where the verdicts are published and the text is not. */
  addReading(answerId: number, company: string, verdict: Verdict) {
    this.db.prepare("INSERT INTO readings (answerId, company, verdict) VALUES (?, ?, ?)").run(answerId, company, verdict);
  }

  addModelCheck(c: ModelCheck) {
    this.db.prepare("INSERT OR REPLACE INTO modelChecks (answerId, model, recommended, error, checkedAt) VALUES (?, ?, ?, ?, ?)").run(c.answerId, c.model, JSON.stringify(c.recommended), c.error, c.checkedAt);
  }

  correct(answerId: number, company: string, verdict: Verdict, note: string | null) {
    this.db
      .prepare("INSERT INTO corrections (answerId, company, verdict, note, correctedAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET verdict = excluded.verdict, note = excluded.note, correctedAt = excluded.correctedAt")
      .run(answerId, company, verdict, note, new Date().toISOString());
  }
  uncorrect(answerId: number, company: string) {
    this.db.prepare("DELETE FROM corrections WHERE answerId = ? AND company = ?").run(answerId, company);
  }

  /** Notes that a page is live. Saying it again for the same page and question moves the date. */
  addLivePage(url: string, question: { id: string; text: string }, liveAt: string) {
    this.db
      .prepare("INSERT INTO livePages (url, questionId, question, liveAt) VALUES (?, ?, ?, ?) ON CONFLICT (url, questionId) DO UPDATE SET liveAt = excluded.liveAt")
      .run(url, question.id, question.text, liveAt);
  }
  livePages(): LivePage[] {
    return this.all<LivePage>("SELECT * FROM livePages ORDER BY liveAt DESC, id DESC");
  }

  runs(): Run[] {
    return this.all<Run>("SELECT * FROM runs ORDER BY id DESC");
  }
  run(id: number): Run | null {
    return this.one<Run>("SELECT * FROM runs WHERE id = ?", id) ?? null;
  }
  answers(runId: number): Answer[] {
    return this.all<Answer>(
      `SELECT id, runId, questionId, question, engine, sample, status, modelAsked, modelAnswered, webSearch, NULL AS text, textHash, error, askedAt, tookMs, tries, input, output, searches, costUsd
       FROM answers WHERE runId = ? ORDER BY id`,
      runId,
    ).map((a) => ({ ...a, webSearch: Boolean(a.webSearch) }));
  }
  answer(id: number): Answer | null {
    const a = this.one<Answer>("SELECT * FROM answers WHERE id = ?", id);
    return a ? { ...a, webSearch: Boolean(a.webSearch) } : null;
  }

  /** Readings with corrections applied. Places close up when a correction adds or removes a company. */
  readings(runId: number): StoredReading[] {
    const rows = this.all<StoredReading & { start: number | null }>(
      `SELECT r.answerId, r.company, COALESCE(c.verdict, r.verdict) AS verdict, r.place, r.matchId, c.correctedAt, c.note, r.verdict AS ruleVerdict, m.start
       FROM readings r JOIN answers a ON a.id = r.answerId
       LEFT JOIN corrections c ON c.answerId = r.answerId AND c.company = r.company
       LEFT JOIN matches m ON m.id = r.matchId
       WHERE a.runId = ? ORDER BY r.answerId`,
      runId,
    );
    const byAnswer = Map.groupBy(rows, (r) => r.answerId);
    for (const list of byAnswer.values()) {
      if (!list.some((r) => r.correctedAt)) continue;
      const put = list.filter((r) => r.verdict === "recommended").sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
      for (const r of list) r.place = null;
      // A company added by hand with no match in the text has no known place.
      put.filter((r) => r.start !== null).forEach((r, i) => (r.place = i + 1));
    }
    return rows;
  }
  matches(answerId: number): StoredMatch[] {
    return this.all<StoredMatch>("SELECT * FROM matches WHERE answerId = ? ORDER BY start", answerId);
  }
  sources(runId: number): Array<{ answerId: number; url: string; domain: string; title: string | null; kind: Source["kind"] }> {
    return this.all("SELECT s.answerId, s.url, s.domain, s.title, s.kind FROM sources s JOIN answers a ON a.id = s.answerId WHERE a.runId = ? ORDER BY s.answerId, s.position", runId);
  }
  modelCheck(answerId: number): ModelCheck | null {
    const c = this.one<Omit<ModelCheck, "recommended"> & { recommended: string }>("SELECT * FROM modelChecks WHERE answerId = ?", answerId);
    return c ? { ...c, recommended: JSON.parse(c.recommended) as string[] } : null;
  }
  modelChecks(runId: number): ModelCheck[] {
    return this.all<{ answerId: number }>("SELECT m.answerId FROM modelChecks m JOIN answers a ON a.id = m.answerId WHERE a.runId = ?", runId).map((r) => this.modelCheck(r.answerId)!);
  }
  unmatched(runId: number): Array<{ name: string; answers: number }> {
    return this.all(
      "SELECT u.name, COUNT(*) AS answers FROM unmatched u JOIN answers a ON a.id = u.answerId WHERE a.runId = ? AND a.status = 'complete' GROUP BY u.name HAVING COUNT(*) > 1 ORDER BY answers DESC, u.name LIMIT 12",
      runId,
    );
  }

  answersListing(runId: number, name: string): number[] {
    return this.all<{ id: number }>("SELECT a.id FROM unmatched u JOIN answers a ON a.id = u.answerId WHERE a.runId = ? AND u.name = ?", runId, name).map((r) => r.id);
  }

  /** What an answer from this model has used so far, once there are at least five. */
  usual(model: string, webSearch: boolean): { costUsd: number; answers: number } | null {
    const r = this.one<{ n: number; usd: number }>(
      "SELECT COUNT(*) AS n, AVG(costUsd) AS usd FROM answers a JOIN runs r ON r.id = a.runId WHERE r.kind = 'live' AND a.modelAsked = ? AND a.webSearch = ? AND a.status IN ('complete', 'cut')",
      model,
      webSearch ? 1 : 0,
    )!;
    return r.n >= 5 ? { costUsd: r.usd, answers: r.n } : null;
  }
}
