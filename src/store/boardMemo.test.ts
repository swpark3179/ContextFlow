/**
 * 업무 보드의 이은 메모 → 완료 · 보관할 때 업무 폴더의 `업무 보드 메모.md` 로(`snapshotBoardMemos`), 그리고
 * 보드에서 만든 새 업무가 보드에 남는 길(`createTask`).
 *
 * 메모는 보드 파일에만 있다. 완료된 업무의 카드와 선은 다음에 보드를 열 때 걷히므로, 완료하는 그 순간에 옮겨 적지
 * 않으면 위키 반영(업무 폴더의 파일을 읽는다)에도 보관함에도 남지 않는다. 그래서 언제 쓰고 · 언제 쓰지 않고 ·
 * 무엇을 덮지 않는지가 약속이다 — 커맨드 호출로 본다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

const calls: Call[] = [];
const FOLDER = "/v/Tasks/[2026-12] 배포 정리";
const BOARD = "/v/업무 보드.canvas";
const MEMO = `${FOLDER}/업무 보드 메모.md`;

let files: { p: string }[] = [];
let board: string | null = null;
let memoFile: string | null = null;
/** Vault 에 있는 그림 파일(절대 경로). */
let vaultFiles = new Set<string>();

function task(over: Record<string, unknown> = {}) {
  return {
    id: "task-1",
    title: "배포 정리",
    status: "in-progress",
    tags: [],
    category: null,
    created: "",
    updated: "",
    parentTask: null,
    templateRef: null,
    completedAt: null,
    archived: null,
    archivedAt: null,
    runs: 1,
    order: null,
    folder: FOLDER,
    relFolder: "Tasks/[2026-12] 배포 정리/",
    indexPath: `${FOLDER}/index.md`,
    tagline: "",
    highlight: false,
    ...over,
  };
}

/** 업무 카드에 메모 둘 — 하나는 바로, 하나는 그 메모에 이어서. 관계없는 메모 하나. */
function canvas(linked = true) {
  return JSON.stringify({
    nodes: [
      { id: "cf-task-task-1", type: "file", file: "Tasks/[2026-12] 배포 정리/index.md", x: 0, y: 0, width: 260, height: 104 },
      { id: "m1", type: "text", text: "롤백 절차는 위키 참고", x: 300, y: 0, width: 200, height: 80 },
      { id: "m2", type: "text", text: "DB 백업 먼저", x: 300, y: 120, width: 200, height: 80 },
      { id: "x", type: "text", text: "관계없는 메모", x: 900, y: 0, width: 200, height: 80 },
    ],
    edges: linked
      ? [
          { id: "e1", fromNode: "cf-task-task-1", toNode: "m1", label: "주의" },
          { id: "e2", fromNode: "m1", toNode: "m2" },
        ]
      : [],
  });
}

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "path_exists":
        if (args.path === BOARD) return board !== null;
        if (args.path === MEMO) return memoFile !== null;
        return vaultFiles.has(args.path as string);
      case "import_into_task":
        return { added: (args.sources as string[]).map((src) => `${args.target}/${src.split("/").pop()}`), fellBackToCopy: [] };
      case "read_text_file":
        if (args.path === BOARD) return board ?? "";
        if (args.path === MEMO) return memoFile ?? "";
        return "---\nid: task-1\n---\n## 개요\n";
      case "list_task_files":
        return files;
      case "set_task_status":
        return task({ status: "completed", completedAt: "2026-12-07" });
      case "set_task_archived":
        return task({ status: "completed", archived: true });
      case "note_day_entry":
        return { id: 1, day: "2026-12-07", folder: null, title: "", body: "", at: "" };
      case "create_task":
        return task({ id: "task-2", title: "새 일", folder: "/v/Tasks/[2026-12] 새 일", relFolder: "Tasks/[2026-12] 새 일/" });
      case "scan_vault":
      case "day_entries":
      case "scan_templates":
        return [];
      default:
        return undefined;
    }
  },
}));

vi.stubGlobal("window", { setTimeout, clearTimeout });

const { useStore, DEFAULT_SETTINGS, emptyNewTask, registerBoardFlush } = await import("./useStore");

function open(notepad = "") {
  const s = useStore.getState();
  useStore.setState({
    settings: { ...DEFAULT_SETTINGS, vault: "/v", wikiAuto: false },
    tasks: [task()],
    activeFolder: FOLDER,
    screen: "workspace",
    ui: { ...s.ui, notepad, docs: {} },
    uiCache: {},
    dayLog: { day: "2026-12-07", entries: [] },
    toasts: [],
  });
}

const index = (cmd: string, pred: (c: Call) => boolean = () => true) =>
  calls.findIndex((c) => c.cmd === cmd && pred(c));
const memoWrite = () => calls.find((c) => c.cmd === "write_text_file" && c.args.path === MEMO);

beforeEach(() => {
  calls.length = 0;
  files = [{ p: "index.md" }, { p: "notes.md" }];
  board = canvas();
  memoFile = null;
  vaultFiles = new Set();
  registerBoardFlush(null);
});

/** 업무 카드 → 그림 → 체크리스트. 그림 파일은 Vault 의 `업무 보드 이미지/` 에 있다. */
function imageCanvas(hidden = false) {
  const nodes = [
    { id: "cf-task-task-1", type: "file", file: "Tasks/[2026-12] 배포 정리/index.md", x: 0, y: 0, width: 260, height: 104 },
    { id: "img", type: "file", file: "업무 보드 이미지/image-20261208-101010.png", x: 300, y: 0, width: 200, height: 120 },
    { id: "cf-chk-1", type: "text", cfCheck: "many", text: "점검\n\n- [x] 백업\n- [ ] 공지", x: 300, y: 200, width: 240, height: 100 },
  ];
  const edges = [
    { id: "e1", fromNode: "cf-task-task-1", toNode: "img", label: "화면" },
    { id: "e2", fromNode: "img", toNode: "cf-chk-1" },
  ];
  if (!hidden) return JSON.stringify({ nodes, edges });
  return JSON.stringify({
    nodes: [],
    edges: [],
    cfHidden: [{ kind: "task", key: "task-1", label: "배포 정리", at: "", nodes, edges }],
  });
}

describe("완료 → 이은 그림 · 체크리스트 · 숨긴 업무", () => {
  const IMG = "/v/업무 보드 이미지/image-20261208-101010.png";

  it("이은 그림은 업무 폴더의 `업무 보드 이미지/` 로 복사하고 메모 파일에 그림으로 적는다 — 체크리스트도", async () => {
    board = imageCanvas();
    vaultFiles = new Set([IMG]);
    open();
    await useStore.getState().setStatus("completed");
    const imp = calls.find((c) => c.cmd === "import_into_task");
    expect(imp?.args).toMatchObject({ folder: FOLDER, target: "업무 보드 이미지", sources: [IMG], mode: "copy" });
    const text = memoWrite()!.args.content as string;
    expect(text).toContain("## 이미지 1 — 화면");
    expect(text).toContain("![](업무%20보드%20이미지/image-20261208-101010.png)");
    expect(text).toContain("## 체크리스트 1 (이미지 1에서 이어짐)");
    expect(text).toContain("- [x] 백업");
    // 복사는 보관(폴더 이동)보다 먼저다.
    expect(index("import_into_task")).toBeLessThan(index("set_task_archived"));
  });

  it("이미 옮겨 둔 같은 이름이 있으면 다시 복사하지 않는다 — 재개했다 다시 완료해도 한 장", async () => {
    board = imageCanvas();
    vaultFiles = new Set([IMG]);
    files = [{ p: "index.md" }, { p: "업무 보드 이미지/image-20261208-101010.png" }];
    open();
    await useStore.getState().setStatus("completed");
    expect(index("import_into_task")).toBe(-1);
    expect(memoWrite()!.args.content as string).toContain("![](업무%20보드%20이미지/image-20261208-101010.png)");
  });

  it("숨긴 업무를 완료해도 함께 숨긴 것을 옮긴다 · 그림 파일이 없으면 알리고 글은 남긴다", async () => {
    board = imageCanvas(true);
    open();
    await useStore.getState().setStatus("completed");
    expect(index("import_into_task")).toBe(-1);
    const text = memoWrite()!.args.content as string;
    expect(text).toContain("그림 파일을 옮기지 못했다");
    expect(text).toContain("- [ ] 공지");
    expect(useStore.getState().toasts.some((t) => t.title.includes("그림 일부"))).toBe(true);
  });
});

describe("완료 → 보드 메모 스냅샷", () => {
  it("이은 메모(사슬까지)를 업무 폴더에 적는다 — 상태를 쓰고 보관하기 전에", async () => {
    open();
    await useStore.getState().setStatus("completed");
    const w = memoWrite();
    expect(w).toBeTruthy();
    const text = w!.args.content as string;
    expect(text).toContain("롤백 절차는 위키 참고");
    expect(text).toContain("DB 백업 먼저");
    expect(text).toContain("주의");
    expect(text).not.toContain("관계없는 메모");
    const at = index("write_text_file", (c) => c.args.path === MEMO);
    expect(at).toBeLessThan(index("set_task_status"));
    expect(at).toBeLessThan(index("set_task_archived"));
  });

  it("보드를 먼저 내려쓴다 — 열린 보드의 미저장 변경을 읽게", async () => {
    open();
    const flush = vi.fn(async () => {
      board = canvas(false);
    });
    registerBoardFlush(flush);
    await useStore.getState().setStatus("completed");
    expect(flush).toHaveBeenCalled();
    // 내려쓴 보드에는 선이 없다.
    expect(memoWrite()).toBeUndefined();
  });

  it("이은 메모가 없거나 · 보드 파일이 없거나 · 깨졌으면 쓰지 않고 완료는 그대로", async () => {
    for (const b of [canvas(false), null, "{ 깨진"]) {
      calls.length = 0;
      board = b;
      open();
      await useStore.getState().setStatus("completed");
      expect(memoWrite()).toBeUndefined();
      expect(index("set_task_archived")).toBeGreaterThanOrEqual(0);
    }
  });

  it("사용자가 직접 만든 같은 이름의 파일은 덮지 않는다 · 앱이 쓴 것은 덮는다", async () => {
    memoFile = "# 내가 쓴 메모\n";
    open();
    await useStore.getState().setStatus("completed");
    expect(memoWrite()).toBeUndefined();
    expect(useStore.getState().toasts.some((t) => t.title.includes("옮겨 적지 않았습니다"))).toBe(true);

    calls.length = 0;
    memoFile = "<!-- contextflow:board-memos -->\n# 업무 보드 메모\n옛것\n";
    open();
    await useStore.getState().setStatus("completed");
    expect(memoWrite()).toBeTruthy();
  });

  it("index.md 뿐인 가벼운 업무라도 이은 메모가 있으면 폴더째 접지 않고 보관한다", async () => {
    files = [{ p: "index.md" }];
    open("전화로 정리했다");
    await useStore.getState().setStatus("completed");
    expect(index("discard_task")).toBe(-1);
    expect(index("set_task_archived")).toBeGreaterThanOrEqual(0);

    // 이은 메모가 없으면 예전처럼 접는다.
    calls.length = 0;
    board = canvas(false);
    open("전화로 정리했다");
    await useStore.getState().setStatus("completed");
    expect(index("discard_task")).toBeGreaterThanOrEqual(0);
  });

  it("[지금 보관함으로] 도 옮겨 적는다", async () => {
    open();
    await useStore.getState().archiveNow(FOLDER);
    expect(memoWrite()).toBeTruthy();
    expect(index("write_text_file", (c) => c.args.path === MEMO)).toBeLessThan(index("set_task_archived"));
  });
});

describe("보드에서 새 업무", () => {
  it("보드 화면에서 만들면 화면을 지키고, 놓을 자리를 보드에 넘긴다", async () => {
    open();
    useStore.setState({
      screen: "board",
      newOpen: true,
      nt: { ...emptyNewTask("운영"), title: "새 일", place: { x: 10, y: 20, cat: "운영" } },
    });
    await useStore.getState().createTask();
    expect(useStore.getState().screen).toBe("board");
    expect(useStore.getState().boardPlace).toEqual({ taskId: "task-2", x: 10, y: 20, cat: "운영" });
    // 보드에서 만든 업무는 오늘의 한일에 저절로 남지 않는다.
    expect(index("note_day_entry")).toBe(-1);
  });

  it("다른 화면에서는 예전처럼 그 업무를 열고, 자리는 넘기지 않는다", async () => {
    open();
    useStore.setState({ boardPlace: null, newOpen: true, nt: { ...emptyNewTask(), title: "새 일" } });
    await useStore.getState().createTask();
    expect(useStore.getState().screen).toBe("workspace");
    expect(useStore.getState().boardPlace).toBeNull();
    await vi.waitFor(() => expect(index("note_day_entry")).toBeGreaterThanOrEqual(0));
  });
});
