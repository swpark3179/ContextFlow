import { describe, expect, it } from "vitest";
import { diffStats, foldDiff, lineDiff } from "./diff";
import { correctionsBlock, parseCorrections, relevantCorrections } from "./corrections";

describe("줄 비교", () => {
  it("같은 줄을 맞추고 지움 · 더함으로 나눈다", () => {
    const ops = lineDiff("a\nb\nc\nd", "a\nB\nc\nd\ne");
    expect(ops.map((o) => `${o.kind[0]}:${o.text}`)).toEqual(["s:a", "d:b", "a:B", "s:c", "s:d", "a:e"]);
    expect(diffStats(ops)).toEqual({ added: 2, removed: 1 });
  });

  it("같으면 바뀐 것이 없다 · CRLF 는 같은 줄로 본다", () => {
    expect(diffStats(lineDiff("x\r\ny", "x\ny"))).toEqual({ added: 0, removed: 0 });
  });

  it("바뀐 줄 둘레만 남기고 접는다", () => {
    const before = Array.from({ length: 20 }, (_, i) => `줄${i}`).join("\n");
    const after = before.replace("줄10", "줄10 고침");
    const rows = foldDiff(lineDiff(before, after), 1);
    expect(rows[0]).toEqual({ kind: "gap", hidden: 9 });
    expect(rows.filter((r) => r.kind !== "gap").map((r) => (r as { text: string }).text)).toEqual(["줄9", "줄10", "줄10 고침", "줄11"]);
    expect(rows[rows.length - 1]).toEqual({ kind: "gap", hidden: 8 });
  });
});

describe("정정 기록", () => {
  const md = [
    "# 정정 기록",
    "",
    "## [2026-11-30 10:00] [[DNS]] [[task-1]]",
    "- 틀린 내용: 1.2.3.4",
    "- 바른 내용: 1.2.3.5",
    "- 사유: 오타",
    "",
    "## [2026-12-01 09:00] [[방화벽|FW]]",
    "- 바른 내용: 포트는 8443",
  ].join("\n");

  it("항목을 읽는다", () => {
    const all = parseCorrections(md);
    expect(all).toEqual([
      { at: "2026-11-30 10:00", pages: ["DNS", "task-1"], wrong: "1.2.3.4", right: "1.2.3.5", reason: "오타" },
      { at: "2026-12-01 09:00", pages: ["방화벽"], wrong: "", right: "포트는 8443", reason: "" },
    ]);
  });

  it("페이지가 겹치거나 틀린 내용이 글에 나오는 것만, 최근 것부터", () => {
    const all = parseCorrections(md);
    expect(relevantCorrections(all, ["dns"], "").map((e) => e.right)).toEqual(["1.2.3.5"]);
    expect(relevantCorrections(all, [], "원본: test1.com 은 1.2.3.4").map((e) => e.right)).toEqual(["1.2.3.5"]);
    expect(relevantCorrections(all, ["방화벽", "DNS"], "").map((e) => e.right)).toEqual(["포트는 8443", "1.2.3.5"]);
    expect(correctionsBlock(relevantCorrections(all, ["DNS"], ""))).toContain("틀린 내용: 1.2.3.4 → 바른 내용: 1.2.3.5 → 사유: 오타 ([[DNS]] [[task-1]])");
    expect(correctionsBlock([])).toBe("");
  });
});
