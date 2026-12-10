import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../ai";

let replies: string[] = [];
const prompts: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: ((ev: RunEvent) => void) | null = null;
  },
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd !== "run_agent") return null;
    prompts.push((args.args as { prompt: string }).prompt);
    const ch = args.onEvent as { onmessage: (ev: RunEvent) => void };
    const text = replies.shift() ?? "";
    void Promise.resolve().then(() => {
      ch.onmessage({ type: "textDelta", delta: text });
      ch.onmessage({ type: "end", code: null, status: "succeeded" });
    });
    return "run";
  },
}));
vi.stubGlobal("window", { setTimeout, clearTimeout });

const p = await import("./place");
const { briefFiles } = await import("./brief");

const INDEX = [
  "---",
  "id: task-1",
  "title: 배포 자동화",
  "---",
  "# 배포 자동화",
  "",
  "## 개요",
  "운영 배포를 자동화한다.",
  "",
  "## 할 일",
  "- [ ] 승인 절차 정리",
  "- [ ] 스크립트 작성",
  "",
  "## 실행 이력 (Run Log)",
  "- 2026-12-01 10:00 · 시작",
  "",
].join("\n");

const NOTE = ["# 2차 테스트", "", "## 결과", "- 1차 통과", "", "## 처리 기록", "- 12/01(화) 준비", ""].join("\n");

const DOCS = [
  { path: "index.md", text: INDEX },
  { path: "2차 테스트.md", text: NOTE },
];
const TASK = { title: "배포 자동화", tags: ["배포"], category: "인프라", overview: "운영 배포를 자동화한다." };

beforeEach(() => {
  replies = [];
  prompts.length = 0;
});

describe("기존 업무에 넣기", () => {
  it("후보 — index.md 먼저, 고른 노트가 있으면 그것만", () => {
    expect(p.placeCandidates(["a.md", "b.md"], null)).toEqual(["index.md", "a.md", "b.md"]);
    expect(p.placeCandidates(["a.md", "b.md"], "b.md")).toEqual(["index.md", "b.md"]);
    expect(p.placeCandidates(Array.from({ length: 10 }, (_, k) => `n${k}.md`), null)).toHaveLength(p.PLACE_NOTES + 1);
  });

  it("프롬프트 — 파일 · 제목 · 할 일 id, 고른 노트, Run Log 는 후보에서 뺀다", () => {
    const files = briefFiles(DOCS);
    const t = p.buildPlacePrompt({ task: TASK, title: "배포 요청", report: "## 요약\n- 금요일 배포", files, focus: "2차 테스트.md", today: "2026-12-10", inject: "" });
    expect(t).toContain('<file id="f1" path="index.md">');
    expect(t).toContain("- f1.c1 (f1.h3 아래) 승인 절차 정리");
    expect(t).toContain('<file id="f2" path="2차 테스트.md">');
    expect(t).toContain("사용자가 고른 노트는 f2(2차 테스트.md)");
    expect(t).not.toContain("실행 이력 (Run Log)\n");
    expect(t).toContain("```reviewplace");
    expect(t).toContain("- 금요일 배포");
  });

  it("펜스 → 계획 → 파일별 고친 글: 섹션 끝에 덧붙이고, 진행 기록 · 할 일 체크, Run Log · frontmatter 그대로", () => {
    const files = briefFiles(DOCS);
    const res = [
      "```reviewplace",
      JSON.stringify({
        summary: "결과를 2차 테스트 노트에",
        content: [
          { to: "f2.h2", lines: ["2차 테스트는 금요일 10시", "## 대상 서버 3대"] },
          { to: "f9.h9", heading: "요청 내용", lines: ["- 모르는 자리"] },
        ],
        todos: [{ text: "배포 공지 보내기", due: "2026-12-11", owner: null, to: null }],
        done: [{ text: "승인 받음", todo: "f1.c1" }],
        notes: [{ text: "배포 요청 메일 접수 — 금요일로 확정", to: "f2" }],
        unknowns: ["롤백 담당"],
        sub: { name: "배포 요청/분석", why: "길다" },
      }),
      "```",
    ].join("\n");
    const d = p.parsePlace(res, files)!;
    expect(d.unplaced).toBe(1);
    expect(d.content[0]!.to).toEqual({ path: "2차 테스트.md", heading: "## 결과" });
    expect(d.content[0]!.lines).toEqual(["- 2차 테스트는 금요일 10시", "- **대상 서버 3대**"]);
    expect(d.content[1]!.to).toBeNull();
    // 진행 기록은 그 파일의 기록 섹션으로.
    expect(d.brief.notes[0]!.to).toEqual({ path: "2차 테스트.md", heading: "## 처리 기록" });
    expect(d.brief.done[0]!.todo?.raw).toBe("- [ ] 승인 절차 정리");
    expect(d.sub).toEqual({ name: "배포 요청-분석", why: "길다" });

    const plan = p.planPlace(d, "2026-12-10", "배포 요청");
    const changes = p.placePreview(DOCS, plan);
    const idx = changes.find((c) => c.path === "index.md")!;
    const note = changes.find((c) => c.path === "2차 테스트.md")!;
    expect(note.after).toContain("## 결과\n- 1차 통과\n\n- 2차 테스트는 금요일 10시\n- **대상 서버 3대**");
    expect(note.after).toContain("- 12/10(목) 배포 요청 메일 접수 — 금요일로 확정");
    expect(idx.after.startsWith("---\nid: task-1\ntitle: 배포 자동화\n---\n")).toBe(true);
    expect(idx.after).toContain("- [x] 승인 절차 정리");
    expect(idx.after).toContain("- [ ] 배포 공지 보내기 — 기한 12/11(금)");
    expect(idx.after).toContain("## 요청 내용\n- 모르는 자리");
    expect(idx.after).toContain("## 확인 필요\n- 롤백 담당");
    expect(idx.after).toContain("## 진행 기록\n- 12/10(목) 완료 — 승인 받음");
    // Run Log 는 맨 끝 그대로, 새 섹션은 그 앞에.
    expect(idx.after.trimEnd().endsWith("## 실행 이력 (Run Log)\n- 2026-12-01 10:00 · 시작")).toBe(true);
    // 같은 계획을 두 번 넣어도 바뀌지 않는다(체크는 이미 됐고 줄은 이미 있다).
    const again = p.placePreview(changes.map((c) => ({ path: c.path, text: c.after })), plan);
    expect(again).toEqual([]);
  });

  it("펜스가 없으면 null, 빈 줄 · 빈 할 일은 버린다", () => {
    expect(p.parsePlace("그냥 글", briefFiles(DOCS))).toBeNull();
    const d = p.parsePlace('```reviewplace\n{"content":[{"to":null,"lines":["", " "]}],"todos":[{"text":""}],"notes":["접수"]}\n```', briefFiles(DOCS))!;
    expect(d.content).toEqual([]);
    expect(d.brief.todos).toEqual([]);
    expect(d.brief.notes[0]).toMatchObject({ text: "접수", to: null });
  });

  it("한 번 돌기 — 형식이 깨지면 한 번 고쳐 달라고 한다, 연결이 없으면 안내", async () => {
    replies = ["형식 없는 답", '```reviewplace\n{"summary":"x","notes":[{"text":"접수","to":null}]}\n```'];
    const r = await p.placeRound({ route: { model: "m" }, task: TASK, title: "배포 요청", report: "## 요약", docs: DOCS, focus: null, today: "2026-12-10", inject: "" });
    expect(r.error).toBeNull();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("출력 형식을 지키지 않았습니다");
    expect(r.changes.map((c) => c.path)).toEqual(["index.md"]);
    expect(r.changes[0]!.after).toContain("## 진행 기록\n- 12/10(목) 접수");
    const none = await p.placeRound({ route: null, task: TASK, title: "x", report: "", docs: DOCS, focus: null, today: "2026-12-10", inject: "" });
    expect(none.error).toBe(p.NO_PLACE_ROUTE);
  });
});
