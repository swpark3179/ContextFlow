/**
 * 업무 리포트의 기간 — 주 · 월 · 연(순수 함수).
 *
 * 날짜는 `YYYY-MM-DD` 문자열이고 계산은 UTC 자정으로 한다 — 하루를 더하고 빼는 일에 시간대가 끼어들지 않게.
 * 주는 월요일에 시작한다(`inline.ts` 의 `statsOf` 와 같다). 주 번호는 ISO 8601 이라, 연말의 주는 다음 해의 1주일
 * 수 있고 연초의 주는 지난해의 53주일 수 있다.
 */

export type PeriodKind = "week" | "month" | "year";

export const PERIOD_LABEL: Record<PeriodKind, string> = { week: "주간", month: "월간", year: "연간" };

export interface Period {
  kind: PeriodKind;
  /** `2026-W53` · `2026-12` · `2026`. */
  key: string;
  from: string;
  to: string;
}

/** 추이의 한 칸. */
export interface Bucket {
  key: string;
  label: string;
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const WEEKDAY = ["월", "화", "수", "목", "금", "토", "일"];

const num = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const str = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, "0");

export function addDays(day: string, by: number): string {
  return str(num(day) + by);
}

/** 양끝을 포함한 날 수. */
export function spanDays(from: string, to: string): number {
  return num(to) - num(from) + 1;
}

/** 월=0 … 일=6. */
function weekday(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** ISO 주의 연도와 번호 — 그 주의 목요일이 속한 해가 연도다. */
export function isoWeek(day: string): { year: number; week: number } {
  const thursday = addDays(day, 3 - weekday(day));
  const year = Number(thursday.slice(0, 4));
  return { year, week: Math.floor((num(thursday) - num(`${year}-01-01`)) / 7) + 1 };
}

function lastOfMonth(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** 그 날이 속한 기간. */
export function periodOf(kind: PeriodKind, day: string): Period {
  const y = day.slice(0, 4);
  if (kind === "year") return { kind, key: y, from: `${y}-01-01`, to: `${y}-12-31` };
  if (kind === "month") {
    const m = day.slice(5, 7);
    return { kind, key: `${y}-${m}`, from: `${y}-${m}-01`, to: lastOfMonth(Number(y), Number(m)) };
  }
  const from = addDays(day, -weekday(day));
  const { year, week } = isoWeek(day);
  return { kind, key: `${year}-W${pad(week)}`, from, to: addDays(from, 6) };
}

/** 앞(-1) · 뒤(+1) 기간. */
export function shiftPeriod(p: Period, by: -1 | 1): Period {
  return periodOf(p.kind, by < 0 ? addDays(p.from, -1) : addDays(p.to, 1));
}

const md = (day: string) => `${Number(day.slice(5, 7))}.${Number(day.slice(8, 10))}`;

/** `2026년 53주` · `2026년 12월` · `2026년`. */
export function periodLabel(p: Period): string {
  if (p.kind === "year") return `${p.key}년`;
  if (p.kind === "month") return `${p.key.slice(0, 4)}년 ${Number(p.key.slice(5))}월`;
  return `${p.key.slice(0, 4)}년 ${Number(p.key.slice(6))}주`;
}

/** `12.28 ~ 1.3`. */
export function rangeLabel(from: string, to: string): string {
  return from === to ? md(from) : `${md(from)} ~ ${md(to)}`;
}

/** 저장할 파일 이름(확장자 빼고) — `2026-W53 주간`. */
export function periodStem(p: Period): string {
  return `${p.key} ${PERIOD_LABEL[p.kind]}`;
}

/** 오늘이 이 기간 안이고 아직 끝나지 않았는가. */
export function ongoing(p: Period, today: string): boolean {
  return p.from <= today && today < p.to;
}

/**
 * 견줄 직전 기간. 기간이 진행 중이면 직전 기간도 **같은 날 수만큼만** 본다 — 12월 10일에 11월 전체와 견주면 늘 줄어든
 * 것으로 보인다.
 */
export function previousRange(p: Period, today: string): { from: string; to: string; partial: boolean; label: string } {
  const prev = shiftPeriod(p, -1);
  const base = { week: "지난주", month: "지난달", year: "지난해" }[p.kind];
  if (!ongoing(p, today)) return { from: prev.from, to: prev.to, partial: false, label: base };
  const cut = addDays(prev.from, spanDays(p.from, today) - 1);
  return { from: prev.from, to: cut < prev.to ? cut : prev.to, partial: true, label: `${base} 같은 기간` };
}

/** 추이의 칸 — 주는 날마다, 달은 주마다(달 안에서 자른다), 해는 달마다. */
export function bucketsOf(p: Period): Bucket[] {
  if (p.kind === "week") {
    return WEEKDAY.map((w, i) => {
      const day = addDays(p.from, i);
      return { key: day, label: `${w} ${md(day)}`, from: day, to: day };
    });
  }
  if (p.kind === "year") {
    return Array.from({ length: 12 }, (_, i) => {
      const m = periodOf("month", `${p.key}-${pad(i + 1)}-01`);
      return { key: m.key, label: `${i + 1}월`, from: m.from, to: m.to };
    });
  }
  const out: Bucket[] = [];
  for (let from = p.from; from <= p.to; ) {
    const end = addDays(from, 6 - weekday(from));
    const to = end < p.to ? end : p.to;
    out.push({ key: from, label: rangeLabel(from, to), from, to });
    from = addDays(to, 1);
  }
  return out;
}
