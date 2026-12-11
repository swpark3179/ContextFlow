/**
 * 업무 보드의 **요청 분석** — 입력한 글과 첨부(메일 · 파일 · 폴더)를 모아 LLM 위키에 비추어 분석한다.
 *
 * 자료 모으기는 `lib/review/collect.ts` 가 한다(글 → 첨부 순서, 폴더는 하위까지, DRM · 실패는 사유를 붙여 건너뜀). 여기는
 * 모인 자료(`Material`)를 프롬프트로 엮고 분석을 돌린다.
 *
 * 1. 그림 분석(`analyzeImages`) — 붙여넣은 그림 · 메일 본문 그림 · 그림 파일을 FabriX I2T 로 한 장씩 글로 옮긴다. PNG · JPEG 가
 *    아니면 웹뷰에서 PNG 로 바꿔 다시 보낸다. 실패한 그림은 사유만 남기고 이어 간다.
 * 2. 파일별 상세 리포트(`fileReport`, 켰을 때) — 파일 · 메일 하나를 끝까지 읽고 개요 · 주요 내용 · 요청과의 관계 · 확인이 필요한
 *    점을 쓴다. 긴 자료는 문단 경계로 나눠(`splitParts`) 부분마다 쓰고 합친다. 그림 자료는 그림 분석 글이 곧 리포트다.
 *    리포트의 핵심 요약은 아래 줄이기를 대신한다(호출 절약).
 * 3. 자료 줄이기(`digestMaterial`) — 자료가 많아 프롬프트 상한을 넘으면 긴 자료를 하나씩 요약한다(collect 가 부른다).
 * 4. 요청 분석(호출 R1 · `reviewfind`) — 요약 · 검색어 · (위키가 크면) 목록에서 읽을 페이지. 실패하면 제목과 본문 앞부분으로 찾는다.
 * 5. 근거 찾기 — 로컬 검색(BM25) 결과와 고른 페이지를 합쳐 최대 `REVIEW_PAGES` 장을 읽는다.
 * 6. 분석(호출 R2, 스트림) — 요약 · 자료별 핵심 · 위키 근거 · 검토 의견 · 확인이 필요한 점 · 처리 제안, 끝에 `reviewtask`
 *    펜스(업무로 등록할 때 쓸 제목 · 요약 · 태그 · 카테고리 · 할 일).
 *
 * 위키에는 아무것도 쓰지 않는다 — 결과는 화면(팝업)이 받아 업무 · 기존 업무 · 위키 · 메모로 옮기거나 버린다. 읽지 못한
 * 자료의 목록은 모델이 아니라 앱이 쓴다(`skippedLines`) — 사유가 그대로 남게.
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
/** 프롬프트에 싣는 자료 본문 합계 · 그림 설명 한 장의 상한(글자). */
export const MATERIALS_CAP = 24_000;
export const IMAGE_NOTE_CAP = 1_500;
/** 메일 한 통에서 분석하는 그림 수. */
export const IMAGE_MAX = 8;
/** 이보다 긴 자료는 합계가 상한을 넘을 때 요약한다(`digestMaterial`). */
export const DIGEST_MIN = 2_500;
/** 요약 한 건의 길이(글자). */
export const DIGEST_CHARS = 1_200;
export const DIGEST_MAX_TOKENS = 4_096;
/** 노트에 옮기는 자료 본문 한 건의 상한. */
const NOTE_BODY_CAP = 6_000;
/** 근거로 본문을 싣는 페이지 수 · 본문 상한. */
export const REVIEW_PAGES = 8;
const PAGE_CAP = 4_000;
const PAGES_TOTAL_CAP = 24_000;
const CATALOG_CAP = 200;
export const FINDREQ_MAX_TOKENS = 4_096;
export const REVIEW_MAX_TOKENS = 10_240;
export const MEMO_MAX_TOKENS = 4_096;
/** 파일별 리포트 — 한 번에 읽히는 부분의 길이 · 부분 수 · 리포트를 쓰는 파일 수 · 호출 수 · 핵심 요약 길이. */
export const REPORT_LABEL = "filereport";
export const REPORT_PART_CHARS = 20_000;
export const REPORT_PARTS_MAX = 4;
export const REPORT_FILES_MAX = 40;
export const REPORT_CALLS_MAX = 80;
export const REPORT_MAX_TOKENS = 8_192;
export const REPORT_SUMMARY_CHARS = 800;
/** 메모로 붙일 때 고르는 길이(글자). */
export const MEMO_LIMITS = [150, 300, 600] as const;

/** 메일 자료의 머리 줄. */
export interface MailHead {
  subject: string;
  from?: string;
  to?: string[];
  cc?: string[];
  date?: string | null;
  attachments?: { name: string; size: number }[];
  /** 원본 .eml(업무로 등록하면 업무 폴더로 복사한다). */
  emlPath?: string;
}

/** 자료 한 건 — 입력한 글 · 메일 · 파일 · 그림 파일. */
export type MaterialKind = "text" | "eml" | "file" | "image";
export type MaterialStatus = "ok" | "skip" | "fail";
export interface Material {
  /** `m1` … — 프롬프트 · 리포트가 자료를 가리키는 이름. */
  id: string;
  kind: MaterialKind;
  /** 보이는 이름 — 폴더 안 파일은 `폴더/상대 경로`. */
  name: string;
  /** 형식 이름(`글` · `메일` · `Word 문서` …). */
  type: string;
  /** 원본 경로(입력한 글은 없음). */
  path?: string;
  /** 몇 번째 첨부에서 나왔나(0부터). 입력한 글은 -1. */
  root: number;
  status: MaterialStatus;
  /** 건너뛴 까닭의 분류(`drm` · `unsupported` · `too_large` · `empty` · `failed` · `limit`). */
  code?: string;
  reason?: string;
  /** 본문(파일에서 꺼낸 글 · 메일 본문 · 입력한 글). */
  text: string;
  /** 원본 글자 수(자르기 전). */
  chars?: number;
  truncated?: boolean;
  /** 길어서 요약한 것 — 있으면 프롬프트에 본문 대신 싣는다. */
  digest?: string;
  mail?: MailHead;
  /** 이 자료에서 분석한 그림. */
  images?: ImageNote[];
  /** 상한으로 분석하지 않은 그림 수. */
  imagesLeft?: number;
  /** 파일별 상세 리포트(켰을 때 · 입력한 글은 없음). */
  report?: FileReport;
}

/** 자료 하나를 끝까지 읽고 쓴 상세 리포트. */
export interface FileReport {
  /** 리포트 본문(마크다운, 펜스 제외) — 나눠 읽었으면 합친 개요 뒤에 부분별 리포트를 모두 싣는다. */
  body: string;
  /** 핵심 요약(`REPORT_SUMMARY_CHARS` 자 안팎) — 종합 분석에 싣고, 적용 범위 '요약' 에 쓴다. */
  summary: string;
  /** 나눠 읽은 부분 수(그림 자료는 0 — 호출 없이 그림 분석 글). */
  parts: number;
  /** 부분 상한을 넘어 뒷부분을 읽지 못했다. */
  cut?: boolean;
  /** 쓰지 못한 까닭 — 있으면 `body` 는 비었거나 쓴 부분만. */
  error?: string;
}

/** 업무 · 위키로 옮길 때 파일별 리포트를 얼마나 싣나 — 요약 · 리포트 원본 · 둘 다. */
export type ReportScope = "summary" | "full" | "both";
export const SCOPE_LABEL: Record<ReportScope, string> = { summary: "요약", full: "리포트 원본", both: "둘 다" };

/** 분석할 입력 — 제목과 자료(입력한 글이 있으면 맨 앞). */
export interface ReviewInput {
  subject: string;
  materials: Material[];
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

/** 입력 칸의 첫 줄 · 첫 메일 제목 · 첫 자료 이름 순으로 제목을 고른다. */
export function subjectOf(text: string, fallbacks: string[]): string {
  const first = text.trim().split("\n")[0]?.trim().slice(0, 80) ?? "";
  return first || fallbacks.map((f) => f.trim()).find(Boolean)?.slice(0, 80) || "요청";
}

/**
 * 합계 상한 안에서 자료마다 실을 글자 수를 나눈다 — 짧은 것은 다 싣고, 남는 몫을 긴 것들이 똑같이 나눈다.
 */
export function allocate(lengths: number[], cap: number): number[] {
  const out = lengths.map(() => 0);
  let left = cap;
  const order = lengths.map((n, i) => [n, i] as const).sort((a, b) => a[0] - b[0]);
  order.forEach(([n, i], k) => {
    const share = Math.floor(left / (order.length - k));
    out[i] = Math.min(n, share);
    left -= out[i]!;
  });
  return out;
}

/** 프롬프트에 싣는 자료의 본문 — 요약이 있으면 요약. */
export const bodyOf = (m: Material) => (m.digest?.trim() ? m.digest : m.text);

const usable = (m: Material) => m.status === "ok";

/** 읽지 못한 자료 줄 — 리포트 · 노트 · 프롬프트에 그대로 쓴다. */
export function skippedLines(materials: Material[]): string[] {
  return materials.filter((m) => !usable(m)).map((m) => `- ${m.name} — ${m.reason || "읽지 못했습니다"}`);
}

function mailHeadLines(h: MailHead): string[] {
  const out = [`- 제목: ${h.subject || "(제목 없음)"}`];
  if (h.from) out.push(`- 보낸 사람: ${maskContacts(h.from)}`);
  if (h.to?.length) out.push(`- 받는 사람: ${maskContacts(h.to.join(", "))}`);
  if (h.cc?.length) out.push(`- 참조: ${maskContacts(h.cc.join(", "))}`);
  if (h.date) out.push(`- 날짜: ${h.date}`);
  if (h.attachments?.length) out.push(`- 첨부: ${h.attachments.map((a) => a.name).join(", ")}`);
  return out;
}

/** 자료들 → 프롬프트에 싣는 글. 본문 합계는 `MATERIALS_CAP`, 그림 설명은 자료 뒤에 붙인다. */
export function requestText(i: ReviewInput): string {
  const ok = i.materials.filter(usable);
  const caps = allocate(ok.map((m) => [...bodyOf(m)].length), MATERIALS_CAP);
  const out = ["## 받은 요청 · 자료", "", `- 제목: ${maskContacts(i.subject) || "(제목 없음)"}`, `- 자료 ${i.materials.length}건(읽음 ${ok.length})`, ""];
  ok.forEach((m, k) => {
    const body = maskContacts(bodyOf(m).trim());
    const n = caps[k]!;
    const shown = [...body].length > n ? [...body].slice(0, n).join("") + "\n…(이하 생략)" : body;
    const note = m.digest?.trim() ? ` 요약="원본 ${(m.chars ?? m.text.length).toLocaleString()}자를 줄임"` : m.truncated ? ' 잘림="앞부분만"' : "";
    out.push(`<material id="${m.id}" kind="${escapeDelims(m.type)}" name="${escapeDelims(m.name).replace(/"/g, "'")}"${note}>`);
    if (m.mail) out.push(...mailHeadLines(m.mail), "");
    out.push(escapeDelims(shown || (m.kind === "image" ? "(그림 — 아래 분석)" : "(본문 없음)")));
    const seen = (m.images ?? []).filter((x) => x.text.trim());
    seen.forEach((x, j) => {
      out.push(`<image n="${j + 1}" name="${escapeDelims(x.name)}">`, escapeDelims(cap(x.text.trim(), IMAGE_NOTE_CAP)), "</image>");
    });
    out.push("</material>", "");
  });
  const skipped = skippedLines(i.materials);
  if (skipped.length) out.push("## 읽지 못한 자료 (건너뜀)", "", ...skipped.map((l) => escapeDelims(l)), "");
  return out.join("\n").trimEnd();
}

/** 그림 한 장에 붙이는 질문 — 분석은 대화를 기억하지 않으니 맥락을 담는다. 개인정보(주소 · 본문)는 싣지 않는다. */
export function imageQuestion(subject: string, where: "메일" | "요청" | "자료" = "요청"): string {
  const s = maskContacts(subject.trim()).slice(0, 120);
  return [
    s ? `이 그림은 '${s}' ${where}에 들어 있던 것입니다.` : "이 그림은 업무 요청에 들어 있던 것입니다.",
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
    "이 요청과 자료를 위키에 비추어 분석하려 합니다. 먼저 무엇을 찾아야 하는지 정합니다.",
    "- `summary`: 요청 · 자료가 무엇에 관한 것이고 무엇을 바라는지 두세 문장으로.",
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
  /** 읽은 자료가 둘 이상 — `## 자료별 핵심` 을 쓰게 한다. */
  multi?: boolean;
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
    "# 받은 요청 · 자료",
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
    "# 분석 형식 (반드시 지킬 것)",
    "",
    "위 요청과 자료를 종합해 위키에 비추어 분석합니다. 위키에 적힌 절차 · 선례 · 주의점을 근거로, 받은 사람이 바로 처리할 수 있게 씁니다.",
    "아래 섹션을 이 순서로 씁니다(내용이 없는 섹션은 한 줄로 '없음').",
    "",
    "## 요약",
    "- 누가 무엇을 언제까지 바라는지, 자료가 무엇을 말하는지 두세 줄.",
    ...(i.multi
      ? [
          "## 자료별 핵심",
          "- 자료마다 `- **이름**(m2): 핵심` 한 줄 또는 짧은 글머리. 자료 사이에 어긋나는 내용이 있으면 짚습니다.",
          "- 읽지 못한 자료는 여기 쓰지 않습니다(앱이 따로 적습니다).",
        ]
      : []),
    "## 위키 근거",
    "- 관련된 절차 · 지난 업무 · 주의점을 글머리로. 문장 끝에 근거 페이지를 `[[이름]]` 으로 인용합니다.",
    "- 위키에 근거가 없으면 '위키에 관련 기록이 없습니다' 라고 씁니다.",
    "## 검토 의견",
    "- 해도 되는지 · 선례와 다른 점 · 위험 · 영향 범위. 위키에 근거가 없는 판단 끝에는 `(위키 근거 없음)` 을 붙입니다.",
    "## 확인이 필요한 점",
    "- 요청자에게 되물어야 할 것 · 빠진 정보. 읽지 못한 자료가 판단에 중요해 보이면 여기서 짚습니다.",
    "## 처리 제안",
    "- 할 일을 순서대로 번호 목록으로.",
    "",
    "- 요청 · 자료 · 위키에 없는 사실을 지어내지 않습니다. 개인 연락처 · 비밀번호는 옮기지 않습니다.",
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
    "# 분석 결과",
    "",
    "<review>",
    escapeDelims(cap(i.answer, 12_000)),
    "</review>",
    "",
    "# 할 일",
    "",
    `위 분석 결과를 업무 보드에 붙일 메모로 줄입니다. **공백 포함 ${i.limit}자 이내**의 한국어로 씁니다.`,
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
  /** 그림에 붙이는 질문(`imageQuestion`). */
  question: string;
  /** 바꾼 그림을 둘 임시 회차 폴더. */
  dir?: string | null;
  /** `asset:` 주소 — 웹뷰가 그림을 읽는다(`convertFileSrc`). */
  src: (path: string) => string;
  signal?: AbortSignal;
  onStep?: (step: string, done: number, total: number) => void;
}): Promise<ImageNote[]> {
  const list = o.images;
  const out: ImageNote[] = [];
  const question = o.question;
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

/** 긴 자료 한 건을 줄이는 요청. */
export function buildDigestPrompt(i: { subject: string; material: Material }): string {
  const m = i.material;
  return [
    "# 분석 중인 요청",
    "",
    `- 제목: ${maskContacts(i.subject) || "(제목 없음)"}`,
    "",
    "# 자료",
    "",
    `<material kind="${escapeDelims(m.type)}" name="${escapeDelims(m.name).replace(/"/g, "'")}">`,
    ...(m.mail ? [...mailHeadLines(m.mail), ""] : []),
    escapeDelims(cap(maskContacts(m.text.trim()), 20_000)),
    "</material>",
    "",
    "# 할 일",
    "",
    `위 자료를 요청 분석에 쓸 수 있게 줄입니다. **${DIGEST_CHARS.toLocaleString()}자 이내**의 한국어 글머리로 씁니다.`,
    "- 첫 줄: 무엇에 관한 자료인지 한 문장.",
    "- 그다음 핵심 사실 · 수치 · 날짜 · 요청 · 결정 · 오류 문구 · 절차를 `- ` 글머리로. 요청과 관계가 큰 것부터.",
    "- 자료에 없는 것은 쓰지 않습니다. 개인 연락처 · 비밀번호는 옮기지 않습니다.",
    "- 요약만 씁니다. 앞뒤 설명 · 펜스 · 마크다운 제목(#)을 붙이지 않습니다.",
  ].join("\n");
}

/** 긴 자료 한 건을 줄인다. 실패하면 오류를 던진다(부르는 쪽이 본문 앞부분으로 대신한다). */
export async function digestMaterial(o: { subject: string; material: Material; route: AiRoute; signal?: AbortSignal }): Promise<string> {
  const r = await runWithRetry(
    {
      model: o.route.model,
      systemPrompt: "당신은 업무 자료를 정확하게 줄이는 편집자입니다. 자료에 적힌 사실만 옮기고, 정해진 길이를 넘기지 않습니다.",
      temperature: 0.1,
      maxTokens: DIGEST_MAX_TOKENS,
      prompt: buildDigestPrompt({ subject: o.subject, material: o.material }),
    },
    { signal: o.signal },
  );
  canceled(o.signal);
  const t = r.text.replace(/```[\w-]*\n?/g, "").replace(/^#{1,6}\s+/gm, "").trim();
  if (!t) throw new Error(r.error ?? "응답이 비어 있습니다");
  return [...t].length > DIGEST_CHARS * 1.3 ? [...t].slice(0, Math.round(DIGEST_CHARS * 1.3)).join("") + "…" : t;
}

// ── 파일별 상세 리포트 ────────────────────────────────────────────────────────

/** 파일별 리포트를 쓸 자료 — 읽은 파일 · 메일 · 그림(입력한 글은 종합 리포트가 다룬다). */
export const reportable = (m: Material) =>
  m.status === "ok" && m.kind !== "text" && (!!m.text.trim() || (m.images ?? []).some((x) => x.text.trim()));

/**
 * 긴 글을 문단 경계로 `size` 자 안팎씩 나눈다 — 빈 줄, 없으면 줄 바꿈, 그것도 없으면 그 자리에서. 앞에서 `max` 부분까지만
 * 돌려주고 남은 것이 있으면 `cut`.
 */
export function splitParts(text: string, size = REPORT_PART_CHARS, max = REPORT_PARTS_MAX): { parts: string[]; cut: boolean } {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > size && parts.length < max) {
    const head = rest.slice(0, size);
    let at = head.lastIndexOf("\n\n");
    if (at < size * 0.5) at = head.lastIndexOf("\n");
    if (at < size * 0.5) at = size;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest && parts.length < max) {
    parts.push(rest);
    rest = "";
  }
  return { parts, cut: !!rest };
}

/** 자료 하나의 리포트에 드는 AI 호출 수 — 그림 자료는 0, 나눠 읽으면 부분마다 하나 + 합치기 하나. */
export function reportCalls(m: Material): number {
  if (m.kind === "image" || !m.text.trim()) return 0;
  const n = splitParts(m.text).parts.length;
  return n > 1 ? n + 1 : 1;
}

/** 그림 자료의 리포트 — 호출 없이 그림 분석 글을 그대로. */
export function imageReport(m: Material): FileReport {
  const notes = (m.images ?? []).filter((x) => x.text.trim());
  const body = notes.map((x) => (notes.length > 1 ? `## ${x.name}\n\n${x.text.trim()}` : x.text.trim())).join("\n\n");
  return { body, summary: clip(body.replace(/^#{1,6}\s+/gm, ""), REPORT_SUMMARY_CHARS), parts: 0 };
}

const REPORT_SYSTEM =
  "당신은 업무 자료를 끝까지 꼼꼼히 읽고 빠짐없이 정리하는 분석가입니다. 자료에 적힌 사실만 옮기고, 수치 · 날짜 · 조건 · 이름 · 결정 · 오류 문구를 그대로 살립니다.";

function reportFence(): string[] {
  return [
    `맨 마지막에 \`\`\`${REPORT_LABEL} 펜스 하나를 둡니다. 펜스 뒤에는 아무것도 쓰지 않습니다.`,
    "",
    "```" + REPORT_LABEL,
    `{"summary": "이 자료의 핵심 요약 — ${REPORT_SUMMARY_CHARS}자 이내, 무엇에 관한 자료이고 요청과 관계된 핵심 사실 · 수치 · 날짜 · 할 일"}`,
    "```",
  ];
}

/** 자료 하나(또는 그 한 부분)의 상세 리포트를 쓰는 요청. */
export function buildFileReportPrompt(i: {
  subject: string;
  /** 사용자가 입력한 요청 글(있으면) — '요청과의 관계' 의 기준. */
  request?: string;
  material: Material;
  /** 나눠 읽을 때 — 이번 부분의 번호 · 수 · 글. */
  part?: { n: number; total: number; text: string };
}): string {
  const m = i.material;
  const body = i.part ? i.part.text : m.text.trim();
  const seen = i.part && i.part.n > 1 ? [] : (m.images ?? []).filter((x) => x.text.trim());
  const where = i.part ? `이 자료의 **부분 ${i.part.n}/${i.part.total}**` : "이 자료";
  return [
    "# 분석 중인 요청",
    "",
    `- 제목: ${maskContacts(i.subject) || "(제목 없음)"}`,
    ...(i.request?.trim() ? ["", "<request>", escapeDelims(cap(maskContacts(i.request.trim()), 1_500)), "</request>"] : []),
    "",
    "# 자료",
    "",
    `<material kind="${escapeDelims(m.type)}" name="${escapeDelims(m.name).replace(/"/g, "'")}"${i.part ? ` part="${i.part.n}/${i.part.total}"` : ""}${m.truncated ? ' 잘림="원본이 길어 앞부분만 읽음"' : ""}>`,
    ...(m.mail && (!i.part || i.part.n === 1) ? [...mailHeadLines(m.mail), ""] : []),
    escapeDelims(maskContacts(body) || "(본문 없음)"),
    ...seen.flatMap((x, j) => [`<image n="${j + 1}" name="${escapeDelims(x.name)}">`, escapeDelims(cap(x.text.trim(), IMAGE_NOTE_CAP)), "</image>"]),
    "</material>",
    "",
    "# 할 일",
    "",
    `${where}를 처음부터 끝까지 읽고 **상세 리포트**를 씁니다. 줄이는 것이 목적이 아닙니다 — 나중에 원본을 다시 열지 않아도 되게,`,
    "자료에 담긴 내용을 빠짐없이 옮깁니다. 길어져도 괜찮습니다. 아래 섹션을 이 순서로 씁니다(내용이 없는 섹션은 한 줄로 '없음').",
    "",
    "## 개요",
    "- 무엇에 관한 자료인지, 누가 · 언제 · 왜 만든 것으로 보이는지 두세 문장.",
    "## 주요 내용",
    "- 자료의 구성(장 · 절 · 표 · 시트)을 따라 `###` 소제목을 두고, 그 아래에 사실 · 수치 · 날짜 · 조건 · 결정 · 절차 · 오류 문구를 글머리로 옮깁니다.",
    "- 표는 마크다운 표로 옮기고, 수치와 고유 이름은 바꾸지 않습니다.",
    "## 요청과의 관계",
    "- 위 요청을 처리하는 데 이 자료가 무엇을 알려 주는지 · 무엇이 걸리는지.",
    "## 확인이 필요한 점",
    "- 자료 안에서 어긋나거나 빠진 것, 원본에서 다시 봐야 할 것.",
    "",
    "- 자료에 없는 사실을 지어내지 않습니다. 개인 연락처 · 비밀번호는 옮기지 않습니다.",
    "",
    ...reportFence(),
  ].join("\n");
}

/** 나눠 쓴 부분 리포트를 하나로 묶는 요청 — 자료 전체의 개요 · 핵심을 쓴다(부분 리포트는 그대로 뒤에 붙는다). */
export function buildReportMergePrompt(i: { subject: string; material: Material; parts: string[] }): string {
  const m = i.material;
  return [
    "# 분석 중인 요청",
    "",
    `- 제목: ${maskContacts(i.subject) || "(제목 없음)"}`,
    "",
    `# 자료 「${m.name}」(${m.type})를 ${i.parts.length}부분으로 나눠 쓴 리포트`,
    "",
    ...i.parts.flatMap((p, k) => [`<part n="${k + 1}">`, escapeDelims(cap(p, 12_000)), "</part>", ""]),
    "# 할 일",
    "",
    "위 부분 리포트들을 읽고 **자료 전체**를 아우르는 리포트의 머리를 씁니다. 부분 리포트는 이 글 뒤에 그대로 붙으므로 세부를 다시 옮기지 않습니다.",
    "",
    "## 개요",
    "- 자료 전체가 무엇에 관한 것인지 두세 문장.",
    "## 핵심 내용",
    "- 부분을 넘나드는 핵심 사실 · 수치 · 결정 · 절차를 글머리로(중요한 것부터 10개 안팎).",
    "## 요청과의 관계",
    "## 확인이 필요한 점",
    "- 부분 사이에 어긋나는 내용이 있으면 짚습니다.",
    "",
    ...reportFence(),
  ].join("\n");
}

/** 리포트 응답 → 본문 · 핵심 요약. 펜스가 없으면 본문 앞부분(제목 표시를 걷고)을 요약으로. */
export function parseFileReport(text: string): { body: string; summary: string } {
  const body = stripFences(text, [REPORT_LABEL]).replace(/^```[\w-]*\n?|```\s*$/g, "").trim();
  const got = extractFencedJson(text, REPORT_LABEL);
  const v = got && typeof got.value === "object" && got.value !== null ? (got.value as Record<string, unknown>) : null;
  const raw = typeof v?.summary === "string" ? v.summary.trim() : "";
  const fallback = body
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return { body, summary: clip(raw || fallback, Math.round(REPORT_SUMMARY_CHARS * 1.25)) };
}

/** 마크다운 제목을 `by` 단계 내린다(노트 · 합친 리포트 안에 넣을 때). 여섯 단계를 넘지 않는다. */
export const demote = (md: string, by: number) =>
  md.replace(/^(#{1,6})(\s)/gm, (_, h: string, sp: string) => "#".repeat(Math.min(6, h.length + by)) + sp);

/**
 * 자료 하나의 상세 리포트를 쓴다. 길면 부분마다 쓰고(실패한 부분은 사유만 남기고 이어 감) 합치기 호출로 머리를 쓴다 —
 * 합치기가 실패하면 부분 요약을 이어 붙인다. 모든 부분이 실패하면 던진다.
 */
export async function fileReport(o: {
  material: Material;
  subject: string;
  request?: string;
  route: AiRoute;
  signal?: AbortSignal;
  /** 부분 i/N 을 쓰기 시작할 때(합치기는 n = total + 1). */
  onPart?: (n: number, total: number) => void;
}): Promise<FileReport> {
  const m = o.material;
  if (m.kind === "image" || !m.text.trim()) return imageReport(m);
  const { parts, cut } = splitParts(m.text);
  const call = async (prompt: string) => {
    const r = await runWithRetry(
      { model: o.route.model, systemPrompt: REPORT_SYSTEM, temperature: 0.1, maxTokens: REPORT_MAX_TOKENS, prompt },
      { signal: o.signal },
    );
    canceled(o.signal);
    const got = parseFileReport(r.text);
    if (!got.body) throw new Error(r.error ?? "응답이 비어 있습니다");
    return got;
  };
  if (parts.length <= 1) {
    o.onPart?.(1, 1);
    const one = await call(buildFileReportPrompt({ subject: o.subject, request: o.request, material: m }));
    return { ...one, parts: 1, cut: cut || undefined };
  }
  const done: { body: string; summary: string; error?: string }[] = [];
  for (const [k, text] of parts.entries()) {
    canceled(o.signal);
    o.onPart?.(k + 1, parts.length);
    try {
      done.push(await call(buildFileReportPrompt({ subject: o.subject, request: o.request, material: m, part: { n: k + 1, total: parts.length, text } })));
    } catch (e) {
      if (o.signal?.aborted || api.errMessage(e) === CANCELED) throw new Error(CANCELED);
      done.push({ body: "", summary: "", error: api.errMessage(e) });
    }
  }
  const okParts = done.filter((d) => d.body);
  if (!okParts.length) throw new Error(done[0]?.error ?? "리포트를 쓰지 못했습니다");
  let head: { body: string; summary: string } | null = null;
  o.onPart?.(parts.length + 1, parts.length);
  try {
    head = await call(buildReportMergePrompt({ subject: o.subject, material: m, parts: okParts.map((d) => d.body) }));
  } catch (e) {
    if (o.signal?.aborted || api.errMessage(e) === CANCELED) throw new Error(CANCELED);
  }
  const failed = done.filter((d) => d.error).length;
  const body = [
    head ? head.body : "",
    "",
    "## 부분별 상세",
    "",
    ...done.flatMap((d, k) => [`### 부분 ${k + 1}/${parts.length}`, "", d.body ? demote(d.body, 2) : `(이 부분의 리포트를 쓰지 못했습니다 — ${d.error})`, ""]),
  ]
    .join("\n")
    .trim();
  return {
    body,
    summary: head?.summary || clip(okParts.map((d) => d.summary).join(" "), Math.round(REPORT_SUMMARY_CHARS * 1.25)),
    parts: parts.length,
    cut: cut || undefined,
    error: failed ? `${parts.length}부분 중 ${failed}부분을 쓰지 못했습니다` : undefined,
  };
}

/** 요청 · 자료를 위키에 비추어 분석한다. 위키가 비어도 근거 없이 분석한다(`empty`). */
export async function reviewRequest(o: {
  root: string;
  input: ReviewInput;
  route: AiRoute;
  ai: PackSource;
  categories: string[];
  signal?: AbortSignal;
  onStep?: (step: string) => void;
  onPartial?: (text: string) => void;
}): Promise<ReviewOutcome> {
  const step = (s: string) => o.onStep?.(s);
  const request = requestText(o.input);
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
    const first = o.input.materials.find(usable);
    const head = [o.input.subject, summary || (first ? bodyOf(first).slice(0, 400) : "")].join(" ");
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
        multi: o.input.materials.filter(usable).length > 1,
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

/** 로컬 파일 경로 → `file:///` 링크(Obsidian 이 연다). */
export function fileUrl(path: string): string {
  const p = path.replace(/\\/g, "/");
  return `file://${p.startsWith("/") ? "" : "/"}${encodeURI(p).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

const quote = (t: string) => t.trim().split("\n").map((l) => `> ${l}`);

/** 리포트 노트의 이름 — 파일 이름에 못 쓰는 글자를 걷는다. */
export const noteName = (name: string) => name.replace(/[\\/:*?"<>|#^\[\]]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "요청 분석";

/** 리포트가 있는 자료(본문이 있는 것). */
export const withReport = (materials: Material[]) => materials.filter((m) => usable(m) && !!m.report?.body.trim());

/**
 * 파일별 리포트를 따로 저장할 때의 이름(확장자 없음) — 자료 순번을 앞에 붙여 겹치지 않게(`03 절차.docx`).
 */
export function reportFileNames(materials: Material[]): Record<string, string> {
  const out: Record<string, string> = {};
  withReport(materials).forEach((m, k) => {
    // 확장자는 괄호로 — `[[… 절차.docx]]` 는 Obsidian 이 노트가 아니라 첨부 파일로 찾는다.
    const base = m.name.split("/").pop() || m.name;
    const ext = /\.([A-Za-z0-9]{1,6})$/.exec(base);
    const stem = ext ? `${base.slice(0, -ext[0].length)} (${ext[1]!.toLowerCase()})` : base;
    out[m.id] = `${String(k + 1).padStart(2, "0")} ${noteName(stem)}`;
  });
  return out;
}

/** 파일별 리포트 하나를 따로 저장하는 노트(위키 등록에서 '리포트 원본' 을 고르면 자료마다 하나). */
export function fileReportNote(i: { title: string; material: Material; at: string; via?: string }): string {
  const m = i.material;
  const r = m.report!;
  const meta = [
    `${i.via ?? "업무 보드의 요청 분석"}에서 만들었습니다`,
    i.at,
    `「${i.title}」`,
    m.type,
    m.chars ? `원본 ${m.chars.toLocaleString()}자` : "",
    r.parts > 1 ? `${r.parts}부분으로 나눠 읽음` : "",
    m.truncated || r.cut ? "앞부분만 읽음" : "",
  ].filter(Boolean);
  return [
    `# ${m.name} — 파일별 리포트`,
    "",
    `> ${meta.join(" · ")}`,
    "",
    ...(m.path ? [`- 원본: [${m.path.split(/[\\/]/).pop()}](${fileUrl(m.path)})`, ""] : []),
    ...(r.summary.trim() ? ["## 핵심 요약", "", r.summary.trim(), ""] : []),
    r.body.trim(),
    ...(r.error ? ["", `> ${r.error}`] : []),
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + "\n";
}

/**
 * 업무 · 서브업무 · 위키로 등록할 노트 — 할 일 · 분석 결과 · 받은 자료(자료마다 머리 줄 · 본문(길면 요약) · 그림) · 읽지 못한
 * 자료(사유). `images` 는 분석한 그림의 임시 경로 → 노트 기준 경로(최상위 노트면 `images/…`), `emls` 는 원본 메일 경로 → 복사한
 * 경로. 둘 다 없으면 원본 경로로 잇는다(위키 등록 — 파일을 옮기지 않는다).
 *
 * `scope` 를 주면 파일별 리포트가 있는 자료는 원본 인용 대신 리포트를 싣는다 — 요약(핵심 요약) · 리포트 원본(전문) · 둘 다.
 * `reportLinks`(자료 id → 위키 링크 대상)가 있으면 전문 대신 따로 저장한 리포트 노트로 잇는다.
 */
export function reviewNote(i: {
  title: string;
  input: ReviewInput;
  outcome: ReviewOutcome;
  images?: Record<string, string>;
  emls?: Record<string, string>;
  at: string;
  /** 머리 한 줄의 출처 — 기본 `업무 보드의 요청 분석`. */
  via?: string;
  scope?: ReportScope;
  reportLinks?: Record<string, string>;
}): string {
  const s = i.outcome.suggestion;
  const all = i.input.materials;
  const skipped = all.filter((m) => !usable(m));
  const reports = i.scope ? withReport(all).length : 0;
  const lines: string[] = [
    `# ${i.title}`,
    "",
    `> ${i.via ?? "업무 보드의 요청 분석"}으로 만들었습니다 · ${i.at} · 자료 ${all.length}건${skipped.length ? `(읽지 못함 ${skipped.length})` : ""}${reports ? ` · 파일별 리포트 ${reports}건(${SCOPE_LABEL[i.scope!]})` : ""}${i.outcome.empty ? " · 위키 근거 없음" : ""}`,
    "",
  ];
  if (s?.steps.length) lines.push("## 할 일", "", ...s.steps.map((x) => `- [ ] ${x}`), "");
  lines.push(i.outcome.answer.trim(), "");
  if (all.some(usable)) lines.push("## 받은 자료", "");
  all.filter(usable).forEach((m, k) => {
    lines.push(`### ${k + 1}. ${m.kind === "text" ? "입력한 글" : m.name}${m.kind === "text" ? "" : ` — ${m.type}`}`, "");
    if (m.mail) {
      lines.push(...mailHeadLines(m.mail).filter((l) => !l.startsWith("- 받는 사람") && !l.startsWith("- 참조")));
      const eml = m.mail.emlPath;
      if (eml) {
        const copied = i.emls?.[eml];
        lines.push(copied ? `- 원본 메일: [${copied.split("/").pop()}](${encodeURI(copied)})` : `- 원본 메일: [${eml.split(/[\\/]/).pop()}](${fileUrl(eml)})`);
      }
      lines.push("");
    } else if (m.path) {
      lines.push(`- 원본: [${m.path.split(/[\\/]/).pop()}](${fileUrl(m.path)})${m.truncated ? ` · 원본 ${(m.chars ?? 0).toLocaleString()}자 중 앞부분` : ""}`, "");
    }
    const rep = i.scope && m.report?.body.trim() ? m.report : null;
    if (rep) {
      if (i.scope !== "full" && rep.summary.trim()) lines.push("**핵심 요약**", "", rep.summary.trim(), "");
      if (i.scope !== "summary") {
        const link = i.reportLinks?.[m.id];
        if (link) lines.push(`**파일별 리포트** — [[${link}]]`, "");
        else lines.push(`**파일별 리포트**${rep.parts > 1 ? `(${rep.parts}부분으로 나눠 읽음)` : ""}`, "", demote(rep.body.trim(), 2), "");
      }
      if (rep.error) lines.push(`> ${rep.error}`, "");
    } else if (m.digest?.trim()) {
      lines.push(`**요약**(원본 ${(m.chars ?? m.text.length).toLocaleString()}자)`, "", m.digest.trim(), "");
    } else if (m.text.trim()) {
      lines.push(...quote(cap(m.text, NOTE_BODY_CAP)), "");
    }
    if (i.scope && m.report?.error && !rep) lines.push(`(파일별 리포트 없음 — ${m.report.error})`, "");
    for (const n of m.images ?? []) {
      const rel = i.images?.[n.path];
      if (rel) lines.push(imageMarkdown(rel), "");
      // 그림 자료는 리포트가 곧 그림 분석 글이다 — 두 번 싣지 않는다.
      if (rep && m.kind === "image") continue;
      if (n.text.trim()) lines.push(`**${n.name}** — 이미지 분석`, "", n.text.trim(), "");
      else if (n.error) lines.push(`**${n.name}** — 분석하지 못함: ${n.error}`, "");
    }
    if (m.imagesLeft) lines.push(`(그림 ${m.imagesLeft}장은 상한으로 분석하지 않았습니다)`, "");
  });
  if (skipped.length) lines.push("## 읽지 못한 자료", "", ...skipped.map((m) => `- ${m.name} — ${m.reason || "읽지 못했습니다"}${m.path ? ` ([원본](${fileUrl(m.path)}))` : ""}`), "");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
