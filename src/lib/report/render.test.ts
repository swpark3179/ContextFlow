/**
 * 보고서 조립. 지킬 약속: 표의 숫자는 앱이 센 것이고 AI 의 답이 엉성해도 표는 나온다. 업무 토큰은 화면에서 이름,
 * 노트에서 링크가 되며 없는 번호는 남지 않는다.
 */
import { describe, expect, it } from "vitest";
import { CATS, DNS, row, task, TYPES, work } from "./fixtures";
import { reportData } from "./material";
import { periodOf } from "./period";
import { noteToText, previewText, renderReport, sectionsFor, splitSections, workLink, type ReportData } from "./render";

const T = "C:/Vault\\Tasks";
const TASKS = [
  task(`${T}\\배치 지연`, { category: "운영", status: "completed" }),
  task(`${T}\\결제 이관`, { category: "프로젝트" }),
];
const RANGE = {
  types: TYPES,
  rows: [
    row("2026-11-03", "배치 지연", { folder: `${T}\\배치 지연`, typeId: 1, work: work("ops", 30) }),
    row("2026-12-01", "배치 지연", { folder: `${T}\\배치 지연`, typeId: 1, work: work("ops", 60) }),
    row("2026-12-02", "배치 지연", { folder: `${T}\\배치 지연`, typeId: 1, work: work("ops", 60) }),
    row("2026-12-02", "결제 이관 › W3 서버", { folder: `${T}\\결제 이관`, sub: "1단계.md", typeId: 2, work: work("dev", 30) }),
    row("2026-12-03", "DNS 서버에 a.com 을 1.1.1.1 에 맵핑", { tplId: "dns", work: work("ops", 10) }),
    row("2026-12-04", "회의 | 정리"),
  ],
};
const make = (over: Partial<typeof RANGE> = {}): ReportData =>
  reportData({
    period: periodOf("month", "2026-12-01"),
    today: "2027-01-05",
    range: { ...RANGE, ...over },
    ctx: { metric: "count", tasks: TASKS, templates: [DNS], categories: CATS },
  });
const data = make();
const O = { vault: "C:/Vault", stamp: "2027-01-05 09:00" };

it("업무 번호는 많은 것부터, 인라인은 뺀다", () => {
  expect(data.works.map((w) => [w.ref, w.unit.title, w.category, w.type, w.status])).toEqual([
    ["W1", "배치 지연", "서비스 운영", "장애 원인 분석", "완료"],
    ["W2", "결제 이관 › W3 서버", "개발", "배치 개발", "진행 중"],
    ["W3", "회의 | 정리", "카테고리 미정", "미분류", null],
  ]);
});

describe("절 나누기", () => {
  it("번호 · 기호가 붙은 제목도 알아보고, 모르는 제목은 앞 절에 이어 붙인다", () => {
    const s = splitSections("# 보고서\n안녕하세요\n## 1. 핵심 요약\n- 가\n## ✨ 주요 성과\n- 나\n## 특이 사항\n다\n");
    expect(s).toEqual({ summary: "- 가", results: "- 나\n**특이 사항**\n다" });
  });
  it("코드 블록 안의 ## 은 제목이 아니다", () => {
    expect(splitSections("## 주요 성과\n```\n## 핵심 요약\n```").results).toContain("## 핵심 요약");
  });
  it("제목이 없으면 전부 핵심 요약이다", () => {
    expect(splitSections("그냥 글")).toEqual({ summary: "그냥 글" });
  });
});

describe("업무 토큰", () => {
  const p = (s: string) => previewText(s, data.works);
  it("여러 모양을 이름으로 바꾼다", () => {
    expect(p("원인을 밝힘 ({W1})")).toBe("원인을 밝힘 (배치 지연)");
    expect(p("### {w1}")).toBe("### 배치 지연");
    expect(p("정리 ({W1, W3})")).toBe("정리 (배치 지연, 회의 | 정리)");
    expect(p("(W1) · [W1] · W1")).toBe("(배치 지연) · 배치 지연 · 배치 지연");
  });
  it("앞에 이미 이름이 있으면 되풀이하지 않는다", () => {
    expect(p("배치 지연 ({W1}) 해결")).toBe("배치 지연 해결");
  });
  it("없는 번호는 지우고, 주 번호는 건드리지 않는다", () => {
    expect(p("없음 ({W99}) 끝")).toBe("없음 끝");
    expect(p("2026-W1 · W1C · WW1")).toBe("2026-W1 · W1C · WW1");
    expect(p("W99 단계")).toBe("W99 단계");
  });
});

describe("링크", () => {
  it("Vault 기준 경로로, 서브업무는 그 노트로", () => {
    expect(workLink(data.works[0]!, "C:/Vault/")).toBe("[[Tasks/배치 지연/index|배치 지연]]");
    expect(workLink(data.works[1]!, "C:\\Vault")).toBe("[[Tasks/결제 이관/1단계|결제 이관 › W3 서버]]");
  });
  it("폴더가 없거나 Vault 밖이면 이름만", () => {
    expect(workLink(data.works[2]!, "C:/Vault")).toBe("회의 | 정리");
    expect(workLink(data.works[0]!, "D:/Other")).toBe("배치 지연");
  });
});

describe("보고서", () => {
  it("절의 순서와 표 — AI 가 순서를 바꾸고 절을 빼먹어도", () => {
    const { text } = renderReport("## 추이와 변화\n늘었다\n## 핵심 요약\n- 요약 ({W1})", data, O);
    const heads = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(heads).toEqual(["핵심 요약", "업무 종류별 현황", "반복 업무", "추이와 변화", "집계 기준"]);
    expect(text).toContain("| **서비스 운영 (대가포함)** | **2** | **3** | **2시간 10분** | **60%** |  |");
    expect(text).toContain("| └ 장애 원인 분석 | 1 | 2 | 2시간 | 40% | 배치 지연 |");
    expect(text).toContain("| DNS 매핑 | 1건 | 1일 | 10분 | 0건 |");
    expect(text).toContain("| 기록 건수 | 5건 | 1건 | +4건 |");
    // 글은 표 아래에 온다.
    expect(text.indexOf("늘었다")).toBeGreaterThan(text.indexOf("| 구간 |"));
  });

  it("표에 있는 업무 이름의 W3 은 토큰이 아니고, 세로줄은 칸을 깨지 않는다", () => {
    const { text, note } = renderReport("## 핵심 요약\n가", data, O);
    for (const s of [text, note]) {
      expect(s).toContain("| └ 배치 개발 | 1 | 1 | 30분 | 20% | 결제 이관 › W3 서버 |");
      expect(s).toContain("회의 \\| 정리 |");
    }
  });

  it("노트에는 속성과 링크가, 다시 읽으면 화면과 같은 글이 나온다", () => {
    const { text, note } = renderReport("## 주요 성과\n- 원인을 밝힘 ({W1})", data, O);
    expect(note.startsWith('---\ntype: work-report\nperiod: "2026-12"\n')).toBe(true);
    expect(note).toContain("- 원인을 밝힘 ([[Tasks/배치 지연/index|배치 지연]])");
    expect(noteToText(note)).toBe(text);
    expect(noteToText(note.replace(/\n/g, "\r\n"))).toBe(text);
  });

  it("추정 · 빈 시간 · 미분류를 집계 기준에 밝힌다", () => {
    const { text } = renderReport("## 핵심 요약\n가", data, O);
    expect(text).toContain("1건은 시간이 적혀 있지 않습니다");
    expect(text).toContain("1건은 카테고리를 알 수 없어");
    expect(text).toContain("업무 1개는 유형을 나누지 않아");
  });

  it("인라인이 없으면 반복 업무 절도, 직전 기록이 없으면 비교표도 없다", () => {
    const d = make({ rows: [RANGE.rows[1]!] });
    expect(sectionsFor(d)).not.toContain("inline");
    expect(d.prev).toBeNull();
    const { text } = renderReport("## 반복 업무\n지어낸 말\n## 핵심 요약\n가", d, O);
    expect(text).not.toContain("반복 업무");
    expect(text).not.toContain("차이");
    expect(text).toContain("| 구간 |");
  });
});
