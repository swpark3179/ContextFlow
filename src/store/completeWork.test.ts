/**
 * 업무 상세의 [완료] — 카테고리 · 수행시간을 먼저 묻고(`askComplete`), 정한 값을 오늘 줄에 적은 뒤 보관한다.
 *
 * `logAndDiscard.test.ts` 와 같은 까닭으로 커맨드 호출을 본다. 묻기만 했는데 업무가 보관되거나, 값을 옛 줄에만
 * 적은 채 그 줄을 치우면 화면에서는 성공한 것처럼 보인다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
let files: { p: string }[] = [];
let workFails = false;
let settingsFail = false;

const FOLDER = "/v/Tasks/[2026-12] 배포";
const DAY = "2026-12-07";
const CAT = { id: "wc-1", group: "", name: "개발", price: "O" as const, hint: "", mapFrom: ["프로젝트"] };
const WORK = { categoryId: "wc-1", categoryName: "개발", price: "O" as const, minutes: 60 };

function task(patch: Record<string, unknown> = {}) {
  return {
    id: "task-1",
    title: "배포",
    status: "in-progress",
    tags: [],
    category: "프로젝트/A",
    created: "2026-12-01 09:00",
    updated: "2026-12-01 09:00",
    parentTask: null,
    templateRef: null,
    completedAt: null,
    archived: null,
    archivedAt: null,
    runs: 1,
    order: null,
    folder: FOLDER,
    relFolder: "Tasks/[2026-12] 배포/",
    indexPath: `${FOLDER}/index.md`,
    tagline: "",
    highlight: false,
    ...patch,
  };
}

const line = (patch: Record<string, unknown> = {}) => ({
  id: 7,
  day: DAY,
  folder: FOLDER as string | null,
  title: "배포",
  body: "",
  at: "09:00",
  work: null as typeof WORK | null,
  ...patch,
});

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "list_task_files":
        return files;
      case "read_text_file":
        return "";
      case "get_work_settings":
        if (settingsFail) throw { kind: "io", message: "읽기 실패" };
        return { categories: [CAT] };
      case "note_day_entry":
        // 업무 줄은 하루 한 줄(7), 접힌 업무의 자유 줄은 새 줄(8).
        return line({ id: args.folder ? 7 : 8, folder: args.folder ?? null, body: args.body ?? "" });
      case "set_day_work":
        if (workFails) throw { kind: "db", message: "잠김" };
        return line({ id: args.entryId, folder: args.entryId === 7 ? FOLDER : null, work: args.work });
      case "scan_vault":
      case "day_entries":
        return [];
      case "set_task_status":
        return task({ status: "completed", completedAt: DAY });
      case "set_task_archived":
        return task({ status: "completed", archived: true });
      default:
        return undefined;
    }
  },
}));

vi.stubGlobal("window", { setTimeout, clearTimeout });

const { useStore, DEFAULT_SETTINGS } = await import("./useStore");
const { useWorklog } = await import("./worklogStore");

const order = (cmd: string) => calls.findIndex((c) => c.cmd === cmd);
const names = () => calls.map((c) => c.cmd);
const works = () => calls.filter((c) => c.cmd === "set_day_work").map((c) => c.args);

beforeEach(() => {
  calls.length = 0;
  files = [{ p: "index.md" }, { p: "회의록.md" }];
  workFails = settingsFail = false;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0));
  useWorklog.setState({ categories: [], loaded: false, error: "" });
  useStore.setState({
    settings: { ...DEFAULT_SETTINGS, vault: "/v" },
    tasks: [task()] as never,
    activeFolder: FOLDER,
    ui: { ...useStore.getState().ui, notepad: "", docs: {} },
    uiCache: {},
    dayLog: { day: DAY, entries: [] },
    toasts: [],
    statusMenuOpen: true,
    completeAsk: null,
  });
});
afterEach(() => vi.useRealTimers());

describe("askComplete — 완료하기 전에 묻는다", () => {
  it("묻기만 하고 업무는 건드리지 않는다 · 업무 카테고리의 매핑을 먼저 골라 둔다", async () => {
    await useStore.getState().askComplete();
    const s = useStore.getState();
    expect(s.completeAsk).toEqual({
      folder: FOLDER,
      title: "배포",
      initial: { categoryId: "wc-1", minutes: null },
      prev: null,
    });
    expect(s.statusMenuOpen).toBe(false);
    expect(s.tasks[0]!.status).toBe("in-progress");
    expect(names()).toEqual(["get_work_settings"]);
  });

  it("오늘 줄에 적어 둔 값이 있으면 그것에서 시작한다 — 서브업무 줄 · 지난 날의 줄은 아니다", async () => {
    const other = { ...WORK, categoryId: null, minutes: 30 };
    useStore.setState({ dayLog: { day: DAY, entries: [line({ id: 6, sub: "설계.md", work: other }), line({ work: WORK })] } });
    await useStore.getState().askComplete();
    expect(useStore.getState().completeAsk).toMatchObject({ initial: { categoryId: "wc-1", minutes: 60 }, prev: WORK });

    useStore.setState({ dayLog: { day: "2026-12-06", entries: [line({ day: "2026-12-06", work: WORK })] } });
    await useStore.getState().askComplete();
    expect(useStore.getState().completeAsk).toMatchObject({ initial: { minutes: null }, prev: null });
  });

  it("카테고리를 못 읽어도 묻는다", async () => {
    settingsFail = true;
    await useStore.getState().askComplete();
    expect(useStore.getState().completeAsk?.initial).toEqual({ categoryId: null, minutes: null });
  });

  it("이미 완료된 업무면 묻지 않고 곧바로 보관한다", async () => {
    useStore.setState({ tasks: [task({ status: "completed" })] as never });
    await useStore.getState().askComplete();
    expect(useStore.getState().completeAsk).toBeNull();
    expect(names()).toContain("set_task_archived");
  });

  it("읽는 사이 다른 업무로 넘어갔으면 묻지 않는다", async () => {
    const asking = useStore.getState().askComplete();
    useStore.setState({ activeFolder: "/v/Tasks/b" });
    await asking;
    expect(useStore.getState().completeAsk).toBeNull();
  });
});

describe("setStatus(완료, work)", () => {
  it("오늘 줄에 적은 뒤에 보관한다", async () => {
    await useStore.getState().setStatus("completed", { work: WORK });
    expect(works()).toEqual([{ entryId: 7, work: WORK }]);
    expect(order("note_day_entry")).toBeLessThan(order("set_day_work"));
    expect(order("set_day_work")).toBeLessThan(order("set_task_archived"));
  });

  it("미뤘으면 이미 적어 둔 값을 건드리지 않는다", async () => {
    await useStore.getState().setStatus("completed", { work: null });
    expect(works()).toEqual([]);
    expect(names()).toContain("note_day_entry");
    expect(names()).toContain("set_task_archived");
  });

  it("값을 못 적어도 알리고 완료한다", async () => {
    workFails = true;
    await useStore.getState().setStatus("completed", { work: WORK });
    expect(names()).toContain("set_task_archived");
    expect(useStore.getState().toasts.map((t) => t.title)).toContain("카테고리 · 수행시간을 적지 못했습니다");
  });
});

describe("파일을 안 붙인 업무 — 한 줄로 접을 때", () => {
  beforeEach(() => {
    files = [{ p: "index.md" }];
    useStore.setState({ ui: { ...useStore.getState().ui, notepad: "전화로 끝냈다" } });
  });

  it("새 줄에 적고 나서 폴더를 지운다", async () => {
    await useStore.getState().setStatus("completed", { work: WORK });
    expect(works()).toEqual([{ entryId: 8, work: WORK }]);
    expect(order("set_day_work")).toBeLessThan(order("discard_task"));
  });

  it("미뤘으면 치울 줄의 값을 새 줄이 이어받는다", async () => {
    useStore.setState({ dayLog: { day: DAY, entries: [line({ work: WORK })] } });
    await useStore.getState().setStatus("completed", { work: null });
    expect(works()).toEqual([{ entryId: 8, work: WORK }]);
    expect(order("set_day_work")).toBeLessThan(order("remove_day_entry"));
    expect(useStore.getState().dayLog.entries.map((e) => [e.id, e.work])).toEqual([[8, WORK]]);
  });
});
