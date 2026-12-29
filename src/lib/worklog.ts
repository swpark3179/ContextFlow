/**
 * 업무량 — 오늘의 한일 줄마다 정하는 **카테고리 · 수행시간**(순수 함수). Rust `worklog.rs` 와 짝이다.
 *
 * 카테고리는 설정에서 직접 적은 목록이고, 대가 구분(대가포함 · 대가미포함)은 카테고리에 딸린 값이다. 기록은
 * `today.db` 에만 남는다 — 나가는 때는 사용자가 업무 리포트에서 AI 를 부를 때뿐이다. ContextFlow 의 업무 카테고리(`lib/category.ts`)와는 다른
 * 것이라, 둘을 잇는 것은 `mapFrom` 하나다.
 */
import { isWithin, keyOf } from "./category";
import type { DayEntry } from "./daylog";

/** 대가 구분 — `O` 대가포함 · `N` 대가미포함. */
export type Price = "O" | "N";

export const PRICES: Price[] = ["O", "N"];
export const PRICE_LABEL: Record<Price, string> = { O: "대가포함", N: "대가미포함" };

export interface WorkCategory {
  id: string;
  /** 묶음 이름. 고르는 목록에서 같은 묶음끼리 모인다. 비울 수 있다. */
  group: string;
  name: string;
  price: Price;
  /** 어떤 일을 넣는 카테고리인지. */
  hint: string;
  /** 이 ContextFlow 카테고리(하위 포함)의 업무는 이것을 먼저 골라 둔다. */
  mapFrom: string[];
}

/** 줄 하나에 정한 것. 아무것도 정하지 않은 줄(`미정`)은 `null` 이다. */
export interface DayWork {
  categoryId: string | null;
  /** 고를 때의 이름 · 대가 구분의 사본 — 카테고리를 지운 뒤에도 남는다. */
  categoryName: string;
  price: Price | null;
  minutes: number | null;
}

/** 고르는 중인 값(등록 팝업 · 날짜 팝업의 칸). */
export interface WorkDraft {
  categoryId: string | null;
  minutes: number | null;
}

export const NO_WORK: WorkDraft = { categoryId: null, minutes: null };
/** 하루보다 긴 수행시간은 받지 않는다. */
export const MAX_MINUTES = 24 * 60;

/** 고른 값 → 저장할 값. 둘 다 비었으면 `null`(미정). */
export function workOf(draft: WorkDraft, categories: WorkCategory[], prev?: DayWork | null): DayWork | null {
  const minutes = draft.minutes && draft.minutes > 0 ? Math.min(MAX_MINUTES, Math.round(draft.minutes)) : null;
  const id = draft.categoryId || null;
  if (!id && !minutes) return null;
  const c = id ? categories.find((x) => x.id === id) : undefined;
  if (c) return { categoryId: c.id, categoryName: c.name, price: c.price, minutes };
  // 지워진 카테고리를 그대로 둔 채 시간만 고친 줄 — 이름 · 대가 구분의 사본을 지킨다.
  if (id && prev?.categoryId === id) return { ...prev, minutes };
  return minutes ? { categoryId: null, categoryName: "", price: null, minutes } : null;
}

export function draftOf(work: DayWork | null | undefined): WorkDraft {
  return work ? { categoryId: work.categoryId, minutes: work.minutes } : NO_WORK;
}

/** 카테고리도 시간도 정했는가. */
export function isDecided(work: DayWork | null | undefined): boolean {
  return !!work?.categoryId && !!work.minutes;
}

/**
 * ContextFlow 업무 카테고리로 정해지는 업무량 카테고리. `mapFrom` 중 업무 카테고리를 (하위까지) 품는 것을 찾고,
 * 여럿이면 **가장 깊은 것**이 이긴다 — `프로젝트` 보다 `프로젝트/S-PCS-Plus`. 깊이가 같으면 목록의 앞이 이긴다.
 */
export function mappedCategory(taskCategory: string | null | undefined, categories: WorkCategory[]): WorkCategory | null {
  if (!taskCategory) return null;
  let best: { c: WorkCategory; depth: number } | null = null;
  for (const c of categories) {
    for (const from of c.mapFrom) {
      const key = keyOf(from);
      if (!key || !isWithin(taskCategory, key)) continue;
      const depth = key.split("/").length;
      if (!best || depth > best.depth) best = { c, depth };
    }
  }
  return best?.c ?? null;
}

/** 인라인 템플릿의 기본값 — 고정한 카테고리(없거나 지워졌으면 템플릿 카테고리의 매핑)와 건당 분. */
export function templateDraft(
  tpl: { category: string | null; workCategory: string | null; minutes: number },
  categories: WorkCategory[],
): WorkDraft {
  const pinned = tpl.workCategory ? categories.find((c) => c.id === tpl.workCategory) : undefined;
  return {
    categoryId: (pinned ?? mappedCategory(tpl.category, categories))?.id ?? null,
    minutes: tpl.minutes > 0 ? tpl.minutes : null,
  };
}

/** 줄의 카테고리를 화면에 그릴 모양으로 — 지금 설정의 이름을 쓰고, 지워진 카테고리는 저장해 둔 이름으로. */
export function categoryView(
  work: DayWork | null | undefined,
  categories: WorkCategory[],
): { id: string; name: string; group: string; price: Price | null; gone: boolean } | null {
  if (!work?.categoryId) return null;
  const c = categories.find((x) => x.id === work.categoryId);
  return c
    ? { id: c.id, name: c.name, group: c.group, price: c.price, gone: false }
    : { id: work.categoryId, name: work.categoryName || "지워진 카테고리", group: "", price: work.price, gone: true };
}

/** `90` → `1시간 30분`. */
export function fmtMinutes(n: number): string {
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (!h) return `${m}분`;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

/** 줄에 붙는 짧은 글 — `데이터 요청 · 30분`, 하나만 정했으면 `데이터 요청 · 시간 미정` · `카테고리 미정 · 30분`. */
export function workLabel(work: DayWork | null | undefined, categories: WorkCategory[]): string {
  const c = categoryView(work, categories);
  if (!c && !work?.minutes) return "미정";
  return `${c?.name ?? "카테고리 미정"} · ${work?.minutes ? fmtMinutes(work.minutes) : "시간 미정"}`;
}

export interface WorkSum {
  /** 카테고리 id. 카테고리를 정하지 않은 시간은 `""`. */
  id: string;
  name: string;
  price: Price | null;
  minutes: number;
  count: number;
}

export interface WorkTotals {
  minutes: number;
  byPrice: Record<Price, number>;
  /** 분이 많은 것부터. 카테고리 미정은 맨 뒤. */
  byCategory: WorkSum[];
  /** 카테고리나 시간 중 하나라도 정하지 않은 줄. */
  pending: number;
}

/** 하루의 합계. */
export function totalsOf(entries: Pick<DayEntry, "work">[], categories: WorkCategory[]): WorkTotals {
  const out: WorkTotals = { minutes: 0, byPrice: { O: 0, N: 0 }, byCategory: [], pending: 0 };
  const sums = new Map<string, WorkSum>();
  for (const { work } of entries) {
    if (!isDecided(work)) out.pending++;
    if (!work) continue;
    const c = categoryView(work, categories);
    const minutes = work.minutes ?? 0;
    out.minutes += minutes;
    if (c?.price) out.byPrice[c.price] += minutes;
    const id = c?.id ?? "";
    const sum = sums.get(id) ?? { id, name: c?.name ?? "카테고리 미정", price: c?.price ?? null, minutes: 0, count: 0 };
    sum.minutes += minutes;
    sum.count++;
    sums.set(id, sum);
  }
  out.byCategory = [...sums.values()].sort((a, b) => Number(!a.id) - Number(!b.id) || b.minutes - a.minutes);
  return out;
}

/** 고르는 목록 — 대가 구분 · 묶음마다 모은다. 순서는 설정의 순서 그대로다. */
export function categoryGroups(categories: WorkCategory[]): { label: string; items: WorkCategory[] }[] {
  const out: { label: string; items: WorkCategory[] }[] = [];
  for (const price of PRICES) {
    for (const c of categories.filter((x) => x.price === price)) {
      const label = c.group ? `${PRICE_LABEL[price]} — ${c.group}` : PRICE_LABEL[price];
      const hit = out.find((g) => g.label === label);
      if (hit) hit.items.push(c);
      else out.push({ label, items: [c] });
    }
  }
  return out;
}

/** 목록에서 한 칸 위(-1) · 아래(+1)로. 끝이면 그대로. */
export function moveCategory(list: WorkCategory[], id: string, by: -1 | 1): WorkCategory[] {
  const at = list.findIndex((c) => c.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[at], next[to]] = [next[to]!, next[at]!];
  return next;
}

export function newCategory(patch: Partial<WorkCategory>): WorkCategory {
  const id = `wc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return { id, group: "", name: "", price: "O", hint: "", mapFrom: [], ...patch };
}
