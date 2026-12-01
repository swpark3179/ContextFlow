import { describe, expect, it } from "vitest";
import type { WikiPageMeta } from "../api";
import { backlinks, closestPage, relatedPages } from "./links";

const page = (path: string, extra: Partial<WikiPageMeta> = {}): WikiPageMeta => {
  const stem = path.split("/").pop()!.replace(/\.md$/, "");
  return {
    path,
    stem,
    kind: "topic",
    title: stem,
    summary: "",
    tags: [],
    sources: [],
    created: "",
    updated: "2026-11-01",
    taskId: null,
    taskPath: null,
    sourceSig: null,
    links: [],
    hash: "",
    ...extra,
  };
};

describe("역링크 · 관련 페이지", () => {
  const a = page("procedures/배포 절차.md", { links: ["Jenkins"], sources: ["task-1"], tags: ["배포"] });
  const b = page("entities/Jenkins.md", { kind: "entity", tags: ["ci"] });
  const c = page("topics/QA 서버.md", { links: ["배포 절차"], tags: ["배포"] });
  const d = page("topics/롤백.md", { sources: ["task-1"] });
  const e = page("topics/점심.md");
  const all = [a, b, c, d, e];

  it("나가는 링크를 뒤집어 역링크를 만든다", () => {
    expect(backlinks(a, all).map((p) => p.title)).toEqual(["QA 서버"]);
    expect(backlinks(b, all).map((p) => p.title)).toEqual(["배포 절차"]);
    expect(backlinks(e, all)).toEqual([]);
  });

  it("관련 페이지는 같은 근거 업무 · 태그로, 이미 링크로 오가는 페이지는 뺀다", () => {
    expect(relatedPages(a, all).map((p) => p.title)).toEqual(["롤백"]);
    expect(relatedPages(d, all).map((p) => p.title)).toEqual(["배포 절차"]);
  });

  it("깨진 링크에 가장 가까운 페이지를 제안한다", () => {
    expect(closestPage("배포절차", all)?.title).toBe("배포 절차");
    expect(closestPage("jenkin", all)?.title).toBe("Jenkins");
    expect(closestPage("전혀 다른 것", all)).toBeNull();
  });
});
