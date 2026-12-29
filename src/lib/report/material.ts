/**
 * 보고서의 재료 — 기간의 기록을 집계로 묶고(`reportData`), 근거로 실을 업무의 내용을 모은다(`detailLoader`).
 *
 * 내용은 완료해 위키에 반영한 업무면 **위키의 소스 페이지**에서 읽는다 — 업무 폴더 전체를 이미 요약해 둔 글이다.
 * 아직이면 `index.md` 의 개요를 읽는다. 서브업무면 그 노트를, 그리고 어느 쪽이든 오늘의 한일에 적어 둔 내용을 함께
 * 싣는다. 읽지 못한 것은 건너뛴다 — 지운 업무도 기록은 남아 있다.
 */
import * as api from "../api";
import { overviewOf } from "../assist/overview";
import { label } from "../category";
import { statusOf } from "../design";
import { joinPath } from "../format";
import { splitFrontmatter } from "../markdown";
import type { ClassifyUnit } from "./classify";
import { bucketsOf, previousRange, type Period } from "./period";
import type { ReportData, ReportWork } from "./render";
import { statsOf, trendOf, UNCLASSIFIED_NAME, type Stats, type StatsContext, type UnitSum } from "./stats";

const SOURCE_CAP = 1_600;
const SUB_CAP = 900;
const NOTE_LINES = 12;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 날마다 적어 둔 내용 — `12-03 원인은 락 경합`. 같은 글은 한 번만. */
export function notesOf(unit: UnitSum): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of unit.rows) {
    const body = r.body.trim();
    if (!body || seen.has(body)) continue;
    seen.add(body);
    out.push(`${r.day.slice(5)} ${body}`);
  }
  // 뒤의 것이 결과에 가깝다.
  return out.slice(-NOTE_LINES).join("\n");
}

/** 업무마다 가장 많이 고른 카테고리의 이름. 날마다 다르게 골랐을 수 있다. */
function mainCategory(stats: Stats): Map<string, string> {
  const best = new Map<string, { name: string; count: number }>();
  for (const c of stats.categories) {
    for (const u of c.types.flatMap((t) => t.units)) {
      if (u.count > (best.get(u.key)?.count ?? 0)) best.set(u.key, { name: c.name, count: u.count });
    }
  }
  return new Map([...best].map(([key, v]) => [key, v.name]));
}

/** 보고서가 번호(`W1`…)로 가리킬 업무. 인라인은 반복 업무 표에 따로 있어 뺀다. */
export function worksOf(stats: Stats, tasks: Pick<api.TaskMeta, "folder" | "status">[]): ReportWork[] {
  const category = mainCategory(stats);
  const typeName = new Map(stats.types.map((t) => [t.key, t.name]));
  const status = new Map(tasks.map((t) => [t.folder, statusOf(t.status).label]));
  return stats.unitList
    .filter((u) => !u.tplId)
    .map((unit, i) => ({
      ref: `W${i + 1}`,
      unit,
      category: category.get(unit.key) ?? "",
      type: typeName.get(unit.typeKey) ?? UNCLASSIFIED_NAME,
      status: (unit.folder && status.get(unit.folder)) || null,
      note: notesOf(unit),
    }));
}

/** 직전 기간까지 읽어 온 기록(`range`)으로 화면과 보고서가 쓸 집계를 만든다. */
export function reportData(o: {
  period: Period;
  today: string;
  range: api.DayRange;
  ctx: Omit<StatsContext, "types" | "tasks"> & { tasks: api.TaskMeta[] };
}): ReportData {
  const { period, today, range } = o;
  const ctx = { ...o.ctx, types: range.types };
  const rowsIn = (from: string, to: string) => range.rows.filter((r) => from <= r.day && r.day <= to);
  const rows = rowsIn(period.from, period.to);
  const stats = statsOf(rows, ctx);
  const before = previousRange(period, today);
  const prevRows = rowsIn(before.from, before.to);
  return {
    period,
    today,
    metric: ctx.metric,
    stats,
    trend: trendOf(rows, bucketsOf(period)),
    prev: prevRows.length ? { label: before.label, stats: statsOf(prevRows, ctx) } : null,
    works: worksOf(stats, o.ctx.tasks),
  };
}

/** 유형을 물을 업무 — 두 카테고리(업무량 · 업무)와 적어 둔 내용을 곁들인다. */
export function unitsToClassify(data: ReportData, tasks: Pick<api.TaskMeta, "folder" | "category">[]): ClassifyUnit[] {
  const works = new Map(data.works.map((w) => [w.unit.key, w]));
  return data.stats.unclassified.map((u) => {
    const own = tasks.find((t) => t.folder === u.folder)?.category;
    const w = works.get(u.key);
    return {
      entryId: u.entryId,
      title: u.title,
      category: [w?.category, own ? label(own) : ""].filter(Boolean).join(" / "),
      body: w?.note ?? "",
    };
  });
}

export function detailLoader(root: string, tasks: api.TaskMeta[]): (w: ReportWork) => Promise<string> {
  let pages: Promise<api.WikiPageMeta[]> | null = null;
  const wiki = () => (pages ??= api.wikiStatus(root, 0).then((s) => s.pages, () => []));
  return async ({ unit, note }) => {
    const out = note ? [`오늘의 한일에 적은 내용:\n${note}`] : [];
    const task = unit.folder ? tasks.find((t) => t.folder === unit.folder) : undefined;
    if (!task) return out.join("\n\n");
    if (unit.sub && /\.md$/i.test(unit.sub)) {
      const text = await api.readTextFile(joinPath(task.folder, unit.sub)).catch(() => "");
      if (text) out.push(`서브업무 노트:\n${clip(splitFrontmatter(text).body.trim(), SUB_CAP)}`);
    }
    const page = (await wiki()).find((p) => p.kind === "source" && p.taskId === task.id);
    const source = page ? await api.wikiReadPages(root, [page.path]).then((r) => r[0]?.content ?? "", () => "") : "";
    if (source) out.push(`업무 요약:\n${clip(splitFrontmatter(source).body.trim(), SOURCE_CAP)}`);
    else {
      const text = await api.readTextFile(task.indexPath).then((t) => overviewOf(t, SOURCE_CAP), () => "");
      if (text) out.push(`업무 개요:\n${text}`);
    }
    return out.join("\n\n");
  };
}
