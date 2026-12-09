import { describe, expect, it } from "vitest";
import { applyEdit, boldSegments, toggleBold } from "./memoText";

/** 글과 선택에 Ctrl+B 를 한 번 — 바뀐 글과 바뀐 선택. */
function press(text: string, a: number, b = a) {
  const e = toggleBold(text, a, b);
  const out = applyEdit(text, e);
  return { out, sel: out.slice(e.start, e.end), start: e.start, end: e.end };
}

describe("toggleBold", () => {
  it("wraps the selection and keeps it selected inside the marks", () => {
    const r = press("오늘 배포 확인", 3, 5);
    expect(r.out).toBe("오늘 **배포** 확인");
    expect(r.sel).toBe("**배포**");
  });

  it("unwraps a selection that already carries the marks", () => {
    const r = press("오늘 **배포** 확인", 3, 9);
    expect(r.out).toBe("오늘 배포 확인");
    expect(r.sel).toBe("배포");
  });

  it("unwraps when only the inside of the marks is selected", () => {
    const r = press("오늘 **배포** 확인", 5, 7);
    expect(r.out).toBe("오늘 배포 확인");
    expect(r.sel).toBe("배포");
  });

  it("keeps surrounding spaces outside the marks", () => {
    expect(press("a  bc  d", 1, 6).out).toBe("a  **bc**  d");
  });

  it("wraps the word under the caret when nothing is selected", () => {
    const r = press("배포 확인", 4);
    expect(r.out).toBe("배포 **확인**");
    expect(r.start).toBe(6);
  });

  it("unwraps the bold span under the caret", () => {
    const r = press("배포 **확인** 끝", 6);
    expect(r.out).toBe("배포 확인 끝");
    expect(r.start).toBe(4);
  });

  it("inserts an empty pair with the caret between when there is no word", () => {
    const r = press("배포 ", 3);
    expect(r.out).toBe("배포 ****");
    expect(r.start).toBe(5);
  });

  it("wraps every line separately and unwraps them all again", () => {
    const text = "첫 줄\n\n둘째 줄";
    const on = press(text, 0, text.length);
    expect(on.out).toBe("**첫 줄**\n\n**둘째 줄**");
    const off = press(on.out, 0, on.out.length);
    expect(off.out).toBe(text);
  });
});

describe("boldSegments", () => {
  it("splits out bold runs without the marks", () => {
    expect(boldSegments("a **b c** d")).toEqual([
      ["a ", false],
      ["b c", true],
      [" d", false],
    ]);
  });

  it("leaves unmatched or space-padded marks as literal text", () => {
    expect(boldSegments("a ** b** c")).toEqual([["a ** b** c", false]]);
    expect(boldSegments("**열림")).toEqual([["**열림", false]]);
  });

  it("does not let a bold run cross a blank line", () => {
    expect(boldSegments("**a\n\nb** **c**")).toEqual([
      ["**a\n\nb** ", false],
      ["c", true],
    ]);
  });

  it("allows a single line break inside a bold run", () => {
    expect(boldSegments("**a\nb**")).toEqual([["a\nb", true]]);
  });
});
