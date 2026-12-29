import { describe, expect, it } from "vitest";
import { overviewOf } from "./overview";

const NOTE = [
  "---",
  "id: task-2026-1002-131948",
  "title: Standalone 서버 기동",
  "---",
  "## 개요",
  "",
  "프론트엔드에 build-standalone 가 추가된 것 같다.",
  "",
  "## 실행 이력 (Run Log)",
  "- 2026-10-02 16:49 · 배포 스크립트 수정",
].join("\n");

describe("overviewOf", () => {
  it("골격 머리말과 Run Log 를 빼고 상한에서 자르며 코드 블록은 접는다", () => {
    expect(overviewOf(NOTE)).toBe("프론트엔드에 build-standalone 가 추가된 것 같다.");
    expect(overviewOf("---\na: 1\n---\n" + "가".repeat(700), 600)).toHaveLength(601);
    expect(overviewOf("설정 확인\n```yml\nkey: secret\n```\n적용 완료\n```sql\nSELECT 1")).toBe(
      "설정 확인\n(코드 생략)\n적용 완료\n(코드 생략)",
    );
  });
});
