import { extractFencedJson } from "../fencedJson";
import type { Material } from "./material";
import { FENCE_LABEL, NOTE_LINE_MAX, NOTE_MAX, noteLineLimit, type CodeTable } from "./prompts";
import { categoryKey, type IwmsCategory, type NoteStyle, type Price } from "./types";

/**
 * 정제 결과의 한 줄 — 검토 화면이 그리고 사람이 고치는 값.
 *
 * AI 의 답은 믿되 확인한다: 코드표에 없거나 대가 구분이 다른 카테고리는 비우고(사람이 고른다),
 * 매핑으로 고정된 줄은 AI 가 무엇을 골랐든 고정값으로 둔다. 분과 글자 수는 i-WMS 의 상한으로 자른다.
 */
export interface Draft {
  entryId: number;
  title: string;
  price: Price;
  category: IwmsCategory | null;
  minutes: number;
  note: string;
  /** AI 의 자기보고 0~100. AI 가 빠뜨린 줄은 `null`. */
  confidence: number | null;
  alternatives: IwmsCategory[];
  /** 매핑으로 정해졌다. */
  fixed: boolean;
  /** 사람이 고친 칸 — 다시 정제해도 · 분을 다시 맞춰도 그대로 둔다. */
  edited: { category?: boolean; minutes?: boolean; note?: boolean };
  /** 사람이 알아야 할 것(카테고리를 비웠다 · 글을 잘랐다 · AI 가 빠뜨렸다). */
  issues: string[];
}

export interface ParsedRefine {
  parsed: boolean;
  /** 잘린 응답을 닫아서 살렸다 — 뒤쪽 줄이 빠졌을 수 있다. */
  truncated: boolean;
  drafts: Draft[];
}

interface RawItem {
  entryId?: unknown;
  category?: unknown;
  minutes?: unknown;
  note?: unknown;
  confidence?: unknown;
  alternatives?: unknown;
}

/**
 * 한 줄로 접힌 목록을 편다 — `첫 줄 / - 세부 / - 세부` → 줄바꿈. 모델이 프롬프트의 접은 모양을 흉내 낸
 * 일이 있어(2026-10-04 실측) 프롬프트를 고친 뒤에도 안전장치로 둔다.
 */
export function unfold(note: string): string {
  return note.replace(/\r\n/g, "\n").replace(/[ \t]+\/[ \t]+(?=-\s)/g, "\n").trim();
}

/** 상세내용의 내용 있는 줄 — 빈 줄 · 줄 끝 공백은 센 수에 넣지 않는다. */
export function noteLines(note: string): string[] {
  return note
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * 상세내용을 설정의 길이로 자른다 — 줄 수(최대 2줄 · 1줄)와 줄당 `NOTE_LINE_MAX` 자. AI 가 쓴 글 · 앱이 대신
 * 채운 글에만 쓴다(사람이 고친 글은 사람이 정한다). 1줄이면 첫 줄이 요약이다(프롬프트가 그렇게 시킨다).
 */
export function clampNote(note: string, style?: NoteStyle): { note: string; cut: boolean } {
  const lines = noteLines(unfold(note));
  const limit = noteLineLimit(style);
  let cut = lines.length > limit;
  const kept = lines.slice(0, limit).map((l) => {
    if (l.length <= NOTE_LINE_MAX) return l;
    cut = true;
    return `${l.slice(0, NOTE_LINE_MAX - 1).trimEnd()}…`;
  });
  return { note: kept.join("\n"), cut };
}

/**
 * AI 를 거치지 않은 줄의 상세내용 — 메모(본문)가 있으면 그 앞줄, 없으면 제목. 본문은 업무 노트를 통째로
 * 접어 넣은 것(`logAndDiscard`)일 수 있어 마크다운 머리말 · 코드 울타리는 걸러 낸다.
 */
export function fallbackNote(m: Pick<Material, "title" | "body">, style?: NoteStyle): string {
  const body = noteLines(m.body)
    .filter((l) => !l.startsWith("```"))
    .map((l) => l.replace(/^#{1,6}\s+/, ""))
    .filter(Boolean)
    .join("\n");
  return clampNote(body || m.title, style).note || m.title;
}

function int(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim()) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** 프롬프트에 실린 그 줄의 고정 카테고리(코드표에 있을 때만). */
function fixedOf(m: Material, table: CodeTable): IwmsCategory | null {
  if (!m.fixed) return null;
  const code = table.codeOf.get(categoryKey(m.fixed));
  return code ? (table.byCode.get(code) ?? null) : null;
}

/** AI 를 거치지 않은 빈 초안 — AI 가 빠뜨렸거나 연결이 없을 때. */
export function blankDraft(m: Material, table: CodeTable, issue?: string, style?: NoteStyle): Draft {
  const fixed = fixedOf(m, table);
  return {
    entryId: m.entryId,
    title: m.title,
    price: m.price,
    category: fixed,
    minutes: 0,
    note: fallbackNote(m, style),
    confidence: null,
    alternatives: [],
    fixed: !!fixed,
    edited: {},
    issues: issue ? [issue] : [],
  };
}

/**
 * 다시 정제한 결과에 사람이 고친 칸을 되살린다. 분은 이것을 지난 뒤 `refit` 으로 다시 맞춰야 합이 맞는다.
 */
export function mergeDrafts(prev: Draft[], fresh: Draft[]): Draft[] {
  const old = new Map(prev.map((d) => [d.entryId, d]));
  return fresh.map((f) => {
    const o = old.get(f.entryId);
    if (!o) return f;
    return {
      ...f,
      category: o.edited.category ? o.category : f.category,
      minutes: o.edited.minutes ? o.minutes : f.minutes,
      note: o.edited.note ? o.note : f.note,
      edited: o.edited,
    };
  });
}

export function parseRefine(text: string, items: Material[], table: CodeTable, style?: NoteStyle): ParsedRefine {
  const fenced = extractFencedJson(text, FENCE_LABEL);
  const raw = (fenced?.value as { items?: unknown } | null)?.items;
  if (!fenced || !Array.isArray(raw)) {
    return { parsed: false, truncated: false, drafts: items.map((m) => blankDraft(m, table, undefined, style)) };
  }

  const byId = new Map<number, RawItem>();
  for (const it of raw as RawItem[]) {
    const id = int(it?.entryId);
    if (id !== null && !byId.has(id)) byId.set(id, it);
  }

  const drafts = items.map((m): Draft => {
    const it = byId.get(m.entryId);
    if (!it) return blankDraft(m, table, "AI 가 이 업무를 빠뜨렸습니다 — 카테고리와 내용을 채워 주세요", style);

    const issues: string[] = [];
    const pick = (code: unknown): IwmsCategory | null => {
      const c = typeof code === "string" ? table.byCode.get(code.trim().toUpperCase()) : undefined;
      return c && c.priceType === m.price ? c : null;
    };

    const fixed = fixedOf(m, table);
    let category = fixed ?? pick(it.category);
    if (!fixed && !category && it.category) {
      issues.push("AI 가 고른 카테고리가 후보에 없거나 대가 구분이 달라 비웠습니다");
    }

    let note = typeof it.note === "string" ? unfold(it.note) : "";
    if (!note) {
      note = fallbackNote(m, style);
      issues.push("AI 가 상세 내용을 비워 메모 · 제목을 넣었습니다");
    } else {
      const c = clampNote(note, style);
      note = c.note;
      if (c.cut) issues.push(`상세 내용이 길어 ${noteLineLimit(style) === 1 ? "한 줄로" : "2줄로"} 줄였습니다`);
    }
    if (note.length > NOTE_MAX) {
      note = note.slice(0, NOTE_MAX);
      issues.push(`상세 내용을 ${NOTE_MAX}자에서 잘랐습니다`);
    }

    const alternatives = (Array.isArray(it.alternatives) ? it.alternatives : [])
      .map(pick)
      .filter((c): c is IwmsCategory => !!c && (!category || categoryKey(c) !== categoryKey(category)))
      .slice(0, 2);
    if (!category && alternatives.length) {
      category = alternatives.shift()!;
      issues.push("차선 후보를 넣었습니다 — 확인해 주세요");
    }

    const confidence = int(it.confidence);
    return {
      entryId: m.entryId,
      title: m.title,
      price: m.price,
      category,
      minutes: Math.min(1440, Math.max(0, int(it.minutes) ?? 0)),
      note,
      confidence: confidence === null ? null : Math.min(100, Math.max(0, confidence)),
      alternatives,
      fixed: !!fixed,
      edited: {},
      issues,
    };
  });

  return { parsed: true, truncated: fenced.truncated, drafts };
}
