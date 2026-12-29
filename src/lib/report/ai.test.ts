/**
 * 유형 나누기와 보고서 쓰기 — AI 를 부르는 두 길. 지킬 약속: 받은 묶음은 바로 저장하고, 앞 묶음의 이름을 다음 묶음에
 * 알려 주며, 설정이 잘못된 실패는 거듭하지 않는다. 연락처는 나가지 않는다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../ai";

type Reply = string | { text?: string; error?: string; code?: string; truncated?: boolean };
const runs: { model: string; prompt: string }[] = [];
let replies: (Reply | ((prompt: string) => Reply))[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: ((ev: RunEvent) => void) | null = null;
  },
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd !== "run_agent") return null;
    const a = args.args as { model: string; prompt: string };
    runs.push({ model: a.model, prompt: a.prompt });
    const next = replies.shift() ?? "";
    const got = typeof next === "function" ? next(a.prompt) : next;
    const r = typeof got === "string" ? { text: got } : got;
    const ch = args.onEvent as { onmessage: (ev: RunEvent) => void };
    queueMicrotask(() => {
      if (r.text) ch.onmessage({ type: "textDelta", delta: r.text });
      if (r.truncated) ch.onmessage({ type: "truncated" } as RunEvent);
      if (r.error) ch.onmessage({ type: "error", message: r.error, permanent: true, code: r.code } as RunEvent);
      ch.onmessage({ type: "end", code: null, status: r.error ? "failed" : "succeeded" } as RunEvent);
    });
    return `run-${runs.length}`;
  },
}));
vi.stubGlobal("window", { setTimeout, clearTimeout });

const c = await import("./classify");
const w = await import("./write");
const { reportData } = await import("./material");
const { periodOf } = await import("./period");
const { CATS, DNS, row, task, TYPES } = await import("./fixtures");

const ROUTE = { model: "m" };
const fence = (label: string, v: unknown) => "```" + label + "\n" + JSON.stringify(v) + "\n```";
const units = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ entryId: 100 + i, title: `업무 ${i}`, category: "운영", body: "" }));

beforeEach(() => {
  runs.length = 0;
  replies = [];
});

describe("분류 답 읽기", () => {
  it("없는 번호 · 빈 이름 · 두 번째 배정 · 미분류를 버린다", () => {
    const got = c.parseClassify(
      fence("types", {
        types: [
          { name: " 장애  분석 ", works: ["W1", "2", "W9"] },
          { name: "개발", works: ["W2", "W3"] },
          { name: "", works: ["W4"] },
          { name: "미분류", works: ["W4"] },
          { name: "틀림" },
        ],
      }),
      4,
    );
    expect([...got]).toEqual([
      [0, "장애 분석"],
      [1, "장애 분석"],
      [2, "개발"],
    ]);
  });
  it("잘린 답은 온 데까지 읽는다", () => {
    const got = c.parseClassify('```types\n{"types":[{"name":"개발","works":["W1","W2"]},{"name":"분석","works":["W3', 5);
    expect(got.get(0)).toBe("개발");
    expect(got.get(1)).toBe("개발");
  });
});

describe("유형 나누기", () => {
  it("묶음마다 저장하고 새 이름을 다음 묶음에 싣는다", async () => {
    const all = (name: string) => (prompt: string) =>
      fence("types", { types: [{ name, works: prompt.match(/^W\d+ \|/gm)!.map((x) => x.slice(0, -2)) }] });
    replies = [all("배치 개발"), all("배치 개발")];
    const saved: { entryId: number; name: string }[][] = [];
    const r = await c.classifyUnits({ units: units(c.BATCH + 5), known: ["장애 대응"], route: ROUTE, save: async (x) => void saved.push(x) });
    expect(r).toEqual({ assigned: c.BATCH + 5, left: 0, warning: null });
    expect(saved.map((x) => x.length)).toEqual([c.BATCH, 5]);
    expect(saved[1]![0]).toEqual({ entryId: 100 + c.BATCH, name: "배치 개발" });
    expect(runs[0]!.prompt).toContain("- 장애 대응");
    expect(runs[0]!.prompt).not.toContain("- 배치 개발\n");
    expect(runs[1]!.prompt).toContain("- 배치 개발\n");
    expect(c.classifyCalls(c.BATCH + 5)).toBe(2);
  });

  it("잘려서 빠진 업무는 한 번 더 묻는다", async () => {
    replies = [
      { text: '```types\n{"types":[{"name":"가","works":["W1"]},', truncated: true },
      fence("types", { types: [{ name: "나", works: ["W1", "W2"] }] }),
    ];
    const saved: { entryId: number; name: string }[] = [];
    const r = await c.classifyUnits({ units: units(3), known: [], route: ROUTE, save: async (x) => void saved.push(...x) });
    expect(saved).toEqual([
      { entryId: 100, name: "가" },
      { entryId: 101, name: "나" },
      { entryId: 102, name: "나" },
    ]);
    expect(r.left).toBe(0);
  });

  it("빠뜨린 업무는 다시 묻지 않고 남은 수를 알린다", async () => {
    replies = [fence("types", { types: [{ name: "가", works: ["W1"] }] })];
    const r = await c.classifyUnits({ units: units(3), known: [], route: ROUTE, save: async () => {} });
    expect(runs).toHaveLength(1);
    expect(r).toMatchObject({ assigned: 1, left: 2 });
    expect(r.warning).toContain("2개 업무");
  });

  it("설정이 잘못됐으면 다음 묶음을 보내지 않고, 콘텐츠 필터면 이어 간다", async () => {
    replies = [{ error: "HTTP 401 인증 실패" }];
    await expect(c.classifyUnits({ units: units(c.BATCH * 2), known: [], route: ROUTE, save: async () => {} })).rejects.toThrow("401");
    expect(runs).toHaveLength(1);

    replies = [{ error: "콘텐츠 필터에 걸렸습니다", code: "content_filter" }, fence("types", { types: [{ name: "가", works: ["W1"] }] })];
    const r = await c.classifyUnits({ units: units(c.BATCH + 1), known: [], route: ROUTE, save: async () => {} });
    expect(r).toMatchObject({ assigned: 1, left: c.BATCH });
    expect(r.warning).toContain("콘텐츠 필터");
  });

  it("하나도 못 정했으면 던지고, 취소하면 그 뒤를 보내지 않는다", async () => {
    replies = ["모르겠습니다"];
    await expect(c.classifyUnits({ units: units(2), known: [], route: ROUTE, save: async () => {} })).rejects.toThrow("유형을 읽지 못했습니다");
    runs.length = 0;
    const ctl = new AbortController();
    replies = [fence("types", { types: [{ name: "가", works: ["W1"] }] })];
    const save = vi.fn(async () => ctl.abort());
    await expect(
      c.classifyUnits({ units: units(c.BATCH + 1), known: [], route: ROUTE, signal: ctl.signal, save }),
    ).rejects.toThrow("취소");
    // 끝난 묶음은 저장됐다.
    expect(save).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(1);
  });

  it("연락처를 가린다", () => {
    const p = c.buildClassifyPrompt([{ entryId: 1, title: "a@b.com 문의", category: "", body: "010-1234-5678 로 회신" }], []);
    expect(p).not.toMatch(/a@b\.com|010-1234/);
  });
});

const data = (n: number) =>
  reportData({
    period: periodOf("month", "2026-12-01"),
    today: "2026-12-29",
    range: {
      types: TYPES,
      rows: [
        ...Array.from({ length: n }, (_, i) =>
          row("2026-12-02", `업무 ${String(i).padStart(3, "0")}`, { folder: `/v/Tasks/${i}`, typeId: 1, body: `메모 ${i}` }),
        ),
        row("2026-12-03", "DNS 서버에 a.com 을 1.1.1.1 에 맵핑", { tplId: "dns" }),
      ],
    },
    ctx: { metric: "count", tasks: [task("/v/Tasks/0", { status: "on-hold" })], templates: [DNS], categories: CATS },
  });
const AI = { packs: [], settings: null };
const base = { route: ROUTE, ai: AI };

describe("보고서 쓰기", () => {
  it("업무가 적으면 고르지 않고 바로 쓴다", async () => {
    const d = data(3);
    expect(w.writeCalls(d.works)).toBe(1);
    replies = ["## 핵심 요약\n- 끝"];
    const loadDetail = vi.fn(async () => "락 경합이 원인");
    const r = await w.writeReport({ ...base, data: d, loadDetail });
    expect(runs).toHaveLength(1);
    expect(loadDetail).toHaveBeenCalledTimes(3);
    expect(runs[0]!.prompt).toContain("락 경합이 원인");
    // 인라인은 업무 목록이 아니라 표로만 간다.
    expect(runs[0]!.prompt).not.toContain("a.com");
    expect(runs[0]!.prompt).toContain("| DNS 매핑 |");
    expect(runs[0]!.prompt).toContain("보류");
    expect(r).toEqual({ aiText: "## 핵심 요약\n- 끝", warnings: [] });
  });

  it("많으면 먼저 고르고, 고른 것만 내용을 읽는다", async () => {
    const d = data(20);
    expect(w.writeCalls(d.works)).toBe(2);
    replies = [
      fence("picks", {
        picks: [
          { id: "W5", kind: "result", score: 5, why: "끝냈다" },
          { id: "w2", kind: "tech", score: 5, why: "원인을 밝혔다" },
          { id: "W99", kind: "tech", score: 5 },
          { id: "W2", kind: "tech", score: 1 },
        ],
      }),
      "글",
    ];
    const read: string[] = [];
    await w.writeReport({ ...base, data: d, loadDetail: async (x) => (read.push(x.ref), `내용 ${x.ref}`) });
    expect(read).toEqual(["W2", "W5"]);
    expect(runs[1]!.prompt).toContain('<work id="W2">');
    expect(runs[1]!.prompt).toContain("고른 까닭(기술): 원인을 밝혔다");
    expect(runs[1]!.prompt).not.toContain('<work id="W3">');
    // 나머지도 한 줄씩은 간다.
    expect(runs[1]!.prompt).toMatch(/^W3 \|/m);
  });

  it("고르기에 실패해도 많이 한 업무를 근거로 쓰고 그 사실을 알린다", async () => {
    replies = ["못 고르겠습니다", "글"];
    const r = await w.writeReport({ ...base, data: data(20), loadDetail: async () => "" });
    expect(runs[1]!.prompt.match(/<work id=/g)).toHaveLength(w.DETAIL_MAX);
    expect(r.warnings.join()).toContain("업무 고르기");
  });

  it("인증 실패면 쓰기로 넘어가지 않는다", async () => {
    replies = [{ error: "HTTP 403 권한 없음" }];
    await expect(w.writeReport({ ...base, data: data(20), loadDetail: async () => "" })).rejects.toThrow("403");
    expect(runs).toHaveLength(1);
  });

  it("잘린 글은 쓰되 알리고, 빈 글은 던진다", async () => {
    replies = [{ text: "## 핵심 요약\n- 여기까", truncated: true }];
    expect((await w.writeReport({ ...base, data: data(1), loadDetail: async () => "" })).warnings[0]).toContain("잘렸습니다");
    replies = [""];
    await expect(w.writeReport({ ...base, data: data(1), loadDetail: async () => "" })).rejects.toThrow("비어");
  });

  it("내용을 읽다 실패하면 적어 둔 메모로 쓴다", async () => {
    replies = ["글"];
    await w.writeReport({ ...base, data: data(1), loadDetail: async () => Promise.reject(new Error("x")) });
    expect(runs[0]!.prompt).toContain("12-02 메모 0");
  });

  it("한 해치도 상한 안에서 나눠 읽고, 넘치는 업무 수를 알린다", () => {
    const works = data(3000).works.map((x) => ({ ...x, note: "길".repeat(280) }));
    const { parts, dropped } = w.partsOf(works);
    expect(parts).toHaveLength(w.PARTS_MAX);
    expect(dropped).toBeGreaterThan(0);
    expect(parts.flat().length + dropped).toBe(3000);
    for (const p of parts) expect(p.join("\n").length).toBeLessThanOrEqual(w.PART_CHARS);
  });
});
