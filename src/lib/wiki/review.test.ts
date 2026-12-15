import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../ai";
import type { WikiPageMeta } from "../api";
import type { ReviewOutcome } from "./review";

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}
const calls: Call[] = [];
/** run_agent 가 차례로 돌려줄 응답 — 글이면 성공, 객체면 그 오류로 실패한다. */
type Reply = string | { error: string; code?: string; permanent?: boolean };
let replies: Reply[] = [];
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
        const reply = replies.shift() ?? "";
        void Promise.resolve().then(() => {
          if (typeof reply === "string") {
            ch.onmessage({ type: "textDelta", delta: reply });
            ch.onmessage({ type: "end", code: null, status: "succeeded" });
          } else {
            ch.onmessage({ type: "error", message: reply.error, code: reply.code ?? null, permanent: reply.permanent ?? true });
            ch.onmessage({ type: "end", code: null, status: "failed" });
          }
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
const { applyBriefFile } = await import("../assist/brief");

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

const MAIL_M = {
  id: "m2",
  kind: "eml" as const,
  name: "요청.eml",
  type: "메일",
  path: "C:/메일/요청.eml",
  root: 0,
  status: "ok" as const,
  text: "금요일에 v2 배포 부탁드립니다. 연락은 010-1234-5678 로.",
  mail: {
    subject: "운영 배포 요청",
    from: "홍길동",
    to: ["kim@example.com"],
    date: "2026-12-08 09:30",
    attachments: [{ name: "spec.pdf", size: 10 }],
    emlPath: "C:/메일/요청.eml",
  },
  images: [
    { path: "/tmp/review/1/01-화면.png", name: "화면.png", text: "오류 코드 E42" },
    { path: "/tmp/review/1/02-x.gif", name: "x.gif", text: "", error: "실패" },
  ],
};
const TEXT_M = { id: "m1", kind: "text" as const, name: "입력한 글", type: "글", root: -1, status: "ok" as const, text: "검토 부탁드립니다" };
const DRM_M = {
  id: "m3",
  kind: "file" as const,
  name: "자료/보고서.docx",
  type: "Word 문서",
  path: "C:/자료/보고서.docx",
  root: 1,
  status: "skip" as const,
  code: "drm",
  reason: "DRM(SoftCamp) 으로 암호화된 파일로 보입니다",
  text: "",
};
const MAIL = { subject: "운영 배포 요청", materials: [MAIL_M] };
const ALL = { subject: "운영 배포 요청", materials: [TEXT_M, MAIL_M, DRM_M] };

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
  '{"title":"v2 운영 배포","summary":"금요일 배포","tags":["#배포"],"category":"인프라","steps":["승인 받기","배포"],"unknowns":["배포 창 시간","배포 창 시간"]}',
  "```",
].join("\n");

/** 1차 상세 분석 응답 — 본문 + `reviewdetail`. */
const DETAIL = [
  "## 개요",
  "- 금요일 v2 운영 배포를 요청한 메일",
  "## 요청 사항",
  "- 홍길동 → 금요일까지 v2 배포",
  "```reviewdetail",
  '{"summary":"금요일 배포 요청","keywords":["배포","승인"],"questions":["운영 배포 승인 절차는?"]}',
  "```",
].join("\n");

const FILE_M = {
  id: "m3",
  kind: "file" as const,
  name: "자료/절차.docx",
  type: "Word 문서",
  path: "C:/자료/절차.docx",
  root: 1,
  status: "ok" as const,
  text: "배포 절차 본문",
  chars: 8,
};
const REPORT = { body: "## 개요\n- 절차 리포트 본문\n### 1장\n- 빌드", summary: "절차 핵심", parts: 1 };

/** run_agent 로 보낸 프롬프트들(차례대로). */
const prompts = () => calls.filter((c) => c.cmd === "run_agent").map((c) => (c.args.args as { prompt: string }).prompt);

beforeEach(() => {
  calls.length = 0;
  replies = [];
  analyze = {};
  pages = [];
});

describe("요청 글 · 질문", () => {
  it("자료마다 머리 줄 · 본문 · 그림 설명을 싣고 연락처는 가리며, 읽지 못한 자료는 사유와 함께", () => {
    const t = r.requestText(ALL);
    expect(t).toContain('<material id="m1" kind="글" name="입력한 글">');
    expect(t).toContain('<material id="m2" kind="메일" name="요청.eml">');
    expect(t).toContain("- 제목: 운영 배포 요청");
    expect(t).toContain("- 첨부: spec.pdf");
    expect(t).toContain("(메일 주소)");
    expect(t).toContain("(전화번호)");
    expect(t).not.toContain("010-1234-5678");
    expect(t).toContain('<image n="1" name="화면.png">');
    expect(t).not.toContain("x.gif");
    expect(t).toContain("자료 3건(읽음 2)");
    expect(t).toContain("## 읽지 못한 자료");
    expect(t).toContain("- 자료/보고서.docx — DRM(SoftCamp)");
    expect(t).not.toContain('id="m3"');
    // 그림 질문에는 제목만 — 본문 · 주소를 싣지 않는다.
    const q = r.imageQuestion("운영 배포 요청", "메일");
    expect(q).toContain("'운영 배포 요청' 메일");
    expect(q).not.toContain("010");
  });

  it("자료 합계 상한 — 짧은 것은 다 싣고 긴 것끼리 나눈다, 요약이 있으면 요약을", () => {
    expect(r.allocate([10, 1000, 1000], 610)).toEqual([10, 300, 300]);
    expect(r.allocate([5, 5], 100)).toEqual([5, 5]);
    const big = (id: string, n: number) => ({ ...TEXT_M, id, name: id, kind: "file" as const, type: "텍스트", text: "가".repeat(n) });
    const t = r.requestText({ subject: "x", materials: [big("a", 30_000), big("b", 30_000), { ...big("c", 9_000), digest: "요약본" }] });
    expect(t).toContain("요약본");
    expect(t).toContain('요약="원본');
    expect([...t].length).toBeLessThan(r.MATERIALS_CAP + 2_000);
    expect(t.match(/…\(이하 생략\)/g)).toHaveLength(2);
  });

  it("제목 — 입력 첫 줄, 없으면 첫 메일 제목 · 첫 첨부 이름", () => {
    expect(r.subjectOf("  배포 요청\n본문", ["x"])).toBe("배포 요청");
    expect(r.subjectOf("", ["", "메일 제목"])).toBe("메일 제목");
    expect(r.subjectOf("", [])).toBe("요청");
  });

  it("reviewtask — 제목을 자르고 태그의 # 을 떼고, 카테고리는 지금 쓰는 것만", () => {
    const s = r.parseReviewTask(REVIEW, ["인프라", "개발"])!;
    expect(s).toEqual({ title: "v2 운영 배포", summary: "금요일 배포", tags: ["배포"], category: "인프라", steps: ["승인 받기", "배포"], unknowns: ["배포 창 시간"] });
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
      question: r.imageQuestion("운영 배포 요청", "메일"),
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

  it("1차 상세 분석(위키 없이) → 질문 · 검색어로 근거 찾기 → 2차 위키 검토", async () => {
    pages = [PAGE];
    replies = [DETAIL, REVIEW];
    const partial: [string, string][] = [];
    const stages: string[] = [];
    let early = "";
    const out = await r.reviewRequest({
      root: "/v",
      input: MAIL,
      route,
      ai,
      categories: ["인프라"],
      onStage: (st) => stages.push(st),
      onPartial: (st, t) => partial.push([st, t]),
      onDetail: (d) => (early = d.summary),
    });
    // 검색어가 있고 위키가 작으면 R1 없이 바로 찾는다.
    expect(stages).toEqual(["detail", "search", "write"]);
    expect(early).toBe("금요일 배포 요청");
    expect(out.detail.body).toContain("## 요청 사항");
    expect(out.detail.body).not.toContain("reviewdetail");
    expect(out.detail.questions).toEqual(["운영 배포 승인 절차는?"]);
    expect(out.summary).toBe("금요일 배포 요청");
    expect(out.used.map((p) => p.stem)).toEqual(["배포 절차"]);
    expect(out.cited.map((p) => p.stem)).toEqual(["배포 절차"]);
    expect(out.suggestion?.title).toBe("v2 운영 배포");
    expect(out.answer).not.toContain("reviewtask");
    expect(out.empty).toBe(false);
    expect(partial.filter(([st]) => st === "detail").at(-1)![1]).not.toContain("reviewdetail");
    expect(partial.filter(([st]) => st === "write").at(-1)![1]).not.toContain("reviewtask");
    const runs = prompts();
    expect(runs).toHaveLength(2);
    // 1차 — 자료만, 위키는 싣지 않는다. 자료가 하나면 자료별 소제목을 시키지 않는다.
    expect(runs[0]).toContain("# 할 일 — 1차 상세 분석");
    expect(runs[0]).toContain("## 자료 상세");
    expect(runs[0]).not.toContain("## 자료별 상세");
    expect(runs[0]).not.toContain("<page");
    expect(runs[0]).toContain("```reviewdetail");
    // 2차 — 1차 리포트 · 질문 · 위키 근거.
    expect(runs[1]).toContain("<detail>\n## 개요");
    expect(runs[1]).toContain("Q1. 운영 배포 승인 절차는?");
    expect(runs[1]).toContain("## 질의별 답");
    expect(runs[1]).toContain('<page name="배포 절차"');
    expect(runs[1]).toContain("# 지금 쓰는 업무 카테고리");
    expect(runs[1]).toContain('"unknowns"');
    // 질문마다 · 검색어로 · 제목과 요약으로 찾는다.
    expect(calls.filter((c) => c.cmd === "wiki_search").map((c) => c.args.query)).toEqual([
      "운영 배포 승인 절차는?",
      "배포 승인",
      "운영 배포 요청 금요일 배포 요청",
    ]);
  });

  it("1차에 검색어가 없으면 R1 이 1차 리포트로 요약 · 검색어 · 페이지를 고른다", async () => {
    pages = [PAGE];
    replies = ["## 개요\n- 배포 요청 메일입니다", '```reviewfind\n{"summary":"금요일 배포","keywords":["배포"],"pages":["배포 절차"]}\n```', REVIEW];
    const stages: string[] = [];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [], onStage: (st) => stages.push(st) });
    expect(stages).toEqual(["detail", "find", "search", "write"]);
    const runs = prompts();
    expect(runs).toHaveLength(3);
    expect(runs[1]).toContain("# 1차 상세 분석");
    expect(runs[1]).toContain("배포 요청 메일입니다");
    // 펜스가 없으면 개요가 1차 요약, R1 의 요약이 한 줄 요약.
    expect(out.detail.summary).toBe("배포 요청 메일입니다");
    expect(out.summary).toBe("금요일 배포");
    expect(out.used.map((p) => p.stem)).toEqual(["배포 절차"]);
    expect(runs[2]).toContain("(요청 요약: 금요일 배포)");
    expect(runs[2]).toContain("따로 정한 질문 없음");
  });

  it("위키가 비어도 2차는 근거 없이 쓴다(검색을 건너뛴다)", async () => {
    replies = [DETAIL, REVIEW];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [] });
    expect(out.empty).toBe(true);
    expect(out.detail.summary).toBe("금요일 배포 요청");
    const runs = prompts();
    expect(runs).toHaveLength(2);
    expect(runs[1]).toContain("(위키가 비어 있습니다)");
    expect(calls.some((c) => c.cmd === "wiki_search")).toBe(false);
  });

  it("자료가 여럿이면 1차에 자료별 상세를 시키고, 읽지 못한 자료를 함께 싣는다", async () => {
    replies = [DETAIL, REVIEW];
    await r.reviewRequest({ root: "/v", input: ALL, route, ai, categories: [] });
    const [first] = prompts();
    expect(first).toContain("## 자료별 상세");
    expect(first).toContain("## 읽지 못한 자료");
  });

  it("1차가 비면 한 번 더 묻고, 그래도 비면 멈추지 않고 원본 자료로 2차를 쓴다", async () => {
    replies = ["", "", REVIEW];
    const notes: string[] = [];
    let early: string | undefined;
    const out = await r.reviewRequest({
      root: "/v",
      input: ALL,
      route,
      ai,
      categories: [],
      onNote: (n) => notes.push(n),
      onDetail: (d) => (early = d.error),
    });
    const runs = prompts();
    expect(runs).toHaveLength(3);
    expect(runs[1]).toBe(runs[0]);
    expect(notes).toEqual([r.RETRY_NOTE.detail]);
    expect(early).toContain("빈 응답");
    expect(out.detail.error).toContain("한 번 더 물어도 같았습니다");
    expect(out.detail.body).toContain("1차 상세 분석의 응답이 비어 있습니다");
    expect(out.detail.questions).toEqual([]);
    // 2차는 1차 대신 원본 자료(입력한 글 · 메일 · 읽지 못한 자료)를 싣는다 — 입력한 글을 따로 두 번 싣지 않는다.
    expect(runs[2]).toContain("1차 상세 분석의 응답이 비어 원본 자료를 대신 싣습니다");
    expect(runs[2]).toContain('<material id="m2" kind="메일" name="요청.eml">');
    expect(runs[2]).toContain("## 읽지 못한 자료");
    expect(runs[2]).not.toContain("<detail>");
    expect(runs[2]).not.toContain("<request>");
    expect(runs[2]).toContain("자료의 요청 사항마다");
    expect(out.answer).toContain("- 승인 후 배포한다 [[배포 절차]]");
    expect(out.error).toBeUndefined();
    expect(out.suggestion?.title).toBe("v2 운영 배포");
  });

  it("1차가 비어 위키가 있으면 R1 이 원본 자료로 검색어 · 페이지를 고른다", async () => {
    pages = [PAGE];
    replies = ["", "", '```reviewfind\n{"summary":"금요일 배포","keywords":["배포"],"pages":["배포 절차"]}\n```', REVIEW];
    const stages: string[] = [];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [], onStage: (st) => stages.push(st) });
    expect(stages).toEqual(["detail", "find", "search", "write"]);
    const runs = prompts();
    expect(runs).toHaveLength(4);
    expect(runs[2]).toContain("# 받은 요청 · 자료 (1차 상세 분석의 응답이 비어 원본 자료를 싣습니다)");
    expect(runs[2]).toContain("금요일에 v2 배포 부탁드립니다");
    expect(out.summary).toBe("금요일 배포");
    expect(out.used.map((p) => p.stem)).toEqual(["배포 절차"]);
  });

  it("두 번째에 1차가 오면 그것을 쓴다", async () => {
    replies = ["", DETAIL, REVIEW];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [] });
    expect(prompts()).toHaveLength(3);
    expect(out.detail.error).toBeUndefined();
    expect(out.detail.summary).toBe("금요일 배포 요청");
    expect(prompts()[2]).toContain("<detail>\n## 개요");
  });

  it("2차가 비면 한 번 더 묻고, 그래도 비면 1차와 찾은 위키 페이지로 결과를 낸다", async () => {
    pages = [PAGE];
    replies = [DETAIL, "", ""];
    const notes: string[] = [];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [], onNote: (n) => notes.push(n) });
    expect(prompts()).toHaveLength(3);
    expect(notes).toEqual([r.RETRY_NOTE.write]);
    expect(out.error).toContain("빈 응답");
    expect(out.detail.summary).toBe("금요일 배포 요청");
    expect(out.answer).toContain("2차 위키 검토의 응답이 비어 있습니다");
    expect(out.answer).toContain("- [[배포 절차|배포 절차]] — 운영 배포 순서");
    expect(out.answer).toContain("- Q1. 운영 배포 승인 절차는?");
    expect(out.cited.map((p) => p.stem)).toEqual(["배포 절차"]);
    expect(out.suggestion).toBeNull();
  });

  it("2차가 펜스만 주면 본문은 앱이 적고 업무 제안은 살린다", async () => {
    const fence = REVIEW.slice(REVIEW.indexOf("```reviewtask"));
    replies = [DETAIL, fence, fence];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: ["인프라"] });
    expect(out.error).toBeTruthy();
    expect(out.answer).toContain("- 위키가 비어 있습니다");
    expect(out.suggestion?.title).toBe("v2 운영 배포");
  });

  it("콘텐츠 필터로 실패하면 다시 묻지 않고 사유를 남긴 채 이어 간다", async () => {
    replies = [{ error: "FabriX 콘텐츠 필터에 막혔습니다", code: "content_filter" }, REVIEW];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [] });
    expect(prompts()).toHaveLength(2);
    expect(out.detail.error).toBe("FabriX 콘텐츠 필터에 막혔습니다");
    expect(out.answer).toContain("## 처리 제안");
  });

  it("설정 오류(인증 · 연결 · 모델)는 지금처럼 멈춘다", async () => {
    replies = [{ error: "FabriX HTTP 401 — invalid token", code: "invalid_api_key" }];
    await expect(r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [] })).rejects.toThrow("HTTP 401");
    expect(prompts()).toHaveLength(1);
    expect(calls.some((c) => c.cmd === "wiki_status")).toBe(false);
    // 2차에서 나도 멈춘다.
    calls.length = 0;
    replies = [DETAIL, { error: "FabriX 연결 정보가 없습니다 — 설정 → AI 에서 저장하세요." }];
    await expect(r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [] })).rejects.toThrow("연결 정보가 없습니다");
    expect(prompts()).toHaveLength(2);
  });

  it("1차 응답 — 펜스를 떼고 질문 · 검색어를 다듬는다, 펜스가 없으면 개요가 요약", () => {
    const d = r.parseDetail(DETAIL);
    expect(d).toEqual({
      body: "## 개요\n- 금요일 v2 운영 배포를 요청한 메일\n## 요청 사항\n- 홍길동 → 금요일까지 v2 배포",
      summary: "금요일 배포 요청",
      keywords: ["배포", "승인"],
      questions: ["운영 배포 승인 절차는?"],
    });
    const many = r.parseDetail('## 개요\n- 가\n## 요청 사항\n- 나\n```reviewdetail\n{"questions":["a","a","b","c","d","e","f","g"],"keywords":"x"}\n```');
    expect(many.questions).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(many.keywords).toEqual([]);
    expect(many.summary).toBe("가");
  });

  it("1차 입력 — 파일별 리포트가 있으면 원본 대신 리포트를 싣는다", () => {
    const input = { subject: "배포", materials: [TEXT_M, { ...FILE_M, report: REPORT }] };
    const t = r.requestText(input, { reports: true });
    expect(t).toContain('name="자료/절차.docx" source="파일별 리포트">');
    expect(t).toContain("절차 리포트 본문");
    expect(t).not.toContain("배포 절차 본문");
    expect(r.requestText(input)).toContain("배포 절차 본문");
  });

  it("긴 자료 요약 — 펜스 · 제목 표시를 걷는다", async () => {
    replies = ["```\n## 요약\n- 배포는 금요일\n```"];
    const d = await r.digestMaterial({ subject: "배포", material: { ...TEXT_M, text: "가".repeat(5000) }, route });
    expect(d).toBe("요약\n- 배포는 금요일");
    const prompt = (calls.find((c) => c.cmd === "run_agent")!.args.args as { prompt: string }).prompt;
    expect(prompt).toContain("1,200자 이내");
  });
});

describe("파일별 상세 리포트", () => {
  const route = { model: "m", connection: "c" } as never;

  it("문단 경계로 나누고, 부분 상한을 넘으면 cut", () => {
    const para = (c: string, n: number) => c.repeat(n);
    const text = [para("가", 60), para("나", 60), para("다", 60)].join("\n\n");
    const { parts, cut } = r.splitParts(text, 100, 4);
    expect(parts).toEqual([para("가", 60), para("나", 60), para("다", 60)]);
    expect(cut).toBe(false);
    const over = r.splitParts(text, 100, 2);
    expect(over.parts.length).toBe(2);
    expect(over.cut).toBe(true);
    // 경계가 없으면 그 자리에서 자른다.
    expect(r.splitParts("가".repeat(250), 100, 4).parts.map((p) => p.length)).toEqual([100, 100, 50]);
    expect(r.reportCalls({ ...FILE_M, text: "가".repeat(r.REPORT_PART_CHARS * 2 + 10) })).toBe(4);
    expect(r.reportCalls(FILE_M)).toBe(1);
    expect(r.reportCalls({ ...FILE_M, kind: "image", text: "" })).toBe(0);
  });

  it("리포트 응답 — 펜스를 떼고 핵심 요약을 꺼낸다, 펜스가 없으면 본문 앞부분", () => {
    const got = r.parseFileReport('## 개요\n- 배포 절차\n\n```filereport\n{"summary": "금요일 배포 절차"}\n```');
    expect(got).toEqual({ body: "## 개요\n- 배포 절차", summary: "금요일 배포 절차" });
    expect(r.parseFileReport("## 개요\n배포 절차를 적은 문서").summary).toBe("배포 절차를 적은 문서");
    expect(r.demote("## 개요\n### 1장\n본문 ## 아님", 2)).toBe("#### 개요\n##### 1장\n본문 ## 아님");
  });

  it("짧은 자료는 한 번, 긴 자료는 부분마다 쓰고 합친다(실패한 부분은 사유만)", async () => {
    replies = ['## 개요\n- 한 번\n```filereport\n{"summary":"한 번 요약"}\n```'];
    const one = await r.fileReport({ material: FILE_M, subject: "배포", request: "검토 부탁", route });
    expect(one).toMatchObject({ body: "## 개요\n- 한 번", summary: "한 번 요약", parts: 1 });
    const prompt = (calls.find((c) => c.cmd === "run_agent")!.args.args as { prompt: string }).prompt;
    expect(prompt).toContain("## 주요 내용");
    expect(prompt).toContain("<request>");
    expect(prompt).toContain("```filereport");

    calls.length = 0;
    const long = { ...FILE_M, text: ["가".repeat(r.REPORT_PART_CHARS - 10), "나".repeat(500)].join("\n\n") };
    replies = ['## 개요\n- 부분 1\n```filereport\n{"summary":"하나"}\n```', "", '## 개요\n- 전체\n```filereport\n{"summary":"전체 요약"}\n```'];
    const steps: string[] = [];
    const two = await r.fileReport({ material: long, subject: "배포", route, onPart: (n, t) => steps.push(`${n}/${t}`) });
    expect(steps).toEqual(["1/2", "2/2", "3/2"]);
    expect(two.parts).toBe(2);
    expect(two.summary).toBe("전체 요약");
    expect(two.body).toContain("## 부분별 상세");
    expect(two.body).toContain("### 부분 1/2");
    expect(two.body).toContain("#### 개요\n- 부분 1");
    expect(two.body).toContain("(이 부분의 리포트를 쓰지 못했습니다");
    expect(two.error).toBe("2부분 중 1부분을 쓰지 못했습니다");
    // 그림 자료는 호출 없이 그림 분석 글.
    calls.length = 0;
    const img = await r.fileReport({ material: { ...FILE_M, kind: "image", text: "", images: [{ path: "/x.png", name: "x.png", text: "오류 화면" }] }, subject: "", route });
    expect(img).toMatchObject({ body: "오류 화면", parts: 0 });
    expect(calls.some((c) => c.cmd === "run_agent")).toBe(false);
  });

  it("따로 저장하는 리포트 — 이름은 순번 · 확장자 괄호, 노트는 핵심 요약 · 원본 · 1차로 가는 링크", () => {
    const at = "2026-12-11 10:00";
    const input = { subject: "배포", materials: [TEXT_M, { ...FILE_M, report: REPORT }] };
    expect(r.reportFileNames(input.materials)).toEqual({ m3: "01 절차 (docx)" });
    const file = r.fileReportNote({ title: "배포", material: { ...FILE_M, report: REPORT }, at, back: "[[d/1차 상세 분석|1차 상세 분석]]" });
    expect(file.startsWith("# 자료/절차.docx — 파일별 리포트\n")).toBe(true);
    expect(file).toContain("> 이 자료를 함께 읽은 리포트 — [[d/1차 상세 분석|1차 상세 분석]]");
    expect(file).toContain("## 핵심 요약\n\n절차 핵심");
    expect(file).toContain("- 원본: [절차.docx](file:///C:/");
    expect(r.fileUrl("/home/a b/(x).md")).toBe("file:///home/a%20b/%28x%29.md");
  });
});

describe("분석 폴더 · 링크", () => {
  const FILE_R = { ...FILE_M, id: "m4", report: REPORT };
  const input = { subject: "운영 배포 요청", materials: [TEXT_M, MAIL_M, FILE_R, DRM_M] };
  const page = PAGE as WikiPageMeta;
  const outcome: ReviewOutcome = {
    detail: r.parseDetail(DETAIL),
    answer: "## 요약\n- 승인 후 배포 [[배포 절차]]\n## 질의별 답\n### Q1. 운영 배포 승인 절차는?\n- 팀장 승인",
    suggestion: r.parseReviewTask(REVIEW, ["인프라"]),
    cited: [page],
    used: [page],
    empty: false,
    summary: "금요일 배포 요청",
  };
  const dir = "요청 분석/2026-12-12 v2 운영 배포";
  const at = "2026-12-12 10:00";
  const detailLink = `[[${dir}/1차 상세 분석|1차 상세 분석]]`;
  const wikiLink = `[[${dir}/2차 위키 검토|2차 위키 검토]]`;
  const fileLink = `[[${dir}/파일별 리포트/01 절차 (docx)|01 절차 (docx)]]`;

  it("이름 · 링크 — 날짜 제목 폴더, 부분 경로 위키 링크에 별칭", () => {
    expect(r.analysisDirName("2026-12-12", "v2: 운영/배포")).toBe("2026-12-12 v2- 운영-배포");
    expect(r.analysisLinks(dir, input.materials)).toEqual({ detail: detailLink, wiki: wikiLink, files: { m4: fileLink } });
    expect(r.analysisLinks(dir, input.materials, "Tasks/x/요청").wiki).toBe("[[Tasks/x/요청|2차 위키 검토]]");
    expect(r.wikiLink("a/b", "x|[y]")).toBe("[[a/b|x--y-]]");
  });

  it("분석 폴더의 노트 — 1차 · 2차 · 파일별, 서로 링크하고 받은 자료 · 그림 · 읽지 못한 자료는 1차에", () => {
    const files = r.analysisFiles({
      title: "v2 운영 배포",
      input,
      outcome,
      dir,
      at,
      images: { "/tmp/review/1/01-화면.png": "images/01-화면.png" },
      emls: { "C:/메일/요청.eml": "요청.eml" },
    });
    expect(files.map((f) => f.rel)).toEqual(["1차 상세 분석.md", "2차 위키 검토.md", "파일별 리포트/01 절차 (docx).md"]);
    const [detail, wiki, file] = files.map((f) => f.text) as [string, string, string];
    expect(detail.startsWith("# 1차 상세 분석 — v2 운영 배포\n")).toBe(true);
    expect(detail).toContain("자료 4건(읽지 못함 1)");
    expect(detail).toContain(`> 이 리포트로 위키에 다시 물은 결과 — ${wikiLink}`);
    expect(detail).toContain("## 요청 사항\n- 홍길동 → 금요일까지 v2 배포");
    expect(detail).toContain("### 2. 요청.eml — 메일");
    expect(detail).toContain("- 원본 메일: [요청.eml](");
    expect(detail).toContain("![](images/01-화면.png)");
    expect(detail).toContain("**화면.png** — 이미지 분석");
    expect(detail).toContain(`- 파일별 리포트: ${fileLink}`);
    expect(detail).toContain("**핵심 요약** — 절차 핵심");
    expect(detail).not.toContain("절차 리포트 본문");
    expect(detail).toContain("## 읽지 못한 자료");
    expect(detail).toContain("- 자료/보고서.docx — DRM(SoftCamp)");
    expect(wiki.startsWith("# 2차 위키 검토 — v2 운영 배포\n")).toBe(true);
    expect(wiki).toContain(`> 바탕 — ${detailLink} · 파일별 리포트 1건`);
    expect(wiki).toContain("### Q1. 운영 배포 승인 절차는?");
    expect(wiki).toContain("## 근거 페이지\n\n- [[배포 절차|배포 절차]]");
    expect(file).toContain(`> 이 자료를 함께 읽은 리포트 — ${detailLink}`);
    expect(file).toContain("절차 리포트 본문");
    // 허브(서브업무 노트 · 위키 등록)가 있으면 2차는 따로 쓰지 않고 허브로 잇는다. 복사하지 않은 메일은 원래 경로로.
    const hubbed = r.analysisFiles({ title: "x", input, outcome, dir, at, wikiAt: "Tasks/x/요청" });
    expect(hubbed.map((f) => f.rel)).not.toContain("2차 위키 검토.md");
    expect(hubbed[0]!.text).toContain("[[Tasks/x/요청|2차 위키 검토]]");
    expect(hubbed[0]!.text).toContain("(file:///C:/%EB%A9%94%EC%9D%BC/%EC%9A%94%EC%B2%AD.eml)");
  });

  it("허브 노트 — 할 일 · 원본 리포트 링크 · 2차 전문(제목 한 단계 내림)", () => {
    const links = r.analysisLinks(dir, input.materials, "Tasks/x/요청");
    const md = r.hubNote({ title: "v2 운영 배포", input, outcome, links, dir, at, copied: { images: 1, emls: 1 } });
    expect(md.startsWith("# v2 운영 배포\n")).toBe(true);
    expect(md).toContain("자료 4건(읽지 못함 1) · 파일별 리포트 1건");
    expect(md).toContain("## 할 일\n\n- [ ] 승인 받기\n- [ ] 배포");
    expect(md).toContain(`- ${detailLink} — 자료만 읽고 무슨 내용인지 쓴 1차 리포트: 금요일 배포 요청`);
    expect(md).toContain(`- 파일별 리포트 1건 — ${fileLink}`);
    expect(md).toContain(`- 받은 자료 — \`${dir}/\` · 원본 메일 1통 · 그림 1장`);
    expect(md).toContain("- 읽지 못한 자료 1건");
    expect(md).toContain("## 2차 위키 검토\n\n### 요약");
    expect(md).toContain("#### Q1. 운영 배포 승인 절차는?");
  });

  it("신규 업무 index.md — 요청 분석 · 할 일 · 확인 필요 · 진행 기록, 없는 섹션은 만들고 두 번 넣지 않는다", () => {
    const plan = r.analysisIndexPlan({ outcome, materials: input.materials, dir, date: "2026-12-12" });
    expect(plan.blocks.map((b) => b.heading)).toEqual(["## 요청 분석", "## 할 일", "## 확인 필요", "## 진행 기록"]);
    expect(plan.blocks.every((b) => b.path === "index.md")).toBe(true);
    const index = "# v2 운영 배포\n\n## 할 일\n\n- [ ] 기존 할 일\n";
    const once = applyBriefFile(index, plan.blocks, []).text;
    expect(once).toContain(`- 12/12(토) ${wikiLink} · ${detailLink} · 파일별 리포트 1건\n  - 금요일 배포\n  - 파일별: ${fileLink}`);
    expect(once).toContain("- [ ] 기존 할 일\n\n- [ ] 승인 받기\n- [ ] 배포");
    // 없던 섹션은 진행 기록 앞에 만든다.
    expect(once.indexOf("## 요청 분석")).toBeLessThan(once.indexOf("## 진행 기록"));
    expect(once).toContain("## 확인 필요");
    expect(once).toContain("- 배포 창 시간");
    expect(once).toContain(`- 12/12(토) 요청 접수 · 분석 — [[${dir}/2차 위키 검토|요청 분석]]`);
    expect(applyBriefFile(once, plan.blocks, []).text).toBe(once);
    // 할 일 · 확인 필요가 없으면 그 블록은 만들지 않는다.
    const bare = r.analysisIndexPlan({ outcome: { ...outcome, suggestion: null }, materials: [TEXT_M], dir, date: "2026-12-12" });
    expect(bare.blocks.map((b) => b.heading)).toEqual(["## 요청 분석", "## 진행 기록"]);
  });

  it("1차가 비었던 분석의 노트 — 1차 노트는 안내 줄 + 받은 자료, 허브는 1차 요약 없이 링크", () => {
    const blank = { ...outcome, detail: r.blankDetail("AI 가 빈 응답을 보냈습니다") };
    const [detail] = r.analysisFiles({ title: "v2 운영 배포", input, outcome: blank, dir, at }).map((f) => f.text) as [string];
    expect(detail).toContain("> 1차 상세 분석의 응답이 비어 있습니다 — AI 가 빈 응답을 보냈습니다");
    expect(detail).toContain("## 받은 자료");
    expect(detail).toContain("### 2. 요청.eml — 메일");
    const md = r.hubNote({ title: "x", input, outcome: blank, links: r.analysisLinks(dir, input.materials), dir, at });
    expect(md).toContain(`- ${detailLink} — 자료만 읽고 무슨 내용인지 쓴 1차 리포트\n`);
    expect(r.outcomeText(blank)).toBe(outcome.answer);
  });

  it("메모 · 기존 업무에 넣는 글 — 2차 전문 + 1차 요약", () => {
    expect(r.outcomeText(outcome)).toBe(`${outcome.answer}\n\n## 1차 상세 분석 요약\n\n금요일 배포 요청`);
  });
});
