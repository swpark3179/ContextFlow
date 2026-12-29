import { describe, expect, it } from "vitest";
import { extOf } from "./design";

describe("extOf", () => {
  it("이름의 확장자를 소문자로 준다", () => {
    expect(extOf("회의록.MD")).toBe("md");
    expect(extOf("v1.2 배포/data.csv")).toBe("csv");
    expect(extOf("C:\\자료\\a.eml")).toBe("eml");
  });

  it("폴더 이름의 점은 확장자가 아니다", () => {
    expect(extOf("v1.2 배포/노트")).toBe("");
    expect(extOf("1. 요구사항/README")).toBe("");
    expect(extOf("노트")).toBe("");
  });
});
