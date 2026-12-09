import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../ai";

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}
const calls: Call[] = [];
/** run_agent 가 차례로 돌려줄 응답. */
let replies: string[] = [];
/** review_analyze_image 가 경로마다 낼 결과 — 문자열이면 오류 kind. */
let analyze: Record<string, { text: string } | string> = {};
let pages: unknown[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: ((ev: RunEvent) => void) | null = null;
  },
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "review_analyze_image": {
        const r = analyze[args.path as string];
        if (typeof r === "string") throw { kind: r, message: `${r} 오류` };
        return { text: r?.text ?? "", imageAnswer: r?.text ?? "" };
      }
      case "review_save_image":
        return { path: "/tmp/review/1/02-pasted.png", dir: "/tmp/review/1" };
      case "wiki_status":
        return { dir: "/v/Wiki", exists: true, pages, tasks: [], orphans: [], moved: [], logTail: [] };
      case "wiki_search":
        return pages.length ? [{ path: "procedures/배포 절차.md", stem: "배포 절차", kind: "procedure", title: "배포 절차", summary: "", score: 1, snippet: "" }] : [];
      case "wiki_read_pages":
        return [{ path: "procedures/배포 절차.md", content: "---\ntype: procedure\n---\n# 배포 절차\n1. 빌드\n2. 승인 후 배포", hash: "h" }];
      case "run_agent": {
        const ch = args.onEvent as { onmessage: (ev: RunEvent) => void };
        const text = replies.shift() ?? "";
        void Promise.resolve().then(() => {
          ch.onmessage({ type: "textDelta", delta: text });
          ch.onmessage({ type: "end", code: null, status: "succeeded" });
        });
        return "run";
      }
      default:
        return null;
    }
  },
}));

vi.mock("../images", async (orig) => ({
  ...(await orig<typeof import("../images")>()),
  toPng: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
}));

vi.stubGlobal("window", { setTimeout, clearTimeout });

const r = await import("./review");

const PAGE = {
  path: "procedures/배포 절차.md",
  stem: "배포 절차",
  kind: "procedure",
  title: "배포 절차",
  summary: "운영 배포 순서",
  tags: [],
  sources: [],
  created: "",
  updated: "",
  taskId: null,
  taskPath: null,
  sourceSig: null,
  links: [],
  hash: "h",
};

const MAIL = {
  kind: "eml" as const,
  subject: "운영 배포 요청",
  from: "홍길동",
  to: ["kim@example.com"],
  date: "2026-12-08 09:30",
  body: "금요일에 v2 배포 부탁드립니다. 연락은 010-1234-5678 로.",
  attachments: [{ name: "spec.pdf", size: 10 }],
};

const REVIEW = [
  "## 요청 요약",
  "- 금요일 v2 배포",
  "## 위키 근거",
  "- 승인 후 배포한다 [[배포 절차]]",
  "## 검토 의견",
  "- 가능",
  "## 확인이 필요한 점",
  "- 없음",
  "## 처리 제안",
  "1. 승인 받기",
  "```reviewtask",
  '{"title":"v2 운영 배포","summary":"금요일 배포","tags":["#배포"],"category":"인프라","steps":["승인 받기","배포"]}',
  "```",
].join("\n");

beforeEach(() => {
  calls.length = 0;
  replies = [];
  analyze = {};
  pages = [];
});

describe("요청 글 · 질문", () => {
  it("머리 줄과 본문, 그림 설명을 싣고 연락처는 가린다", () => {
    const t = r.requestText(MAIL, [{ path: "a", name: "화면.png", text: "오류 코드 E42" }, { path: "b", name: "x.gif", text: "", error: "실패" }]);
    expect(t).toContain("- 제목: 운영 배포 요청");
    expect(t).toContain("- 첨부: spec.pdf");
    expect(t).toContain("(메일 주소)");
    expect(t).toContain("(전화번호)");
    expect(t).not.toContain("010-1234-5678");
    expect(t).toContain('<image n="1" name="화면.png">');
    expect(t).not.toContain("x.gif");
    // 그림 질문에는 제목만 — 본문 · 주소를 싣지 않는다.
    const q = r.imageQuestion(MAIL);
    expect(q).toContain("운영 배포 요청");
    expect(q).not.toContain("010");
  });

  it("reviewtask — 제목을 자르고 태그의 # 을 떼고, 카테고리는 지금 쓰는 것만", () => {
    const s = r.parseReviewTask(REVIEW, ["인프라", "개발"])!;
    expect(s).toEqual({ title: "v2 운영 배포", summary: "금요일 배포", tags: ["배포"], category: "인프라", steps: ["승인 받기", "배포"] });
    expect(r.parseReviewTask(REVIEW, ["개발"])!.category).toBe("");
    expect(r.parseReviewTask("펜스 없음")).toBeNull();
  });

  it("메모 — 위키 링크 · 제목 표시를 걷고 길이에서 자른다", () => {
    expect(r.cleanMemo("## 제목\n**배포** [[배포 절차|절차]] [[x]]", 100)).toBe("제목\n**배포** 절차 x");
    const long = "가".repeat(80) + "\n" + "나".repeat(80);
    const cut = r.cleanMemo(long, 120);
    expect([...cut].length).toBeLessThanOrEqual(120);
    expect(cut.endsWith("…")).toBe(true);
  });
});

describe("그림 분석", () => {
  it("PNG 가 아니면 바꿔 다시 보내고, 필터에 걸리면 맥락 없는 질문으로 한 번 더, 실패는 사유만 남긴다", async () => {
    analyze = {
      "/tmp/review/1/01-a.gif": "unsupported_image_format",
      "/tmp/review/1/02-pasted.png": { text: "변환 뒤 분석" },
      "/tmp/review/1/03-b.png": "content_filter",
      "/tmp/review/1/04-c.png": "invalid_api_key",
    };
    let steps = 0;
    const notes = await r.analyzeImages({
      images: [
        { path: "/tmp/review/1/01-a.gif", name: "a.gif", size: 10, inline: true },
        { path: "/tmp/review/1/03-b.png", name: "b.png", size: 10, inline: true },
        { path: "/tmp/review/1/04-c.png", name: "c.png", size: 10, inline: true },
      ],
      input: MAIL,
      dir: "/tmp/review/1",
      src: (p) => `asset://${p}`,
      onStep: () => steps++,
    });
    expect(notes[0]).toMatchObject({ name: "a.gif", text: "변환 뒤 분석" });
    expect(calls.some((c) => c.cmd === "review_save_image")).toBe(true);
    // 필터 — 두 번 묻고(두 번째는 다른 질문) 그래도 막히면 사유.
    const asks = calls.filter((c) => c.cmd === "review_analyze_image" && c.args.path === "/tmp/review/1/03-b.png");
    expect(asks).toHaveLength(2);
    expect(asks[0].args.question).not.toBe(asks[1].args.question);
    expect(notes[1].error).toContain("content_filter");
    expect(notes[2].error).toContain("invalid_api_key");
    expect(steps).toBe(3);
  });
});

describe("검토", () => {
  const route = { model: "m" };
  const ai = { packs: [], settings: null };

  it("요청 분석 → 근거 찾기 → 검토, 인용 페이지와 제안을 돌려준다", async () => {
    pages = [PAGE];
    replies = ['```reviewfind\n{"summary":"금요일 배포 요청","keywords":["배포","승인"],"pages":[]}\n```', REVIEW];
    const partial: string[] = [];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, notes: [], route, ai, categories: ["인프라"], onPartial: (t) => partial.push(t) });
    expect(out.summary).toBe("금요일 배포 요청");
    expect(out.used.map((p) => p.stem)).toEqual(["배포 절차"]);
    expect(out.cited.map((p) => p.stem)).toEqual(["배포 절차"]);
    expect(out.suggestion?.title).toBe("v2 운영 배포");
    expect(out.answer).not.toContain("reviewtask");
    expect(out.empty).toBe(false);
    expect(partial.at(-1)).not.toContain("reviewtask");
    const runs = calls.filter((c) => c.cmd === "run_agent").map((c) => (c.args.args as { prompt: string }).prompt);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toContain('<page name="배포 절차"');
    expect(runs[1]).toContain("# 지금 쓰는 업무 카테고리");
    // 검색어로 찾았다.
    expect(calls.find((c) => c.cmd === "wiki_search")!.args.query).toBe("배포 승인");
  });

  it("위키가 비어도 근거 없이 검토한다(요청 분석 · 검색을 건너뛴다)", async () => {
    replies = [REVIEW];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, notes: [], route, ai, categories: [] });
    expect(out.empty).toBe(true);
    expect(calls.filter((c) => c.cmd === "run_agent")).toHaveLength(1);
    expect(calls.some((c) => c.cmd === "wiki_search")).toBe(false);
  });

  it("등록 노트 — 할 일 체크박스 · 검토 · 받은 요청 · 그림", () => {
    const outcome = { answer: "## 요청 요약\n- x", suggestion: r.parseReviewTask(REVIEW, ["인프라"]), cited: [], used: [], empty: false, summary: "" };
    const md = r.reviewNote({
      title: "v2 운영 배포",
      input: MAIL,
      notes: [{ path: "a", name: "화면.png", text: "오류 E42" }],
      outcome,
      images: ["images/01-화면.png"],
      eml: "요청.eml",
      at: "2026-12-09 10:00",
    });
    expect(md.startsWith("# v2 운영 배포\n")).toBe(true);
    expect(md).toContain("- [ ] 승인 받기");
    expect(md).toContain("- 원본 메일: [요청.eml](");
    expect(md).toContain("> 금요일에 v2 배포 부탁드립니다.");
    expect(md).toContain("![](images/01-화면.png)");
    expect(md).toContain("**화면.png** — 이미지 분석");
  });
});
