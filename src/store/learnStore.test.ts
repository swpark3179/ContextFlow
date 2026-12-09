/**
 * 파일 학습 큐 — 업무 반영 큐와 **따로** 돌고, LLM 호출이 끝난 뒤 `wiki_apply`(op `learn`)로 한 번만 쓴다.
 * 위키 반영 큐 시험(`wikiStore.test.ts`)과 같은 방식으로 Tauri 를 흉내 낸다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SLOTS, type RunEvent } from "../lib/ai";
import type { LearnFile, WikiFileState } from "../lib/api";

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

const calls: Call[] = [];
/** 업무 반영의 AI 응답을 붙잡아 두는 약속 — 학습이 그 뒤에 줄 서지 않는지 본다. */
let ingestHold: Promise<void> = Promise.resolve();
/** 학습의 AI 응답을 붙잡아 두는 약속 — 일시정지 · 취소 시험용. */
let learnHold: Promise<void> = Promise.resolve();
let learned: WikiFileState[] = [];

const SOURCE_OK = [
  "<<<PAGE source>>>",
  "# 배포 가이드",
  "## 한눈에",
  "- 빌드 후 배포",
  "<<<END>>>",
  "```wikiplan",
  '{"summary":"배포 가이드","tags":["dev"],"pages":[]}',
  "```",
].join("\n");

function file(n: number, sig = `s${n}`): LearnFile {
  return { path: `C:/docs/f${n}.md`, name: `f${n}.md`, rel: `f${n}.md`, size: 10, kind: "text", key: `k${n}`, sig };
}

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: ((ev: RunEvent) => void) | null = null;
  },
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "wiki_scan_paths":
        return { files: [file(1), file(2)], skipped: [{ ext: "pdf", count: 3, reason: "읽지 않는 형식 — 이름만" }], truncated: false, missing: [] };
      case "wiki_init":
        return { dir: "/v/Wiki", seeded: false };
      case "wiki_read_file": {
        const path = args.path as string;
        const name = path.split("/").pop()!;
        return {
          origin: { path, name, size: 10, modified: "2026-12-09 10:00" },
          key: `k${name.replace(/\D/g, "")}`,
          sig: "sig-now",
          sourcePath: `sources/${name} k.md`,
          sourceStem: `${name} k`,
          reingest: false,
          kind: "text",
          text: "1. 빌드\n2. 배포",
          chars: 10,
          truncated: false,
        };
      }
      case "wiki_read_source":
        return {
          task: { id: "task-1", title: "배포 정리", status: "completed", tags: [], category: null, relFolder: "Tasks/x/", folder: "/v/Tasks/x" },
          sig: "s",
          sourcePath: "sources/task-1.md",
          sourceStem: "task-1",
          reingest: false,
          files: [{ rel: "index.md", chars: 4, text: "개요", truncated: false, skipped: null }],
          totalChars: 4,
        };
      case "read_text_file":
        return "# 규약";
      case "wiki_status":
        return { dir: "/v/Wiki", exists: true, pages: [], tasks: [], orphans: [], moved: [], logTail: [], files: learned };
      case "wiki_search":
        return [];
      case "wiki_apply":
        return { written: [{ path: "sources/x.md", stem: "x", title: "x", action: "created" }], skipped: [] };
      case "run_agent": {
        const ch = args.onEvent as { onmessage: (ev: RunEvent) => void };
        const prompt = (args.args as { prompt: string }).prompt;
        const ingest = prompt.includes("아래 업무를 위키에 반영합니다");
        void (ingest ? ingestHold : learnHold).then(() => {
          ch.onmessage({ type: "textDelta", delta: SOURCE_OK.replace("배포 가이드", ingest ? "배포 정리" : "배포 가이드") });
          ch.onmessage({ type: "end", code: null, status: "succeeded" });
        });
        return `run-${calls.length}`;
      }
      default:
        return null;
    }
  },
}));

vi.stubGlobal("window", { setTimeout, clearTimeout });

const { useStore, DEFAULT_SETTINGS } = await import("./useStore");
const { useAi } = await import("./aiStore");
const { useWiki } = await import("./wikiStore");
const { useLearn, planAdd } = await import("./learnStore");

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error(`기다림이 끝나지 않았다: ${what}`);
}

const applies = () => calls.filter((c) => c.cmd === "wiki_apply").map((c) => c.args.req as { op: string; origin?: { path: string; sig: string }; pages: { kind: string }[] });

beforeEach(() => {
  calls.length = 0;
  ingestHold = Promise.resolve();
  learnHold = Promise.resolve();
  learned = [];
  useStore.setState({ settings: { ...DEFAULT_SETTINGS, vault: "/v", wikiDepth: "light" }, toasts: [] });
  useAi.setState({
    settings: { version: 2, slots: DEFAULT_SLOTS, fabrix: { endpointUrl: "https://f.test/api-chat", clientKey: "c", openapiToken: "t", allowInvalidCerts: false } },
    envKeys: [],
    packs: [],
  });
  useWiki.setState({ queue: [], running: false, status: null, fresh: 0 });
  useLearn.setState({ items: [], batches: [], running: false, paused: false, scanning: false, progress: null });
});

describe("planAdd", () => {
  it("학습한 서명과 같으면 변경 없음 · force 면 다시 · 이미 대기 중이면 뺀다", () => {
    const state: WikiFileState = { key: "k1", path: "C:/docs/f1.md", page: "sources/f1.md", title: "f1", sig: "s1", updated: "", state: "fresh" };
    const busy = { ...planAdd([file(3)], "b0", [], [], false).items[0] };
    const { items, counts } = planAdd([file(1), file(2), file(3)], "b1", [busy], [state], false);
    expect(items.map((i) => [i.key, i.state])).toEqual([
      ["k1", "skipped"],
      ["k2", "queued"],
    ]);
    expect(counts).toEqual({ added: 1, unchanged: 1, queued: 1 });
    expect(planAdd([file(1)], "b2", [], [state], true).items[0].state).toBe("queued");
    // 서명이 다르면(원본이 바뀜) 다시 학습한다.
    expect(planAdd([file(1, "new")], "b3", [], [state], false).items[0].state).toBe("queued");
  });
});

describe("파일 학습 큐", () => {
  it("폴더를 펼쳐 넣고 — 파일마다 읽고 → 묻고 → 마지막에 op learn 으로 한 번 쓴다", async () => {
    const r = await useLearn.getState().addPaths(["C:/docs"]);
    expect(r).toMatchObject({ added: 2, unchanged: 0, ignored: 3 });
    await until(() => !useLearn.getState().running && useLearn.getState().items.every((i) => i.state === "done"), "두 파일 학습");

    const reqs = applies();
    expect(reqs).toHaveLength(2);
    expect(reqs[0]).toMatchObject({ op: "learn", origin: { path: "C:/docs/f1.md", sig: "sig-now" } });
    expect(reqs[0].pages[0].kind).toBe("source");
    const c = calls.map((x) => x.cmd);
    expect(c.indexOf("wiki_read_file")).toBeLessThan(c.indexOf("run_agent"));
    expect(c.indexOf("run_agent")).toBeLessThan(c.indexOf("wiki_apply"));
    const { prompt } = calls.find((x) => x.cmd === "run_agent")!.args.args as { prompt: string };
    expect(prompt).toContain("아래 파일을 위키에 학습시킵니다");
    expect(useLearn.getState().batches[0]).toMatchObject({ label: "docs", skipped: [{ ext: "pdf", count: 3 }] });
    expect(useStore.getState().toasts.at(-1)?.title).toBe("파일을 위키에 학습했습니다");
  });

  it("업무 반영이 붙잡혀 있어도 학습은 따로 돌아 끝난다", async () => {
    let releaseIngest!: () => void;
    ingestHold = new Promise((r) => (releaseIngest = r));
    useWiki.getState().enqueue("task-1", "배포 정리");
    await until(() => calls.some((c) => c.cmd === "run_agent"), "반영의 AI 호출");

    await useLearn.getState().addPaths(["C:/docs"]);
    await until(() => applies().filter((r) => r.op === "learn").length === 2, "학습 두 건");
    expect(useWiki.getState().running).toBe(true);
    expect(applies().some((r) => r.op === "ingest")).toBe(false);

    releaseIngest();
    await until(() => !useWiki.getState().running, "반영 끝");
    expect(applies().filter((r) => r.op === "ingest")).toHaveLength(1);
  });

  it("일시정지하면 지금 파일을 마치고 멈추고, 재개하면 이어 간다", async () => {
    let release!: () => void;
    learnHold = new Promise((r) => (release = r));
    await useLearn.getState().addPaths(["C:/docs"]);
    await until(() => calls.some((c) => c.cmd === "run_agent"), "첫 파일의 AI 호출");
    useLearn.getState().pause();
    release();
    await until(() => !useLearn.getState().running, "멈춤");
    expect(useLearn.getState().items.map((i) => i.state)).toEqual(["done", "queued"]);
    expect(useLearn.getState().progress).toMatchObject({ done: 1, total: 2 });

    useLearn.getState().resume();
    await until(() => useLearn.getState().items.every((i) => i.state === "done") && !useLearn.getState().running, "재개 후 끝");
    expect(applies()).toHaveLength(2);
    expect(useLearn.getState().progress).toBeNull();
  });

  it("취소하면 도는 파일은 쓰지 않고 대기 중인 것도 취소로", async () => {
    let release!: () => void;
    learnHold = new Promise((r) => (release = r));
    await useLearn.getState().addPaths(["C:/docs"]);
    await until(() => calls.some((c) => c.cmd === "run_agent"), "AI 호출");
    useLearn.getState().cancel();
    release();
    await until(() => !useLearn.getState().running, "끝");
    expect(applies()).toHaveLength(0);
    expect(useLearn.getState().items.map((i) => i.state)).toEqual(["canceled", "canceled"]);
  });

  it("이미 학습했고 바뀌지 않은 파일은 건너뛴다", async () => {
    learned = [
      { key: "k1", path: "C:/docs/f1.md", page: "sources/f1.md", title: "f1", sig: "s1", updated: "", state: "fresh" },
      { key: "k2", path: "C:/docs/f2.md", page: "sources/f2.md", title: "f2", sig: "s2", updated: "", state: "fresh" },
    ];
    const r = await useLearn.getState().addPaths(["C:/docs"]);
    expect(r).toMatchObject({ added: 0, unchanged: 2 });
    expect(calls.some((c) => c.cmd === "run_agent")).toBe(false);
    expect(useStore.getState().toasts.at(-1)?.title).toBe("새로 학습할 파일이 없습니다");
  });

  it("AI 연결이 없으면 돌지 않고 사유를 남긴다", async () => {
    useAi.setState({ settings: { version: 2, slots: DEFAULT_SLOTS } });
    await useLearn.getState().addPaths(["C:/docs"]);
    await until(() => !useLearn.getState().running && useLearn.getState().items.every((i) => i.state === "failed"), "실패 표시");
    expect(calls.some((c) => c.cmd === "run_agent")).toBe(false);
    expect(useLearn.getState().items[0].error).toContain("연결이 없습니다");
  });
});
