/**
 * 업무 보드의 **요청 분석** — 입력한 글과 첨부(메일 · 파일 · 폴더)를 두 단계로 분석한다.
 *
 * 자료 모으기는 `lib/review/collect.ts` 가 한다(글 → 첨부 순서, 폴더는 하위까지, DRM · 실패는 사유를 붙여 건너뜀). 여기는
 * 모인 자료(`Material`)를 프롬프트로 엮고 분석을 돌린다. 분석은 늘 **복잡한 분석** 슬롯으로 돈다(`PINNED_SLOT`).
 *
 * 1. 그림 분석(`analyzeImages`) — 붙여넣은 그림 · 메일 본문 그림 · 그림 파일을 FabriX I2T 로 한 장씩 글로 옮긴다. PNG · JPEG 가
 *    아니면 웹뷰에서 PNG 로 바꿔 다시 보낸다. 실패한 그림은 사유만 남기고 이어 간다.
 * 2. 파일별 상세 리포트(`fileReport`, 켰을 때) — 파일 · 메일 하나를 끝까지 읽고 개요 · 주요 내용 · 요청과의 관계 · 확인이 필요한
 *    점을 쓴다. 긴 자료는 문단 경계로 나눠(`splitParts`) 부분마다 쓰고 합친다. 그림 자료는 그림 분석 글이 곧 리포트다.
 * 3. 자료 줄이기(`digestMaterial`) — 자료가 많아 프롬프트 상한을 넘으면 긴 자료를 하나씩 요약한다(collect 가 부른다).
 * 4. **1차 상세 분석**(`detailReport`, 스트림) — 위키 없이 자료만으로 "무슨 내용인지" 를 자세히 쓴다: 개요 · 요청 사항 · 자료별
 *    상세 · 핵심 사실 표 · 쟁점 · 확인할 점. 파일별 리포트가 있으면 원본 대신 그 리포트를 싣는다. 끝의 `reviewdetail` 펜스에
 *    요약 · 검색어 · **위키에 물어볼 질문**.
 * 5. **2차 위키 검토**(`reviewRequest` 의 뒤 절반) — 1차 리포트로 위키에 다시 묻는다. (위키가 크면 R1 `reviewfind` 로 목록에서
 *    페이지를 고르고) 질문마다 · 검색어로 로컬 검색(BM25)해 최대 `REVIEW_PAGES` 장을 읽고, 질의별 답 · 관련 선례 · 검토 의견 ·
 *    확인할 점 · 처리 제안을 쓴다(스트림). 끝에 `reviewtask` 펜스(업무로 등록할 때 쓸 제목 · 요약 · 태그 · 카테고리 · 할 일 · 확인 필요).
 *
 * **응답이 비면 다르게 다시 묻는다**(`runFilled` — 1차 · 2차 · 파일별 리포트) — 추론 모델은 생각만 하고 답을 쓰지 않은 채 끝나는 일이
 * 있고, 같은 프롬프트를 다시 보내면 같은 일이 되풀이된다. 그래서 ① 생각 속에 완성된 답이 있으면 건지고(`salvageAnswer`) ② 앞선 생각을
 * 넘겨주며 답만 쓰라고, 출력 상한을 두 배로 늘려 다시 묻고(`buildAnswerNowPrompt`) ③ 그래도 비면 그 단계만 **기본 슬롯 모델**이 쓴다
 * (`spareModel`, 결과의 `by` 에 남는다).
 *
 * **그래도 비면 멈추지 않는다** — 사유(`error`)를 남기고 대체 내용으로 이어 간다: 1차가 비면 원본 자료(파일별 리포트가 있으면 그 리포트,
 * `requestText`)를 바탕으로 R1 · 2차를 쓰고(`blankDetail`), 2차가 비면 찾은 위키 페이지 · 질문을 앱이 적어 결과로 낸다
 * (`blankReviewAnswer`). 멈추는 것은 취소와 설정 오류(연결 정보 · 인증 · 모델 — `isSetupError`, 다음 단계도 똑같이 실패한다)뿐이다.
 *
 * **관련 페이지는 사용자가 정한다** — 찾은 페이지(`candidates`) 중 체크한 것만 근거로 남는다. 옮기기 전에 `applyRelevance` 를 거치고,
 * 체크한 페이지만으로 2차를 다시 쓸 수 있다(`rewriteReview`).
 *
 * 위키에는 아무것도 쓰지 않는다 — 결과는 화면(팝업)이 받아 업무 · 기존 업무 · 위키 · 메모로 옮기거나 버린다. 옮길 때는 정제한 요약만이
 * 아니라 **원본 리포트를 파일로**(`요청 분석/<날짜 제목>/` — 1차 · 2차 · 파일별 리포트 · 원본 메일 · 그림, `analysisFiles`) 남기고
 * 알맞은 자리에서 위키 링크로 잇는다(`analysisLinks` · `analysisIndexPlan` · `hubNote`). 읽지 못한 자료의 목록은 모델이 아니라
 * 앱이 쓴다(`skippedLines`) — 사유가 그대로 남게.
 */
import { DEFAULT_SLOTS, modelLabel, type AiRoute, type AiSettings, type RunArgs } from "../ai";
import * as api from "../api";
import { extractFencedJson } from "../fencedJson";
import { imageMarkdown, toPng } from "../images";
import { BRIEF_INDEX, LOG_HEADING, blockKey, shortDate, type BriefBlock, type BriefPlan } from "../assist/brief";
import { injectionFor } from "../promptPacks";
import { CANCELED, isSetupError, runWithRetry, type RunOnceOptions, type RunResult } from "../runOnce";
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
/** 1차 상세 분석 — 펜스 · 자료 본문 합계 상한 · 출력 상한. 2차에 싣는 1차 리포트의 상한. */
export const DETAIL_LABEL = "reviewdetail";
export const DETAIL_INPUT_CAP = 40_000;
export const DETAIL_MAX_TOKENS = 12_288;
export const DETAIL_IN_REVIEW_CAP = 16_000;
/** 1차가 비어 원본 자료를 대신 실을 때의 상한(자료 본문은 `DETAIL_IN_REVIEW_CAP` 안에서 나누고, 머리 줄 몫을 더한다). */
const BASIS_CAP = DETAIL_IN_REVIEW_CAP + 8_000;
/** 답을 쓰지 않고 끝난 생각을 다시 물을 때 넘겨주는 길이(끝에서부터 — 결론이 뒤에 있다). */
const THOUGHT_CAP = 8_000;
/** 위키에 물어볼 질문 · 검색어 수. */
export const QUESTIONS_MAX = 6;
/** 질문 하나로 찾는 페이지 수. */
const SEARCH_PER_QUERY = 12;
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
  /** 정한 모델이 답을 쓰지 않아 다른 모델이 썼다(나눠 읽었으면 한 부분이라도). */
  by?: StandIn;
}

/** 정한 모델이 답을 쓰지 않아 대신 쓴 모델. */
export interface StandIn {
  /** 대신 쓴 모델의 표시 이름. */
  model: string;
  /** 정한 모델이 답을 쓰지 않은 사유. */
  why: string;
}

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
  /** 확인이 필요한 점(짧게) — 신규 업무 index.md 의 `## 확인 필요`. */
  unknowns: string[];
}

/** 1차 상세 분석 — 위키 없이 자료만 읽고 무슨 내용인지 자세히 쓴 리포트. */
export interface ReviewDetail {
  /** 리포트 본문(마크다운, 펜스 제외). */
  body: string;
  /** 핵심 두세 문장. */
  summary: string;
  /** 위키에서 찾을 검색어. */
  keywords: string[];
  /** 위키에 물어볼 것(절차 · 선례 · 담당 · 주의점). */
  questions: string[];
  /** 응답이 비어 대체했다 — 그 사유. 있으면 `body` 는 안내 한 줄이고 2차는 원본 자료로 썼다. */
  error?: string;
  /** 정한 모델이 답을 쓰지 않아 다른 모델이 썼다. */
  by?: StandIn;
}

export interface ReviewOutcome {
  /** 1차 상세 분석. */
  detail: ReviewDetail;
  /** 2차 위키 검토 본문(마크다운, 펜스 제외). */
  answer: string;
  suggestion: ReviewSuggestion | null;
  /** 사용자가 관련 있는지 정할 페이지 — 찾은 것 + 2차가 인용한 것. */
  candidates: api.WikiPageMeta[];
  /** 2차가 인용한 위키 페이지(실제로 있는 것만). 2차가 비었으면 없다. `applyRelevance` 뒤에는 사용자가 체크한 것. */
  cited: api.WikiPageMeta[];
  /** 본문을 실은 페이지. `applyRelevance` 뒤에는 사용자가 체크한 것. */
  used: api.WikiPageMeta[];
  /** 위키가 비어 근거 없이 검토했다. */
  empty: boolean;
  /** 한 줄 요약 — 위키 질의 준비(R1)의 요약, 없으면 1차 요약. */
  summary: string;
  /** 2차 응답이 비어 대체했다 — 그 사유. 있으면 `answer` 는 앱이 적은 근거 후보 · 질문이다(`blankReviewAnswer`). */
  error?: string;
  /** 정한 모델이 2차를 쓰지 않아 다른 모델이 썼다. */
  by?: StandIn;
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

/**
 * 자료들 → 프롬프트에 싣는 글. 본문 합계는 `cap`(기본 `MATERIALS_CAP`), 그림 설명은 자료 뒤에 붙인다. `reports` 면 파일별 리포트가
 * 있는 자료는 원본 대신 리포트를 싣는다(1차 상세 분석 — 리포트가 원본을 끝까지 읽고 쓴 것이라 더 촘촘하다).
 */
export function requestText(i: ReviewInput, o: { cap?: number; reports?: boolean } = {}): string {
  const ok = i.materials.filter(usable);
  const rep = (m: Material) => (o.reports && m.report?.body.trim() ? m.report.body : null);
  const bodyFor = (m: Material) => rep(m) ?? bodyOf(m);
  const caps = allocate(ok.map((m) => [...bodyFor(m)].length), o.cap ?? MATERIALS_CAP);
  const out = ["## 받은 요청 · 자료", "", `- 제목: ${maskContacts(i.subject) || "(제목 없음)"}`, `- 자료 ${i.materials.length}건(읽음 ${ok.length})`, ""];
  ok.forEach((m, k) => {
    const fromReport = !!rep(m);
    const body = maskContacts(bodyFor(m).trim());
    const n = caps[k]!;
    const shown = [...body].length > n ? [...body].slice(0, n).join("") + "\n…(이하 생략)" : body;
    const note = fromReport
      ? ' source="파일별 리포트"'
      : m.digest?.trim()
        ? ` 요약="원본 ${(m.chars ?? m.text.length).toLocaleString()}자를 줄임"`
        : m.truncated
          ? ' 잘림="앞부분만"'
          : "";
    out.push(`<material id="${m.id}" kind="${escapeDelims(m.type)}" name="${escapeDelims(m.name).replace(/"/g, "'")}"${note}>`);
    if (m.mail) out.push(...mailHeadLines(m.mail), "");
    out.push(escapeDelims(shown || (m.kind === "image" ? "(그림 — 아래 분석)" : "(본문 없음)")));
    // 그림 자료의 리포트는 곧 그림 분석 글이다 — 두 번 싣지 않는다.
    const seen = fromReport && m.kind === "image" ? [] : (m.images ?? []).filter((x) => x.text.trim());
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

// ── 1차 상세 분석 ─────────────────────────────────────────────────────────

/** 1차의 섹션 — 프롬프트가 시키는 순서. 생각 속에서 답을 건질 때 견준다. */
const DETAIL_SECTIONS = ["개요", "요청 사항", "자료", "핵심 사실", "쟁점", "확인이 필요한 점"];

const DETAIL_SYSTEM =
  "당신은 받은 업무 요청과 첨부 자료를 끝까지 읽고 무슨 내용인지 자세히 정리하는 분석가입니다. 자료에 적힌 사실만 옮기고, 수치 · 날짜 · 조건 · 이름 · 결정 · 오류 문구를 그대로 살립니다. 한국어로 씁니다.";

/** 1차 상세 분석 요청 — 위키 없이 자료만. 끝에 `reviewdetail` 펜스(요약 · 검색어 · 위키에 물어볼 질문). */
export function buildDetailPrompt(i: { request: string; multi: boolean; reports: boolean; inject: string }): string {
  return [
    "# 받은 요청 · 자료",
    "",
    i.request,
    "",
    ...(i.inject ? [i.inject] : []),
    "# 할 일 — 1차 상세 분석",
    "",
    "위 요청과 자료가 **무엇에 관한 것인지** 자세히 분석한 리포트를 씁니다. 이 단계에서는 위키를 보지 않습니다 — 자료에 적힌 것만으로,",
    "받은 사람이 원본을 다시 열지 않아도 요청의 전체 그림을 알 수 있게 씁니다. 줄이는 것이 목적이 아닙니다. 길어져도 괜찮습니다.",
    ...(i.reports ? ["`source=\"파일별 리포트\"` 인 자료는 원본을 끝까지 읽고 쓴 리포트를 원본 대신 실은 것입니다 — 그 사실을 그대로 살립니다."] : []),
    "아래 섹션을 이 순서로 씁니다(내용이 없는 섹션은 한 줄로 '없음').",
    "",
    "## 개요",
    "- 무엇에 관한 요청인지, 왜 왔는지, 무엇을 바라는지 서너 문장.",
    "## 요청 사항",
    "- 누가 · 누구에게 · 무엇을 · 언제까지 — 요청 하나마다 글머리. 기한 · 조건 · 범위를 빠뜨리지 않습니다.",
    i.multi ? "## 자료별 상세" : "## 자료 상세",
    i.multi
      ? "- 자료마다 `### 이름` 소제목을 두고, 그 자료가 말하는 사실 · 결정 · 절차 · 오류 문구를 글머리로. 읽지 못한 자료는 쓰지 않습니다(앱이 따로 적습니다)."
      : "- 자료가 말하는 사실 · 결정 · 절차 · 오류 문구를 글머리로. 구성(장 · 절 · 표)이 있으면 `###` 소제목으로 따라갑니다.",
    "## 핵심 사실 · 수치 · 일정",
    "- 마크다운 표 `| 항목 | 내용 | 출처 |` 로. 출처는 자료 이름. 수치와 고유 이름은 바꾸지 않습니다.",
    "## 쟁점 · 어긋남",
    "- 자료 사이 · 자료 안에서 어긋나거나 모호한 것, 요청이 다른 일과 부딪힐 수 있는 것.",
    "## 확인이 필요한 점",
    "- 요청자에게 되물어야 할 것 · 빠진 정보. 읽지 못한 자료가 판단에 중요해 보이면 여기서 짚습니다.",
    "",
    "- 자료에 없는 사실을 지어내지 않습니다. 개인 연락처 · 비밀번호는 옮기지 않습니다. 위키 링크(`[[…]]`)는 쓰지 않습니다.",
    "",
    `맨 마지막에 \`\`\`${DETAIL_LABEL} 펜스 하나를 둡니다 — 다음 단계에서 이 리포트로 위키에 다시 물을 때 씁니다. 펜스 뒤에는 아무것도 쓰지 않습니다.`,
    "- `summary`: 요청의 핵심 두세 문장(300자 이내).",
    "- `keywords`: 위키에서 찾을 검색어 최대 8개 — 시스템 · 화면 · 기능 이름, 작업 종류, 오류 문구처럼 위키 본문에 나올 낱말.",
    `- \`questions\`: 위키(지난 업무 · 절차 · 선례를 모은 사내 지식)에 물어볼 것 최대 ${QUESTIONS_MAX}개 — 처리 절차 · 지난 선례 · 담당 · 주의점을 한 문장씩.`,
    "",
    "```" + DETAIL_LABEL,
    '{"summary": "…", "keywords": ["…"], "questions": ["…?"]}',
    "```",
  ].join("\n");
}

const strList = (x: unknown, n: number, len: number) =>
  Array.isArray(x) ? [...new Set(x.filter((s): s is string => typeof s === "string").map((s) => clip(s.replace(/\s*\n\s*/g, " "), len)).filter(Boolean))].slice(0, n) : [];

/** 1차 응답 → 본문 · 요약 · 검색어 · 질문. 펜스가 없으면 `## 개요` 의 앞부분을 요약으로. */
export function parseDetail(text: string): ReviewDetail {
  const body = stripFences(text, [DETAIL_LABEL]).trim();
  const got = extractFencedJson(text, DETAIL_LABEL);
  const v = got && typeof got.value === "object" && got.value !== null && !Array.isArray(got.value) ? (got.value as Record<string, unknown>) : {};
  const raw = typeof v.summary === "string" ? v.summary.trim() : "";
  const overview = /^##\s*개요\s*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(body)?.[1] ?? body;
  const fallback = overview.replace(/^#{1,6}\s+.*$/gm, "").replace(/^\s*[-*+]\s+/gm, "").replace(/\s*\n\s*/g, " ").trim();
  return {
    body,
    summary: clip(raw || fallback, 400),
    keywords: strList(v.keywords, 8, 40),
    questions: strList(v.questions, QUESTIONS_MAX, 160),
  };
}

/** 1차가 끝내 비었을 때의 리포트 — 안내 한 줄과 사유. 요약 · 검색어 · 질문은 없다(R1 · 제목으로 찾는다). */
export function blankDetail(reason: string): ReviewDetail {
  return {
    body: `> 1차 상세 분석의 응답이 비어 있습니다 — ${reason}\n> 2차 위키 검토는 받은 자료(파일별 리포트가 있으면 그 리포트)를 그대로 읽고 썼습니다.`,
    summary: "",
    keywords: [],
    questions: [],
    error: reason,
  };
}

/**
 * 1차 상세 분석을 쓴다(스트림). 위키는 보지 않는다. 비면 다르게 다시 묻고(`runFilled`), 그래도 비거나 실패하면 던지지 않고
 * `blankDetail`(사유)을 돌려준다. 취소 · 설정 오류만 던진다.
 */
export async function detailReport(o: {
  input: ReviewInput;
  route: AiRoute;
  ai: PackSource;
  signal?: AbortSignal;
  onPartial?: (text: string) => void;
  onRetry?: OnRetry;
}): Promise<ReviewDetail> {
  const ok = o.input.materials.filter(usable);
  const { run: r, blank, by } = await runFilled(
    {
      model: o.route.model,
      systemPrompt: DETAIL_SYSTEM,
      temperature: 0.15,
      maxTokens: DETAIL_MAX_TOKENS,
      prompt: buildDetailPrompt({
        request: requestText(o.input, { cap: DETAIL_INPUT_CAP, reports: true }),
        multi: ok.length > 1,
        reports: ok.some((m) => !!m.report?.body.trim()),
        inject: injectionFor("board.review", o.ai.packs, o.ai.settings),
      }),
    },
    { signal: o.signal, onPartial: o.onPartial ? (t) => o.onPartial!(stripFences(t, [DETAIL_LABEL])) : undefined },
    { label: DETAIL_LABEL, sections: DETAIL_SECTIONS, filled: (t) => !!parseDetail(t).body, settings: o.ai.settings, onRetry: o.onRetry },
  );
  return blank ? blankDetail(blank) : { ...parseDetail(r.text), ...(by ? { by } : {}) };
}

// ── 2차 위키 검토 ─────────────────────────────────────────────────────────

/** 2차의 섹션 — 프롬프트가 시키는 순서. */
const REVIEW_SECTIONS = ["요약", "질의별 답", "관련 선례", "검토 의견", "확인이 필요한 점", "처리 제안"];

/**
 * 호출 R1(위키가 클 때 · 1차에 검색어가 없을 때) — 1차 리포트로 요약 · 검색어 · 목록에서 읽을 페이지를 고른다. `fallback` 이면
 * 1차가 비어 `request` 가 원본 자료(`requestText`)다.
 */
export function buildReviewFindPrompt(i: { request: string; catalog: api.WikiPageMeta[]; fallback?: boolean }): string {
  const list = catalogLines(i.catalog, new Set());
  return [
    i.fallback ? "# 받은 요청 · 자료 (1차 상세 분석의 응답이 비어 원본 자료를 싣습니다)" : "# 1차 상세 분석 (받은 요청 · 자료를 읽고 쓴 리포트)",
    "",
    i.request,
    "",
    ...(list.length ? ["# 위키 페이지 목록 (이름 · 요약)", "", ...list, ""] : []),
    "# 할 일",
    "",
    `이 ${i.fallback ? "요청 · 자료" : "리포트"}를 위키에 비추어 검토하려 합니다. 먼저 위키에서 무엇을 찾아야 하는지 정합니다.`,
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

/**
 * 호출 R2 — 2차 위키 검토 본문 + `reviewtask`. 입력은 1차 리포트(와 요청자가 적은 글) · 질문 · 위키 근거. `basis` 가 있으면 1차가
 * 비어 그 자리에 원본 자료(`requestText` — 이미 연락처를 가렸다)를 싣는다. `confirmed` 면 `pages` 는 사용자가 관련 있다고 체크한
 * 페이지뿐이고, 그 밖의 페이지는 인용하지 못하게 한다.
 */
export function buildReviewPrompt(i: {
  detail: ReviewDetail;
  /** 1차가 비었을 때 1차 대신 싣는 원본 자료. */
  basis?: string;
  /** 요청자가 입력 칸에 적은 글(없으면 빈 글) — 1차 리포트에도 녹아 있지만 원문을 짧게 함께 싣는다. */
  request: string;
  summary: string;
  pages: QueryPage[];
  catalog: api.WikiPageMeta[];
  categories: string[];
  inject: string;
  confirmed?: boolean;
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
  const qs = i.detail.questions;
  const fb = !!i.basis?.trim();
  /** 근거로 삼는 글의 이름 — 1차 리포트, 1차가 비었으면 받은 자료. */
  const src = fb ? "자료" : "1차 리포트";
  return [
    ...(fb
      ? ["# 받은 요청 · 자료 (1차 상세 분석의 응답이 비어 원본 자료를 대신 싣습니다)", "", "<materials>", escapeDelims(cap(i.basis!.trim(), BASIS_CAP)), "</materials>", ""]
      : ["# 1차 상세 분석 (받은 요청 · 자료만 읽고 쓴 리포트)", "", "<detail>", escapeDelims(cap(maskContacts(i.detail.body), DETAIL_IN_REVIEW_CAP)), "</detail>", ""]),
    i.request.trim() ? `# 요청자가 적은 글\n\n<request>\n${escapeDelims(cap(maskContacts(i.request.trim()), 1_500))}\n</request>\n` : "",
    i.summary ? `(요청 요약: ${i.summary})\n` : "",
    "# 위키에 물어볼 것",
    "",
    qs.length ? qs.map((q, k) => `Q${k + 1}. ${q}`).join("\n") : `(따로 정한 질문 없음 — ${src}의 요청 사항마다 위키 근거를 찾습니다)`,
    "",
    i.confirmed ? "# 관련 위키 페이지 (사용자가 관련 있다고 확인한 것)" : "# 관련 위키 페이지 (관련도 순)",
    "",
    bodies.length ? bodies.join("\n") : i.confirmed ? "(사용자가 관련 있다고 확인한 페이지가 없습니다)" : empty ? "(위키가 비어 있습니다)" : "(검색에 걸린 페이지가 없습니다)",
    "# 그 밖의 페이지 목록 (본문은 싣지 않음)",
    "",
    list.length ? list.join("\n") : "(없음)",
    "",
    "# 지금 쓰는 업무 카테고리",
    "",
    i.categories.length ? i.categories.slice(0, 80).join(", ") : "(없음)",
    "",
    i.inject,
    "# 할 일 — 2차 위키 검토 (반드시 지킬 형식)",
    "",
    ...(fb
      ? [
          "위 받은 요청 · 자료를 위키에 비추어 검토합니다(1차 상세 분석은 응답이 비어 없습니다). 위키에 적힌 절차 · 선례 · 주의점을 근거로",
          "\"어떻게 처리할지\" 를 받은 사람이 바로 처리할 수 있게 씁니다. 자료를 그대로 옮겨 적지 않습니다.",
        ]
      : [
          "1차 상세 분석을 위키에 비추어 검토합니다. 1차가 \"무슨 내용인지\" 였다면, 여기서는 위키에 적힌 절차 · 선례 · 주의점을 근거로",
          "\"어떻게 처리할지\" 를 받은 사람이 바로 처리할 수 있게 씁니다. 1차 리포트의 내용을 되풀이해 옮기지 않습니다.",
        ]),
    "아래 섹션을 이 순서로 씁니다(내용이 없는 섹션은 한 줄로 '없음').",
    "",
    "## 요약",
    "- 결론 두세 줄 — 해도 되는지 · 무엇을 해야 하는지 · 위키가 무엇을 말하는지.",
    "## 질의별 답",
    qs.length
      ? "- 위 질문마다 `### Q1. 질문` 소제목 아래 위키 근거로 답합니다. 문장 끝에 근거 페이지를 `[[이름]]` 으로 인용합니다."
      : `- ${src}의 요청 사항마다 \`### 요청 사항\` 소제목 아래 위키 근거로 답합니다. 문장 끝에 근거 페이지를 \`[[이름]]\` 으로 인용합니다.`,
    "- 위키에 근거가 없으면 그 답에 '위키에 관련 기록이 없습니다' 라고 씁니다 — 추측으로 채우지 않습니다.",
    i.confirmed ? "- 위키 근거는 위에 실은 페이지뿐입니다. 그 밖의 위키 페이지는 관련 없다고 확인됐으니 인용하지 않습니다." : "",
    "## 관련 선례 · 지난 업무",
    "- 위키에 있는 비슷한 지난 업무 · 결정 · 장애와 그때 어떻게 했는지를 글머리로, `[[이름]]` 인용과 함께.",
    "## 검토 의견",
    "- 해도 되는지 · 선례와 다른 점 · 위험 · 영향 범위. 위키에 근거가 없는 판단 끝에는 `(위키 근거 없음)` 을 붙입니다.",
    "## 확인이 필요한 점",
    "- 요청자에게 되물어야 할 것 · 위키로도 풀리지 않은 것.",
    "## 처리 제안",
    "- 할 일을 순서대로 번호 목록으로.",
    "",
    `- ${src} · 위키에 없는 사실을 지어내지 않습니다. 개인 연락처 · 비밀번호는 옮기지 않습니다.`,
    "",
    `맨 마지막에 \`\`\`${TASK_LABEL} 펜스 하나를 둡니다 — 이 요청을 업무로 등록할 때 씁니다. 펜스 뒤에는 아무것도 쓰지 않습니다.`,
    "",
    "```" + TASK_LABEL,
    `{"title": "${TITLE_HINT}", "summary": "한 줄 요약 (80자 이내)",`,
    ' "tags": ["태그", "최대 5개"], "category": "위 카테고리 목록에서 고른 것 하나 또는 빈 글",',
    ' "steps": ["할 일", "최대 8개"], "unknowns": ["확인이 필요한 점 (짧게)", "최대 6개"]}',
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
    unknowns: [...new Set(list(v.unknowns, QUESTIONS_MAX, 200))],
  };
}

/**
 * 2차가 끝내 비었을 때의 결과 — 모델 대신 앱이 적는다: 사유, 위키 페이지(`pages`), 1차의 질문. `pages` 가 `null` 이면 페이지
 * 섹션을 뺀다(화면은 체크 목록을 따로 그린다). `none` 은 페이지가 하나도 없을 때의 줄.
 */
export function blankReviewAnswer(i: { reason: string; pages: api.WikiPageMeta[] | null; questions: string[]; empty: boolean; none?: string }): string {
  return [
    "## 요약",
    "",
    `- 2차 위키 검토의 응답이 비어 있습니다 — ${i.reason}`,
    "- 처리 방법은 ① 1차 상세 분석과 관련 위키 페이지를 직접 보세요.",
    ...(i.pages
      ? [
          "",
          "## 관련 위키 페이지",
          "",
          ...(i.pages.length
            ? i.pages.map((p) => `- ${pageLink(p)}${p.summary?.trim() ? ` — ${p.summary.trim()}` : ""}`)
            : [i.empty ? "- 위키가 비어 있습니다" : `- ${i.none ?? "찾은 페이지가 없습니다"}`]),
        ]
      : []),
    ...(i.questions.length ? ["", "## 위키에 물어볼 것", "", ...i.questions.map((q, k) => `- Q${k + 1}. ${q}`)] : []),
  ].join("\n");
}

/** 위키 페이지로 가는 링크 — 이름과 보이는 제목. */
const pageLink = (p: api.WikiPageMeta) => `[[${p.stem}|${p.title.replace(/[[\]|]/g, "-")}]]`;

/** 체크한 페이지가 하나도 없을 때의 줄. */
const NONE_CHECKED = "관련 있다고 확인한 페이지가 없습니다";

/** 처음에 체크해 둘 페이지 — 2차가 실제로 인용한 것만(2차가 비었으면 없다). */
export const citedPaths = (o: ReviewOutcome): Set<string> => new Set(o.cited.map((p) => p.path));

/**
 * 사용자가 관련 있다고 체크한 페이지(`checked` — 경로)만 근거로 남긴 결과. 저장 · 등록 · 메모는 모두 이것을 쓴다. 체크하지 않은
 * 페이지를 인용한 자리는 링크를 풀고 `제목(관련 없음)` 으로 적는다 — 그 문장의 근거가 거부됐다는 것은 읽는 사람이 알아야 한다. 2차가
 * 비었으면 앱이 적은 페이지 목록을 체크한 것만으로 다시 적는다.
 */
export function applyRelevance(o: ReviewOutcome, checked: ReadonlySet<string>): ReviewOutcome {
  const pages = o.candidates.filter((p) => checked.has(p.path));
  const answer = o.error
    ? blankReviewAnswer({ reason: o.error, pages, questions: o.detail.questions, empty: o.empty, none: o.candidates.length ? NONE_CHECKED : undefined })
    : o.answer.replace(/\[\[([^\]\n]+)\]\]/g, (raw) => {
        const link = extractWikiLinks(raw)[0];
        const p = link ? resolveLink(link.target, o.candidates) : null;
        return p && !checked.has(p.path) ? `${p.title}(관련 없음)` : raw;
      });
  return { ...o, answer, cited: pages, used: pages };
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

/** `reviewtask` · `filereport` 펜스 예시의 머리 글. */
const TITLE_HINT = "업무 제목 (40자 이내, 무엇을 하는 일인지)";
const SUMMARY_HINT = "이 자료의 핵심 요약";

function canceled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error(CANCELED);
}

/** 펜스 예시의 머리 글 — 생각 속에서 되뇐 형식을 답으로 잘못 건지지 않게 견준다. */
const isHint = (v: string) => /^[….\s]*$/.test(v) || v.startsWith(TITLE_HINT) || v.startsWith(SUMMARY_HINT);

/**
 * 답이 빈 응답의 생각에서 **완성된 답**을 건진다 — 답까지 추론으로 온 경우다. 닫는 `</think>` 뒤의 글, 또는 첫 섹션부터 펜스까지
 * 갖춘 글만 받는다: 섹션이 절반 넘게 있고, 펜스의 JSON 이 온전하고, 그 값이 프롬프트의 예시가 아닐 때. 초안 · 형식을 되뇐 것은 버린다.
 * 여러 번 썼으면 마지막 것.
 */
export function salvageAnswer(thinking: string, o: { label: string; sections: readonly string[]; filled: (text: string) => boolean }): string | null {
  const closed = thinking.lastIndexOf("</think>");
  if (closed >= 0) {
    const after = thinking.slice(closed + "</think>".length).trim();
    if (after && o.filled(after)) return after;
  }
  const heads = [...thinking.matchAll(new RegExp(`^##[ \\t]*${o.sections[0]}[ \\t]*$`, "gm"))].map((m) => m.index);
  for (let k = heads.length - 1; k >= 0; k--) {
    const text = thinking.slice(heads[k], heads[k + 1]).trim();
    if (!text.includes("```" + o.label) || !o.filled(text)) continue;
    const seen = o.sections.filter((x) => new RegExp(`^##[ \\t]*${x}`, "m").test(text)).length;
    if (seen * 2 < o.sections.length) continue;
    const got = extractFencedJson(text, o.label);
    if (!got || got.truncated || typeof got.value !== "object" || got.value === null) continue;
    const v = got.value as Record<string, unknown>;
    const lead = v.title ?? v.summary;
    if (typeof lead === "string" && !isHint(lead.trim())) return text;
  }
  return null;
}

/** 답 없이 끝난 요청을 다르게 다시 묻는다 — 원래 프롬프트 + 앞선 생각(끝부분) + 답만 쓰라는 말. */
export function buildAnswerNowPrompt(prompt: string, thinking: string, head: string): string {
  const thought = [...thinking.trim()].slice(-THOUGHT_CAP).join("");
  return [
    prompt,
    "",
    "# 다시 묻습니다 — 이번에는 답만 씁니다",
    "",
    "조금 전 같은 요청이 답을 쓰지 않은 채 끝났습니다.",
    ...(thought ? ["아래는 그때 한 생각의 끝부분입니다. 검토는 끝난 것으로 보고 이것을 바탕으로 씁니다.", "", "<thought>", escapeDelims(thought), "</thought>", ""] : []),
    `**더 생각하지 말고 곧바로 답을 씁니다.** 첫 줄은 \`## ${head}\` 이고, 위에서 정한 섹션과 맨 끝의 펜스까지 빠짐없이 씁니다.`,
  ].join("\n");
}

/** 정한 모델이 답을 쓰지 않을 때 대신 쓸 모델 — 기본 슬롯. 정한 모델과 같으면 없다. */
export function spareModel(settings: AiSettings | null, model: string): { model: string; label: string } | null {
  const id = settings?.slots?.simple?.trim() || DEFAULT_SLOTS.simple;
  return id === model ? null : { model: id, label: modelLabel(settings?.fabrix?.models ?? [], id) };
}

/** 빈 까닭 — 오류가 있으면 그것, 없으면 무엇이 왔는지(종료 사유 · 추론 글자 수 · 출력 상한)를 괄호에. */
function blankReason(r: RunResult, maxTokens: number | null | undefined, settings: AiSettings | null): string {
  if (r.error) return r.error;
  const thought = r.thinking?.trim() ?? "";
  const why = r.truncated ? "출력 길이 상한에서 끊겨 답이 없습니다" : thought ? "AI 가 생각만 하고 답을 쓰지 않았습니다" : "AI 가 빈 응답을 보냈습니다";
  // 설정의 출력 상한은 모든 호출을 덮는다(`client.rs`) — 작으면 생각이 그 안을 다 쓴다.
  const pinned = settings?.fabrix?.maxOutputTokens || null;
  const cap = pinned ?? maxTokens;
  const facts = [r.trace ?? (thought ? `추론 ${[...thought].length}자` : ""), cap ? `출력 상한 ${cap.toLocaleString()}토큰` : ""].filter(Boolean);
  return [
    why,
    facts.length ? `(${facts.join(" · ")})` : "",
    pinned ? ` · 설정 → AI 의 출력 토큰 상한 ${pinned.toLocaleString()} 이 모든 호출에 걸려 있습니다 — 비우거나 늘려 보세요` : "",
  ].join("");
}

/** 비어서 다시 물을 때 — `again` 같은 모델에 답만, `swap` 다른 모델(`model` 은 그 이름). */
export type OnRetry = (how: "again" | "swap", model?: string) => void;

/**
 * 한 번 돌리고, 호출은 성공했는데 쓸 글이 비었으면(`filled` 가 아니면) 차례로 — 생각에서 완성된 답을 건지고(`salvageAnswer`), 같은
 * 모델에 앞선 생각을 넘겨주며 답만 쓰라고 다시 묻고(출력 상한 두 배), 그래도 비면 기본 슬롯 모델에 원래대로 묻는다. **같은 프롬프트를 같은
 * 모델에 다시 보내지 않는다** — 같은 결과가 온다. 처음부터 오류면 다시 묻지 않는다(`runWithRetry` 가 이미 다시 보냈다). 취소 · 정한 모델의
 * 설정 오류(`isSetupError`)는 던지고, 끝내 빈 것은 `blank`(사유)로 돌려준다 — 부르는 쪽이 대체 내용으로 이어 간다.
 */
async function runFilled(
  args: RunArgs,
  opts: RunOnceOptions,
  o: {
    /** 응답 끝의 펜스 · 섹션 이름들(첫 섹션이 답의 첫 줄). */
    label: string;
    sections: readonly string[];
    filled: (text: string) => boolean;
    settings: AiSettings | null;
    onRetry?: OnRetry;
  },
): Promise<{ run: RunResult; blank: string | null; by?: StandIn }> {
  const once = async (a: RunArgs, stop = true) => {
    const r = await runWithRetry(a, opts);
    canceled(opts.signal);
    if (stop && isSetupError(r)) throw new Error(r.error ?? "AI 연결 설정을 확인하세요");
    if (o.filled(r.text)) return { r, ok: true };
    const saved = r.ok && r.thinking ? salvageAnswer(r.thinking, o) : null;
    return saved ? { r: { ...r, text: saved }, ok: true } : { r, ok: false };
  };
  const first = await once(args);
  if (first.ok) return { run: first.r, blank: null };
  let why = blankReason(first.r, args.maxTokens, o.settings);
  if (!first.r.ok) return { run: first.r, blank: why };
  // 비었어도 펜스만 온 것 등은 글이 더 남은 쪽을 돌려준다 — 부르는 쪽이 거기서 건질 것을 건진다.
  let best = first.r;
  const keep = (r: RunResult) => {
    if (r.text.trim().length > best.text.trim().length) best = r;
  };

  o.onRetry?.("again");
  const again = await once({
    ...args,
    prompt: buildAnswerNowPrompt(args.prompt, first.r.thinking ?? "", o.sections[0]!),
    maxTokens: args.maxTokens ? args.maxTokens * 2 : args.maxTokens,
  });
  if (again.ok) return { run: again.r, blank: null };
  keep(again.r);
  why += again.r.error ? ` · 답만 쓰라고 다시 묻자 실패했습니다: ${again.r.error}` : " · 답만 쓰라고 다시 물어도 같았습니다";

  const spare = spareModel(o.settings, args.model);
  if (!spare) return { run: best, blank: why };
  o.onRetry?.("swap", spare.label);
  // 대신 쓸 모델이 없거나 막혀 있어도 멈추지 않는다 — 정한 모델은 되는 연결이다.
  const other = await once({ ...args, model: spare.model }, false);
  if (other.ok) return { run: other.r, blank: null, by: { model: spare.label, why } };
  keep(other.r);
  return { run: best, blank: `${why} · 기본 모델 ${spare.label} 도 답이 없습니다${other.r.error ? `: ${other.r.error}` : ""}` };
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

/** 파일별 리포트의 섹션 — 합치는 리포트는 `주요 내용` 대신 `핵심 내용` 이다. */
const REPORT_SECTIONS = ["개요", "주요 내용", "요청과의 관계", "확인이 필요한 점"];

const REPORT_SYSTEM =
  "당신은 업무 자료를 끝까지 꼼꼼히 읽고 빠짐없이 정리하는 분석가입니다. 자료에 적힌 사실만 옮기고, 수치 · 날짜 · 조건 · 이름 · 결정 · 오류 문구를 그대로 살립니다.";

function reportFence(): string[] {
  return [
    `맨 마지막에 \`\`\`${REPORT_LABEL} 펜스 하나를 둡니다. 펜스 뒤에는 아무것도 쓰지 않습니다.`,
    "",
    "```" + REPORT_LABEL,
    `{"summary": "${SUMMARY_HINT} — ${REPORT_SUMMARY_CHARS}자 이내, 무엇에 관한 자료이고 요청과 관계된 핵심 사실 · 수치 · 날짜 · 할 일"}`,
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
 * 합치기가 실패하면 부분 요약을 이어 붙인다. 모든 부분이 실패하면 던진다. 답이 비면 다르게 다시 묻는다(`runFilled`).
 */
export async function fileReport(o: {
  material: Material;
  subject: string;
  request?: string;
  route: AiRoute;
  /** 대신 쓸 모델 · 출력 상한을 읽는다. */
  settings?: AiSettings | null;
  signal?: AbortSignal;
  /** 부분 i/N 을 쓰기 시작할 때(합치기는 n = total + 1). */
  onPart?: (n: number, total: number) => void;
}): Promise<FileReport> {
  const m = o.material;
  if (m.kind === "image" || !m.text.trim()) return imageReport(m);
  const { parts, cut } = splitParts(m.text);
  let by: StandIn | undefined;
  const call = async (prompt: string) => {
    const got = await runFilled(
      { model: o.route.model, systemPrompt: REPORT_SYSTEM, temperature: 0.1, maxTokens: REPORT_MAX_TOKENS, prompt },
      { signal: o.signal },
      { label: REPORT_LABEL, sections: REPORT_SECTIONS, filled: (t) => !!parseFileReport(t).body, settings: o.settings ?? null },
    );
    if (got.blank) throw new Error(got.blank);
    by ??= got.by;
    return parseFileReport(got.run.text);
  };
  if (parts.length <= 1) {
    o.onPart?.(1, 1);
    const one = await call(buildFileReportPrompt({ subject: o.subject, request: o.request, material: m }));
    return { ...one, parts: 1, cut: cut || undefined, ...(by ? { by } : {}) };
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
    ...(by ? { by } : {}),
  };
}

/** 분석의 단계 — 화면이 단계 줄 · 애니메이션을 맞춘다. */
export type ReviewStage = "detail" | "find" | "search" | "write";

/** 응답이 비어 다시 물을 때의 진행 줄 — `model` 이 있으면 그 모델이 대신 쓴다. */
export const retryNote = (stage: "detail" | "write", model?: string) =>
  `${stage === "detail" ? "① 1차 상세 분석" : "② 2차 위키 검토"} — ${model ? `또 비어 기본 모델 ${model} 로 쓰는 중` : "응답이 비어 답만 쓰라고 다시 묻는 중"}`;

/**
 * 1차 상세 분석 → 2차 위키 검토. 위키가 비어도 2차는 근거 없이 쓴다(`empty` — 질의별 답은 '위키에 관련 기록이 없습니다').
 * 1차를 끝내면 `onDetail` 로 먼저 넘긴다(화면이 곧바로 보인다). 1차 · 2차가 비어도 멈추지 않는다 — 1차가 비면 원본 자료로 2차를,
 * 2차가 비면 근거 후보로 결과를 낸다(`detail.error` · `error`). 던지는 것은 취소 · 설정 오류뿐이다.
 */
export async function reviewRequest(o: {
  root: string;
  input: ReviewInput;
  route: AiRoute;
  ai: PackSource;
  categories: string[];
  signal?: AbortSignal;
  onStage?: (stage: ReviewStage) => void;
  /** 쓰는 중인 글 — 1차 · 2차를 따로. */
  onPartial?: (stage: "detail" | "write", text: string) => void;
  onDetail?: (detail: ReviewDetail) => void;
  /** 진행 줄 — 응답이 비어 다시 물을 때(`retryNote`). */
  onNote?: (note: string) => void;
}): Promise<ReviewOutcome> {
  // ── 1차: 무슨 내용인지 ──────────────────────────────────────────────
  o.onStage?.("detail");
  const detail = await detailReport({
    input: o.input,
    route: o.route,
    ai: o.ai,
    signal: o.signal,
    onPartial: o.onPartial ? (t) => o.onPartial!("detail", t) : undefined,
    onRetry: (_, model) => {
      o.onNote?.(retryNote("detail", model));
      o.onPartial?.("detail", "");
    },
  });
  o.onDetail?.(detail);
  // 1차가 비었으면 다음 단계는 원본 자료(파일별 리포트가 있으면 그 리포트)를 바탕으로 한다.
  const fallback = !!detail.error;
  const basis = fallback ? basisOf(o.input) : "";

  const status = await api.wikiStatus(o.root, 0).catch(() => null);
  canceled(o.signal);
  const pages = (status?.pages ?? []).filter((p) => p.kind !== "ledger");

  // ── R1: 위키가 크거나 검색어가 없으면 목록에서 고른다 ───────────────────────
  let summary = "";
  let keywords = detail.keywords;
  let planPaths: string[] = [];
  if (pages.length && (pages.length > FIND_THRESHOLD || !keywords.length)) {
    o.onStage?.("find");
    const r1 = await runWithRetry(
      {
        model: o.route.model,
        systemPrompt: buildWikiSystemPrompt(),
        temperature: 0.1,
        maxTokens: FINDREQ_MAX_TOKENS,
        prompt: buildReviewFindPrompt({
          request: fallback ? cap(basis, BASIS_CAP) : cap(detail.body, DETAIL_IN_REVIEW_CAP),
          catalog: pages.length > FIND_THRESHOLD ? pages : [],
          fallback,
        }),
      },
      { signal: o.signal },
    );
    canceled(o.signal);
    const found = r1.text ? parseReviewFind(r1.text) : null;
    if (found) {
      summary = found.summary;
      keywords = [...new Set([...keywords, ...found.keywords])].slice(0, 12);
      planPaths = found.pages.map((n) => resolveLink(n, pages)?.path).filter((x): x is string => !!x);
    }
  }

  // ── 근거 찾기 — 질문마다 · 검색어로 · 제목과 요약으로 ─────────────────────────
  let used: api.WikiPageMeta[] = [];
  if (pages.length) {
    o.onStage?.("search");
    const queries = [
      ...detail.questions,
      keywords.join(" "),
      [o.input.subject, summary || detail.summary].join(" "),
    ].filter((q) => q.trim());
    const hits = await Promise.all(queries.map((q) => api.wikiSearch(o.root, q, SEARCH_PER_QUERY).catch(() => [] as api.WikiHit[])));
    canceled(o.signal);
    const picked = pickContextPages([planPaths, ...hits.map((h) => h.map((x) => x.path))], REVIEW_PAGES);
    used = picked.map((p) => pages.find((x) => x.path === p)).filter((p): p is api.WikiPageMeta => !!p);
  }

  // ── R2: 2차 위키 검토 ────────────────────────────────────────────────
  o.onStage?.("write");
  const w = await writeReview({ ...o, detail, summary, used, catalog: pages, pages });
  return {
    detail,
    answer: w.answer,
    suggestion: w.suggestion,
    candidates: union(used, w.cited),
    cited: w.cited,
    used,
    empty: !pages.length,
    summary: summary || detail.summary,
    ...(w.error ? { error: w.error } : {}),
    ...(w.by ? { by: w.by } : {}),
  };
}

const basisOf = (input: ReviewInput) => requestText(input, { cap: DETAIL_IN_REVIEW_CAP, reports: true });
const union = (a: api.WikiPageMeta[], b: api.WikiPageMeta[]) => [...a, ...b.filter((p) => !a.some((x) => x.path === p.path))];

/** 2차 한 번 — 페이지 본문을 읽어 싣고 쓴다. 인용은 `pages`(위키의 페이지들)에서 실제로 있는 것만. */
async function writeReview(o: {
  root: string;
  input: ReviewInput;
  detail: ReviewDetail;
  summary: string;
  /** 본문을 싣는 페이지. */
  used: api.WikiPageMeta[];
  /** 이름 · 요약만 싣는 목록(본문을 실은 것은 저절로 빠진다). */
  catalog: api.WikiPageMeta[];
  pages: api.WikiPageMeta[];
  /** `used` 는 사용자가 관련 있다고 체크한 것뿐이다. */
  confirmed?: boolean;
  route: AiRoute;
  ai: PackSource;
  categories: string[];
  signal?: AbortSignal;
  onPartial?: (stage: "detail" | "write", text: string) => void;
  onNote?: (note: string) => void;
}): Promise<Pick<ReviewOutcome, "answer" | "suggestion" | "cited" | "error" | "by">> {
  const bodies = o.used.length ? await api.wikiReadPages(o.root, o.used.map((p) => p.path)).catch(() => [] as api.WikiPage[]) : [];
  canceled(o.signal);
  // 1차가 비었으면 입력한 글은 원본 자료에 이미 들어 있다.
  const fallback = !!o.detail.error;
  const typed = fallback ? "" : (o.input.materials.find((m) => m.kind === "text" && usable(m))?.text ?? "");
  const { run, blank, by } = await runFilled(
    {
      model: o.route.model,
      systemPrompt: buildWikiSystemPrompt(),
      temperature: WIKI_TEMPERATURE,
      maxTokens: REVIEW_MAX_TOKENS,
      prompt: buildReviewPrompt({
        detail: o.detail,
        basis: fallback ? basisOf(o.input) : undefined,
        request: typed,
        summary: o.summary,
        pages: o.used.map((p) => ({ stem: p.stem, title: p.title, kind: p.kind, content: bodies.find((b) => b.path === p.path)?.content ?? "" })),
        catalog: o.catalog,
        categories: o.categories,
        inject: injectionFor("board.review", o.ai.packs, o.ai.settings),
        confirmed: o.confirmed,
      }),
    },
    { signal: o.signal, onPartial: o.onPartial ? (t) => o.onPartial!("write", stripFences(t, [TASK_LABEL])) : undefined },
    {
      label: TASK_LABEL,
      sections: REVIEW_SECTIONS,
      filled: (t) => !!stripFences(t, [TASK_LABEL]).trim(),
      settings: o.ai.settings,
      onRetry: (_, model) => {
        o.onNote?.(retryNote("write", model));
        o.onPartial?.("write", "");
      },
    },
  );
  const suggestion = parseReviewTask(run.text, o.categories);
  if (blank) {
    const answer = blankReviewAnswer({ reason: blank, pages: o.used, questions: o.detail.questions, empty: !o.pages.length });
    return { answer, suggestion, cited: [], error: blank };
  }
  const answer = stripFences(run.text, [TASK_LABEL]).trim();
  const cited: api.WikiPageMeta[] = [];
  for (const l of extractWikiLinks(answer)) {
    const p = resolveLink(l.target, o.pages);
    if (p && !cited.includes(p)) cited.push(p);
  }
  return { answer, suggestion, cited, ...(by ? { by } : {}) };
}

/**
 * 사용자가 관련 있다고 체크한 페이지(`checked` — 경로)만 근거로 2차를 다시 쓴다 — 1차와 자료는 그대로다. 체크한 것이 없으면 위키 근거
 * 없이 쓴다. 체크 목록(`candidates`)은 그대로 두고, 업무 제안이 오지 않으면 지난 것을 남긴다. 또 비면 `error` 가 있는 결과가 온다.
 */
export async function rewriteReview(o: {
  root: string;
  input: ReviewInput;
  outcome: ReviewOutcome;
  checked: ReadonlySet<string>;
  route: AiRoute;
  ai: PackSource;
  categories: string[];
  signal?: AbortSignal;
  onPartial?: (stage: "detail" | "write", text: string) => void;
  onNote?: (note: string) => void;
}): Promise<ReviewOutcome> {
  const prev = o.outcome;
  const used = prev.candidates.filter((p) => o.checked.has(p.path));
  const w = await writeReview({ ...o, detail: prev.detail, summary: prev.summary, used, catalog: [], pages: prev.candidates, confirmed: true });
  return {
    detail: prev.detail,
    answer: w.answer,
    suggestion: w.suggestion ?? prev.suggestion,
    candidates: prev.candidates,
    cited: w.cited,
    used,
    empty: prev.empty,
    summary: prev.summary,
    ...(w.error ? { error: w.error } : {}),
    ...(w.by ? { by: w.by } : {}),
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

/** 노트 머리에 적는 것 — 정한 모델 대신 다른 모델이 썼다. */
const byNote = (by?: StandIn) => (by ? `기본 모델 ${by.model} 이 대신 씀` : "");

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

/** 파일별 리포트 하나를 따로 저장하는 노트(분석 폴더의 `파일별 리포트/` 에 자료마다 하나). `back` 은 1차 상세 분석으로 가는 링크. */
export function fileReportNote(i: { title: string; material: Material; at: string; via?: string; back?: string }): string {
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
    byNote(r.by),
  ].filter(Boolean);
  return [
    `# ${m.name} — 파일별 리포트`,
    "",
    `> ${meta.join(" · ")}`,
    ...(i.back ? [`> 이 자료를 함께 읽은 리포트 — ${i.back}`] : []),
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

// ── 원본 리포트를 파일로 · 링크로 ───────────────────────────────────────────

/** 분석 폴더 안의 노트 이름(확장자 없음) · 파일별 리포트 폴더. */
export const DETAIL_NOTE = "1차 상세 분석";
export const WIKI_NOTE = "2차 위키 검토";
export const REPORTS_DIR = "파일별 리포트";

/** 분석 폴더 이름 — `2026-12-12 배포 요청`. */
export const analysisDirName = (date: string, title: string) => `${date} ${noteName(title)}`;

/** 위키 링크 — 경로(확장자 없음)와 보이는 이름. Obsidian 은 경로 끝이 맞는 노트를 찾는다. */
export const wikiLink = (target: string, alias: string) => `[[${target}|${alias.replace(/[[\]|]/g, "-")}]]`;

/** 분석 폴더의 리포트로 가는 링크들. */
export interface AnalysisLinks {
  detail: string;
  wiki: string;
  /** 자료 id → 파일별 리포트 링크. */
  files: Record<string, string>;
}

/**
 * `dir`(업무 폴더 · Vault 기준 분석 폴더)의 리포트 링크. `wikiAt` 이 있으면 2차는 그 노트(서브업무 노트 · 위키 등록의 허브)로 —
 * 분석 폴더에 2차를 따로 두지 않는다.
 */
export function analysisLinks(dir: string, materials: Material[], wikiAt?: string | null): AnalysisLinks {
  const names = reportFileNames(materials);
  const files: Record<string, string> = {};
  for (const [id, n] of Object.entries(names)) files[id] = wikiLink(`${dir}/${REPORTS_DIR}/${n}`, n);
  return {
    detail: wikiLink(`${dir}/${DETAIL_NOTE}`, DETAIL_NOTE),
    wiki: wikiLink(wikiAt ?? `${dir}/${WIKI_NOTE}`, WIKI_NOTE),
    files,
  };
}

/**
 * 받은 자료 — 자료마다 머리 줄 · 원본(복사한 메일 · 원래 파일) · 파일별 리포트 링크와 핵심 요약(없으면 요약 · 본문 인용) · 그림,
 * 그리고 읽지 못한 자료(사유). `images` · `emls` 는 원래 경로 → 이 노트 기준 경로. 없으면 원래 경로로 잇는다.
 */
function materialSection(all: Material[], o: { images?: Record<string, string>; emls?: Record<string, string>; reports: Record<string, string> }): string[] {
  const lines: string[] = [];
  const ok = all.filter(usable);
  const skipped = all.filter((m) => !usable(m));
  if (ok.length) lines.push("## 받은 자료", "");
  ok.forEach((m, k) => {
    lines.push(`### ${k + 1}. ${m.kind === "text" ? "입력한 글" : m.name}${m.kind === "text" ? "" : ` — ${m.type}`}`, "");
    if (m.mail) {
      lines.push(...mailHeadLines(m.mail).filter((l) => !l.startsWith("- 받는 사람") && !l.startsWith("- 참조")));
      const eml = m.mail.emlPath;
      if (eml) {
        const copied = o.emls?.[eml];
        lines.push(copied ? `- 원본 메일: [${copied.split("/").pop()}](${encodeURI(copied)})` : `- 원본 메일: [${eml.split(/[\\/]/).pop()}](${fileUrl(eml)})`);
      }
    } else if (m.path) {
      lines.push(`- 원본: [${m.path.split(/[\\/]/).pop()}](${fileUrl(m.path)})${m.truncated ? ` · 원본 ${(m.chars ?? 0).toLocaleString()}자 중 앞부분` : ""}`);
    }
    const rep = m.report?.body.trim() ? m.report : null;
    const link = o.reports[m.id];
    if (rep && link) lines.push(`- 파일별 리포트: ${link}${rep.parts > 1 ? ` · ${rep.parts}부분으로 나눠 읽음` : ""}`);
    if (lines[lines.length - 1] !== "") lines.push("");
    if (rep) {
      if (rep.summary.trim()) lines.push(`**핵심 요약** — ${rep.summary.trim()}`, "");
      if (rep.error) lines.push(`> ${rep.error}`, "");
    } else if (m.digest?.trim()) {
      lines.push(`**요약**(원본 ${(m.chars ?? m.text.length).toLocaleString()}자)`, "", m.digest.trim(), "");
    } else if (m.text.trim()) {
      lines.push(...quote(cap(m.text, NOTE_BODY_CAP)), "");
    }
    if (m.report?.error && !rep) lines.push(`(파일별 리포트 없음 — ${m.report.error})`, "");
    for (const n of m.images ?? []) {
      const rel = o.images?.[n.path];
      if (rel) lines.push(imageMarkdown(rel), "");
      // 그림 자료는 리포트가 곧 그림 분석 글이다 — 두 번 싣지 않는다.
      if (rep && m.kind === "image") continue;
      if (n.text.trim()) lines.push(`**${n.name}** — 이미지 분석`, "", n.text.trim(), "");
      else if (n.error) lines.push(`**${n.name}** — 분석하지 못함: ${n.error}`, "");
    }
    if (m.imagesLeft) lines.push(`(그림 ${m.imagesLeft}장은 상한으로 분석하지 않았습니다)`, "");
  });
  if (skipped.length) lines.push("## 읽지 못한 자료", "", ...skipped.map((m) => `- ${m.name} — ${m.reason || "읽지 못했습니다"}${m.path ? ` ([원본](${fileUrl(m.path)}))` : ""}`), "");
  return lines;
}

const tidy = (lines: string[]) => lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";

/** `1차 상세 분석.md` — 1차 리포트 전문 + 받은 자료(원본 · 파일별 리포트 링크 · 그림) · 2차로 가는 링크. */
export function detailNote(i: {
  title: string;
  input: ReviewInput;
  detail: ReviewDetail;
  links: AnalysisLinks;
  at: string;
  images?: Record<string, string>;
  emls?: Record<string, string>;
  via?: string;
}): string {
  const all = i.input.materials;
  const skipped = all.filter((m) => !usable(m)).length;
  return tidy([
    `# ${DETAIL_NOTE} — ${i.title}`,
    "",
    `> ${i.via ?? "업무 보드의 요청 분석"} · 자료만 읽고 쓴 1차 리포트 · ${i.at} · 자료 ${all.length}건${skipped ? `(읽지 못함 ${skipped})` : ""}${i.detail.by ? ` · ${byNote(i.detail.by)}` : ""}`,
    `> 이 리포트로 위키에 다시 물은 결과 — ${i.links.wiki}`,
    "",
    i.detail.body.trim(),
    "",
    ...materialSection(all, { images: i.images, emls: i.emls, reports: i.links.files }),
  ]);
}

/** 근거 페이지 섹션 — 사용자가 관련 있다고 체크한 것. 2차가 비었으면 앱이 적은 본문에 이미 있다. */
const evidence = (o: ReviewOutcome, h: string) => (o.cited.length && !o.error ? [`${h} 근거 페이지`, "", ...o.cited.map((p) => `- ${pageLink(p)}`), ""] : []);

/** `2차 위키 검토.md` — 2차 전문 + 바탕이 된 1차 · 파일별 리포트 링크 + 근거 페이지. `outcome` 은 `applyRelevance` 를 거친 것. */
export function wikiNote(i: { title: string; outcome: ReviewOutcome; links: AnalysisLinks; at: string; via?: string }): string {
  const o = i.outcome;
  const reps = Object.values(i.links.files);
  return tidy([
    `# ${WIKI_NOTE} — ${i.title}`,
    "",
    `> ${i.via ?? "업무 보드의 요청 분석"} · 1차 리포트로 위키에 다시 물은 2차 검토 · ${i.at} · ${o.empty || !o.used.length ? "위키 근거 없음" : `근거 페이지 ${o.used.length}장`}${o.by ? ` · ${byNote(o.by)}` : ""}`,
    `> 바탕 — ${i.links.detail}${reps.length ? ` · 파일별 리포트 ${reps.length}건` : ""}`,
    "",
    o.answer.trim(),
    "",
    ...evidence(o, "##"),
  ]);
}

/**
 * 서브업무 노트 · 위키 등록의 허브 — 할 일 + 원본 리포트 링크(1차 요약 · 파일별) + 2차 전문 + 근거 페이지. 2차는 따로 두지 않으므로
 * `links.wiki` 가 이 노트를 가리킨다(`analysisLinks(…, wikiAt)`).
 */
export function hubNote(i: { title: string; input: ReviewInput; outcome: ReviewOutcome; links: AnalysisLinks; dir: string; at: string; copied?: { images: number; emls: number }; via?: string }): string {
  const o = i.outcome;
  const all = i.input.materials;
  const skipped = all.filter((m) => !usable(m));
  const reps = withReport(all);
  const steps = o.suggestion?.steps ?? [];
  return tidy([
    `# ${i.title}`,
    "",
    `> ${i.via ?? "업무 보드의 요청 분석"}으로 만들었습니다 · ${i.at} · 자료 ${all.length}건${skipped.length ? `(읽지 못함 ${skipped.length})` : ""}${reps.length ? ` · 파일별 리포트 ${reps.length}건` : ""}${o.empty || !o.used.length ? " · 위키 근거 없음" : ""}${o.by ? ` · 2차는 ${byNote(o.by)}` : ""}`,
    "",
    ...(steps.length ? ["## 할 일", "", ...steps.map((x) => `- [ ] ${x}`), ""] : []),
    "## 원본 리포트",
    "",
    `- ${i.links.detail} — 자료만 읽고 무슨 내용인지 쓴 1차 리포트${o.detail.summary ? `: ${o.detail.summary.replace(/\s*\n\s*/g, " ")}` : ""}`,
    ...(reps.length ? [`- 파일별 리포트 ${reps.length}건 — ${reps.map((m) => i.links.files[m.id]).filter(Boolean).join(" · ")}`] : []),
    ...(i.copied && (i.copied.images || i.copied.emls)
      ? [`- 받은 자료 — \`${i.dir}/\`${i.copied.emls ? ` · 원본 메일 ${i.copied.emls}통` : ""}${i.copied.images ? ` · 그림 ${i.copied.images}장` : ""}`]
      : []),
    ...(skipped.length ? [`- 읽지 못한 자료 ${skipped.length}건 — 사유는 1차 상세 분석의 끝에`] : []),
    "",
    `## ${WIKI_NOTE}`,
    "",
    demote(o.answer.trim(), 1),
    "",
    ...evidence(o, "###"),
  ]);
}

/**
 * 분석 폴더에 쓸 노트들(`dir` 기준 경로 · 글) — `1차 상세 분석.md`, (`wikiAt` 이 없으면) `2차 위키 검토.md`, `파일별 리포트/NN 이름.md`.
 * `images` · `emls` 는 원래 경로 → `dir` 기준 경로(복사한 것). 노트끼리 서로 링크한다.
 */
export function analysisFiles(i: {
  title: string;
  input: ReviewInput;
  outcome: ReviewOutcome;
  dir: string;
  at: string;
  images?: Record<string, string>;
  emls?: Record<string, string>;
  wikiAt?: string | null;
  via?: string;
}): { rel: string; text: string }[] {
  const links = analysisLinks(i.dir, i.input.materials, i.wikiAt);
  const out = [
    {
      rel: `${DETAIL_NOTE}.md`,
      text: detailNote({ title: i.title, input: i.input, detail: i.outcome.detail, links, at: i.at, images: i.images, emls: i.emls, via: i.via }),
    },
  ];
  if (!i.wikiAt) out.push({ rel: `${WIKI_NOTE}.md`, text: wikiNote({ title: i.title, outcome: i.outcome, links, at: i.at, via: i.via }) });
  const names = reportFileNames(i.input.materials);
  for (const m of withReport(i.input.materials)) {
    out.push({ rel: `${REPORTS_DIR}/${names[m.id]}.md`, text: fileReportNote({ title: i.title, material: m, at: i.at, via: i.via, back: links.detail }) });
  }
  return out;
}

/**
 * 신규 업무의 index.md 에 앱이 넣는 것(AI 없이) — `## 요청 분석`(날짜 · 2차 · 1차 · 파일별 링크 + 요약 한 줄), `## 할 일`(처리 제안),
 * `## 확인 필요`, `## 진행 기록`(요청 접수 한 줄). 섹션이 없으면 만들고, 같은 줄은 두 번 넣지 않는다(`applyBriefFile`).
 */
export function analysisIndexPlan(i: { outcome: ReviewOutcome; materials: Material[]; dir: string; date: string }): BriefPlan {
  const links = analysisLinks(i.dir, i.materials);
  const reps = withReport(i.materials);
  const day = shortDate(i.date);
  const sg = i.outcome.suggestion;
  const summary = (sg?.summary || i.outcome.summary || i.outcome.detail.summary).replace(/\s*\n\s*/g, " ").trim();
  const blocks: BriefBlock[] = [];
  const add = (section: string, lines: string[]) => {
    if (!lines.length) return;
    const heading = `## ${section}`;
    const key = blockKey(BRIEF_INDEX, heading);
    blocks.push({ key, path: BRIEF_INDEX, heading, fallback: heading, lines, from: [key] });
  };
  add("요청 분석", [
    `- ${day} ${links.wiki} · ${links.detail}${reps.length ? ` · 파일별 리포트 ${reps.length}건` : ""}`,
    ...(summary ? [`  - ${summary}`] : []),
    ...(reps.length ? [`  - 파일별: ${reps.map((m) => links.files[m.id]).join(" · ")}`] : []),
  ]);
  add("할 일", (sg?.steps ?? []).map((x) => `- [ ] ${x}`));
  add("확인 필요", (sg?.unknowns ?? []).map((u) => `- ${u}`));
  add(LOG_HEADING, [`- ${day} 요청 접수 · 분석 — ${wikiLink(`${i.dir}/${WIKI_NOTE}`, "요청 분석")}`]);
  return { blocks, checks: [] };
}

/** 메모 · 기존 업무에 넣을 때의 분석 글 — 2차 전문 + 1차 요약. */
export function outcomeText(o: ReviewOutcome): string {
  return [o.answer.trim(), ...(o.detail.summary ? ["", "## 1차 상세 분석 요약", "", o.detail.summary] : [])].join("\n");
}
