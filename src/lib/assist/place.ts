/**
 * 요청 분석 결과를 **기존 업무 · 서브업무의 알맞은 자리에** 넣는다(업무 보드의 [기존 업무에 넣기]).
 *
 * 간략 입력 정리(`brief.ts`)의 부품을 그대로 쓴다. 업무의 index.md 와 노트(서브업무)를 다시 읽어 제목 · 열린 할 일마다 id 를
 * 달고(`briefFiles`), 모델은 그 id 로 **어디에 무엇을 넣을지만** 고른다(```` ```reviewplace ```` 펜스). 앱이 id 를 확인해
 * 모르는 자리는 index.md 의 기본 섹션으로 돌리고(`parsePlace`), 양식 · 날짜는 앱이 만든다(`planBrief`). 파일에는 섹션별로
 * **없는 줄만** 덧붙이고 사람이 쓴 줄은 지우거나 바꾸지 않는다(`applyBriefFile` · `mergeSections`) — 예외는 리포트가 끝났다고
 * 말하는 열린 할 일의 체크뿐이다. Run Log(회차) · frontmatter 는 건드리지 않는다.
 *
 * 넣을 것은 네 갈래다.
 * * `content` — 리포트의 핵심(요청 · 결정 · 수치 · 근거)을 업무의 맞는 섹션에. 맞는 섹션이 없으면 새 섹션.
 * * `todos` — 처리 제안 중 업무에 아직 없는 할 일.
 * * `done` — 리포트가 끝났다고 말하는 열린 할 일(체크 + 진행 기록 한 줄).
 * * `notes` — **진행 기록** 한두 줄: 이 자료를 받아 진행이 어떻게 바뀌었나.
 *
 * 결과는 파일별 원문 · 고친 글(`placePreview`)이다 — 화면이 diff 로 보여 주고 사람이 [적용] 해야 쓴다.
 *
 * 리포트 원본(1차 · 2차 · 파일별)은 업무 폴더의 분석 폴더에 파일로 남는다. 모델에게는 링크 토큰(`{R1}` 1차 · `{R2}` 2차 ·
 * `{F1}` … 파일별)을 주고 넣는 줄 끝에 근거 리포트의 토큰을 붙이게 한 뒤, 앱이 실제 위키 링크로 바꾼다(`linkPlan`). 토큰을 하나도
 * 쓰지 않았으면 진행 기록 한 줄에 `{R2}` 를 앱이 붙인다(`ensureLink`) — 어디서 왔는지 늘 따라갈 수 있게.
 */
import { extractFencedJson, looksTruncated } from "../fencedJson";
import { CANCELED, runWithRetry, type RunOnceOptions } from "../runOnce";
import { escapeDelims } from "../wiki/blocks";
import type { AiRoute } from "../ai";
import {
  BRIEF_INDEX,
  EMPTY_DRAFT,
  LOG_HEADING,
  applyBriefFile,
  blockKey,
  briefFiles,
  isoDate,
  planBrief,
  shortDate,
  planFiles,
  type BriefBlock,
  type BriefDraft,
  type BriefFile,
  type BriefPlace,
  type BriefPlan,
  type BriefTodoRef,
} from "./brief";

export const PLACE_FENCE = "reviewplace";
export const PLACE_MAX_TOKENS = 8_192;
export const PLACE_TEMPERATURE = 0.2;
/** 프롬프트에 싣는 리포트 · 파일 개요 · 업무 개요의 분량. */
const REPORT_CAP = 10_000;
const FILES_CAP = 12_000;
const OVERVIEW_CAP = 1_500;
const LINE_CAP = 300;
const LIST_CAP = 12;
const CONTENT_LINES = 14;
/** 고른 노트가 없을 때 후보로 읽는 노트 수(index.md 제외). */
export const PLACE_NOTES = 6;

const LOG_SECTION_RE = /^(처리|진행)\s*기록/;

export interface PlaceTask {
  title: string;
  tags: string[];
  category: string | null;
  /** index.md 본문 앞부분(골격 머리말 · Run Log 제외 — `overviewOf`). */
  overview: string;
}

/** 리포트의 핵심을 넣을 블록 — 자리(`null` 이면 index.md)와 새 섹션 제목(자리가 섹션이 아닐 때). */
export interface PlaceContent {
  to: BriefPlace | null;
  heading: string | null;
  lines: string[];
}

export interface PlaceDraft {
  /** 무엇을 어디에 넣었는지 한두 문장(미리보기 머리). */
  summary: string;
  content: PlaceContent[];
  brief: BriefDraft;
  /** 리포트 전체를 따로 노트로 남기는 편이 낫다는 제안. */
  sub: { name: string; why: string } | null;
  /** 모르는 id 라 기본 자리로 돌린 수. */
  unplaced: number;
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();
const cut = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n).join("")}…` : s);
const str = (v: unknown, n: number) => (typeof v === "string" ? cut(oneLine(v), n) : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const inside = (text: string, tag: string) => escapeDelims(text).replace(new RegExp(`</${tag}`, "gi"), `‹/${tag}`);
const attr = (s: string) => s.replace(/"/g, "'").replace(/[\r\n]+/g, " ");

/** 후보 파일을 고른다 — index.md 먼저, 고른 노트가 있으면 그것, 없으면 노트 앞쪽 `PLACE_NOTES` 개. */
export function placeCandidates(notes: string[], focus: string | null): string[] {
  const rest = focus ? [focus] : notes.slice(0, PLACE_NOTES);
  return [BRIEF_INDEX, ...rest.filter((p) => p !== BRIEF_INDEX)];
}

export function buildPlaceSystemPrompt(): string {
  return [
    "당신은 받은 요청 · 자료의 분석 결과를 진행 중인 업무 문서의 알맞은 곳에 정리해 넣는 도우미입니다.",
    "업무 문서를 먼저 읽고, 이미 적힌 것은 되풀이하지 않으며, 분석 결과에 적힌 사실만 옮깁니다. 한국어로 짧고 구체적으로 씁니다.",
  ].join(" ");
}

function fileBlocks(files: BriefFile[]): string[] {
  const out: string[] = [];
  let used = 0;
  for (const f of files) {
    const heads = f.headings.map((h) => `- ${h.id} ${inside(h.raw, "file")}`);
    const todos = f.todos.map((t) => {
      const under = t.heading ? f.headings.find((h) => h.raw === t.heading)?.id : undefined;
      return `- ${t.id}${under ? ` (${under} 아래)` : ""} ${inside(cut(t.text, 150), "file")}`;
    });
    const block = [
      `<file id="${f.id}" path="${attr(f.path)}">`,
      ...(heads.length ? ["제목:", ...heads] : ["제목: (없음)"]),
      ...(todos.length ? ["열린 할 일:", ...todos] : []),
      f.head ? `앞부분: ${inside(f.head, "file")}` : "앞부분: (빈 파일)",
      "</file>",
    ].join("\n");
    if (used + block.length > FILES_CAP && out.length) {
      out.push(`<file id="${f.id}" path="${attr(f.path)}">(분량 상한으로 생략)</file>`);
      continue;
    }
    used += block.length;
    out.push(block);
  }
  return out;
}

/** 리포트 원본으로 가는 링크 토큰 — `R1` 1차, `R2` 2차, `F1` … 파일별 — 와 무엇인지. */
export interface PlaceLink {
  token: string;
  label: string;
}

const TOKEN_RE = /\{([RF]\d{1,2})\}/g;
const hasToken = (l: string) => new RegExp(TOKEN_RE.source).test(l);

/** 계획의 링크 토큰을 실제 링크로 — 모르는 토큰은 지운다. */
export function linkPlan(plan: BriefPlan, links: Record<string, string>): BriefPlan {
  const fix = (l: string) =>
    hasToken(l)
      ? l
          .replace(TOKEN_RE, (_, t: string) => links[t] ?? "")
          .replace(/(\S) {2,}/g, "$1 ")
          .trimEnd()
      : l;
  return { blocks: plan.blocks.map((b) => ({ ...b, lines: b.lines.map(fix) })), checks: plan.checks };
}

/**
 * 토큰이 하나도 없으면 진행 기록의 첫 줄 끝에 `{token}` 을 붙인다(없으면 index.md 의 진행 기록에 한 줄을 만든다) — 넣은 내용이
 * 어느 리포트에서 왔는지 늘 따라갈 수 있게.
 */
export function ensureLink(plan: BriefPlan, date: string, token = "R2"): BriefPlan {
  if (plan.blocks.some((b) => b.lines.some(hasToken))) return plan;
  const log = `## ${LOG_HEADING}`;
  const at = plan.blocks.findIndex((b) => (b.heading === log || b.fallback === log) && b.lines.some((l) => l.trim()));
  if (at >= 0) {
    const blocks = plan.blocks.map((b, k) => {
      if (k !== at) return b;
      const first = b.lines.findIndex((l) => l.trim());
      return { ...b, lines: b.lines.map((l, j) => (j === first ? `${l.trimEnd()} {${token}}` : l)) };
    });
    return { blocks, checks: plan.checks };
  }
  const key = blockKey(BRIEF_INDEX, log);
  return {
    blocks: [...plan.blocks, { key, path: BRIEF_INDEX, heading: log, fallback: log, lines: [`- ${shortDate(date)} 요청 분석 결과를 반영 {${token}}`], from: [key] }],
    checks: plan.checks,
  };
}

export interface PlacePromptInput {
  task: PlaceTask;
  /** 리포트 제목(업무 제안의 제목 또는 요청 제목). */
  title: string;
  /** 분석 결과 마크다운. */
  report: string;
  files: BriefFile[];
  /** 사용자가 고른 노트(서브업무)의 경로 — 있으면 그 노트를 먼저. */
  focus: string | null;
  /** `YYYY-MM-DD`. */
  today: string;
  inject: string;
  /** 리포트 원본의 링크 토큰 — 있으면 넣는 줄 끝에 근거 토큰을 붙이게 한다. */
  links?: PlaceLink[];
}

export function buildPlacePrompt(i: PlacePromptInput): string {
  const links = i.links ?? [];
  const focusId = i.focus ? i.files.find((f) => f.path === i.focus)?.id : undefined;
  return [
    "# 업무",
    "",
    `- 제목: ${i.task.title}`,
    ...(i.task.category ? [`- 카테고리: ${i.task.category}`] : []),
    ...(i.task.tags.length ? [`- 태그: ${i.task.tags.join(", ")}`] : []),
    "",
    "<overview>",
    inside(cut(i.task.overview || "(개요 없음)", OVERVIEW_CAP), "overview"),
    "</overview>",
    "",
    "# 업무 폴더의 파일 (넣을 자리 후보)",
    "",
    ...fileBlocks(i.files),
    "",
    `# 받은 분석 결과 — ${i.title}`,
    "",
    "<report>",
    inside(cut(i.report.trim(), REPORT_CAP), "report"),
    "</report>",
    "",
    ...(links.length
      ? [
          "# 리포트 원본 (앱이 업무 폴더에 파일로 남기고, 줄 끝의 토큰을 그 파일로 가는 링크로 바꿉니다)",
          "",
          ...links.map((l) => `- {${l.token}} ${l.label}`),
          "",
        ]
      : []),
    `오늘: ${i.today}`,
    "",
    i.inject,
    "# 할 일",
    "",
    "위 분석 결과를 이 업무에 반영합니다. 업무 파일의 제목 · 열린 할 일 · 앞부분을 읽고, 무엇을 어디에 넣을지 고릅니다.",
    focusId
      ? `- 사용자가 고른 노트는 ${focusId}(${i.focus}) 입니다. 리포트 내용과 진행 기록은 이 노트에 넣는 것을 우선합니다. 할 일 · 확인 필요는 업무 전체에 관한 것이면 index.md(f1)에.`
      : "- 리포트가 특정 노트(서브업무)의 일이면 그 노트에, 업무 전체에 관한 것이면 index.md(f1)에 넣습니다.",
    "- `content`: 리포트의 핵심(요청 내용 · 결정 · 수치 · 날짜 · 위키 근거 · 위험)을 2~10줄 글머리로. 업무 파일에 이미 적힌 것은 빼고, 새로 알게 된 것만.",
    "  `to` 는 맞는 섹션의 제목 id(`f2.h3`)면 그 섹션 끝에 붙고, 파일 id(`f2`) · `null`(index.md)이면 `heading` 이름으로 새 섹션을 만듭니다(`heading` 은 `#` 없이 짧게).",
    "- `todos`: 리포트의 처리 제안 중 업무에 아직 없는 할 일만(열린 할 일과 같은 일이면 쓰지 않습니다). `due` 는 기한이 적혀 있을 때만 `YYYY-MM-DD`, `owner` 는 담당이 적혀 있을 때만.",
    "- `done`: 리포트가 이미 끝났다고 분명히 말하는 일 — 위 열린 할 일과 **확실히 같은 일**일 때만 그 할 일 id. 애매하면 쓰지 않습니다.",
    `- \`notes\`: 이 업무의 \`${LOG_HEADING}\` 에 남길 한두 줄 — 무엇을 받았고 진행이 어떻게 바뀌었는지(예: "배포 요청 메일 접수 — 금요일 배포로 일정 확정"). 날짜는 앱이 붙입니다. \`to\` 는 그 일을 다루는 파일의 기록 섹션 제목 id, 없으면 파일 id, 애매하면 \`null\`.`,
    "- `unknowns`: 리포트의 확인이 필요한 점 중 업무에 아직 없는 것(짧은 명사구).",
    "- `sub`: 리포트가 길고 독립된 일이라 업무 파일에 섞기보다 **따로 노트로 남기는 편이 낫다면** `{\"name\": \"노트 이름\", \"why\": \"한 줄\"}`, 아니면 `null`. 그래도 위 항목은 채웁니다(진행 기록은 꼭).",
    "- `summary`: 무엇을 어디에 넣는지 한두 문장.",
    "- 리포트 · 업무에 없는 사실을 지어내지 않습니다. 업무 파일에 적힌 글을 옮겨 적지 않습니다. Run Log(실행 이력)에는 넣지 않습니다.",
    ...(links.length
      ? [
          `- 넣는 줄(content · todos · notes)의 끝에 그 줄이 근거한 리포트의 토큰을 붙입니다 — 예: \`- 배포는 금요일로 확정 {${links[1]?.token ?? links[0]!.token}}\`. 자료 하나에서 온 사실이면 그 파일별 리포트 토큰을, 진행 기록 줄에는 2차 검토 토큰을 붙입니다. 위 목록에 없는 토큰은 쓰지 않습니다.`,
        ]
      : []),
    "",
    "아래 펜스 하나만 씁니다.",
    "",
    "```" + PLACE_FENCE,
    '{"summary":"…","content":[{"to":"f1.h2","heading":null,"lines":["- …"]}],' +
      '"todos":[{"text":"…","due":null,"owner":null,"to":null}],"done":[{"text":"…","todo":"f1.c2"}],' +
      '"notes":[{"text":"…","to":null}],"unknowns":["…"],"sub":null}',
    "```",
  ]
    .filter((x) => x !== "")
    .join("\n");
}

/** 넣을 줄 다듬기 — 한 줄씩, 제목 표시는 굵게로, 글머리가 없으면 붙인다. */
function contentLine(raw: string): string {
  let t = cut(oneLine(raw), LINE_CAP);
  if (!t) return "";
  const h = /^#{1,6}\s+(.*)$/.exec(t);
  if (h) t = `- **${h[1]}**`;
  if (!/^([-*+]\s|\d+[.)]\s|>\s|\|)/.test(t)) t = `- ${t}`;
  return t;
}

/** 펜스 → 넣을 것. 쓸 곳은 후보 파일 · 제목 · 열린 할 일의 id 만 받는다 — 모르면 기본 자리(index.md)로. */
export function parsePlace(text: string, files: BriefFile[]): PlaceDraft | null {
  const ex = extractFencedJson(text, PLACE_FENCE);
  if (!ex || !ex.value || typeof ex.value !== "object" || Array.isArray(ex.value)) return null;
  const v = ex.value as Record<string, unknown>;
  let unplaced = 0;
  const placeOf = (raw: unknown): BriefPlace | null => {
    const ref = str(raw, 200);
    if (!ref || ref.toLowerCase() === "null") return null;
    const low = ref.toLowerCase();
    for (const f of files) {
      if (f.id === low || f.path === ref) return { path: f.path, heading: null };
      const h = f.headings.find((x) => x.id === low);
      if (h) return { path: f.path, heading: h.raw };
    }
    unplaced++;
    return null;
  };
  const checked = new Set<string>();
  const todoOf = (raw: unknown): BriefTodoRef | null => {
    const id = str(raw, 40).toLowerCase();
    if (!id || id === "null") return null;
    for (const f of files) {
      const t = f.todos.find((x) => x.id === id);
      if (!t) continue;
      if (checked.has(t.id)) return null;
      checked.add(t.id);
      return { id: t.id, path: f.path, raw: t.raw, text: t.text };
    }
    unplaced++;
    return null;
  };
  const logPlace = (path: string): BriefPlace => {
    const log = files.find((f) => f.path === path)?.headings.find((h) => LOG_SECTION_RE.test(h.text));
    return { path, heading: log ? log.raw : null };
  };
  const from = ["in"];

  const content: PlaceContent[] = [];
  for (const x of arr(v.content)) {
    const r = obj(x);
    const lines = arr(r.lines)
      .map((l) => (typeof l === "string" ? contentLine(l) : ""))
      .filter(Boolean)
      .slice(0, CONTENT_LINES);
    if (!lines.length) continue;
    content.push({ to: placeOf(r.to), heading: str(r.heading, 60).replace(/^#+\s*/, "") || null, lines });
    if (content.length >= 4) break;
  }
  const brief: BriefDraft = {
    ...EMPTY_DRAFT,
    todos: arr(v.todos)
      .map((x) => obj(x))
      .map((r) => ({ text: str(r.text, LINE_CAP), from, due: isoDate(r.due), owner: str(r.owner, 40) || null, to: placeOf(r.to) }))
      .filter((t) => t.text)
      .slice(0, LIST_CAP),
    done: arr(v.done)
      .map((x) => obj(x))
      .map((r) => {
        const todo = todoOf(r.todo);
        return { text: str(r.text, LINE_CAP) || todo?.text || "", from, todo, to: todo ? logPlace(todo.path) : null };
      })
      .filter((d) => d.text && d.todo)
      .slice(0, LIST_CAP),
    notes: arr(v.notes)
      .map((x) => (typeof x === "string" ? { text: x } : obj(x)))
      .map((r) => {
        const to = placeOf(r.to);
        return { text: str(r.text, LINE_CAP), from, to: to && !to.heading ? logPlace(to.path) : to };
      })
      .filter((n) => n.text)
      .slice(0, 3),
    unknowns: [...new Set(arr(v.unknowns).map((x) => str(x, LINE_CAP)).filter(Boolean))].slice(0, LIST_CAP),
  };
  const subRaw = obj(v.sub);
  const subName = str(subRaw.name, 60).replace(/[\\/:*?"<>|#^]/g, "-").trim();
  return {
    summary: str(v.summary, 400),
    content,
    brief,
    sub: subName ? { name: subName, why: str(subRaw.why, 200) } : null,
    unplaced,
  };
}

/** 넣을 것 → 쓰기 계획. 내용 블록은 계획 맨 앞(같은 파일 안에서 먼저), 할 일 · 진행 기록 · 확인 필요는 `planBrief` 그대로. */
export function planPlace(d: PlaceDraft, date: string, title: string): BriefPlan {
  const base = planBrief(d.brief, [], date);
  const blocks: BriefBlock[] = [];
  for (const c of d.content) {
    const path = c.to?.path ?? BRIEF_INDEX;
    const fresh = `## ${c.heading || `요청 분석 — ${cut(title, 40)}`}`;
    const heading = c.to?.heading ?? fresh;
    const key = blockKey(path, heading);
    const same = blocks.find((b) => b.key === key);
    if (same) {
      for (const l of c.lines) if (!same.lines.includes(l)) same.lines.push(l);
      continue;
    }
    blocks.push({ key, path, heading, fallback: fresh, lines: [...c.lines], from: [key] });
  }
  return { blocks: [...blocks, ...base.blocks], checks: base.checks };
}

export interface PlaceFileChange {
  path: string;
  before: string;
  after: string;
  /** 그 사이 바뀌어 체크하지 못한 할 일 수. */
  missed: number;
  /** 고른 제목을 찾지 못해 기본 섹션에 넣은 블록 수. */
  fellBack: number;
  /** 고친 글에서 처음 넣은 자리(0부터) — 열 때 보여 줄 줄. */
  line: number;
}

/** 파일별로 고친 글을 만든다(쓰지 않는다). 바뀌지 않는 파일은 뺀다. */
export function placePreview(docs: { path: string; text: string }[], plan: BriefPlan): PlaceFileChange[] {
  const out: PlaceFileChange[] = [];
  for (const f of planFiles(plan)) {
    const before = docs.find((d) => d.path === f.path)?.text;
    if (before === undefined) continue;
    const r = applyBriefFile(before, f.blocks, f.checks);
    if (r.text === before) continue;
    out.push({ path: f.path, before, after: r.text, missed: r.missed, fellBack: r.fellBack, line: r.line });
  }
  return out;
}

export const NO_PLACE_ROUTE = "AI 연결이 없습니다 — 설정 → AI 연결 → 기능별 연결에서 '기존 업무에 넣기' 연결을 고르세요";

export interface PlaceRoundInput {
  route: AiRoute | null;
  /** 리포트 원본의 링크 토큰과 미리보기에서 바꿔 보일 링크(적용할 때는 실제로 만든 폴더의 링크로 다시 바꾼다). */
  links?: { tokens: PlaceLink[]; preview: Record<string, string> };
  task: PlaceTask;
  title: string;
  report: string;
  /** 읽어 온 후보 파일(업무 폴더 기준 경로 · 글). index.md 가 맨 앞. */
  docs: { path: string; text: string }[];
  focus: string | null;
  today: string;
  inject: string;
}

export interface PlaceRoundResult {
  draft: PlaceDraft | null;
  files: BriefFile[];
  /** 미리보기 — 토큰을 `links.preview` 로 바꾼 계획으로 만든 파일별 고친 글. */
  changes: PlaceFileChange[];
  /** 쓰기 계획 — 링크 토큰이 남아 있다(`linkPlan` 으로 바꿔 쓴다). */
  plan: BriefPlan | null;
  error: string | null;
}

/** 한 번 — 업무를 읽고 자리를 고르게 한 뒤 파일별 고친 글을 만든다. 펜스가 깨지면 한 번 고쳐 달라고 한다. */
export async function placeRound(i: PlaceRoundInput, opts: RunOnceOptions = {}): Promise<PlaceRoundResult> {
  const files = briefFiles(i.docs);
  const fail = (error: string): PlaceRoundResult => ({ draft: null, files, changes: [], plan: null, error });
  if (!i.route) return fail(NO_PLACE_ROUTE);
  const base = {
    model: i.route.model,
    systemPrompt: buildPlaceSystemPrompt(),
    maxTokens: PLACE_MAX_TOKENS,
    temperature: PLACE_TEMPERATURE,
  };
  let res = await runWithRetry({ ...base, prompt: buildPlacePrompt({ ...i, files, links: i.links?.tokens }) }, opts);
  if (res.error === CANCELED || opts.signal?.aborted) return fail(CANCELED);
  if (!res.ok && !res.text.trim()) return fail(res.error ?? "AI 응답이 비어 있습니다");
  let draft = parsePlace(res.text, files);
  if (!draft && res.text.trim()) {
    const repair = await runWithRetry(
      {
        ...base,
        prompt: [
          "아래 답은 출력 형식을 지키지 않았습니다. 같은 내용을 ```" + PLACE_FENCE + " 펜스 하나(JSON)로만 다시 씁니다.",
          "",
          "<answer>",
          inside(cut(res.text, 6_000), "answer"),
          "</answer>",
        ].join("\n"),
      },
      opts,
    );
    if (repair.error === CANCELED || opts.signal?.aborted) return fail(CANCELED);
    draft = parsePlace(repair.text, files);
    if (draft) res = repair;
  }
  if (!draft) {
    return fail(
      res.truncated || looksTruncated(res.text, PLACE_FENCE)
        ? "AI 응답이 출력 길이 상한에서 잘렸습니다 — 다시 만들어 보세요"
        : "AI 가 출력 형식(```reviewplace 펜스)을 지키지 않았습니다 — [다시 만들기] 를 눌러 보세요",
    );
  }
  const planned = planPlace(draft, i.today, i.title);
  const plan = i.links ? ensureLink(planned, i.today) : planned;
  const shown = i.links ? linkPlan(plan, i.links.preview) : plan;
  return { draft, files, changes: placePreview(i.docs, shown), plan, error: null };
}
