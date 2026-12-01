/**
 * 위키 정정의 흐름 — 같은 내용을 담은 페이지를 모으고, 바꾼 페이지만 정정안으로 돌려주며, 고른 것만 해시와 함께 쓴다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../ai";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const prompts: string[] = [];
let reply = "";

const meta = (path: string, title: string, kind = "topic") => ({
  path,
  stem: path.split("/").pop()!.replace(/\.md$/, ""),
  kind,
  title,
  summary: "",
  tags: [],
  sources: [],
  created: "",
  updated: "",
  taskId: null,
  taskPath: null,
  sourceSig: null,
  links: [],
  hash: `h-${title}`,
});
const PAGES = [meta("topics/DNS.md", "DNS"), meta("procedures/등록.md", "등록", "procedure"), meta("topics/무관.md", "무관")];
const BODY: Record<string, string> = {
  "topics/DNS.md": "---\ntitle: DNS\n---\n# DNS\n\ntest1.com → 1.2.3.4\n",
  "procedures/등록.md": "---\ntitle: 등록\n---\n# 등록\n\n1. 1.2.3.4 로 등록한다\n",
  "topics/무관.md": "---\ntitle: 무관\n---\n# 무관\n\n점심\n",
  "CORRECTIONS.md": "# 정정 기록\n\n## [2026-11-01 10:00] [[DNS]]\n- 틀린 내용: a.com\n- 바른 내용: b.com\n",
};

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: ((ev: RunEvent) => void) | null = null;
  },
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "wiki_status":
        return { dir: "/v/Wiki", exists: true, pages: PAGES, tasks: [], orphans: [], moved: [], logTail: [] };
      case "wiki_search": {
        const q = String(args.query);
        if (q.startsWith('"')) return q.includes("1.2.3.4") ? [{ path: "procedures/등록.md" }, { path: "topics/DNS.md" }] : [];
        return [{ path: "topics/무관.md" }];
      }
      case "wiki_read_pages":
        return (args.paths as string[]).filter((p) => BODY[p]).map((path) => ({ path, content: BODY[path], hash: `h-${path}` }));
      case "run_agent": {
        prompts.push((args.args as { prompt: string }).prompt);
        const ch = args.onEvent as { onmessage: (ev: RunEvent) => void };
        queueMicrotask(() => {
          ch.onmessage({ type: "textDelta", delta: reply });
          ch.onmessage({ type: "end", code: null, status: "succeeded" });
        });
        return "run-1";
      }
      case "wiki_apply":
        return { written: [], skipped: [] };
      default:
        return null;
    }
  },
}));

const { proposeCorrection, applyCorrection } = await import("./pipeline");

beforeEach(() => {
  calls.length = 0;
  prompts.length = 0;
});

describe("정정", () => {
  it("짚은 페이지 · 틀린 문장이 나오는 페이지를 모아 바꾼 것만 정정안으로", async () => {
    reply = [
      "<<<PAGE 1>>>",
      "# DNS",
      "",
      "test1.com → 1.2.3.5",
      "<<<END>>>",
      "<<<PAGE 2>>>",
      "# 등록",
      "",
      "1. 1.2.3.4 로 등록한다",
      "<<<END>>>",
      "```wikifix",
      '{"summary": "IP 를 1.2.3.5 로", "unchanged": [2, 3]}',
      "```",
    ].join("\n");
    const out = await proposeCorrection({
      root: "/v",
      route: { model: "glm" },
      ai: { packs: [], settings: null },
      wrong: "1.2.3.4",
      right: "1.2.3.5",
      reason: "오타",
      focus: ["topics/DNS.md"],
    });
    expect(out.looked.map((p) => p.title)).toEqual(["DNS", "등록", "무관"]);
    // 두 번째 페이지는 본문이 같아 정정안이 아니다.
    expect(out.proposals.map((p) => p.title)).toEqual(["DNS"]);
    expect(out.proposals[0]).toMatchObject({ before: "# DNS\n\ntest1.com → 1.2.3.4", after: "# DNS\n\ntest1.com → 1.2.3.5", hash: "h-topics/DNS.md" });
    expect(out.summary).toBe("IP 를 1.2.3.5 로");
    // 지난 정정이 함께 실린다.
    expect(prompts[0]).toContain("바른 내용: b.com");
    expect(prompts[0]).toContain("- 바른 내용: 1.2.3.5");
  });

  it("고른 정정안을 경로 · 해시와 함께 correct 로 쓴다", async () => {
    await applyCorrection({
      root: "/v",
      proposals: [{ path: "topics/DNS.md", title: "DNS", kind: "topic", stem: "DNS", hash: "h1", before: "a", after: "b" }],
      note: { wrong: "1.2.3.4", right: "1.2.3.5", reason: "오타" },
    });
    const req = calls.find((c) => c.cmd === "wiki_apply")!.args.req as Record<string, unknown>;
    expect(req.op).toBe("correct");
    expect(req.pages).toEqual([{ kind: "topic", title: "DNS", body: "b", path: "topics/DNS.md", baseHash: "h1" }]);
    expect(req.correction).toEqual({ wrong: "1.2.3.4", right: "1.2.3.5", reason: "오타" });
  });

  it("바른 내용이 없으면 묻지 않는다", async () => {
    await expect(
      proposeCorrection({ root: "/v", route: { model: "glm" }, ai: { packs: [], settings: null }, wrong: "x", right: " ", reason: "", focus: [] }),
    ).rejects.toThrow("바른 내용");
  });
});
