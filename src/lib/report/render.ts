/**
 * 보고서 조립 — AI 가 쓴 글에 앱이 계산한 표를 끼워 최종 마크다운을 만든다(순수 함수).
 *
 * **표와 수치는 AI 의 답에서 가져오지 않는다.** AI 는 정해진 `##` 제목 아래에 글만 쓰고, 표는 여기서 그 제목 바로
 * 밑에 넣는다. AI 가 제목을 빼먹어도 표가 있는 절은 나온다.
 *
 * 업무는 `{W3}` 같은 토큰으로 가리키게 한다 — 이름을 직접 쓰게 하면 조금씩 바꿔 적어 어느 업무인지 이을 수 없다.
 * 화면과 복사에는 업무 이름으로, Vault 에 저장할 때는 Obsidian 링크로 바꾼다. 없는 번호는 지운다.
 */
import { splitFrontmatter } from "../markdown";
import { fmtMinutes, PRICE_LABEL } from "../worklog";
import { PERIOD_LABEL, periodLabel, type Period } from "./period";
import {
  METRIC_LABEL,
  share,
  typeChanges,
  type BucketSum,
  type CatSum,
  type Metric,
  type Stats,
  type TypeSum,
  type UnitSum,
} from "./stats";

export const SECTIONS = {
  summary: "핵심 요약",
  results: "주요 성과",
  tech: "기술적으로 유의미한 업무",
  types: "업무 종류별 현황",
  inline: "반복 업무",
  trend: "추이와 변화",
  next: "이어지는 업무",
  basis: "집계 기준",
} as const;
export type SectionKey = keyof typeof SECTIONS;

/** 카테고리 하나에 보이는 유형 수 — 넘으면 한 줄로 묶는다. */
const TYPES_PER_CATEGORY = 8;
const INLINE_ROWS = 15;
const EXAMPLES = 2;

export interface ReportWork {
  /** `W3`. */
  ref: string;
  unit: UnitSum;
  category: string;
  type: string;
  /** 업무의 지금 상태(`진행 중` · `보류` · `완료`). 자유 항목 · 지운 업무는 `null`. */
  status: string | null;
  /** 날마다 적어 둔 내용. */
  note: string;
}

export interface ReportData {
  period: Period;
  /** 오늘 — 기간이 아직 끝나지 않았으면 여기까지의 보고서다. */
  today: string;
  metric: Metric;
  stats: Stats;
  trend: BucketSum[];
  /** 견줄 직전 기간. 기록이 없으면 `null`. */
  prev: { label: string; stats: Stats } | null;
  works: ReportWork[];
}

/* ── 표 ────────────────────────────────────────────── */

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").trim();
const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
const time = (n: number) => (n ? fmtMinutes(n) : "-");

function table(head: string[], align: ("l" | "r")[], rows: string[][]): string {
  return [row(head), row(align.map((a) => (a === "r" ? "---:" : "---"))), ...rows.map(row)].join("\n");
}

const unitsIn = (types: TypeSum[]) => types.reduce((n, t) => n + t.units.length, 0);
const sum = (types: TypeSum[], k: Metric) => types.reduce((n, t) => n + t[k], 0);

export function categoryTitle(c: Pick<CatSum, "name" | "price">): string {
  return c.price ? `${c.name} (${PRICE_LABEL[c.price]})` : c.name;
}

/** 카테고리(굵게)와 그 아래 유형. 비중은 전체에서 차지하는 몫이다. */
export function typeTable(stats: Stats, metric: Metric): string {
  const whole = stats[metric];
  const line = (name: string, types: TypeSum[], examples: string, bold: boolean): string[] => {
    const b = (s: string) => (bold ? `**${s}**` : s);
    return [
      bold ? b(cell(name)) : `└ ${cell(name)}`,
      b(String(unitsIn(types))),
      b(String(sum(types, "count"))),
      b(time(sum(types, "minutes"))),
      b(`${share(sum(types, metric), whole)}%`),
      examples,
    ];
  };
  const rows: string[][] = [];
  for (const c of stats.categories) {
    rows.push(line(categoryTitle(c), c.types, "", true));
    const shown = c.types.length > TYPES_PER_CATEGORY ? c.types.slice(0, TYPES_PER_CATEGORY - 1) : c.types;
    for (const t of shown) {
      const examples = t.inline ? "인라인 템플릿" : t.units.slice(0, EXAMPLES).map((u) => cell(u.title)).join(", ");
      const more = !t.inline && t.units.length > EXAMPLES ? ` 외 ${t.units.length - EXAMPLES}` : "";
      rows.push(line(t.name, [t], examples + more, false));
    }
    const rest = c.types.slice(shown.length);
    if (rest.length) rows.push(line(`그 밖의 유형 ${rest.length}가지`, rest, "", false));
  }
  return table(
    ["카테고리 · 업무 유형", "업무", "건수", "수행시간", `비중(${METRIC_LABEL[metric]})`, "대표 업무"],
    ["l", "r", "r", "r", "r", "l"],
    rows,
  );
}

export const inlineTypes = (stats: Stats) => stats.types.filter((t) => t.inline);

/** 인라인 템플릿으로 남긴 반복 업무. 없으면 빈 글. */
export function inlineTable(data: Pick<ReportData, "stats" | "prev">): string {
  const list = inlineTypes(data.stats);
  if (!list.length) return "";
  const before = (key: string) => data.prev?.stats.types.find((t) => t.key === key)?.count ?? 0;
  return table(
    ["반복 업무", "건수", "한 날", "수행시간", ...(data.prev ? [data.prev.label] : [])],
    ["l", "r", "r", "r", "r"].slice(0, data.prev ? 5 : 4) as ("l" | "r")[],
    list
      .slice(0, INLINE_ROWS)
      .map((t) => [cell(t.name), `${t.count}건`, `${t.days}일`, time(t.minutes), ...(data.prev ? [`${before(t.key)}건`] : [])]),
  );
}

const signed = (n: number, fmt: (n: number) => string) => (n === 0 ? "같음" : `${n > 0 ? "+" : "−"}${fmt(Math.abs(n))}`);

/** 직전 기간과의 비교. 직전 기록이 없으면 빈 글. */
export function compareTable({ stats, prev }: Pick<ReportData, "stats" | "prev">): string {
  if (!prev) return "";
  const line = (name: string, now: number, before: number, fmt: (n: number) => string) => [
    name,
    fmt(now),
    fmt(before),
    signed(now - before, fmt),
  ];
  const n = (unit: string) => (x: number) => `${x}${unit}`;
  return table(
    ["", "이번", prev.label, "차이"],
    ["l", "r", "r", "r"],
    [
      line("기록 건수", stats.count, prev.stats.count, n("건")),
      line("업무 수", stats.units, prev.stats.units, n("개")),
      line("기록한 날", stats.days, prev.stats.days, n("일")),
      line("수행시간", stats.minutes, prev.stats.minutes, fmtMinutes),
    ],
  );
}

/** 구간별 추이. 아직 오지 않은 구간은 뺀다. */
export function trendTable({ trend, today }: Pick<ReportData, "trend" | "today">): string {
  return table(
    ["구간", "건수", "수행시간"],
    ["l", "r", "r"],
    trend.filter((b) => b.from <= today).map((b) => [b.label, `${b.count}건`, time(b.minutes)]),
  );
}

/** 많이 늘고 준 유형 — 견줄 것이 없으면 빈 글. */
export function changeLines({ stats, prev, metric }: Pick<ReportData, "stats" | "prev" | "metric">): string {
  if (!prev) return "";
  const fmt = metric === "count" ? (n: number) => `${n}건` : fmtMinutes;
  const all = typeChanges(stats.types, prev.stats.types, metric);
  const pick = (list: typeof all) => list.slice(0, 5).map((c) => `${c.name} ${signed(c.now - c.before, fmt)}`).join(" · ");
  const up = pick(all.filter((c) => c.now > c.before));
  const down = pick(all.filter((c) => c.now < c.before));
  return [up && `- 늘어난 업무 유형: ${up}`, down && `- 줄어든 업무 유형: ${down}`].filter(Boolean).join("\n");
}

/** 이 숫자들을 어떻게 셌는지 — 추정과 빈 값을 숨기지 않는다. */
export function basisLines({ stats, period, today }: Pick<ReportData, "stats" | "period" | "today">): string {
  const out = [
    `- 오늘의 한일 기록 ${stats.count}건 · 업무 ${stats.units}개를 셌습니다. 같은 업무를 여러 날 했으면 업무는 하나, 건수는 날마다입니다.`,
  ];
  if (today < period.to && period.from <= today) out.push(`- 기간이 끝나지 않아 ${today} 까지의 기록입니다.`);
  if (stats.noTime) {
    out.push(`- 수행시간은 적어 둔 ${stats.count - stats.noTime}건만 더했습니다. ${stats.noTime}건은 시간이 적혀 있지 않습니다.`);
  }
  if (stats.guessed) out.push(`- 카테고리를 고르지 않은 ${stats.guessed}건은 설정의 카테고리 매핑으로 추정했습니다.`);
  if (stats.noCategory) out.push(`- ${stats.noCategory}건은 카테고리를 알 수 없어 미정으로 셌습니다.`);
  if (stats.unclassified.length) out.push(`- 업무 ${stats.unclassified.length}개는 유형을 나누지 않아 미분류로 셌습니다.`);
  out.push("- 표의 수치는 기록에서 계산했고, 설명 글은 AI 가 쓴 초안입니다.");
  return out.join("\n");
}

/* ── AI 글 나누기 ──────────────────────────────────── */

const squeeze = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "").replace(/^\d+/, "");

function sectionOf(title: string): SectionKey | null {
  const t = squeeze(title);
  if (!t) return null;
  for (const [key, name] of Object.entries(SECTIONS) as [SectionKey, string][]) {
    const n = squeeze(name);
    if (t === n || t.startsWith(n) || n.startsWith(t)) return key;
  }
  return null;
}

/**
 * AI 의 답을 `##` 제목으로 나눈다. 코드 블록 안의 `##` 은 제목이 아니다. 모르는 제목의 절은 바로 앞 절에 굵은 글로
 * 이어 붙인다 — 버리면 쓴 글이 말없이 사라진다. 제목이 하나도 없으면 전부가 핵심 요약이다.
 */
export function splitSections(text: string): Partial<Record<SectionKey, string>> {
  const out: Partial<Record<SectionKey, string>> = {};
  let at: SectionKey | null = null;
  let fence = false;
  let lead = "";
  const push = (line: string) => {
    if (at) out[at] = out[at] === undefined ? line : `${out[at]}\n${line}`;
    else lead += `${line}\n`;
  };
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : /^#{1,2}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) {
      push(line);
      continue;
    }
    const key = sectionOf(h[1]!);
    if (key) {
      at = key;
      out[key] ??= "";
    } else if (/^##\s/.test(line)) push(`**${h[1]}**`);
    // 맨 앞의 `# 보고서 제목` 은 앱이 붙이므로 버린다.
  }
  if (!Object.keys(out).length) out.summary = lead;
  for (const k of Object.keys(out) as SectionKey[]) out[k] = out[k]!.trim();
  return out;
}

/* ── 업무 토큰 ─────────────────────────────────────── */

const LIST = String.raw`W\d+(?:\s*[,·]\s*W\d+)*`;
/**
 * `({W3})` · `{W3, W5}` · `[W3]` · `(W3)` · 홀로 선 `W3`. 주 번호(`2026-W53`)는 건드리지 않는다. 앞의 빈칸은 토큰을
 * 지울 때 함께 지우려고 같이 잡는다.
 */
const TOKEN = new RegExp(
  String.raw`([ \t]*)(?:\(\s*\{?\s*(${LIST})\s*\}?\s*\)|\{\s*(${LIST})\s*\}|\[\s*(${LIST})\s*\](?!\()|(?<![\w-])(W\d+)(?!\w))`,
  "gi",
);

/** 토큰을 바꾼다. 앞에 이미 그 이름이 있으면 괄호째 뺀다 — `배포 자동화({W3})` 가 이름을 두 번 적지 않게. */
export function replaceRefs(md: string, works: ReportWork[], show: (w: ReportWork) => string): string {
  const byRef = new Map(works.map((w) => [w.ref, w]));
  return md.replace(
    TOKEN,
    (all: string, lead: string, paren: string | undefined, brace: string | undefined, bracket: string | undefined, bare: string | undefined, at: number) => {
      const refs = (paren ?? brace ?? bracket ?? bare ?? "").toUpperCase().match(/W\d+/g) ?? [];
      const hits = refs.map((r) => byRef.get(r)).filter((w): w is ReportWork => !!w);
      if (!hits.length) return bare ? all : "";
      const names = hits.map(show).join(", ");
      if (!paren) return lead + names;
      return hits.length === 1 && md.slice(0, at).endsWith(hits[0]!.unit.title) ? "" : `${lead}(${names})`;
    },
  );
}

const plainTitle = (w: ReportWork) => w.unit.title.replace(/[\r\n]+/g, " ");

/** Vault 기준 링크. Vault 밖이거나 폴더가 없는 업무는 이름만. */
export function workLink(w: ReportWork, vault: string): string {
  const title = plainTitle(w);
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  const root = norm(vault);
  const folder = w.unit.folder ? norm(w.unit.folder) : "";
  if (!folder.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return title;
  const note = (w.unit.sub ? norm(w.unit.sub) : "index").replace(/\.md$/i, "");
  // 대괄호 · 세로줄은 링크를 깨뜨린다. 경로에 있으면(파일 이름에 쓸 수 있다) 링크로 만들지 않는다.
  const path = `${folder.slice(root.length + 1)}/${note}`;
  return /[|#^]|\[\[|\]\]/.test(path) ? title : `[[${path}|${title.replace(/[[\]|]/g, " ").trim()}]]`;
}

/* ── 조립 ──────────────────────────────────────────── */

/** 이 자료로 쓸 절. 반복 업무가 없으면 그 절은 AI 에도 묻지 않고 보고서에도 없다. */
export function sectionsFor(data: Pick<ReportData, "stats">): SectionKey[] {
  const all = Object.keys(SECTIONS) as SectionKey[];
  return inlineTypes(data.stats).length ? all : all.filter((k) => k !== "inline");
}

function tablesFor(key: SectionKey, data: ReportData): string {
  switch (key) {
    case "types":
      return typeTable(data.stats, data.metric);
    case "inline":
      return inlineTable(data);
    case "trend":
      return [compareTable(data), changeLines(data), trendTable(data)].filter(Boolean).join("\n\n");
    case "basis":
      return basisLines(data);
    default:
      return "";
  }
}

/** 표까지 갖춘 본문. 글도 표도 없는 절은 뺀다. */
export function assemble(aiText: string, data: ReportData): string {
  const written = splitSections(aiText);
  const out: string[] = [];
  for (const key of sectionsFor(data)) {
    const body = [tablesFor(key, data), key === "basis" ? "" : (written[key] ?? "")].filter(Boolean).join("\n\n");
    if (body) out.push(`## ${SECTIONS[key]}\n\n${body}`);
  }
  return out.join("\n\n");
}

export interface Rendered {
  /** 화면 · 복사용. 업무는 이름으로. */
  text: string;
  /** Vault 에 저장할 노트. 업무는 Obsidian 링크로. */
  note: string;
}

/** 토큰은 AI 의 글에서만 바꾼다 — 앱이 만든 표에는 업무 이름이 그대로 있어, 이름에 든 `W3` 이 토큰으로 읽힌다. */
function resolveRefs(aiText: string, works: ReportWork[], show: (w: ReportWork) => string): string {
  return aiText
    .replace(/\r\n/g, "\n")
    .split("\n")
    // 표의 줄에는 링크를 넣지 않는다 — 링크 안의 `|` 가 칸을 가른다.
    .map((line) => replaceRefs(line, works, line.trimStart().startsWith("|") ? plainTitle : show))
    .join("\n");
}

/** 쓰는 중인 글의 미리보기 — 표는 아직 없고 업무만 이름으로 바꾼다. */
export function previewText(aiText: string, works: ReportWork[]): string {
  return resolveRefs(aiText, works, plainTitle);
}

export function renderReport(aiText: string, data: ReportData, o: { vault: string; stamp: string }): Rendered {
  const { period, stats } = data;
  const head = [
    `# ${periodLabel(period)} 업무 리포트`,
    "",
    `> ${period.from} ~ ${period.to} · 기록 ${stats.count}건 · 업무 ${stats.units}개 · ${o.stamp} 작성`,
  ].join("\n");
  const front = [
    "---",
    "type: work-report",
    `period: "${period.key}"`,
    `period_kind: ${PERIOD_LABEL[period.kind]}`,
    `from: ${period.from}`,
    `to: ${period.to}`,
    `created: ${o.stamp}`,
    "---",
  ].join("\n");
  const body = (show: (w: ReportWork) => string) => assemble(resolveRefs(aiText, data.works, show), data);
  return {
    text: `${head}\n\n${body(plainTitle)}\n`,
    note: `${front}\n\n${head}\n\n${body((w) => workLink(w, o.vault))}\n`,
  };
}

/** 저장해 둔 노트를 화면 · 복사용으로 — 머리의 속성을 떼고 링크는 이름으로. */
export function noteToText(note: string): string {
  return splitFrontmatter(note)
    .body.trimStart()
    .replace(/\[\[([^\]\n|]+)\|([^\]\n]+)\]\]/g, "$2")
    .replace(/\[\[([^\]\n]+)\]\]/g, "$1");
}
