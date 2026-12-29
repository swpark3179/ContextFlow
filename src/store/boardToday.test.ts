/**
 * 업무 보드에서 오늘의 한일로 — 메모 한 줄(`recordTodayLine`)과 인라인 템플릿 카드의 [상세 입력](`useInline.record`
 * 에 본문) · [상세 수정](`useInline.edit`). 기록은 `today.db` 줄이라 커맨드 호출로 본다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

const calls: Call[] = [];
const DAY = "2026-12-07";
let editFails: { kind: string; message: string } | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "note_day_entry":
        return {
          id: args.sub ? 12 : 11,
          day: DAY,
          folder: args.folder ?? null,
          sub: args.sub ?? null,
          title: args.title,
          body: args.body ?? "",
          at: "10:00",
        };
      case "record_inline":
        return { id: 21, day: DAY, folder: null, title: args.title, body: args.body ?? "", at: "10:00", tplId: args.tplId, vals: args.vals };
      case "edit_inline_entry":
        if (editFails) throw editFails;
        return { id: args.id, day: DAY, folder: null, title: args.title, body: args.body, at: "09:00", tplId: "tpl-1", vals: args.vals };
      case "inline_counts":
      case "inline_templates":
      case "day_entries":
        return [];
      default:
        return undefined;
    }
  },
}));

vi.stubGlobal("window", { setTimeout, clearTimeout });

const { useStore, DEFAULT_SETTINGS } = await import("./useStore");
const { useInline } = await import("./inlineStore");

const TPL = {
  id: "tpl-1",
  name: "DNS 매핑",
  pattern: "DNS 서버에 {도메인} 을 {IP:ip} 에 맵핑",
  category: null,
  workCategory: null,
  minutes: 10,
  archived: false,
  sort: 0,
};

beforeEach(() => {
  calls.length = 0;
  editFails = null;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0));
  useStore.setState({ settings: { ...DEFAULT_SETTINGS, vault: "/v" }, dayLog: { day: DAY, entries: [] }, toasts: [] });
  useInline.setState({ templates: [TPL], counts: [], vault: "/v" });
});

describe("메모 → 오늘의 한일 한 줄", () => {
  it("자유 항목(folder 없음)으로 제목 · 내용을 남기고 그 줄을 돌려준다 · 도크 맨 위에", async () => {
    const row = await useStore.getState().recordTodayLine(" 장애 공유 ", "- 원인: DNS\n");
    expect(row?.id).toBe(11);
    expect(calls.find((c) => c.cmd === "note_day_entry")?.args).toMatchObject({
      day: DAY,
      folder: null,
      title: "장애 공유",
      body: "- 원인: DNS",
    });
    expect(useStore.getState().dayLog.entries.map((e) => e.id)).toEqual([11]);
  });

  it("내용이 없으면 본문을 건드리지 않는다(null) · 빈 제목은 남기지 않는다", async () => {
    await useStore.getState().recordTodayLine("회의");
    expect(calls.find((c) => c.cmd === "note_day_entry")?.args.body).toBeNull();
    calls.length = 0;
    expect(await useStore.getState().recordTodayLine("   ")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("보드의 [오늘의 한일로 등록]", () => {
  it("업무 줄과 서브업무 줄 — 서브업무는 부모 업무 폴더에 연결되고 따로 한 줄 · 본문은 건드리지 않는다", async () => {
    const task = await useStore.getState().registerToday("/v/Tasks/a", "a");
    const sub = await useStore.getState().registerToday("/v/Tasks/a", "a › 설계", "설계.md");
    expect(calls.filter((c) => c.cmd === "note_day_entry").map((c) => c.args)).toEqual([
      expect.objectContaining({ folder: "/v/Tasks/a", title: "a", sub: null, body: null }),
      expect.objectContaining({ folder: "/v/Tasks/a", title: "a › 설계", sub: "설계.md", body: null }),
    ]);
    expect([task?.id, sub?.id]).toEqual([11, 12]);
    expect(useStore.getState().dayLog.entries.map((e) => e.id)).toEqual([12, 11]);
    // 병합으로 접힌 업무를 지울 때는 업무 줄만.
    useStore.getState().dropToday("/v/Tasks/a");
    expect(useStore.getState().dayLog.entries.map((e) => e.id)).toEqual([12]);
  });
});

describe("인라인 템플릿 카드 — 상세 입력 · 상세 수정", () => {
  const vals = { 도메인: "a.com", IP: "1.2.3.4" };

  it("상세 입력 = 칸 값으로 만든 문장과 상세 내용을 오늘 날짜에 남긴다", async () => {
    const row = await useInline.getState().record("tpl-1", vals, { body: "요청: 김" });
    expect(row?.id).toBe(21);
    expect(calls.find((c) => c.cmd === "record_inline")?.args).toMatchObject({
      day: DAY,
      tplId: "tpl-1",
      title: "DNS 서버에 a.com 을 1.2.3.4 에 맵핑",
      vals,
      body: "요청: 김",
    });
    // 도크의 [+] 처럼 본문 없이 부르면 본문은 비운다.
    calls.length = 0;
    await useInline.getState().record("tpl-1", vals);
    expect(calls.find((c) => c.cmd === "record_inline")?.args.body).toBeNull();
  });

  it("상세 수정 = 같은 줄을 고친다 — 도크 목록의 자리는 그대로", async () => {
    const other = { id: 5, day: DAY, folder: null, title: "회의", body: "", at: "09:30" };
    const mine = { id: 21, day: DAY, folder: null, title: "옛 문장", body: "", at: "09:00", tplId: "tpl-1", vals: {} };
    useStore.setState({ dayLog: { day: DAY, entries: [other, mine] } });
    const row = await useInline.getState().edit(21, "tpl-1", { 도메인: "b.com", IP: "1.2.3.5" }, "요청: 이");
    expect(row).toMatchObject({ id: 21, title: "DNS 서버에 b.com 을 1.2.3.5 에 맵핑", body: "요청: 이" });
    expect(calls.find((c) => c.cmd === "edit_inline_entry")?.args).toMatchObject({ id: 21, body: "요청: 이" });
    expect(useStore.getState().dayLog.entries.map((e) => [e.id, e.title])).toEqual([
      [5, "회의"],
      [21, "DNS 서버에 b.com 을 1.2.3.5 에 맵핑"],
    ]);
  });

  it("줄이 지워졌으면 \"gone\" — 부르는 쪽이 새로 남긴다. 그 밖의 실패는 알리고 null", async () => {
    editFails = { kind: "not_found", message: "이미 지워진 기록입니다" };
    expect(await useInline.getState().edit(99, "tpl-1", vals, "")).toBe("gone");
    expect(useStore.getState().toasts).toEqual([]);
    editFails = { kind: "db", message: "잠김" };
    expect(await useInline.getState().edit(99, "tpl-1", vals, "")).toBeNull();
    expect(useStore.getState().toasts.length).toBe(1);
  });
});
