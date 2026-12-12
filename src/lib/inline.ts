/**
 * 인라인 템플릿 — 값만 바뀌는 짧은 일을 업무 · 문서 없이 한 줄로 기록하고 건수를 쌓는다(순수 함수).
 *
 * "DNS 서버에 {도메인} 을 {IP:ip} 에 맵핑" 같은 **문장 패턴**을 정해 두고, 칸만 채워 남긴다. 기록은 오늘의 한일
 * 줄 그대로다(`daylog.rs` v3 — 자유 항목에 템플릿 id 와 칸 값이 붙는다). 그래서 도크 · 날짜 팝업 · 되돌리기 ·
 * i-WMS 표시를 그대로 타고, 위키에는 템플릿마다 기록 대장 페이지가 생긴다(`sync_inline_ledgers`).
 *
 * 패턴 문법
 * * `{이름}` — 글 칸
 * * `{이름:ip}` · `{이름:url}` · `{이름:number}` — 형식을 확인하는 칸(틀려도 막지 않고 짚기만 한다)
 * * `{이름:운영|개발|검증}` — 고르는 칸
 * 같은 이름이 두 번 나오면 같은 칸이다.
 */
import type { DayEntry } from "./daylog";

export interface InlineTemplate {
  id: string;
  name: string;
  pattern: string;
  /** ContextFlow 카테고리 — i-WMS 매핑 · 통계 묶음. */
  category: string | null;
  /** 고정할 i-WMS 카테고리(`ciKey|wbsid`). */
  iwmsKey: string | null;
  /** 건당 기본 분. */
  minutes: number;
  archived: boolean;
  sort: number;
}

export interface InlineCount {
  tplId: string;
  day: string;
  count: number;
}

export type FieldType = "text" | "ip" | "url" | "number" | "choice";

export interface InlineField {
  name: string;
  type: FieldType;
  /** 고르는 칸의 보기. */
  options: string[];
}

export type PatternPart = { kind: "text"; text: string } | { kind: "field"; field: InlineField };

export interface ParsedPattern {
  parts: PatternPart[];
  /** 칸 — 처음 나온 순서, 이름이 같으면 하나. */
  fields: InlineField[];
}

const FIELD_RE = /\{([^{}:]+?)(?::([^{}]*))?\}/g;
const TYPES: FieldType[] = ["text", "ip", "url", "number"];

export function parsePattern(pattern: string): ParsedPattern {
  const parts: PatternPart[] = [];
  const fields: InlineField[] = [];
  let last = 0;
  for (const m of pattern.matchAll(FIELD_RE)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ kind: "text", text: pattern.slice(last, at) });
    const name = m[1]!.trim();
    const spec = (m[2] ?? "").trim();
    let field = fields.find((f) => f.name === name);
    if (!field) {
      const options = spec.includes("|") ? spec.split("|").map((o) => o.trim()).filter(Boolean) : [];
      const type: FieldType = options.length ? "choice" : (TYPES.find((t) => t === spec.toLowerCase()) ?? "text");
      field = { name, type, options };
      fields.push(field);
    }
    parts.push({ kind: "field", field });
    last = at + m[0].length;
  }
  if (last < pattern.length) parts.push({ kind: "text", text: pattern.slice(last) });
  return { parts, fields };
}

/** 칸을 채운 문장. 빈 칸은 `{이름}` 으로 남는다(미리보기용). */
export function render(pattern: string, vals: Record<string, string>): string {
  return parsePattern(pattern)
    .parts.map((p) => (p.kind === "text" ? p.text : vals[p.field.name]?.trim() || `{${p.field.name}}`))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/\d{1,2})?$/;
const IPV6 = /^[0-9a-f:]+(\/\d{1,3})?$/i;
const HOST = /^(https?:\/\/)?[^\s/]+\.[^\s]+$/i;

/** 칸 값의 형식 확인 — 틀리면 짧은 사유, 맞으면 `null`. 막지는 않는다(사내 이름 · 와일드카드가 있다). */
export function checkValue(field: InlineField, value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (field.type === "ip" && !IPV4.test(v) && !(v.includes(":") && IPV6.test(v))) return "IP 주소 형식이 아닙니다";
  if (field.type === "url" && !HOST.test(v)) return "주소(도메인 · URL) 형식이 아닙니다";
  if (field.type === "number" && !/^-?\d+([.,]\d+)?$/.test(v)) return "숫자가 아닙니다";
  return null;
}

/** 아직 비어 있는 칸 이름. */
export function missingFields(fields: InlineField[], vals: Record<string, string>): string[] {
  return fields.filter((f) => !vals[f.name]?.trim()).map((f) => f.name);
}

/** 칸마다 최근에 쓴 값(최근 먼저, 겹침 없이) — 입력 칸의 자동완성. */
export function recentValues(entries: DayEntry[], tplId: string, limit = 8): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const e of entries) {
    if (e.tplId !== tplId || !e.vals) continue;
    for (const [k, v] of Object.entries(e.vals)) {
      const s = String(v).trim();
      if (!s) continue;
      const list = (out[k] ??= []);
      if (!list.includes(s) && list.length < limit) list.push(s);
    }
  }
  return out;
}

/* ── 건수 ──────────────────────────────────────────── */

export interface InlineStats {
  today: number;
  week: number;
  month: number;
  total: number;
  /** 최근 8주, 오래된 주부터 — 막대 그래프. */
  weeks: number[];
  /** 마지막으로 남긴 날. */
  last: string | null;
}

function dayNum(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}

/** 한 템플릿의 오늘 · 이번 주(월요일부터) · 이번 달 · 누적 · 최근 8주. */
export function statsOf(counts: InlineCount[], tplId: string, today: string): InlineStats {
  const t = dayNum(today);
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // 월=0
  const weekStart = t - weekday;
  const month = today.slice(0, 7);
  const s: InlineStats = { today: 0, week: 0, month: 0, total: 0, weeks: Array(8).fill(0), last: null };
  for (const c of counts) {
    if (c.tplId !== tplId) continue;
    const d = dayNum(c.day);
    s.total += c.count;
    if (c.day === today) s.today += c.count;
    if (d >= weekStart && d <= t) s.week += c.count;
    if (c.day.startsWith(month)) s.month += c.count;
    // 몇 주 전인가 — 이번 주(월요일부터 오늘까지)가 0, 지난주 월~일이 1.
    const weeksAgo = d >= weekStart ? 0 : Math.ceil((weekStart - d) / 7);
    const slot = 7 - weeksAgo;
    if (slot >= 0 && d <= t) s.weeks[slot] += c.count;
    if (!s.last || c.day > s.last) s.last = c.day;
  }
  return s;
}

/* ── 묶기(i-WMS) ──────────────────────────────────── */

/** 같은 날 · 같은 템플릿을 한 줄로 접은 것. `members` 는 접힌 줄 id(대표 줄 포함). */
export interface GroupedEntry extends DayEntry {
  members?: number[];
}

/**
 * 하루의 기록을 i-WMS 행 단위로 — 같은 템플릿의 기록은 한 줄로 접는다(사용자 결정: 템플릿 · 날짜별 1행).
 *
 * 대표 줄은 **가장 먼저 남긴 줄**(id 가 가장 작다) — 대가 구분 · 입력 이력이 이 id 에 붙으므로, 그날 기록이
 * 늘어도 대표가 바뀌지 않는다. 제목은 `DNS 매핑 3건`, 내용은 남긴 문장 목록이다. 한 건이면 접지 않는다.
 * 템플릿이 사라진 기록은 보통 줄로 둔다. 순서는 원래 목록에서 대표 줄의 자리다.
 *
 * `split` 에 든 템플릿은 묶지 않는다 — i-WMS 검토 화면에서 그 유형을 [나누기] 로 바꿔 둔 것(`IwmsSettings.splitTemplates`).
 */
export function groupInline(entries: DayEntry[], templates: InlineTemplate[], split?: ReadonlySet<string>): GroupedEntry[] {
  const byTpl = new Map<string, DayEntry[]>();
  for (const e of entries) {
    if (!e.tplId || split?.has(e.tplId) || !templates.some((t) => t.id === e.tplId)) continue;
    byTpl.set(e.tplId, [...(byTpl.get(e.tplId) ?? []), e]);
  }
  const out: GroupedEntry[] = [];
  const done = new Set<string>();
  for (const e of entries) {
    const group = e.tplId ? byTpl.get(e.tplId) : undefined;
    if (!group || group.length < 2) {
      out.push(e);
      continue;
    }
    if (done.has(e.tplId!)) continue;
    done.add(e.tplId!);
    const tpl = templates.find((t) => t.id === e.tplId)!;
    const sorted = [...group].sort((a, b) => a.id - b.id);
    const lead = sorted[0]!;
    out.push({
      ...lead,
      title: `${tpl.name} ${group.length}건`,
      body: sorted.map((x) => `- ${x.title}`).join("\n"),
      members: sorted.map((x) => x.id),
    });
  }
  return out;
}

/** 줄 id → 묶음의 대표 id(묶이지 않은 줄은 자기 자신). 날짜 팝업의 대가 구분 표시가 쓴다. */
export function leadMap(entries: DayEntry[], templates: InlineTemplate[], split?: ReadonlySet<string>): Map<number, number> {
  const map = new Map<number, number>();
  for (const g of groupInline(entries, templates, split)) {
    for (const id of g.members ?? [g.id]) map.set(id, g.id);
  }
  return map;
}

/** 새 템플릿의 빈 값. */
export function blankTemplate(): InlineTemplate {
  return { id: "", name: "", pattern: "", category: null, iwmsKey: null, minutes: 10, archived: false, sort: 0 };
}
