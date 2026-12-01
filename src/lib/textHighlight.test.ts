import { describe, expect, it } from "vitest";
import { plainQuote } from "./textHighlight";

describe("근거 문장 다듬기", () => {
  it("렌더된 글에 없는 마크다운 기호를 벗긴다", () => {
    expect(plainQuote("2. **헬스 체크** 를 [[QA 배포|배포]] 뒤에 `curl` 로")).toBe("헬스 체크 를 배포 뒤에 curl 로");
    expect(plainQuote("- [[Jenkins]] 에서   빌드")).toBe("Jenkins 에서 빌드");
    expect(plainQuote("> 인용문")).toBe("인용문");
  });
});
