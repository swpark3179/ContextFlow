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

  it("요청 분석 → 근거 찾기 → 검토, 인용 페이지와 제안을 돌려준다", async () => {
    pages = [PAGE];
    replies = ['```reviewfind\n{"summary":"금요일 배포 요청","keywords":["배포","승인"],"pages":[]}\n```', REVIEW];
    const partial: string[] = [];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: ["인프라"], onPartial: (t) => partial.push(t) });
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
    // 자료가 하나면 자료별 핵심 섹션을 시키지 않는다.
    expect(runs[1]).not.toContain("## 자료별 핵심");
    // 검색어로 찾았다.
    expect(calls.find((c) => c.cmd === "wiki_search")!.args.query).toBe("배포 승인");
  });

  it("위키가 비어도 근거 없이 검토한다(요청 분석 · 검색을 건너뛴다)", async () => {
    replies = [REVIEW];
    const out = await r.reviewRequest({ root: "/v", input: MAIL, route, ai, categories: [] });
    expect(out.empty).toBe(true);
    expect(calls.filter((c) => c.cmd === "run_agent")).toHaveLength(1);
    expect(calls.some((c) => c.cmd === "wiki_search")).toBe(false);
  });

  it("자료가 여럿이면 자료별 핵심을 시킨다", async () => {
    replies = [REVIEW];
    await r.reviewRequest({ root: "/v", input: ALL, route, ai, categories: [] });
    const prompt = (calls.find((c) => c.cmd === "run_agent")!.args.args as { prompt: string }).prompt;
    expect(prompt).toContain("## 자료별 핵심");
    expect(prompt).toContain("## 읽지 못한 자료");
  });

  it("긴 자료 요약 — 펜스 · 제목 표시를 걷는다", async () => {
    replies = ["```\n## 요약\n- 배포는 금요일\n```"];
    const d = await r.digestMaterial({ subject: "배포", material: { ...TEXT_M, text: "가".repeat(5000) }, route });
    expect(d).toBe("요약\n- 배포는 금요일");
    const prompt = (calls.find((c) => c.cmd === "run_agent")!.args.args as { prompt: string }).prompt;
    expect(prompt).toContain("1,200자 이내");
  });

  it("등록 노트 — 할 일 체크박스 · 분석 · 받은 자료 · 그림 · 읽지 못한 자료", () => {
    const outcome = { answer: "## 요약\n- x", suggestion: r.parseReviewTask(REVIEW, ["인프라"]), cited: [], used: [], empty: false, summary: "" };
    const md = r.reviewNote({
      title: "v2 운영 배포",
      input: ALL,
      outcome,
      images: { "/tmp/review/1/01-화면.png": "images/01-화면.png" },
      emls: { "C:/메일/요청.eml": "요청.eml" },
      at: "2026-12-09 10:00",
    });
    expect(md.startsWith("# v2 운영 배포\n")).toBe(true);
    expect(md).toContain("자료 3건(읽지 못함 1)");
    expect(md).toContain("- [ ] 승인 받기");
    expect(md).toContain("### 1. 입력한 글");
    expect(md).toContain("### 2. 요청.eml — 메일");
    expect(md).toContain("- 원본 메일: [요청.eml](");
    expect(md).toContain("> 금요일에 v2 배포 부탁드립니다.");
    expect(md).toContain("![](images/01-화면.png)");
    expect(md).toContain("**화면.png** — 이미지 분석");
    expect(md).toContain("**x.gif** — 분석하지 못함: 실패");
    expect(md).toContain("## 읽지 못한 자료");
    expect(md).toContain("- 자료/보고서.docx — DRM(SoftCamp) 으로 암호화된 파일로 보입니다 ([원본](file:///C:/");
    // 위키 등록 — 복사하지 않았으면 원본 경로로 잇는다.
    const wiki = r.reviewNote({ title: "x", input: MAIL, outcome, at: "2026-12-09 10:00", via: "요청 분석" });
    expect(wiki).toContain("(file:///C:/%EB%A9%94%EC%9D%BC/%EC%9A%94%EC%B2%AD.eml)");
    expect(r.fileUrl("/home/a b/(x).md")).toBe("file:///home/a%20b/%28x%29.md");
  });
});

describe("파일별 상세 리포트", () => {
  const route = { model: "m", connection: "c" } as never;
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

  it("옮길 내용 — 요약 · 원본 · 둘 다, 따로 저장한 리포트는 링크로", () => {
    const outcome = { answer: "## 요약\n- x", suggestion: null, cited: [], used: [], empty: false, summary: "" };
    const report = { body: "## 개요\n- 절차 리포트 본문\n### 1장\n- 빌드", summary: "절차 핵심", parts: 1 };
    const input = { subject: "배포", materials: [TEXT_M, { ...FILE_M, report }] };
    const at = "2026-12-11 10:00";
    const sum = r.reviewNote({ title: "x", input, outcome, at, scope: "summary" });
    expect(sum).toContain("파일별 리포트 1건(요약)");
    expect(sum).toContain("**핵심 요약**\n\n절차 핵심");
    expect(sum).not.toContain("절차 리포트 본문");
    expect(sum).not.toContain("> 배포 절차 본문");
    const full = r.reviewNote({ title: "x", input, outcome, at, scope: "full" });
    expect(full).not.toContain("**핵심 요약**");
    expect(full).toContain("#### 개요\n- 절차 리포트 본문\n##### 1장");
    const both = r.reviewNote({ title: "x", input, outcome, at, scope: "both" });
    expect(both).toContain("**핵심 요약**");
    expect(both).toContain("절차 리포트 본문");
    // 범위가 없으면 예전처럼 원본을 인용한다.
    expect(r.reviewNote({ title: "x", input, outcome, at })).toContain("> 배포 절차 본문");
    const names = r.reportFileNames(input.materials);
    expect(names).toEqual({ m3: "01 절차 (docx)" });
    const linked = r.reviewNote({ title: "x", input, outcome, at, scope: "both", reportLinks: { m3: "Reports/x/01 절차 (docx)" } });
    expect(linked).toContain("**파일별 리포트** — [[Reports/x/01 절차 (docx)]]");
    expect(linked).not.toContain("절차 리포트 본문");
    const file = r.fileReportNote({ title: "배포", material: { ...FILE_M, report }, at });
    expect(file.startsWith("# 자료/절차.docx — 파일별 리포트\n")).toBe(true);
    expect(file).toContain("## 핵심 요약\n\n절차 핵심");
    expect(file).toContain("- 원본: [절차.docx](file:///C:/");
  });
});
