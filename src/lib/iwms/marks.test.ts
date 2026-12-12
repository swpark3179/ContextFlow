import { describe, expect, it } from "vitest";
import type { DayEntry } from "../daylog";
import { pushesByEntry, targetsFor, targetsOf, withMark } from "./marks";
import type { IwmsPush } from "./types";

const entry = (id: number, title = `e${id}`): DayEntry => ({
  id,
  day: "2026-10-02",
  folder: null,
  title,
  body: "",
  at: "09:00",
});

const push = (id: number, entryId: number | null, undoneAt: string | null = null): IwmsPush => ({
  id,
  commitId: "c",
  entryId,
  day: "2026-10-02",
  title: "t",
  ciKey: "A",
  ciName: "공통",
  wbsid: "w",
  task: "task",
  price: "O",
  minutes: 30,
  note: "n",
  pushedAt: "2026-10-04 09:00",
  undoneAt,
});

describe("i-WMS 표시", () => {
  it("고른 줄만 팝업 순서로, 이미 넣은 행과 함께", () => {
    const entries = [entry(3), entry(2), entry(1)];
    const t = targetsOf(
      entries,
      [
        { entryId: 1, price: "N" },
        { entryId: 3, price: "O" },
        { entryId: 99, price: "O" },
      ],
      [push(10, 3), push(11, 3, "2026-10-04 10:00"), push(12, null)],
    );
    expect(t.map((x) => [x.entry.id, x.price, x.pushed.map((p) => p.id)])).toEqual([
      [3, "O", [10]],
      [1, "N", []],
    ]);
  });

  it("되돌린 것 · 줄이 없는 것은 배지에 들지 않는다", () => {
    const m = pushesByEntry([push(1, 5), push(2, 5, "x"), push(3, null)]);
    expect([...m.keys()]).toEqual([5]);
    expect(m.get(5)?.map((p) => p.id)).toEqual([1]);
  });

  it("선택을 바꾸고 지운다", () => {
    let marks = withMark([], 1, "O");
    marks = withMark(marks, 1, "N");
    marks = withMark(marks, 2, "O");
    expect(marks).toEqual([
      { entryId: 1, price: "N" },
      { entryId: 2, price: "O" },
    ]);
    expect(withMark(marks, 1, null)).toEqual([{ entryId: 2, price: "O" }]);
  });
});

describe("i-WMS 대상 — 인라인 템플릿 묶기 · 나누기", () => {
  const tpl = (id: string, name: string) => ({ id, name, pattern: name, category: null, iwmsKey: null, minutes: 10, archived: false, sort: 0 });
  const ts = [tpl("t", "DNS 매핑")];
  const inl = (id: number) => ({ ...entry(id, `DNS ${id}`), tplId: "t" });
  const es = [inl(9), entry(8, "회의"), inl(5), inl(7)];

  it("묶으면 대표 줄 하나 — 구성원 줄의 표시 · 이력을 모은다", () => {
    const t = targetsFor(es, ts, new Set(), [{ entryId: 7, price: "O" }, { entryId: 8, price: "N" }], [push(1, 9)]);
    expect(t.map((x) => x.entry.id)).toEqual([5, 8]);
    expect(t[0]).toMatchObject({ price: "O", pushedAs: "split", group: { tplId: "t", count: 3, split: false } });
    expect(t[0]!.pushed.map((p) => p.id)).toEqual([1]);
    expect(t[1]!.group).toBeUndefined();
  });

  it("나누면 줄마다 — 대표 줄의 표시를 물려받고, 묶음으로 넣은 이력이 있으면 빠지게 표시한다", () => {
    const t = targetsFor(es, ts, new Set(["t"]), [{ entryId: 5, price: "O" }, { entryId: 9, price: "N" }], [push(1, 5)]);
    expect(t.map((x) => [x.entry.id, x.price])).toEqual([
      [9, "N"],
      [5, "O"],
      [7, "O"],
    ]);
    expect(t.find((x) => x.entry.id === 7)).toMatchObject({ pushedAs: "group", group: { split: true, count: 3 } });
    expect(t.find((x) => x.entry.id === 5)!.pushedAs).toBeUndefined();
    expect(t.find((x) => x.entry.id === 5)!.pushed).toHaveLength(1);
  });

  it("한 건뿐인 템플릿은 묶음 표시가 없다", () => {
    const t = targetsFor([inl(1)], ts, new Set(), [{ entryId: 1, price: "O" }], []);
    expect(t[0]!.group).toBeUndefined();
  });
});
