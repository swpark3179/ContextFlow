import { describe, expect, it } from "vitest";
import {
  categoryGroups,
  categoryView,
  draftOf,
  fmtMinutes,
  isDecided,
  mappedCategory,
  moveCategory,
  templateDraft,
  totalsOf,
  workLabel,
  workOf,
  type DayWork,
  type WorkCategory,
} from "./worklog";

const cat = (id: string, patch: Partial<WorkCategory> = {}): WorkCategory => ({
  id,
  group: "",
  name: id,
  price: "O",
  hint: "",
  mapFrom: [],
  ...patch,
});
const work = (categoryId: string | null, minutes: number | null, patch: Partial<DayWork> = {}): DayWork => ({
  categoryId,
  categoryName: categoryId ? `옛 ${categoryId}` : "",
  price: categoryId ? "O" : null,
  minutes,
  ...patch,
});

describe("workOf", () => {
  const cats = [cat("a", { name: "운영", price: "N" })];

  it("카테고리의 이름 · 대가 구분을 함께 담고, 하나만 정해도 남긴다", () => {
    expect(workOf({ categoryId: "a", minutes: 90 }, cats)).toEqual({ categoryId: "a", categoryName: "운영", price: "N", minutes: 90 });
    expect(workOf({ categoryId: "a", minutes: null }, cats)).toMatchObject({ categoryId: "a", minutes: null });
    expect(workOf({ categoryId: null, minutes: 30 }, cats)).toEqual({ categoryId: null, categoryName: "", price: null, minutes: 30 });
  });

  it("둘 다 비었으면 미정(null) · 0분은 정하지 않은 것 · 하루를 넘지 않는다", () => {
    expect(workOf({ categoryId: null, minutes: null }, cats)).toBeNull();
    expect(workOf({ categoryId: null, minutes: 0 }, cats)).toBeNull();
    expect(workOf({ categoryId: null, minutes: 9999 }, cats)?.minutes).toBe(1440);
  });

  it("지워진 카테고리를 둔 채 시간만 고치면 저장해 둔 이름을 지킨다", () => {
    const prev = work("gone", 30);
    expect(workOf({ categoryId: "gone", minutes: 60 }, cats, prev)).toEqual({ ...prev, minutes: 60 });
    // 저장된 적 없는 모르는 id 는 버린다.
    expect(workOf({ categoryId: "gone", minutes: 60 }, cats)).toMatchObject({ categoryId: null, minutes: 60 });
    expect(workOf({ categoryId: "gone", minutes: null }, cats)).toBeNull();
  });
});

describe("mappedCategory", () => {
  const cats = [cat("wide", { mapFrom: ["프로젝트"] }), cat("deep", { mapFrom: ["프로젝트/S-PCS-Plus"] }), cat("same", { mapFrom: ["프로젝트"] })];

  it("하위까지 품고, 가장 깊은 매핑이 이기며, 깊이가 같으면 앞의 것", () => {
    expect(mappedCategory("프로젝트/S-PCS-Plus/배포", cats)?.id).toBe("deep");
    expect(mappedCategory("프로젝트/다른 것", cats)?.id).toBe("wide");
  });

  it("없는 카테고리 · 미분류 · 이름만 비슷한 것은 고르지 않는다", () => {
    expect(mappedCategory("프로젝트2", cats)).toBeNull();
    expect(mappedCategory(null, cats)).toBeNull();
    expect(mappedCategory("프로젝트", [cat("x", { mapFrom: [""] })])).toBeNull();
  });
});

describe("templateDraft", () => {
  const cats = [cat("pin"), cat("map", { mapFrom: ["인프라"] })];
  const tpl = (patch: object) => ({ category: "인프라/DNS", workCategory: null, minutes: 10, ...patch });

  it("고정한 카테고리 → 템플릿 카테고리의 매핑 → 미정, 분은 건당 분", () => {
    expect(templateDraft(tpl({ workCategory: "pin" }), cats)).toEqual({ categoryId: "pin", minutes: 10 });
    expect(templateDraft(tpl({}), cats)).toEqual({ categoryId: "map", minutes: 10 });
    expect(templateDraft(tpl({ workCategory: "지워짐" }), cats).categoryId).toBe("map");
    expect(templateDraft(tpl({ category: null, minutes: 0 }), cats)).toEqual({ categoryId: null, minutes: null });
  });
});

describe("표시", () => {
  const cats = [cat("a", { name: "새 이름", group: "운영", price: "N" })];

  it("이름 · 대가 구분은 지금 설정을 따르고, 지워진 카테고리는 저장해 둔 이름", () => {
    expect(categoryView(work("a", 30), cats)).toMatchObject({ name: "새 이름", price: "N", gone: false });
    expect(categoryView(work("b", 30), cats)).toMatchObject({ name: "옛 b", price: "O", gone: true });
    expect(categoryView(null, cats)).toBeNull();
  });

  it("칩의 글", () => {
    expect(workLabel(work("a", 90), cats)).toBe("새 이름 · 1시간 30분");
    expect(workLabel(work("a", null), cats)).toBe("새 이름 · 시간 미정");
    expect(workLabel(work(null, 30), cats)).toBe("카테고리 미정 · 30분");
    expect(workLabel(null, cats)).toBe("미정");
    expect([fmtMinutes(45), fmtMinutes(60), fmtMinutes(125)]).toEqual(["45분", "1시간", "2시간 5분"]);
  });

  it("정했는가 · 고르는 중인 값", () => {
    expect([isDecided(work("a", 30)), isDecided(work("a", null)), isDecided(work(null, 30)), isDecided(undefined)]).toEqual([true, false, false, false]);
    expect(draftOf(work("a", 30))).toEqual({ categoryId: "a", minutes: 30 });
    expect(draftOf(null)).toEqual({ categoryId: null, minutes: null });
  });
});

describe("totalsOf", () => {
  it("하루 합계 · 대가별 · 카테고리별 · 미정 건수", () => {
    const cats = [cat("a", { name: "운영" }), cat("b", { name: "개발", price: "N" })];
    const t = totalsOf(
      [{ work: work("a", 30) }, { work: work("b", 120) }, { work: work("a", 60) }, { work: work(null, 15) }, { work: work("b", null) }, { work: null }, {}],
      cats,
    );
    expect(t.minutes).toBe(225);
    expect(t.byPrice).toEqual({ O: 90, N: 120 });
    expect(t.byCategory.map((c) => [c.name, c.minutes, c.count])).toEqual([
      ["개발", 120, 2],
      ["운영", 90, 2],
      ["카테고리 미정", 15, 1],
    ]);
    expect(t.pending).toBe(4);
  });
});

describe("목록", () => {
  const cats = [cat("a", { group: "운영" }), cat("b", { price: "N" }), cat("c", { group: "운영" }), cat("d")];

  it("대가 구분 · 묶음마다 모은다", () => {
    expect(categoryGroups(cats).map((g) => [g.label, g.items.map((c) => c.id)])).toEqual([
      ["대가포함 — 운영", ["a", "c"]],
      ["대가포함", ["d"]],
      ["대가미포함", ["b"]],
    ]);
  });

  it("한 칸 옮기기 — 끝에서는 그대로", () => {
    expect(moveCategory(cats, "b", -1).map((c) => c.id)).toEqual(["b", "a", "c", "d"]);
    expect(moveCategory(cats, "a", -1)).toBe(cats);
    expect(moveCategory(cats, "d", 1)).toBe(cats);
    expect(moveCategory(cats, "없음", 1)).toBe(cats);
  });
});
