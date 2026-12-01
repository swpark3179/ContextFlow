/**
 * 위키 반영 · 질의 · 점검의 진행 — 커맨드와 AI 실행을 순서대로 엮는다.
 *
 * **`wiki_apply` 전에는 아무것도 쓰지 않는다.** LLM 호출이 전부 끝나 페이지가 손에 들어온
 * 뒤 한 번에 쓴다. 중간에 실패하거나 취소하면 위키는 그대로이고, 그 업무는 "반영 대기" 로
 * 남아 다시 시도할 수 있다.
 */
import type { AiRoute } from "../ai";
import type { AiSettings, PromptPack } from "../ai";
import * as api from "../api";
import { segments } from "../category";
import { injectionFor } from "../promptPacks";
import { CANCELED, runWithRetry } from "../runOnce";
import { guessSummary, parsePageBlocks } from "./blocks";
import { inCategory, narrowHits, taskCategories, type CatTask } from "./categories";
import { extractWikiLinks, resolveLink } from "./links";
import { correctionsBlock, parseCorrections, relevantCorrections, type CorrectionEntry } from "./corrections";
import {
  CITE_LABEL,
  CORRECT_MAX_TOKENS,
  buildCorrectPrompt,
  parseFix,
  FIND_MAX_TOKENS,
  FIND_THRESHOLD,
  READ_LABEL,
  buildFindPrompt,
  historyTurns,
  parseCites,
  parseFind,
  parseRead,
  stripFences,
  INTEGRATE_MAX_TOKENS,
  LINT_MAX_TOKENS,
  QUERY_MAX_TOKENS,
  SOURCE_MAX_TOKENS,
  WIKI_TEMPERATURE,
  buildIntegratePrompt,
  buildLintPrompt,
  buildQueryPrompt,
  buildSourcePrompt,
  buildWikiSystemPrompt,
  parseLint,
  parsePlan,
  pickContextPages,
  type AiLintIssue,
  type ChatTurnText,
} from "./prompts";
import {
  WEB_LABEL,
  WEB_READ_MAX_TOKENS,
  WEB_ROUNDS,
  WEB_TEMPERATURE,
  buildWebReadPrompt,
  buildWebSystemPrompt,
  citedWebSources,
  numberSources,
  parseWebSearch,
  snippetsAsFindings,
  type WebFinding,
  type WebRequest,
  type WebSource,
} from "./web";

/** 기능이 쓸 FabriX 모델 — `routeRun(useAi.getState(), feature)`. */
export type Route = AiRoute;

/** 프롬프트 팩 주입에 필요한 AI 설정 조각. */
export interface PackSource {
  packs: PromptPack[];
  settings: AiSettings | null;
}

export interface IngestOptions {
  root: string;
  taskId: string;
  route: Route;
  depth: "light" | "full";
  maxPages: number;
  ai: PackSource;
  signal?: AbortSignal;
  /** 진행 단계 한 줄(화면 표시용). */
  onStep?: (step: string) => void;
}

export interface IngestOutcome {
  result: api.WikiApplyResult;
  /** log.md 에도 남긴 부가 사정(잘림 · 관련 페이지 실패 …). */
  notes: string[];
}

async function readSchema(root: string): Promise<string> {
  return api.readTextFile(`${root}/Wiki/SCHEMA.md`).catch(() => "");
}

function canceled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error(CANCELED);
}

/**
 * 업무 하나를 위키에 반영한다. 실패하면 던진다(사유 문구 그대로) — 큐가 그 업무를 실패로
 * 표시하고 다음으로 넘어간다.
 */
export async function ingestTask(o: IngestOptions): Promise<IngestOutcome> {
  const step = (s: string) => o.onStep?.(s);
  const notes: string[] = [];

  step("원본 읽는 중");
  await api.wikiInit(o.root);
  const bundle = await api.wikiReadSource(o.root, o.taskId);
  const [schema, status] = await Promise.all([readSchema(o.root), api.wikiStatus(o.root, 0)]);
  const pages = status.pages;
  const head = bundle.files[0]?.text?.slice(0, 600) ?? "";
  // 카테고리 이름도 검색어에 더한다 — 같은 분류의 페이지가 관련 페이지 목록에서 앞서게.
  const { title, tags, category } = bundle.task;
  const query = [title, tags.join(" "), segments(category).join(" "), head].join(" ");
  const related = await api.wikiSearch(o.root, query, 30).catch(() => [] as api.WikiHit[]);
  canceled(o.signal);
  // 사람이 바로잡은 내용 — 원본에 옛 값이 남아 있어도 되살리지 않게 프롬프트에 싣는다.
  const corrections = await readCorrections(o.root);
  const bundleText = bundle.files.map((f) => f.text ?? "").join("\n");
  const srcCorrections = correctionsBlock(
    relevantCorrections(corrections, [bundle.sourceStem, ...related.slice(0, 10).map((h) => h.stem)], bundleText),
  );
  // 사람이 고친 소스 페이지면 그 본문을 보여 주고 고친 내용을 유지하며 합치게 한다(해시를 보내야 백엔드가 쓴다).
  const existingSource = pages.find((p) => p.kind === "source" && p.taskId === o.taskId);
  const editedSource =
    existingSource?.edited ? (await api.wikiReadPages(o.root, [existingSource.path]).catch(() => []))[0] : undefined;
  canceled(o.signal);

  const system = buildWikiSystemPrompt();
  const base = {
    model: o.route.model,
    systemPrompt: system,
    temperature: WIKI_TEMPERATURE,
  };

  // ── 호출 A: 소스 페이지 + 계획 ───────────────────────────────────────────
  step("소스 페이지 쓰는 중");
  const a = await runWithRetry(
    {
      ...base,
      maxTokens: SOURCE_MAX_TOKENS,
      prompt: buildSourcePrompt({
        schema,
        bundle,
        related,
        pages,
        depth: o.depth,
        maxPages: o.maxPages,
        inject: injectionFor("wiki.ingest", o.ai.packs, o.ai.settings),
        corrections: srcCorrections,
        edited: editedSource?.content,
      }),
    },
    { signal: o.signal },
  );
  canceled(o.signal);
  if (!a.ok && !a.text.trim()) throw new Error(a.error ?? "응답이 비어 있습니다");

  const src = parsePageBlocks(a.text).get("source");
  if (!src || !src.body.trim()) {
    throw new Error(
      a.truncated
        ? "응답이 출력 길이 상한에서 잘려 소스 페이지를 받지 못했습니다 (설정에서 출력 토큰 상한을 올려 보세요)"
        : "출력 형식(<<<PAGE source>>> 블록)을 지키지 않았습니다",
    );
  }
  if (!src.complete) notes.push("소스 페이지 응답이 잘려 뒷부분이 빠졌을 수 있습니다");

  const plan = parsePlan(a.text, { maxPages: o.maxPages, light: o.depth === "light", pages });
  if (!plan && o.depth === "full") notes.push("반영 계획을 읽지 못해 소스 페이지만 썼습니다");

  const writes: api.WikiPageWrite[] = [
    {
      kind: "source",
      title: bundle.task.title,
      body: src.body,
      summary: plan?.summary || src.summary || guessSummary(src.body),
      tags: plan?.tags.length ? plan.tags : bundle.task.tags,
      baseHash: editedSource?.hash ?? null,
    },
  ];
  if (editedSource) notes.push("사람이 고친 소스 페이지 — 고친 내용을 유지하며 합쳤습니다");

  // ── 호출 B: 관련 페이지 ─────────────────────────────────────────────────
  const items = plan?.pages ?? [];
  if (o.depth === "full" && items.length) {
    step(`관련 페이지 ${items.length}장 고치는 중`);
    const paths = items.filter((it) => it.existing).map((it) => it.existing!.path);
    const current = paths.length ? await api.wikiReadPages(o.root, paths) : [];
    const byPath = Object.fromEntries(current.map((p) => [p.path, p]));
    canceled(o.signal);

    const b = await runWithRetry(
      {
        ...base,
        maxTokens: INTEGRATE_MAX_TOKENS,
        prompt: buildIntegratePrompt({
          schema,
          title: bundle.task.title,
          sourceStem: bundle.sourceStem,
          sourceBody: src.body,
          items,
          current: Object.fromEntries(current.map((p) => [p.path, p.content])),
          pages,
          reingest: bundle.reingest,
          inject: injectionFor("wiki.ingest", o.ai.packs, o.ai.settings),
          corrections: correctionsBlock(
            relevantCorrections(corrections, items.map((it) => it.existing?.stem ?? it.title), current.map((c) => c.content).join("\n")),
          ),
        }),
      },
      { signal: o.signal },
    );
    canceled(o.signal);

    if (!b.text.trim()) {
      // 관련 페이지는 부가물이다 — 실패해도 소스 페이지는 쓴다.
      notes.push(`관련 페이지를 고치지 못했습니다: ${b.error ?? "응답 없음"}`);
    } else {
      const blocks = parsePageBlocks(b.text);
      items.forEach((it, n) => {
        const blk = blocks.get(String(n + 1));
        if (!blk || !blk.body.trim()) {
          notes.push(`응답에 없어 쓰지 못함: ${it.title}`);
          return;
        }
        // 잘린 블록은 쓰지 않는다 — 기존 페이지를 반쪽짜리로 덮으면 내용을 잃는다.
        if (!blk.complete) {
          notes.push(`응답이 잘려 쓰지 못함: ${it.title}`);
          return;
        }
        const cur = it.existing ? byPath[it.existing.path] : undefined;
        writes.push({
          kind: it.type,
          title: it.title,
          body: blk.body,
          summary: blk.summary || guessSummary(blk.body),
          // 기존 페이지인데 본문을 못 읽었으면 해시도 없다 — 백엔드가 덮어쓰지 않고 덧붙인다.
          baseHash: cur?.hash ?? null,
        });
      });
    }
  }

  canceled(o.signal);
  step("위키에 쓰는 중");
  const result = await api.wikiApply(o.root, {
    op: "ingest",
    title: bundle.task.title,
    taskId: o.taskId,
    pages: writes,
    log: notes,
  });
  return { result, notes };
}

export interface AskOutcome {
  answer: string;
  /** 답에 인용된 위키 페이지(실제로 있는 것만). */
  cited: api.WikiPageMeta[];
  /** 프롬프트에 본문을 실은 페이지. */
  used: api.WikiPageMeta[];
  /** 답이 `[웹n]` 으로 인용한 웹 출처. */
  webCited: WebSource[];
  /** 웹 결과 정리에 쓰인 출처(답이 아무것도 인용하지 않았을 때 보여 준다). */
  webUsed: WebSource[];
  /** 이번 질문에서 실제로 검색한 검색어. */
  searches: string[];
  /** 검색 · 정리 실패 사유(답은 그것 없이 나왔다). */
  webErrors: string[];
  /** 답의 근거 원문 문장 — 페이지에서 찾아 칠한다(`wikicite`). */
  quotes: { path: string; title: string; quote: string }[];
  /** 색인에서 고른 · 더 읽은 페이지가 있었는가(진행 표시 · 기록용). */
  picked: { byIndex: number; readMore: number };
}

/** 위키 질의 중 웹 검색 — 쓸 정리 모델과 브라우저 옵션. */
export interface AskWeb {
  /** 웹 검색 연결(기능별 AI 연결의 "웹 검색"). */
  route: Route;
  browser: api.BrowserOptions;
  /** 검색어마다 본문을 읽을 결과 수. */
  pages: number;
}

/** 질의 한 번에 본문을 싣는 페이지 수. */
const QUERY_PAGES = 6;

/**
 * 묻기를 한정할 카테고리. `key` 는 거르기 키(미분류 `""`, 하위 포함), `label` 은 표시 이름(`a › b`),
 * `tasks` 는 멤버십을 셀 전체 업무다.
 */
export interface AskScope {
  key: string;
  label: string;
  tasks: CatTask[];
}

/**
 * 위키에 묻는다 — 로컬 검색으로 페이지를 고르고, 그 본문으로 답하게 한다.
 *
 * 대화를 이어 갈 때는 `history`(앞선 턴의 질문과 답)와 `carry`(앞선 답이 인용한 페이지
 * 경로)를 준다. 이어지는 질문은 그것만으로는 검색이 안 되므로, 앞선 질문과 합친 검색과
 * 앞선 인용을 함께 후보로 둔다(`pickContextPages`).
 *
 * `scope` 를 주면 그 카테고리의 페이지만 근거로 고른다. 멤버십은 화면이 센 것을 받지 않고 여기서
 * 새로 읽은 페이지로 다시 센다 — 그사이 반영이 페이지를 더했을 수 있다. 검색은 모두 받아 거른 뒤에
 * 자르고(`narrowHits`, 먼저 자르면 그 카테고리의 결과가 앞의 다른 결과에 밀려 사라진다), 앞선 인용과
 * 목록도 범위 안만 싣는다. 걸러지지 않는 것은 셋이다.
 *
 * * 인용 풀이 — 답이 범위 밖 페이지를 `[[링크]]` 로 적어도(이력에서 왔거나 모델이 기억한 이름) 칩으로 연다.
 * * 이력 — 앞선 질문과 답은 범위를 바꾸기 전의 것이라도 그대로 맥락이다.
 * * 웹 검색 — 범위와 상관없다.
 */
export async function askWiki(o: {
  root: string;
  question: string;
  route: Route;
  ai: PackSource;
  history?: ChatTurnText[];
  carry?: string[];
  /** 주면 AI 가 웹 검색을 요청할 수 있다. */
  web?: AskWeb | null;
  /** 주면 그 카테고리의 페이지만 근거로 고른다. */
  scope?: AskScope | null;
  signal?: AbortSignal;
  onPartial?: (text: string) => void;
  /** 답하는 모델의 생각 토큰 — 받은 길이와 마지막 줄(`runOnce` 의 `onThinking`). */
  onThinking?: (length: number, tail: string) => void;
  /** 진행 단계 한 줄(웹 검색 · 페이지 읽기 · 정리). */
  onStep?: (step: string) => void;
}): Promise<AskOutcome> {
  const status = await api.wikiStatus(o.root, 0);
  const pages = status.pages;
  if (!pages.length) throw new Error("위키가 비어 있습니다 — 먼저 업무를 반영하세요");
  const scope = o.scope ?? null;
  let inScope = pages;
  if (scope) {
    const idx = taskCategories(scope.tasks);
    inScope = pages.filter((p) => inCategory(p, scope.key, idx));
    if (!inScope.length) throw new Error(`‘${scope.label}’ 카테고리에 위키 페이지가 없습니다`);
  }
  const scopePaths = scope ? new Set(inScope.map((p) => p.path)) : null;
  const limit = scope ? Math.max(QUERY_PAGES, pages.length) : QUERY_PAGES;
  const narrow = (hits: api.WikiHit[]) => (scopePaths ? narrowHits(hits, scopePaths, QUERY_PAGES) : hits);
  const history = o.history ?? [];
  const prev = history[history.length - 1]?.question;

  // 색인 우선(Karpathy LLM Wiki): 위키가 크면 먼저 전체 목록(이름 · 요약)에서 읽을 페이지와 검색어를 고르게 한다 —
  // 질문의 낱말이 페이지의 낱말과 다를 때(동의어 · 약어) 키워드 검색만으로는 놓치는 페이지를 잡는다. 실패하면 조용히
  // 검색만으로 간다.
  let planPaths: string[] = [];
  let kwHits: api.WikiHit[] = [];
  if (inScope.length > FIND_THRESHOLD) {
    o.onStep?.("위키 색인에서 읽을 페이지 고르는 중");
    const plan = await runWithRetry(
      {
        model: o.route.model,
        systemPrompt: buildWikiSystemPrompt(),
        temperature: 0.1,
        maxTokens: FIND_MAX_TOKENS,
        prompt: buildFindPrompt({ question: o.question, history, catalog: inScope, scope: scope?.label }),
      },
      { signal: o.signal },
    );
    canceled(o.signal);
    const found = plan.ok || plan.text ? parseFind(plan.text) : null;
    if (found) {
      planPaths = found.pages
        .map((n) => resolveLink(n, inScope)?.path)
        .filter((x): x is string => !!x);
      if (found.keywords.length) {
        kwHits = await api.wikiSearch(o.root, found.keywords.join(" "), limit).then(narrow).catch(() => []);
      }
    }
  }

  const [hits, ctxHits] = await Promise.all([
    api.wikiSearch(o.root, o.question, limit).then(narrow),
    prev ? api.wikiSearch(o.root, `${o.question} ${prev}`, limit).then(narrow) : Promise.resolve([]),
  ]);
  const carry = (o.carry ?? []).filter((p) => !scopePaths || scopePaths.has(p)).slice(0, 3);
  const lists = [hits.map((h) => h.path), carry, ctxHits.map((h) => h.path)];
  if (planPaths.length || kwHits.length) lists.unshift(planPaths, kwHits.map((h) => h.path));
  const picked = pickContextPages(lists, QUERY_PAGES);
  const used = picked
    .map((path) => pages.find((p) => p.path === path))
    .filter((p): p is api.WikiPageMeta => !!p);
  const bodies = used.length ? await api.wikiReadPages(o.root, used.map((p) => p.path)) : [];
  canceled(o.signal);

  const queryPages = used.map((p) => ({
    stem: p.stem,
    title: p.title,
    kind: p.kind,
    content: bodies.find((b) => b.path === p.path)?.content ?? "",
  }));
  const findings: WebFinding[] = [];
  const searches: string[] = [];
  const webErrors: string[] = [];
  let answer = "";
  let quotes: { page: string; quote: string }[] = [];
  let readMore = 0;
  let webRounds = 0;
  // 앞선 대화는 프롬프트에 접어 넣지 않고 FabriX `contents` 교대 배열로 보낸다(진짜 다중 턴).
  const turns = historyTurns(history);

  // 한 바퀴 = 모델 한 번. 근거가 부족하면 첫 바퀴에 한 번 페이지를 더 읽고(`wikiread`), 웹 검색이 켜져 있으면
  // 모델이 검색을 요청할 때마다 검색 → 정리 → 다시 묻기를 `WEB_ROUNDS` 번까지 하고, 마지막 바퀴는 검색 없이 답하게 한다.
  for (let round = 0; ; round++) {
    const remaining = o.web ? WEB_ROUNDS - webRounds : 0;
    const canRead = readMore === 0 && webRounds === 0;
    o.onStep?.(round === 0 ? "답 쓰는 중" : readMore && !webRounds ? "더 읽은 페이지로 답 쓰는 중" : "웹 검색 결과로 답 쓰는 중");
    const run = await runWithRetry(
      {
        model: o.route.model,
        systemPrompt: buildWikiSystemPrompt(),
        temperature: WIKI_TEMPERATURE,
        maxTokens: QUERY_MAX_TOKENS,
        history: turns,
        prompt: buildQueryPrompt({
          question: o.question,
          pages: queryPages,
          catalog: inScope,
          inject: injectionFor("wiki.query", o.ai.packs, o.ai.settings),
          continued: turns.length > 0,
          web: o.web ? { remaining, findings } : null,
          scope: scope?.label,
          readMore: canRead,
        }),
      },
      {
        signal: o.signal,
        // 펜스(웹 검색 · 더 읽기 · 근거 문장)가 시작되면 그 앞까지만 보여 준다 — 펜스가 답처럼 흘러나오면 안 된다.
        onPartial: o.onPartial ? (t) => o.onPartial!(stripFences(t, [WEB_LABEL, READ_LABEL, CITE_LABEL])) : undefined,
        onThinking: o.onThinking,
      },
    );
    canceled(o.signal);
    if (!run.ok && !run.text.trim()) throw new Error(run.error ?? "응답이 비어 있습니다");

    // 더 읽기 — 목록에서 고른 페이지 본문을 붙여 다시 묻는다(한 번).
    const more = canRead ? parseRead(run.text) : null;
    if (more) {
      const fresh = more
        .map((n) => resolveLink(n, inScope))
        .filter((p): p is api.WikiPageMeta => !!p && !used.some((u) => u.path === p.path));
      readMore = Math.max(1, fresh.length);
      if (fresh.length) {
        o.onPartial?.("");
        o.onStep?.(`페이지 ${fresh.length}장 더 읽는 중`);
        const extra = await api.wikiReadPages(o.root, fresh.map((p) => p.path));
        canceled(o.signal);
        used.push(...fresh);
        queryPages.push(
          ...fresh.map((p) => ({
            stem: p.stem,
            title: p.title,
            kind: p.kind,
            content: extra.find((b) => b.path === p.path)?.content ?? "",
          })),
        );
        continue;
      }
    }

    const req = o.web && remaining > 0 ? parseWebSearch(run.text) : null;
    if (!req) {
      const cites = parseCites(stripFences(run.text, [WEB_LABEL, READ_LABEL]) + cutFrom(run.text, CITE_LABEL));
      answer = cites.answer;
      quotes = cites.quotes;
      if (!answer) {
        const asked = o.web && run.text.includes("```" + WEB_LABEL);
        throw new Error(asked ? "AI 가 검색만 요청하고 답을 내지 못했습니다" : (run.error ?? "응답이 비어 있습니다"));
      }
      break;
    }
    webRounds++;
    o.onPartial?.("");
    searches.push(...req.queries);
    const known = findings.flatMap((f) => f.sources);
    const finding = await webRound({
      req,
      web: o.web!,
      question: o.question,
      context: history.map((h) => h.question),
      known,
      ai: o.ai,
      signal: o.signal,
      onStep: o.onStep,
    });
    if (finding.error) webErrors.push(finding.error);
    findings.push(finding);
  }

  // 인용은 범위와 상관없이 전체 페이지로 푼다.
  const cited: api.WikiPageMeta[] = [];
  for (const l of extractWikiLinks(answer)) {
    const p = resolveLink(l.target, pages);
    if (p && !cited.includes(p)) cited.push(p);
  }
  const web = citedWebSources(answer, findings);
  // 근거 문장은 페이지로 풀리는 것만 — 화면이 그 페이지를 열어 문장을 칠한다.
  const quoted = quotes
    .map((q) => {
      const p = resolveLink(q.page, pages);
      return p ? { path: p.path, title: p.title, quote: q.quote } : null;
    })
    .filter((x): x is { path: string; title: string; quote: string } => !!x);
  return {
    answer,
    cited,
    used,
    webCited: web.cited,
    webUsed: web.used,
    searches,
    webErrors,
    quotes: quoted,
    picked: { byIndex: planPaths.length, readMore: readMore ? used.length - picked.length : 0 },
  };
}

/** `text` 에서 ``` + label 펜스부터 끝까지(없으면 빈 글). */
function cutFrom(text: string, label: string): string {
  const at = text.indexOf("```" + label);
  return at < 0 ? "" : "\n" + text.slice(at);
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/**
 * 검색 한 바퀴 — 브라우저로 검색하고, 결과 몇 장의 본문을 읽고, 웹 검색 연결의 모델로 추린다.
 *
 * 실패해도 던지지 않는다(취소만 던진다). 검색이 막혔거나 정리 모델이 실패해도 질의 모델은 위키로
 * 답할 수 있어야 하므로, 사유를 `error` 에 담아 돌려준다. 정리 모델이 실패하면 결과 목록의 요약을
 * 그대로 사실 목록으로 쓴다.
 */
async function webRound(o: {
  req: WebRequest;
  web: AskWeb;
  question: string;
  context: string[];
  known: WebSource[];
  ai: PackSource;
  signal?: AbortSignal;
  onStep?: (step: string) => void;
}): Promise<WebFinding> {
  const step = (s: string) => o.onStep?.(s);
  const serps: api.SerpResult[] = [];
  const errors: string[] = [];
  for (const q of o.req.queries) {
    step(`웹 검색: ${q}`);
    try {
      serps.push(await api.webSearch(o.web.browser, q));
    } catch (e) {
      errors.push(api.errMessage(e));
    }
    canceled(o.signal);
  }
  const startAt = o.known.reduce((m, s) => Math.max(m, s.n), 0);
  const { sources, read } = numberSources(serps, startAt, Math.max(0, o.web.pages), o.known);
  const base = { queries: o.req.queries, reason: o.req.reason, sources };
  if (!sources.length) {
    const seenOnly = serps.some((r) => r.results.length > 0);
    const why = seenOnly ? "새 검색 결과가 없습니다 — 앞서 찾은 페이지와 같습니다" : "검색 결과가 없습니다";
    return { ...base, summary: "", error: errors[0] ?? why };
  }

  const pages: { source: WebSource; page: api.WebPage }[] = [];
  for (const [n, src] of read.entries()) {
    step(`웹 페이지 읽는 중 ${n + 1}/${read.length} · ${hostOf(src.url)}`);
    try {
      pages.push({ source: src, page: await api.webRead(o.web.browser, src.url) });
    } catch {
      /* 못 연 페이지는 결과 목록의 요약으로 대신한다 */
    }
    canceled(o.signal);
  }

  step("웹 검색 결과 정리 중");
  const run = await runWithRetry(
    {
      model: o.web.route.model,
      systemPrompt: buildWebSystemPrompt(),
      temperature: WEB_TEMPERATURE,
      maxTokens: WEB_READ_MAX_TOKENS,
      prompt: buildWebReadPrompt({
        question: o.question,
        context: o.context,
        reason: o.req.reason,
        sources,
        pages,
        inject: injectionFor("wiki.web", o.ai.packs, o.ai.settings),
      }),
    },
    { signal: o.signal },
  );
  canceled(o.signal);
  if (run.text.trim()) return { ...base, summary: run.text.trim() };
  return {
    ...base,
    summary: snippetsAsFindings(sources),
    error: `검색 결과를 정리하지 못해 요약만 썼습니다: ${run.error ?? "응답이 비어 있습니다"}`,
  };
}

/**
 * 답변을 위키로 되돌린다 — `answers/` 페이지 + log 의 `query` 항목.
 *
 * 대화 중간의 답이면 `context` 에 앞선 질문을 준다. "그럼 두 번째는?" 같은 질문은 그것만
 * 남기면 나중에 읽을 때 무엇을 물었는지 알 수 없다.
 */
export async function fileAnswer(o: {
  root: string;
  question: string;
  answer: string;
  cited: api.WikiPageMeta[];
  context?: string[];
  /** 답이 `[웹n]` 으로 인용한 웹 출처 — 본문 끝에 출처 목록으로 남긴다. */
  web?: WebSource[];
}): Promise<api.WikiApplyResult> {
  // 끝의 물음표 · 마침표는 뺀다 — 파일 이름에서 `-` 로 바뀌어 "순서는-.md" 가 된다.
  const q = o.question.trim().replace(/\s+/g, " ").replace(/[?？!.。\s]+$/, "");
  const title = [...q].slice(0, 60).join("");
  const sources = [
    ...new Set(o.cited.flatMap((p) => (p.kind === "source" && p.taskId ? [p.taskId] : p.sources))),
  ];
  return api.wikiApply(o.root, {
    op: "query",
    title,
    pages: [
      {
        kind: "answer",
        title,
        body: [
          `# ${title}`,
          "",
          `> 질문: ${o.question.trim()}`,
          ...(o.context?.length ? [`> 앞선 질문: ${o.context.map((c) => c.trim()).join(" → ")}`] : []),
          "",
          o.answer,
          ...(o.web?.length
            ? ["", "## 웹 출처", "", ...o.web.map((w) => `- [웹${w.n}] [${w.title.replace(/[[\]]/g, "")}](${w.url})`)]
            : []),
        ].join("\n"),
        summary: guessSummary(o.answer),
        sources,
      },
    ],
  });
}

/** AI 점검 — 카탈로그(요약)만 보내 모순 · 누락을 보고받는다. 위키는 고치지 않는다. */
export async function aiLint(o: {
  root: string;
  route: Route;
  ai: PackSource;
  localIssues: api.WikiLintIssue[];
  signal?: AbortSignal;
}): Promise<AiLintIssue[]> {
  const status = await api.wikiStatus(o.root, 0);
  if (!status.pages.length) return [];
  const run = await runWithRetry(
    {
      model: o.route.model,
      systemPrompt: buildWikiSystemPrompt(),
      temperature: WIKI_TEMPERATURE,
      maxTokens: LINT_MAX_TOKENS,
      prompt: buildLintPrompt({
        catalog: status.pages,
        localIssues: o.localIssues.map((i) => `- ${i.kind}: ${i.path} — ${i.detail}`),
        inject: injectionFor("wiki.lint", o.ai.packs, o.ai.settings),
      }),
    },
    { signal: o.signal },
  );
  if (!run.ok && !run.text.trim()) throw new Error(run.error ?? "응답이 비어 있습니다");
  const issues = parseLint(run.text);
  if (!issues) throw new Error("출력 형식(```wikilint 펜스)을 지키지 않았습니다");
  await api
    .wikiApply(o.root, {
      op: "lint",
      title: `AI 점검 — ${issues.length}건`,
      pages: [],
      log: issues.map((i) => `${i.kind}: ${i.pages.join(", ")} — ${i.detail}`),
    })
    .catch(() => {});
  return issues;
}

/* ── 정정 ──────────────────────────────────────────────────────────────── */

/** `Wiki/CORRECTIONS.md` 의 항목들. 없으면 빈 목록. */
export async function readCorrections(root: string): Promise<CorrectionEntry[]> {
  try {
    const [page] = await api.wikiReadPages(root, ["CORRECTIONS.md"]);
    return page ? parseCorrections(page.content) : [];
  } catch {
    return [];
  }
}

/** 정정안 한 장 — 지금 본문(`before`)과 고친 본문(`after`). */
export interface CorrectionProposal {
  path: string;
  title: string;
  kind: api.WikiKind;
  stem: string;
  hash: string;
  before: string;
  after: string;
}

/** 정정할 페이지를 모은다 — 짚은 페이지, 틀린 문장이 그대로 나오는 페이지, 내용이 가까운 페이지 순으로 `cap` 장. */
export async function correctionCandidates(o: {
  root: string;
  wrong: string;
  right: string;
  focus: string[];
  cap?: number;
}): Promise<api.WikiPageMeta[]> {
  const cap = o.cap ?? 6;
  const status = await api.wikiStatus(o.root, 0);
  const pages = status.pages.filter((p) => p.kind !== "ledger");
  const wrong = o.wrong.trim();
  const [literal, near] = await Promise.all([
    wrong.length >= 2 ? api.wikiSearch(o.root, `"${wrong.replace(/"/g, " ")}"`, 20, true).catch(() => []) : Promise.resolve([]),
    api.wikiSearch(o.root, `${wrong} ${o.right}`.trim(), 10).catch(() => []),
  ]);
  const order = pickContextPages([o.focus, literal.map((h) => h.path), near.map((h) => h.path)], cap);
  return order.map((path) => pages.find((p) => p.path === path)).filter((p): p is api.WikiPageMeta => !!p);
}

/**
 * 정정안을 만든다 — 모은 페이지를 보여 주고 바로잡은 전체 본문을 받는다. 바꾼 것이 있는 페이지만 돌려준다.
 * 쓰지 않는다 — 화면이 줄 단위로 견줘 보여 주고 사람이 고른 것만 `applyCorrection` 으로 쓴다.
 */
export async function proposeCorrection(o: {
  root: string;
  route: Route;
  ai: PackSource;
  wrong: string;
  right: string;
  reason: string;
  context?: string;
  focus: string[];
  signal?: AbortSignal;
  onStep?: (step: string) => void;
}): Promise<{ proposals: CorrectionProposal[]; summary: string; looked: api.WikiPageMeta[] }> {
  if (!o.right.trim()) throw new Error("바른 내용을 적어 주세요");
  o.onStep?.("같은 내용을 담은 페이지 찾는 중");
  const looked = await correctionCandidates({ root: o.root, wrong: o.wrong, right: o.right, focus: o.focus });
  if (!looked.length) throw new Error("고칠 페이지를 찾지 못했습니다 — 페이지를 연 뒤 그 페이지에서 정정해 보세요");
  const bodies = await api.wikiReadPages(o.root, looked.map((p) => p.path));
  canceled(o.signal);
  const pages = looked.map((p) => ({ meta: p, page: bodies.find((b) => b.path === p.path) })).filter((x) => !!x.page);
  const corrections = await readCorrections(o.root);
  o.onStep?.(`페이지 ${pages.length}장 바로잡는 중`);
  const run = await runWithRetry(
    {
      model: o.route.model,
      systemPrompt: buildWikiSystemPrompt(),
      temperature: 0.1,
      maxTokens: CORRECT_MAX_TOKENS,
      prompt: buildCorrectPrompt({
        wrong: o.wrong,
        right: o.right,
        reason: o.reason,
        context: o.context,
        pages: pages.map(({ meta, page }) => ({ stem: meta.stem, title: meta.title, kind: meta.kind, content: page!.content })),
        corrections: correctionsBlock(relevantCorrections(corrections, looked.map((p) => p.stem), "")),
        inject: injectionFor("wiki.correct", o.ai.packs, o.ai.settings),
      }),
    },
    { signal: o.signal },
  );
  canceled(o.signal);
  if (!run.ok && !run.text.trim()) throw new Error(run.error ?? "응답이 비어 있습니다");
  const blocks = parsePageBlocks(run.text);
  const proposals: CorrectionProposal[] = [];
  pages.forEach(({ meta, page }, n) => {
    const blk = blocks.get(String(n + 1));
    // 잘린 블록은 쓰지 않는다 — 페이지를 반쪽으로 덮으면 내용을 잃는다.
    if (!blk || !blk.complete || !blk.body.trim()) return;
    const before = splitBody(page!.content);
    const after = blk.body.trim();
    if (normalize(before) === normalize(after)) return;
    proposals.push({ path: meta.path, title: meta.title, kind: meta.kind, stem: meta.stem, hash: page!.hash, before, after });
  });
  return { proposals, summary: parseFix(run.text).summary, looked };
}

/** 고른 정정안을 쓴다 — 읽은 본문의 해시로만 쓰고(그사이 바뀌면 건너뜀), 정정 기록에 남긴다. */
export async function applyCorrection(o: {
  root: string;
  proposals: CorrectionProposal[];
  note: api.WikiCorrectionNote;
  summary?: string;
}): Promise<api.WikiApplyResult> {
  return api.wikiApply(o.root, {
    op: "correct",
    title: o.summary || `정정 — ${o.note.right.slice(0, 40)}`,
    pages: o.proposals.map((p) => ({ kind: p.kind, title: p.title, body: p.after, path: p.path, baseHash: p.hash })),
    correction: o.note,
    log: o.note.reason ? [`사유: ${o.note.reason}`] : [],
  });
}

/** 머리말을 뗀 본문. */
function splitBody(text: string): string {
  return text.replace(/^---[\s\S]*?\n---\s*\n?/, "").trim();
}

/** 비교용 — 줄 끝 공백 · 빈 줄 수를 무시한다. */
function normalize(text: string): string {
  return text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trimEnd()).filter(Boolean).join("\n");
}
