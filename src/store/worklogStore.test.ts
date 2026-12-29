/** 업무량 카테고리 스토어 — 저장 순서 · 실패 되돌림 · 줄에 적기 · 인라인 기록의 기본값. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const DAY = "2026-12-07";
const calls: { cmd: string; args: Record<string, any> }[] = [];
let onDisk: unknown[] = [];
let fail: Record<string, boolean> = {};
let holds: (() => void)[] | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, any> = {}) => {
    calls.push({ cmd, args });
    if (fail[cmd]) throw { kind: "io", message: "실패" };
    switch (cmd) {
      case "get_work_settings":
        return { categories: onDisk };
      case "save_work_settings":
        if (holds) await new Promise<void>((r) => holds!.push(r));
        onDisk = args.settings.categories;
        return { categories: onDisk };
      case "set_day_work":
        return { id: args.entryId, day: DAY, folder: null, title: "줄", body: "", at: "10:00", work: args.work };
      case "record_inline":
        return { id: 21, day: DAY, folder: null, title: args.title, body: "", at: "10:00", tplId: args.tplId, vals: args.vals, work: null };
      case "inline_counts":
        return [];
      default:
        return undefined;
    }
  },
}));
vi.stubGlobal("window", { setTimeout, clearTimeout });

const { useStore, DEFAULT_SETTINGS } = await import("./useStore");
const { useInline } = await import("./inlineStore");
const { useWorklog } = await import("./worklogStore");

const cat = (id: string, patch = {}) => ({ id, group: "", name: id, price: "O" as const, hint: "", mapFrom: [] as string[], ...patch });
const TPL = { id: "t", name: "DNS", pattern: "DNS {도메인}", category: "인프라", workCategory: null as string | null, minutes: 10, archived: false, sort: 0 };
const ids = () => useWorklog.getState().categories.map((c) => c.id);
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls.length = 0;
  onDisk = [cat("a"), cat("b", { mapFrom: ["인프라"] })];
  fail = {};
  holds = null;
  useWorklog.setState({ categories: [], loaded: false, error: "" });
  useStore.setState({ settings: { ...DEFAULT_SETTINGS, vault: "/v" }, dayLog: { day: DAY, entries: [] }, toasts: [] });
  useInline.setState({ templates: [TPL], counts: [], vault: "/v" });
});

describe("카테고리 저장", () => {
  it("읽지 못했으면 저장하지 않는다 — 있던 목록을 빈 목록으로 덮지 않게", async () => {
    fail.get_work_settings = true;
    expect(await useWorklog.getState().update((l) => [...l, cat("c")])).toBe(false);
    expect(calls.some((c) => c.cmd === "save_work_settings")).toBe(false);
    expect(useWorklog.getState().error).toBe("실패");
  });

  it("잇달아 고치면 순서대로 저장하고, 앞 저장의 답이 뒤의 고침을 덮지 않는다", async () => {
    await useWorklog.getState().load();
    holds = [];
    const one = useWorklog.getState().update((l) => [...l, cat("c")]);
    const two = useWorklog.getState().update((l) => l.filter((x) => x.id !== "a"));
    await flush();
    expect(ids()).toEqual(["b", "c"]);
    expect(holds).toHaveLength(1); // 두 번째는 첫 저장이 끝난 뒤에 나간다.
    holds.shift()!();
    await one;
    expect(ids()).toEqual(["b", "c"]);
    await flush();
    holds.shift()!();
    expect(await two).toBe(true);
    expect((onDisk as { id: string }[]).map((c) => c.id)).toEqual(["b", "c"]);
  });

  it("실패하면 디스크의 목록으로 되돌리고 알린다", async () => {
    await useWorklog.getState().load();
    fail.save_work_settings = true;
    expect(await useWorklog.getState().update((l) => l.slice(1))).toBe(false);
    expect(ids()).toEqual(["a", "b"]);
    expect(useStore.getState().toasts).toHaveLength(1);
  });
});

describe("줄에 적기", () => {
  it("도크의 같은 줄도 바꾼다 · 실패는 알리고 null", async () => {
    useStore.setState({ dayLog: { day: DAY, entries: [{ id: 5, day: DAY, folder: null, title: "줄", body: "", at: "10:00" }] } });
    const work = { categoryId: "a", categoryName: "a", price: "O" as const, minutes: 30 };
    expect((await useWorklog.getState().setWork(5, work))?.work).toEqual(work);
    expect(useStore.getState().dayLog.entries[0]!.work).toEqual(work);
    fail.set_day_work = true;
    expect(await useWorklog.getState().setWork(5, null)).toBeNull();
    expect(useStore.getState().dayLog.entries[0]!.work).toEqual(work);
    expect(useStore.getState().toasts).toHaveLength(1);
  });
});

describe("인라인 기록의 카테고리 · 수행시간", () => {
  const sent = () => calls.filter((c) => c.cmd === "set_day_work").map((c) => c.args);

  it("고르지 않으면 템플릿의 기본값 — 카테고리 매핑과 건당 분", async () => {
    const row = await useInline.getState().record("t", { 도메인: "a.com" });
    expect(sent()).toEqual([{ entryId: 21, work: { categoryId: "b", categoryName: "b", price: "O", minutes: 10 } }]);
    expect(row?.work?.minutes).toBe(10);
  });

  it("고른 값이 이긴다 · [나중에 정하기] 는 아무것도 적지 않는다", async () => {
    await useInline.getState().record("t", { 도메인: "a.com" }, { work: { categoryId: "a", minutes: 45 } });
    expect(sent()[0]).toMatchObject({ work: { categoryId: "a", minutes: 45 } });
    calls.length = 0;
    await useInline.getState().record("t", { 도메인: "a.com" }, { work: { categoryId: null, minutes: null } });
    expect(sent()).toEqual([]);
  });

  it("카테고리를 못 적어도 기록은 남는다", async () => {
    fail.set_day_work = true;
    expect((await useInline.getState().record("t", { 도메인: "a.com" }))?.id).toBe(21);
  });
});
