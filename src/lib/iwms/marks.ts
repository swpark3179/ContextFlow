import type { DayEntry } from "../daylog";
import { groupInline, leadMap, type GroupedEntry, type InlineTemplate } from "../inline";
import type { IwmsMark, IwmsPush, Price } from "./types";

/**
 * 오늘의 한일 팝업의 i-WMS 표시 — 순수 함수.
 *
 * 줄마다 고른 대가 구분(`IwmsMark`)과 이미 i-WMS 에 넣은 행(`IwmsPush`)을 줄 id 로 묶는다.
 */

export function markMap(marks: IwmsMark[]): Map<number, Price> {
  return new Map(marks.map((m) => [m.entryId, m.price]));
}

/** 되돌리지 않은 입력을 줄 id 별로. */
export function pushesByEntry(pushes: IwmsPush[]): Map<number, IwmsPush[]> {
  const out = new Map<number, IwmsPush[]>();
  for (const p of pushes) {
    if (p.undoneAt || p.entryId === null) continue;
    out.set(p.entryId, [...(out.get(p.entryId) ?? []), p]);
  }
  return out;
}

export interface Target {
  entry: DayEntry;
  price: Price;
  /** 이미 넣은 행(되돌리지 않은 것). 있으면 검토 화면이 기본으로 빼 둔다. */
  pushed: IwmsPush[];
  /**
   * 같은 날 같은 인라인 템플릿이 둘 이상인 줄 — 검토 화면이 [나누기] · [묶기] 를 단다. `split` 이면 줄마다 넣는 중,
   * 아니면 한 행으로 묶은 것(`entry.members`).
   */
  group?: { tplId: string; name: string; count: number; split: boolean };
  /**
   * 지금과 다른 모양으로 이미 넣었다 — `group` 은 묶음 행으로(이 줄은 나눈 뒤라 자기 이력이 없다), `split` 은 줄마다
   * (묶은 행의 구성원 줄에 이력이 있다). 두 번 들어가지 않게 기본으로 빼고 사유를 보인다.
   */
  pushedAs?: "group" | "split";
}

/** 대가 구분을 고른 줄 — 팝업의 순서(최근 먼저) 그대로. */
export function targetsOf(entries: DayEntry[], marks: IwmsMark[], pushes: IwmsPush[]): Target[] {
  const m = markMap(marks);
  const p = pushesByEntry(pushes);
  return entries.flatMap((entry) => {
    const price = m.get(entry.id);
    return price ? [{ entry, price, pushed: p.get(entry.id) ?? [] }] : [];
  });
}

/**
 * i-WMS 행 단위의 대상 — 인라인 템플릿은 `split` 에 든 것만 줄마다, 나머지는 같은 날 한 행으로 묶는다(`groupInline`).
 *
 * * 대가 구분 — 나눈 줄에 자기 표시가 없으면 묶었을 때의 대표 줄(가장 먼저 남긴 줄) 표시를 물려받는다. 묶은 행은 대표 줄의
 *   표시, 없으면 구성원 줄에 남은 표시(나눠 둔 동안 고른 것)를 쓴다.
 * * 입력 이력 — 묶은 행은 구성원 줄의 이력까지 모은다(`pushedAs: "split"`). 나눈 줄은 자기 이력, 없는데 대표 줄이 묶음으로
 *   이미 들어갔으면 그 이력(`pushedAs: "group"`) — 어느 쪽이든 같은 일이 두 번 들어가지 않게 기본으로 빠진다.
 */
export function targetsFor(
  entries: DayEntry[],
  templates: InlineTemplate[],
  split: ReadonlySet<string>,
  marks: IwmsMark[],
  pushes: IwmsPush[],
): Target[] {
  const m = markMap(marks);
  const p = pushesByEntry(pushes);
  const lead = leadMap(entries, templates);
  const count = new Map<string, number>();
  for (const e of entries) {
    if (e.tplId && templates.some((t) => t.id === e.tplId)) count.set(e.tplId, (count.get(e.tplId) ?? 0) + 1);
  }
  return groupInline(entries, templates, split).flatMap((entry): Target[] => {
    const members = (entry as GroupedEntry).members;
    const n = entry.tplId ? (count.get(entry.tplId) ?? 0) : 0;
    const multi = n >= 2;
    const leadId = lead.get(entry.id) ?? entry.id;
    const price = members
      ? (m.get(entry.id) ?? members.map((id) => m.get(id)).find((x): x is Price => !!x))
      : (m.get(entry.id) ?? (multi ? m.get(leadId) : undefined));
    if (!price) return [];
    const own = p.get(entry.id) ?? [];
    let pushed = own;
    let pushedAs: Target["pushedAs"];
    if (members) {
      const others = members.filter((id) => id !== entry.id).flatMap((id) => p.get(id) ?? []);
      if (others.length) {
        pushed = [...own, ...others];
        pushedAs = "split";
      }
    } else if (multi && leadId !== entry.id && !own.length) {
      const byGroup = p.get(leadId) ?? [];
      if (byGroup.length) {
        pushed = byGroup;
        pushedAs = "group";
      }
    }
    const tpl = multi ? templates.find((t) => t.id === entry.tplId) : undefined;
    return [
      {
        entry,
        price,
        pushed,
        ...(pushedAs ? { pushedAs } : {}),
        ...(tpl ? { group: { tplId: tpl.id, name: tpl.name, count: n, split: split.has(tpl.id) } } : {}),
      },
    ];
  });
}

/** 낙관적 갱신 없이 커맨드가 성공한 뒤 목록에 반영한다. */
export function withMark(marks: IwmsMark[], entryId: number, price: Price | null): IwmsMark[] {
  const rest = marks.filter((m) => m.entryId !== entryId);
  return price ? [...rest, { entryId, price }] : rest;
}
