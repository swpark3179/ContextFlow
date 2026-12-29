/**
 * 업무 리포트 스토어 — 유형 나누기 → 보고서 → 저장이 이어지는 길. 지킬 약속: 취소해도 끝난 묶음은 남고, 도는 동안
 * 기간을 넘겨도 결과는 시작한 기간에 붙으며, 저장은 앞의 것을 `.history` 에 남기고 덮는다. Vault 가 바뀌면 섞이지 않는다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../lib/ai";
import type { RangeRow } from "../lib/api";

const calls: { cmd: string; args: Record<string, any> }[] = [];
const files = new Map<string, string>();
let rows: RangeRow[] = [];
let types: { id: number; name: string }[] = [];
/** `run_agent` 의 답. 멈춰 두면(`null`) 취소할 때까지 끝나지 않는다. */
let answer: (prompt: string) => string | null = () => "";
let failWith: string | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: ((ev: RunEvent) => void) | null = null;
  },
  invoke: async (cmd: string, args: Record<string, any> = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "day_range":
        return { rows: rows.filter((r) => args.from <= r.day && r.day <= args.to), types };
      case "assign_work_types":
        for (const it of args.items as { entryId: number; name: string | null }[]) {
          if (it.name && !types.some((t) => t.name === it.name)) types = [...types, { id: types.length + 1, name: it.name }];
          rows = rows.map((r) =>
            r.id === it.entryId ? { ...r, typeId: types.find((t) => t.name === it.name)?.id ?? null, typeSource: args.source } : r,
          );
        }
        return args.items.length;
      case "rename_work_type": {
        const twin = types.find((t) => t.name === args.name && t.id !== args.id);
        return twin ?? { id: args.id, name: args.name };
      }
      case "path_exists":
        return files.has(args.path);
      case "read_text_file":
        return files.get(args.path) ?? "";
      case "write_text_file":
        files.set(args.path, args.content);
        return null;
      case "get_inline_templates":
      case "inline_counts":
        return [];
      case "get_work_settings":
        return { categories: [] };
      case "run_agent": {
        const text = failWith ? "" : answer(args.args.prompt as string);
        const ch = args.onEvent as { onmessage: (ev: RunEvent) => void };
        if (text === null) return "run-x";
        queueMicrotask(() => {
          if (failWith) ch.onmessage({ type: "error", message: failWith, permanent: true } as RunEvent);
          else ch.onmessage({ type: "textDelta", delta: text });
          ch.onmessage({ type: "end", code: null, status: failWith ? "failed" : "succeeded" } as RunEvent);
        });
        return "run-x";
      }
      default:
        return null;
    }
  },
}));
vi.stubGlobal("window", { setTimeout, clearTimeout });

const { DEFAULT_SLOTS } = await import("../lib/ai");
const { periodOf } = await import("../lib/report/period");
const { useAi } = await import("./aiStore");
const { useStore, DEFAULT_SETTINGS } = await import("./useStore");
const { reportPath, useReport } = await import("./reportStore");

const NOV = periodOf("month", "2026-11-10");
const OCT = periodOf("month", "2026-10-10");
const FABRIX = { endpointUrl: "https://f.test", clientKey: "c", openapiToken: "t", allowInvalidCerts: false };
const line = (id: number, day: string, title: string): RangeRow => ({
  id, day, folder: null, title, body: "", at: "09:00", unit: `free:${title}`, typeId: null, typeSource: null, work: null,
});
const fence = (v: unknown) => "```types\n" + JSON.stringify(v) + "\n```";
/** 분류를 물으면 모두 한 유형으로, 보고서를 물으면 글을 준다. */
const good = (prompt: string) => {
  const refs = [...prompt.matchAll(/^(W\d+) \|/gm)].map((m) => m[1]);
  return prompt.includes("```types") ? fence({ types: [{ name: "문서 정리", works: refs }] }) : "## 핵심 요약\n- 정리함 ({W1})";
};
const st = () => useReport.getState();
const agentRuns = () => calls.filter((c) => c.cmd === "run_agent").length;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 1));
  expect(ok()).toBe(true);
};

beforeEach(async () => {
  calls.length = 0;
  files.clear();
  types = [];
  rows = [line(1, "2026-10-05", "지난 일"), line(2, "2026-11-02", "문서 A"), line(3, "2026-11-03", "문서 B")];
  answer = good;
  failWith = null;
  useStore.setState({ settings: { ...DEFAULT_SETTINGS, vault: "/v" }, tasks: [], toasts: [], screen: "report" });
  useAi.setState({ settings: { version: 2, slots: DEFAULT_SLOTS, fabrix: FABRIX } as never, envKeys: [], packs: [] });
  useReport.setState({ period: NOV, metric: "count", vault: "", range: null, rangeKey: "", job: null, problem: null, drafts: {}, saving: false });
  await st().load();
});

it("직전 기간까지 한 번에 읽는다", () => {
  expect(calls.find((c) => c.cmd === "day_range")!.args).toMatchObject({ from: "2026-10-01", to: "2026-11-30" });
  expect(st().rangeKey).toBe("2026-11");
});

it("기간을 잇달아 넘기면 마지막 것만 남는다", async () => {
  st().move(-1);
  st().move(-1);
  st().move(1);
  await until(() => st().rangeKey === "2026-10");
  expect(st().period).toEqual(OCT);
});

describe("유형 나누기", () => {
  it("이 기간의 업무만 묻고, 나눈 것을 다시 읽는다", async () => {
    await st().classify();
    await until(() => st().range!.types.length === 1);
    const sent = calls.find((c) => c.cmd === "assign_work_types")!.args;
    expect(sent).toMatchObject({ source: "ai" });
    expect(sent.items.map((x: { entryId: number }) => x.entryId).sort()).toEqual([2, 3]);
    expect(st().job).toBeNull();
    // 다시 눌러도 물을 것이 없다.
    const n = agentRuns();
    await st().classify();
    expect(agentRuns()).toBe(n);
  });

  it("취소하면 끝난 묶음은 남고 오류로 보이지 않는다", async () => {
    rows = Array.from({ length: 70 }, (_, i) => line(i + 1, "2026-11-02", `일 ${i}`));
    let n = 0;
    answer = (p) => (n++ ? null : good(p));
    const going = st().classify();
    await until(() => agentRuns() === 2);
    st().cancel();
    await going;
    expect(rows.filter((r) => r.typeId !== null)).toHaveLength(60);
    expect(st().problem).toMatchObject({ key: "2026-11", tone: "muted" });
    expect(st().job).toBeNull();
  });

  it("실패하면 그 기간에 까닭을 남긴다", async () => {
    failWith = "HTTP 401 인증 실패";
    await st().classify();
    expect(st().problem).toMatchObject({ key: "2026-11", kind: "classify", tone: "error" });
    expect(st().problem!.text).toContain("401");
  });
});

describe("보고서", () => {
  it("유형부터 나누고 쓴다 — 도는 동안 기간을 넘겨도 시작한 기간에 붙는다", async () => {
    const going = st().write();
    st().move(-1);
    await going;
    const d = st().drafts["2026-11"]!;
    expect(st().drafts["2026-10"]).toBeUndefined();
    expect(d.text).toContain("| └ 문서 정리 | 2 | 2 |");
    expect(d.savedPath).toBeNull();
    // 저장하기 전에는 Vault 에 쓰지 않는다.
    expect(calls.some((c) => c.cmd === "write_text_file")).toBe(false);
    // 다른 기간을 보고 있었으니 토스트로 알린다.
    expect(useStore.getState().toasts.map((t) => t.title)).toContain("보고서를 만들었습니다");
  });

  it("유형을 나누지 못해도 미분류로 쓰고 알린다", async () => {
    answer = (p) => (p.includes("```types") ? "모르겠습니다" : "## 핵심 요약\n- 끝");
    await st().write();
    const d = st().drafts["2026-11"]!;
    expect(d.warnings.join()).toContain("미분류로 셌습니다");
    expect(d.text).toContain("미분류");
  });

  it("연결이 없으면 부르지 않고 알린다", async () => {
    useAi.setState({ settings: { version: 2, slots: DEFAULT_SLOTS, fabrix: null } as never });
    await st().write();
    expect(agentRuns()).toBe(0);
    expect(st().problem!.text).toContain("AI 연결이 없습니다");
  });

  it("저장하고, 다시 만들어 저장하면 앞의 것을 .history 에 남긴다", async () => {
    const path = reportPath("/v", NOV);
    await st().write();
    await st().save();
    const first = files.get(path)!;
    expect(first).toContain("type: work-report");
    expect(st().drafts["2026-11"]!.savedPath).toBe(path);
    // 같은 내용이면 이전 판을 만들지 않는다.
    await st().save();
    expect([...files.keys()]).toEqual([path]);

    answer = (p) => (p.includes("```types") ? good(p) : "## 핵심 요약\n- 새로 씀");
    await st().write();
    expect(st().drafts["2026-11"]!.savedPath).toBeNull();
    await st().save();
    expect(files.get(path)).toContain("새로 씀");
    const old = [...files.keys()].filter((k) => k.includes(".history"));
    expect(old).toHaveLength(1);
    expect(files.get(old[0]!)).toBe(first);
  });

  it("저장해 둔 보고서를 열 때 읽는다", async () => {
    files.set(reportPath("/v", OCT), "---\ntype: work-report\n---\n# 10월\n\n끝\n");
    st().move(-1);
    await until(() => !!st().drafts["2026-10"]);
    expect(st().drafts["2026-10"]).toMatchObject({ savedPath: reportPath("/v", OCT) });
    expect(st().drafts["2026-10"]!.text).toContain("# 10월");
  });

  it("도는 중에 Vault 를 바꾸면 결과를 버린다", async () => {
    answer = (p) => (p.includes("```types") ? good(p) : null);
    const going = st().write();
    await until(() => agentRuns() === 2);
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, vault: "/other" } });
    await st().load();
    await going;
    expect(st()).toMatchObject({ vault: "/other", drafts: {}, problem: null, job: null });
  });
});

it("유형 고치기는 사용자의 값으로 보내고, 합쳐지면 알린다", async () => {
  await st().assign(2, "문서 작성");
  expect(calls.filter((c) => c.cmd === "assign_work_types").pop()!.args).toEqual({
    vault: "/v",
    items: [{ entryId: 2, name: "문서 작성" }],
    source: "user",
  });
  types = [...types, { id: 9, name: "문서 정리" }];
  await st().load();
  await st().rename(1, "문서 정리");
  expect(useStore.getState().toasts.some((t) => t.title === "업무 유형을 합쳤습니다")).toBe(true);
});
