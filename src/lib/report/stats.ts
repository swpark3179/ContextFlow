/**
 * 업무 리포트의 집계 — 카테고리 → 업무 유형 → 업무(순수 함수). **숫자는 전부 여기서 나온다.** AI 는 유형의 이름을
 * 붙이고 글을 쓸 뿐, 세지 않는다.
 *
 * * **건수**는 오늘의 한일 줄 수, **업무 수**는 같은 업무(`RangeRow.unit`)를 하나로 센 것이다. 한 업무를 닷새 했으면
 *   업무 1개 · 5건 · 5일이다.
 * * **카테고리는 줄마다** 다를 수 있다(날마다 고른다). 정하지 않은 줄은 설정의 매핑으로 추정하고, 추정한 건수를 따로
 *   밝힌다. 추정값은 어디에도 쓰지 않는다.
 * * **수행시간은 적어 둔 것만** 더한다. 빈 시간을 짐작해 채우지 않는다 — 대신 몇 건이 비었는지 밝힌다.
 * * **유형은 업무마다** 하나다. 인라인 템플릿은 템플릿이 곧 유형이다.
 */
import type { DayRange, RangeRow, TaskMeta } from "../api";
import type { InlineTemplate } from "../inline";
import { categoryView, mappedCategory, templateDraft, type Price, type WorkCategory } from "../worklog";
import type { Bucket } from "./period";

/** 무엇으로 많고 적음을 가르는가. */
export type Metric = "count" | "minutes";
export const METRIC_LABEL: Record<Metric, string> = { count: "건수", minutes: "수행시간" };

/** 유형이 없는 업무를 모으는 자리. */
export const UNCLASSIFIED = "";
export const UNCLASSIFIED_NAME = "미분류";
export const NO_CATEGORY_NAME = "카테고리 미정";

export interface UnitSum {
  key: string;
  title: string;
  folder: string | null;
  sub: string | null;
  tplId: string | null;
  /** 이 업무의 마지막 줄 — 유형을 정할 때 이것으로 가리킨다. */
  entryId: number;
  typeKey: string;
  /** 유형을 누가 정했는가. 인라인 · 미분류는 `null`. */
  source: "ai" | "user" | null;
  count: number;
  minutes: number;
  days: number;
  first: string;
  last: string;
  rows: RangeRow[];
}

export interface TypeSum {
  /** `t:<id>` · `tpl:<템플릿 id>` · `""`(미분류). */
  key: string;
  /** 이름을 바꿀 수 있는 유형의 id. 인라인 · 미분류는 `null`. */
  id: number | null;
  name: string;
  inline: boolean;
  count: number;
  minutes: number;
  days: number;
  units: UnitSum[];
}

export interface CatSum {
  /** 카테고리 id. 추정도 못 한 줄은 `""`. */
  id: string;
  name: string;
  group: string;
  price: Price | null;
  count: number;
  minutes: number;
  /** 이 카테고리의 건수 중 매핑으로 추정한 것. */
  guessed: number;
  types: TypeSum[];
}

export interface Totals {
  count: number;
  minutes: number;
  units: number;
  days: number;
}

export interface Stats extends Totals {
  byPrice: Record<Price, { count: number; minutes: number }>;
  categories: CatSum[];
  /** 카테고리를 가로질러 모은 유형. 많은 것부터, 미분류는 맨 뒤. */
  types: TypeSum[];
  /** 전체 업무. 많은 것부터. */
  unitList: UnitSum[];
  /** 매핑으로 카테고리를 추정한 건수 · 추정도 못 한 건수 · 수행시간이 빈 건수. */
  guessed: number;
  noCategory: number;
  noTime: number;
  /** 유형이 없는 업무(인라인은 세지 않는다). */
  unclassified: UnitSum[];
}

/** 집계에 쓰는 바깥 자료. */
export interface StatsContext {
  types: DayRange["types"];
  templates: InlineTemplate[];
  categories: WorkCategory[];
  tasks: Pick<TaskMeta, "folder" | "category">[];
  metric: Metric;
}

interface LineCategory {
  id: string;
  name: string;
  group: string;
  price: Price | null;
  how: "set" | "guess" | "none";
}

/** 줄의 카테고리를 찾는 함수 — 정한 것, 없으면 업무 카테고리 · 템플릿으로 추정한 것. */
function categoryFinder(ctx: StatsContext): (row: RangeRow) => LineCategory {
  const taskCategory = new Map(ctx.tasks.map((t) => [t.folder, t.category]));
  return (row) => {
    const set = categoryView(row.work, ctx.categories);
    if (set) return { id: set.id, name: set.name, group: set.group, price: set.price, how: "set" };
    const tpl = row.tplId ? ctx.templates.find((t) => t.id === row.tplId) : undefined;
    const guess = tpl
      ? ctx.categories.find((c) => c.id === templateDraft(tpl, ctx.categories).categoryId)
      : row.folder
        ? mappedCategory(taskCategory.get(row.folder), ctx.categories)
        : null;
    return guess
      ? { id: guess.id, name: guess.name, group: guess.group, price: guess.price, how: "guess" }
      : { id: "", name: NO_CATEGORY_NAME, group: "", price: null, how: "none" };
  };
}

function typeKeyOf(row: RangeRow): string {
  if (row.tplId) return `tpl:${row.tplId}`;
  return row.typeId === null ? UNCLASSIFIED : `t:${row.typeId}`;
}

const minutesOf = (row: RangeRow) => row.work?.minutes ?? 0;
const daysOf = (rows: RangeRow[]) => new Set(rows.map((r) => r.day)).size;

function group<T>(items: T[], keyOf: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of items) {
    const key = keyOf(x);
    const list = out.get(key);
    if (list) list.push(x);
    else out.set(key, [x]);
  }
  return out;
}

/** 많은 것부터. 같으면 다른 지표, 그래도 같으면 이름. */
export function byAmount<T extends { count: number; minutes: number }>(metric: Metric, name: (x: T) => string) {
  const other: Metric = metric === "count" ? "minutes" : "count";
  return (a: T, b: T) => b[metric] - a[metric] || b[other] - a[other] || name(a).localeCompare(name(b), "ko");
}

function unitsOf(rows: RangeRow[], metric: Metric): UnitSum[] {
  return [...group(rows, (r) => r.unit)]
    .map(([key, list]): UnitSum => {
      // 제목은 마지막 것 — 업무 이름을 바꾸면 그 이름으로 부른다.
      const last = list[list.length - 1]!;
      return {
        key,
        title: last.title,
        folder: last.folder,
        sub: last.sub ?? null,
        tplId: last.tplId ?? null,
        entryId: last.id,
        typeKey: typeKeyOf(last),
        source: last.typeSource,
        count: list.length,
        minutes: list.reduce((n, r) => n + minutesOf(r), 0),
        days: daysOf(list),
        first: list[0]!.day,
        last: last.day,
        rows: list,
      };
    })
    .sort(byAmount(metric, (u) => u.title));
}

function typesOf(rows: RangeRow[], ctx: StatsContext): TypeSum[] {
  return [...group(rows, typeKeyOf)]
    .map(([key, list]): TypeSum => {
      const inline = key.startsWith("tpl:");
      const id = !inline && key ? Number(key.slice(2)) : null;
      const name = inline
        ? (ctx.templates.find((t) => t.id === key.slice(4))?.name ?? "지워진 인라인 템플릿")
        : (ctx.types.find((t) => t.id === id)?.name ?? UNCLASSIFIED_NAME);
      return {
        key,
        id,
        name,
        inline,
        count: list.length,
        minutes: list.reduce((n, r) => n + minutesOf(r), 0),
        days: daysOf(list),
        units: unitsOf(list, ctx.metric),
      };
    })
    .sort((a, b) => Number(!a.key) - Number(!b.key) || byAmount<TypeSum>(ctx.metric, (t) => t.name)(a, b));
}

export function totals(rows: RangeRow[]): Totals {
  return {
    count: rows.length,
    minutes: rows.reduce((n, r) => n + minutesOf(r), 0),
    units: new Set(rows.map((r) => r.unit)).size,
    days: daysOf(rows),
  };
}

export function statsOf(rows: RangeRow[], ctx: StatsContext): Stats {
  const find = categoryFinder(ctx);
  const cats = new Map(rows.map((r) => [r.id, find(r)]));
  const how = (h: LineCategory["how"]) => rows.filter((r) => cats.get(r.id)!.how === h).length;
  const byPrice: Stats["byPrice"] = { O: { count: 0, minutes: 0 }, N: { count: 0, minutes: 0 } };
  for (const r of rows) {
    const price = cats.get(r.id)!.price;
    if (!price) continue;
    byPrice[price].count++;
    byPrice[price].minutes += minutesOf(r);
  }
  const categories = [...group(rows, (r) => cats.get(r.id)!.id)]
    .map(([id, list]): CatSum => {
      const c = cats.get(list[0]!.id)!;
      return {
        id,
        name: c.name,
        group: c.group,
        price: c.price,
        count: list.length,
        minutes: list.reduce((n, r) => n + minutesOf(r), 0),
        guessed: list.filter((r) => cats.get(r.id)!.how === "guess").length,
        types: typesOf(list, ctx),
      };
    })
    .sort((a, b) => Number(!a.id) - Number(!b.id) || byAmount<CatSum>(ctx.metric, (c) => c.name)(a, b));
  const unitList = unitsOf(rows, ctx.metric);
  return {
    ...totals(rows),
    byPrice,
    categories,
    types: typesOf(rows, ctx),
    unitList,
    guessed: how("guess"),
    noCategory: how("none"),
    noTime: rows.filter((r) => !minutesOf(r)).length,
    unclassified: unitList.filter((u) => !u.tplId && u.typeKey === UNCLASSIFIED),
  };
}

export interface BucketSum extends Bucket {
  count: number;
  minutes: number;
}

export function trendOf(rows: RangeRow[], buckets: Bucket[]): BucketSum[] {
  return buckets.map((b) => {
    const list = rows.filter((r) => b.from <= r.day && r.day <= b.to);
    return { ...b, count: list.length, minutes: list.reduce((n, r) => n + minutesOf(r), 0) };
  });
}

/** 백분율(반올림). 전체가 0 이면 0. */
export function share(part: number, whole: number): number {
  return whole ? Math.round((part / whole) * 100) : 0;
}

/** 유형의 증감 — 이번과 직전의 차이가 큰 것부터. 미분류는 뺀다. */
export function typeChanges(now: TypeSum[], before: TypeSum[], metric: Metric): { name: string; now: number; before: number }[] {
  const keys = new Map([...before, ...now].filter((t) => t.key).map((t) => [t.key, t.name]));
  const at = (list: TypeSum[], key: string) => list.find((t) => t.key === key)?.[metric] ?? 0;
  return [...keys]
    .map(([key, name]) => ({ name, now: at(now, key), before: at(before, key) }))
    .filter((c) => c.now !== c.before)
    .sort((a, b) => Math.abs(b.now - b.before) - Math.abs(a.now - a.before) || a.name.localeCompare(b.name, "ko"));
}
