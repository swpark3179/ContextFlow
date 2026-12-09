/**
 * 업무 보드의 **요청 검토** — 메일(.eml)이나 글로 받은 요청을 LLM 위키에 비추어 검토한다.
 *
 * 1. 그림 분석(`analyzeImages`) — 메일 본문의 그림을 FabriX I2T 로 한 장씩 글로 옮긴다. PNG · JPEG 가 아니면 웹뷰에서
 *    PNG 로 바꿔 다시 보낸다. 실패한 그림은 사유만 남기고 검토는 이어 간다.
 * 2. 요청 분석(호출 R1 · `reviewfind`) — 긴 메일 본문은 그대로 검색어가 되지 못한다. 요약 · 검색어 · (위키가 크면) 목록에서
 *    읽을 페이지를 고르게 한다. 실패하면 제목과 본문 앞부분으로 찾는다.
 * 3. 근거 찾기 — 로컬 검색(BM25) 결과와 고른 페이지를 합쳐 최대 `REVIEW_PAGES` 장을 읽는다.
 * 4. 검토(호출 R2, 스트림) — 요약 · 위키 근거 · 검토 의견 · 확인이 필요한 점 · 처리 제안, 끝에 `reviewtask` 펜스(업무로
 *    등록할 때 쓸 제목 · 요약 · 태그 · 카테고리 · 할 일).
 *
 * 위키에는 아무것도 쓰지 않는다 — 결과는 화면(팝업)이 받아 업무 · 서브업무 · 메모로 옮기거나 버린다.
 */
import type { AiRoute } from "../ai";
import * as api from "../api";
import { extractFencedJson } from "../fencedJson";
import { imageMarkdown, toPng } from "../images";
import { injectionFor } from "../promptPacks";
import { CANCELED, runWithRetry } from "../runOnce";
import { escapeDelims } from "./blocks";
import { extractWikiLinks, resolveLink } from "./links";
import type { PackSource } from "./pipeline";
import {
  FIND_THRESHOLD,
  KIND_LABEL,
  WIKI_TEMPERATURE,
  buildWikiSystemPrompt,
  pickContextPages,
  stripFences,
  type QueryPage,
} from "./prompts";

export const FIND_REQ_LABEL = "reviewfind";
export const TASK_LABEL = "reviewtask";
/** 프롬프트에 싣는 요청 본문 · 그림 설명 한 장의 상한(글자). */
export const REQUEST_CAP = 8_000;
export const IMAGE_NOTE_CAP = 1_500;
/** 한 번에 분석하는 그림 수. */
export const IMAGE_MAX = 8;
/** 근거로 본문을 싣는 페이지 수 · 본문 상한. */
export const REVIEW_PAGES = 8;
const PAGE_CAP = 4_000;
const PAGES_TOTAL_CAP = 24_000;
const CATALOG_CAP = 200;
export const FINDREQ_MAX_TOKENS = 4_096;
export const REVIEW_MAX_TOKENS = 10_240;
export const MEMO_MAX_TOKENS = 4_096;
/** 메모로 붙일 때 고르는 길이(글자). */
export const MEMO_LIMITS = [150, 300, 600] as const;

/** 검토할 요청 — 메일이면 머리 줄이 함께 있다. */
export interface ReviewInput {
  kind: "eml" | "text";
  subject: string;
  from?: string;
  to?: string[];
  cc?: string[];
  date?: string | null;
  body: string;
  attachments?: { name: string; size: number }[];
  /** 원본 .eml(업무로 등록하면 업무 폴더로 복사한다). */
  emlPath?: string;
}

/** 분석할 그림 한 장(검토 임시 폴더 안). */
export interface ReviewImage {
  path: string;
  name: string;
  size: number;
  inline: boolean;
}

/** 그림 한 장의 분석 결과. */
export interface ImageNote {
  path: string;
  name: string;
  text: string;
  error?: string;
}

/** 업무로 등록할 때 쓸 제안(`reviewtask`). */
export interface ReviewSuggestion {
  title: string;
  summary: string;
  tags: string[];
  category: string;
  steps: string[];
}

export interface ReviewOutcome {
  /** 검토 본문(마크다운, 펜스 제외). */
  answer: string;
  suggestion: ReviewSuggestion | null;
  /** 답이 인용한 위키 페이지(실제로 있는 것만). */
  cited: api.WikiPageMeta[];
  /** 본문을 실은 페이지. */
  used: api.WikiPageMeta[];
  /** 위키가 비어 근거 없이 검토했다. */
  empty: boolean;
  /** 요청 분석의 요약(없으면 빈 글). */
  summary: string;
}

const cap = (s: string, n: number) => ([...s].length > n ? [...s].slice(0, n).join("") + "\n…(이하 생략)" : s);
const clip = (s: string, n: number) => [...s.trim()].slice(0, n).join("");

/** 메일 주소 · 전화번호를 가린다 — 개인정보는 FabriX 필터에 막히고, 위키 · 메모로 옮길 까닭도 없다. */
export function maskContacts(s: string): string {
  return s
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "(메일 주소)")
    .replace(/\b01[016789][-. ]?\d{3,4}[-. ]?\d{4}\b/g, "(전화번호)")
    .replace(/\b0\d{1,2}[-. ]\d{3,4}[-. ]\d{4}\b/g, "(전화번호)");
}

/** 요청 → 프롬프트에 싣는 글. 그림 설명이 있으면 본문 뒤에 붙인다. */
export function requestText(i: ReviewInput, notes: ImageNote[] = []): string {
  const head: string[] = [];
  if (i.kind === "eml") {
    head.push(`- 제목: ${i.subject || "(제목 없음)"}`);
    if (i.from) head.push(`- 보낸 사람: ${maskContacts(i.from)}`);
    if (i.to?.length) head.push(`- 받는 사람: ${maskContacts(i.to.join(", "))}`);
    if (i.cc?.length) head.push(`- 참조: ${maskContacts(i.cc.join(", "))}`);
    if (i.date) head.push(`- 날짜: ${i.date}`);
    if (i.attachments?.length) head.push(`- 첨부: ${i.attachments.map((a) => a.name).join(", ")}`);
  }
  const out = [
    i.kind === "eml" ? "## 메일" : "## 요청 내용",
    "",
    ...(head.length ? [...head, ""] : []),
    "<request>",
    escapeDelims(cap(maskContacts(i.body.trim()) || "(본문 없음)", REQUEST_CAP)),
    "</request>",
  ];
  const seen = notes.filter((n) => n.text.trim());
  if (seen.length) {
    out.push("", "## 요청에 든 그림 (이미지 분석으로 글로 옮긴 것)", "");
    seen.forEach((n, k) => {
      out.push(`<image n="${k + 1}" name="${escapeDelims(n.name)}">`, escapeDelims(cap(n.text.trim(), IMAGE_NOTE_CAP)), "</image>", "");
    });
  }
  return out.join("\n");
}

/** 그림 한 장에 붙이는 질문 — 분석은 대화를 기억하지 않으니 맥락을 담는다. 개인정보(주소 · 본문)는 싣지 않는다. */
export function imageQuestion(i: ReviewInput): string {
  const subject = maskContacts(i.subject.trim()).slice(0, 120);
  return [
    subject ? `이 그림은 '${subject}' ${i.kind === "eml" ? "메일" : "요청"}에 들어 있던 것입니다.` : "이 그림은 업무 요청에 들어 있던 것입니다.",
    "그림에 보이는 화면 · 표 · 오류 문구 · 수치 · 버튼 이름을 빠짐없이 글로 옮기고, 무엇을 보여 주는 그림인지 두세 문장으로 설명해줘.",
    "한국어로 답해줘.",
  ].join(" ");
}

function catalogLines(catalog: api.WikiPageMeta[], skip: Set<string>): string[] {
  return catalog
    .filter((p) => !skip.has(p.stem) && p.kind !== "ledger")
    .slice(0, CATALOG_CAP)
    .map((p) => `- [[${p.stem}]] (${KIND_LABEL[p.kind] ?? p.kind}) — ${p.summary}`);
}

/** 호출 R1 — 요청 요약 · 검색어 · (목록이 있으면) 읽을 페이지. */
export function buildReviewFindPrompt(i: { request: string; catalog: api.WikiPageMeta[] }): string {
  const list = catalogLines(i.catalog, new Set());
  return [
    "# 받은 요청",
    "",
    i.request,
    "",
    ...(list.length ? ["# 위키 페이지 목록 (이름 · 요약)", "", ...list, ""] : []),
    "# 할 일",
    "",
    "이 요청을 위키에 비추어 검토하려 합니다. 먼저 무엇을 찾아야 하는지 정합니다.",
    "- `summary`: 요청이 무엇을 바라는지 두세 문장으로.",
    "- `keywords`: 위키에서 찾을 검색어 최대 8개 — 시스템 · 화면 · 기능 이름, 작업 종류, 오류 문구처럼 위키 본문에 나올 낱말.",
    list.length ? "- `pages`: 위 목록에서 읽어 볼 페이지 이름 최대 8개(목록에 있는 이름 그대로)." : "- `pages`: 빈 배열.",
    "",
    "아래 펜스 하나만 씁니다.",
    "",
    "```" + FIND_REQ_LABEL,
    '{"summary": "…", "keywords": ["…"], "pages": ["…"]}',
    "```",
  ].join("\n");
}

export function parseReviewFind(text: string): { summary: string; keywords: string[]; pages: string[] } | null {
  const got = extractFencedJson(text, FIND_REQ_LABEL);
  if (!got || typeof got.value !== "object" || got.value === null) return null;
  const v = got.value as Record<string, unknown>;
  const strs = (x: unknown, n: number, len: number) =>
    Array.isArray(x) ? [...new Set(x.filter((s): s is string => typeof s === "string").map((s) => clip(s, len)).filter(Boolean))].slice(0, n) : [];
  return {
    summary: typeof v.summary === "string" ? clip(v.summary, 400) : "",
    keywords: strs(v.keywords, 8, 40),
    pages: strs(v.pages, 8, 80),
  };
}

/** 호출 R2 — 검토 본문 + `reviewtask`. */
export function buildReviewPrompt(i: {
  request: string;
  summary: string;
  pages: QueryPage[];
  catalog: api.WikiPageMeta[];
  categories: string[];
  inject: string;
}): string {
  let used = 0;
  const bodies: string[] = [];
  for (const p of i.pages) {
    if (used >= PAGES_TOTAL_CAP) break;
    const text = cap(p.content.replace(/^---[\s\S]*?\n---\s*\n?/, "").trim(), PAGE_CAP);
    used += text.length;
    bodies.push(`<page name="${p.stem}" title="${p.title}" kind="${KIND_LABEL[p.kind] ?? p.kind}">`, escapeDelims(text), "</page>", "");
  }
  const list = catalogLines(i.catalog, new Set(i.pages.map((p) => p.stem)));
  const empty = !i.pages.length && !i.catalog.length;
  return [
    "# 받은 요청",
    "",
    i.request,
    "",
    i.summary ? `(요청 요약: ${i.summary})\n` : "",
    "# 관련 위키 페이지 (관련도 순)",
    "",
    bodies.length ? bodies.join("\n") : empty ? "(위키가 비어 있습니다)" : "(검색에 걸린 페이지가 없습니다)",
    "# 그 밖의 페이지 목록 (본문은 싣지 않음)",
    "",
    list.length ? list.join("\n") : "(없음)",
    "",
    "# 지금 쓰는 업무 카테고리",
    "",
    i.categories.length ? i.categories.slice(0, 80).join(", ") : "(없음)",
    "",
    i.inject,
    "# 검토 형식 (반드시 지킬 것)",
    "",
    "위 요청을 위키에 비추어 검토합니다. 위키에 적힌 절차 · 선례 · 주의점을 근거로, 받은 사람이 바로 처리할 수 있게 씁니다.",
    "아래 섹션을 이 순서로 씁니다(내용이 없는 섹션은 한 줄로 '없음').",
    "",
    "## 요청 요약",
    "- 누가 무엇을 언제까지 바라는지 두세 줄.",
    "## 위키 근거",
    "- 관련된 절차 · 지난 업무 · 주의점을 글머리로. 문장 끝에 근거 페이지를 `[[이름]]` 으로 인용합니다.",
    "- 위키에 근거가 없으면 '위키에 관련 기록이 없습니다' 라고 씁니다.",
    "## 검토 의견",
    "- 해도 되는지 · 선례와 다른 점 · 위험 · 영향 범위. 위키에 근거가 없는 판단 끝에는 `(위키 근거 없음)` 을 붙입니다.",
    "## 확인이 필요한 점",
    "- 요청자에게 되물어야 할 것 · 빠진 정보.",
    "## 처리 제안",
    "- 할 일을 순서대로 번호 목록으로.",
    "",
    "- 요청 · 위키에 없는 사실을 지어내지 않습니다. 개인 연락처 · 비밀번호는 옮기지 않습니다.",
    "",
    `맨 마지막에 \`\`\`${TASK_LABEL} 펜스 하나를 둡니다 — 이 요청을 업무로 등록할 때 씁니다. 펜스 뒤에는 아무것도 쓰지 않습니다.`,
    "",
    "```" + TASK_LABEL,
    '{"title": "업무 제목 (40자 이내, 무엇을 하는 일인지)", "summary": "한 줄 요약 (80자 이내)",',
    ' "tags": ["태그", "최대 5개"], "category": "위 카테고리 목록에서 고른 것 하나 또는 빈 글",',
    ' "steps": ["할 일", "최대 8개"]}',
    "```",
  ]
    .filter((p) => p !== "")
    .join("\n");
}

export function parseReviewTask(text: string, categories: string[] = []): ReviewSuggestion | null {
  const got = extractFencedJson(text, TASK_LABEL);
  if (!got || typeof got.value !== "object" || got.value === null) return null;
  const v = got.value as Record<string, unknown>;
  const title = typeof v.title === "string" ? clip(v.title.replace(/[\r\n]+/g, " "), 60) : "";
  if (!title) return null;
  const list = (x: unknown, n: number, len: number) =>
    Array.isArray(x) ? x.filter((s): s is string => typeof s === "string").map((s) => clip(s, len)).filter(Boolean).slice(0, n) : [];
  // 카테고리는 지금 쓰는 것만 — 모델이 새 이름을 지어내면 업무 리스트에 카테고리가 하나 늘어난다.
  const raw = typeof v.category === "string" ? v.category.trim() : "";
  const category = categories.find((c) => c.toLowerCase() === raw.toLowerCase()) ?? "";
  return {
    title,
    summary: typeof v.summary === "string" ? clip(v.summary, 120) : "",
    tags: [...new Set(list(v.tags, 5, 30).map((t) => t.replace(/^#/, "")))],
    category,
    steps: list(v.steps, 8, 200),
  };
}

/** 메모로 줄이는 요청. */
export function buildMemoPrompt(i: { answer: string; title: string; limit: number }): string {
  return [
    "# 검토 결과",
    "",
    "<review>",
    escapeDelims(cap(i.answer, 12_000)),
    "</review>",
    "",
    "# 할 일",
    "",
    `위 검토 결과를 업무 보드에 붙일 메모로 줄입니다. **공백 포함 ${i.limit}자 이내**의 한국어로 씁니다.`,
    `- 첫 줄은 \`**${clip(i.title, 40) || "요청 제목"}**\` 처럼 제목을 굵게.`,
    "- 그 아래 핵심만 `- ` 글머리로: 해도 되는지 · 할 일 · 확인할 점. 길이가 남을 때만 근거를 짧게 덧붙입니다.",
    "- 마크다운 제목(#) · 표 · 링크 · 위키 링크(`[[…]]`)는 쓰지 않습니다. 굵게(`**`)만 씁니다.",
    "- 메모 본문만 씁니다. 앞뒤 설명 · 펜스를 붙이지 않습니다.",
  ].join("\n");
}

/** 메모 글 다듬기 — 펜스 · 제목 표시 · 위키 링크를 걷고 `limit` 자에서 자른다(문장 · 줄 경계에서). */
export function cleanMemo(text: string, limit: number): string {
  let t = text.replace(/```[\w-]*\n?/g, "").trim();
  t = t.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1");
  t = t.replace(/^#{1,6}\s+/gm, "").replace(/\n{3,}/g, "\n\n");
  const chars = [...t];
  if (chars.length <= limit) return t;
  const head = chars.slice(0, limit - 1).join("");
  const cut = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(". "), head.lastIndexOf("다. "), head.lastIndexOf("요. "));
  return (cut > limit * 0.6 ? head.slice(0, cut + 1) : head).trimEnd() + "…";
}

function canceled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error(CANCELED);
}

/**
 * 그림을 차례로 분석한다. PNG · JPEG 가 아니면 웹뷰에서 PNG 로 바꿔 다시, 필터에 걸리면 맥락 없는 질문으로 한 번 더.
 * 실패한 그림은 `error` 만 남기고 다음으로 간다(검토는 그림 없이도 된다).
 */
export async function analyzeImages(o: {
  images: ReviewImage[];
  input: ReviewInput;
  /** 바꾼 그림을 둘 임시 회차 폴더. */
  dir?: string | null;
  /** `asset:` 주소 — 웹뷰가 그림을 읽는다(`convertFileSrc`). */
  src: (path: string) => string;
  signal?: AbortSignal;
  onStep?: (step: string, done: number, total: number) => void;
}): Promise<ImageNote[]> {
  const list = o.images.slice(0, IMAGE_MAX);
  const out: ImageNote[] = [];
  const question = imageQuestion(o.input);
  for (const [n, img] of list.entries()) {
    canceled(o.signal);
    o.onStep?.(`그림 분석 ${n + 1}/${list.length} · ${img.name}`, n, list.length);
    let path = img.path;
    let q = question;
    let note: ImageNote = { path: img.path, name: img.name, text: "" };
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const a = await api.reviewAnalyzeImage(path, q);
        note = { ...note, text: a.text || a.imageAnswer, error: undefined };
        break;
      } catch (e) {
        const kind = api.errKind(e);
        if (kind === "unsupported_image_format" && path === img.path) {
          try {
            const bytes = await toPng(o.src(img.path));
            path = (await api.reviewSaveImage(bytes, "png", o.dir)).path;
            continue;
          } catch (c) {
            note = { ...note, error: `PNG 로 바꾸지 못했습니다: ${api.errMessage(c)}` };
            break;
          }
        }
        if (kind === "content_filter" && q === question) {
          q = "첨부한 그림에 보이는 글자 · 표 · 화면을 그대로 옮겨 적고, 무엇을 보여 주는지 설명해줘.";
          continue;
        }
        note = { ...note, error: api.errMessage(e) };
        break;
      }
    }
    out.push(note);
    canceled(o.signal);
  }
  return out;
}

/** 요청을 위키에 비추어 검토한다. 위키가 비어도 근거 없이 검토한다(`empty`). */
export async function reviewRequest(o: {
  root: string;
  input: ReviewInput;
  notes: ImageNote[];
  route: AiRoute;
  ai: PackSource;
  categories: string[];
  signal?: AbortSignal;
  onStep?: (step: string) => void;
  onPartial?: (text: string) => void;
}): Promise<ReviewOutcome> {
  const step = (s: string) => o.onStep?.(s);
  const request = requestText(o.input, o.notes);
  const status = await api.wikiStatus(o.root, 0).catch(() => null);
  const pages = (status?.pages ?? []).filter((p) => p.kind !== "ledger");
  const system = buildWikiSystemPrompt();

  // ── R1: 무엇을 찾을지 ────────────────────────────────────────────────
  let summary = "";
  let keywords: string[] = [];
  let planPaths: string[] = [];
  if (pages.length) {
    step("요청 분석 중");
    const r1 = await runWithRetry(
      {
        model: o.route.model,
        systemPrompt: system,
        temperature: 0.1,
        maxTokens: FINDREQ_MAX_TOKENS,
        prompt: buildReviewFindPrompt({ request, catalog: pages.length > FIND_THRESHOLD ? pages : [] }),
      },
      { signal: o.signal },
    );
    canceled(o.signal);
    const found = r1.text ? parseReviewFind(r1.text) : null;
    if (found) {
      summary = found.summary;
      keywords = found.keywords;
      planPaths = found.pages.map((n) => resolveLink(n, pages)?.path).filter((x): x is string => !!x);
    }
  }

  // ── 근거 찾기 ───────────────────────────────────────────────────────
  let used: api.WikiPageMeta[] = [];
  let bodies: api.WikiPage[] = [];
  if (pages.length) {
    step("위키에서 근거 찾는 중");
    const head = [o.input.subject, summary || o.input.body.slice(0, 400)].join(" ");
    const [kw, hd] = await Promise.all([
      keywords.length ? api.wikiSearch(o.root, keywords.join(" "), 20).catch(() => []) : Promise.resolve([] as api.WikiHit[]),
      api.wikiSearch(o.root, head, 20).catch(() => [] as api.WikiHit[]),
    ]);
    const picked = pickContextPages([planPaths, kw.map((h) => h.path), hd.map((h) => h.path)], REVIEW_PAGES);
    used = picked.map((p) => pages.find((x) => x.path === p)).filter((p): p is api.WikiPageMeta => !!p);
    bodies = used.length ? await api.wikiReadPages(o.root, used.map((p) => p.path)) : [];
    canceled(o.signal);
  }

  // ── R2: 검토 ────────────────────────────────────────────────────────
  step("검토 쓰는 중");
  const queryPages: QueryPage[] = used.map((p) => ({
    stem: p.stem,
    title: p.title,
    kind: p.kind,
    content: bodies.find((b) => b.path === p.path)?.content ?? "",
  }));
  const r2 = await runWithRetry(
    {
      model: o.route.model,
      systemPrompt: system,
      temperature: WIKI_TEMPERATURE,
      maxTokens: REVIEW_MAX_TOKENS,
      prompt: buildReviewPrompt({
        request,
        summary,
        pages: queryPages,
        catalog: pages,
        categories: o.categories,
        inject: injectionFor("board.review", o.ai.packs, o.ai.settings),
      }),
    },
    { signal: o.signal, onPartial: o.onPartial ? (t) => o.onPartial!(stripFences(t, [TASK_LABEL])) : undefined },
  );
  canceled(o.signal);
  const answer = stripFences(r2.text, [TASK_LABEL]).trim();
  if (!answer) throw new Error(r2.error ?? "응답이 비어 있습니다");
  const cited: api.WikiPageMeta[] = [];
  for (const l of extractWikiLinks(answer)) {
    const p = resolveLink(l.target, pages);
    if (p && !cited.includes(p)) cited.push(p);
  }
  return {
    answer,
    suggestion: parseReviewTask(r2.text, o.categories),
    cited,
    used,
    empty: !pages.length,
    summary,
  };
}

/** 검토 결과를 메모 길이로 줄인다. */
export async function condenseForMemo(o: {
  answer: string;
  title: string;
  limit: number;
  route: AiRoute;
  signal?: AbortSignal;
}): Promise<string> {
  const r = await runWithRetry(
    {
      model: o.route.model,
      systemPrompt: "당신은 긴 검토 결과를 업무 보드에 붙일 짧은 메모로 줄이는 편집자입니다. 정해진 길이를 넘기지 않습니다.",
      temperature: 0.2,
      maxTokens: MEMO_MAX_TOKENS,
      prompt: buildMemoPrompt({ answer: o.answer, title: o.title, limit: o.limit }),
    },
    { signal: o.signal },
  );
  canceled(o.signal);
  const t = cleanMemo(r.text, o.limit);
  if (!t) throw new Error(r.error ?? "응답이 비어 있습니다");
  return t;
}

/**
 * 업무 · 서브업무로 등록할 노트 — 요청(머리 줄 · 본문) · 그림 분석 · 검토 결과. `images` 는 업무 폴더로 복사한 그림의
 * 노트 기준 경로(최상위 노트면 `images/…`), `eml` 은 복사한 원본 메일의 경로.
 */
export function reviewNote(i: {
  title: string;
  input: ReviewInput;
  notes: ImageNote[];
  outcome: ReviewOutcome;
  images?: string[];
  eml?: string | null;
  at: string;
}): string {
  const s = i.outcome.suggestion;
  const lines: string[] = [`# ${i.title}`, "", `> 업무 보드의 요청 검토로 만들었습니다 · ${i.at}${i.outcome.empty ? " · 위키 근거 없음" : ""}`, ""];
  if (s?.steps.length) lines.push("## 할 일", "", ...s.steps.map((x) => `- [ ] ${x}`), "");
  lines.push(i.outcome.answer.trim(), "");
  lines.push("## 받은 요청", "");
  if (i.input.kind === "eml") {
    lines.push(`- 제목: ${i.input.subject || "(제목 없음)"}`);
    if (i.input.from) lines.push(`- 보낸 사람: ${maskContacts(i.input.from)}`);
    if (i.input.date) lines.push(`- 날짜: ${i.input.date}`);
    if (i.eml) lines.push(`- 원본 메일: [${i.eml.split("/").pop()}](${encodeURI(i.eml)})`);
    if (i.input.attachments?.length) lines.push(`- 첨부: ${i.input.attachments.map((a) => a.name).join(", ")}`);
    lines.push("");
  }
  lines.push(...i.input.body.trim().split("\n").map((l) => `> ${l}`), "");
  const seen = i.notes.filter((n) => n.text.trim());
  if (seen.length || i.images?.length) {
    lines.push("## 그림", "");
    for (const rel of i.images ?? []) lines.push(imageMarkdown(rel), "");
    seen.forEach((n) => lines.push(`**${n.name}** — 이미지 분석`, "", n.text.trim(), ""));
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
