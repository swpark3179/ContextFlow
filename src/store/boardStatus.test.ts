/**
 * 업무 보드에서 상태 바꾸기(`setStatusOf`) — 열려 있지 않은 업무의 진행 중 ↔ 보류.
 *
 * 보드는 업무를 열지 않고 상태를 바꾼다. 그래서 `setStatus`(열린 업무 전용)의 무거운 길 — 저장 · 완료 판정 ·
 * 보관 — 을 타지 않고, 커맨드 한 번 · 목록 갱신 · 오늘의 한일 기록만 한다. 완료는 받지 않는다(보관 · 위키
 * 반영까지 이어지는 일이라 업무를 열어서 한다).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const A = "/v/Tasks/[2026-12] 결제 점검";
const B = "/v/Tasks/[2026-12] 인프라 정비";

function task(folder: string, title: string, status = "in-progress") {
  return {
    id: `task-${title}`,
    title,
    status,
    tags: [],
    category: null,
    created: "2026-12-01 09:00",
    updated: "2026-12-01 09:00",
    parentTask: null,
    templateRef: null,
    completedAt: null,
    archived: null,
    archivedAt: null,
    runs: 1,
    order: null,
    folder,
    relFolder: folder.replace("/v/", ""),
    indexPath: `${folder}/index.md`,
    tagline: "",
    highlight: false,
  };
}

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "set_task_status":
        return task(args.folder as string, args.folder === A ? "결제 점검" : "인프라 정비", args.status as string);
      case "note_day_entry":
        return { id: 1, day: args.day, folder: args.folder ?? null, title: args.title, body: "", at: args.at };
      case "day_entries":
      case "scan_templates":
        return [];
      default:
        return undefined;
    }
  },
}));

vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });

const { useStore, DEFAULT_SETTINGS } = await import("./useStore");

beforeEach(() => {
  calls.length = 0;
  useStore.setState({
    settings: { ...DEFAULT_SETTINGS, vault: "/v" },
    tasks: [task(A, "결제 점검"), task(B, "인프라 정비")],
    activeFolder: A,
  });
});

describe("setStatusOf", () => {
  it("열려 있지 않은 업무를 보류로 — 커맨드 한 번, 목록 갱신, 열린 업무는 그대로", async () => {
    await useStore.getState().setStatusOf(B, "on-hold");
    const cmds = calls.map((c) => c.cmd);
    expect(cmds.filter((c) => c === "set_task_status")).toHaveLength(1);
    expect(calls.find((c) => c.cmd === "set_task_status")?.args).toMatchObject({ root: "/v", folder: B, status: "on-hold" });
    // 무거운 길(파일 세기 · 보관)을 타지 않는다.
    expect(cmds).not.toContain("list_task_files");
    expect(cmds).not.toContain("set_task_archived");
    const st = useStore.getState();
    expect(st.tasks.find((t) => t.folder === B)?.status).toBe("on-hold");
    expect(st.activeFolder).toBe(A);
  });

  it("완료는 받지 않는다", async () => {
    await useStore.getState().setStatusOf(B, "completed");
    expect(calls.some((c) => c.cmd === "set_task_status")).toBe(false);
    expect(useStore.getState().tasks.find((t) => t.folder === B)?.status).toBe("in-progress");
  });

  it("보드를 열면 돌아갈 화면을 기억한다", () => {
    useStore.setState({ screen: "wiki" });
    useStore.getState().openBoard();
    expect(useStore.getState().screen).toBe("board");
    expect(useStore.getState().boardBack).toBe("wiki");
    // 보드에서 다시 열어도 돌아갈 곳은 그대로.
    useStore.getState().openBoard();
    expect(useStore.getState().boardBack).toBe("wiki");
  });
});
