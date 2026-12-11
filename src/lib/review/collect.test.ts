import { describe, expect, it } from "vitest";
import type * as api from "../api";
import { CANCELED } from "../runOnce";
import type { ImageNote, ReviewImage } from "../wiki/review";
import { REPORT_PART_CHARS } from "../wiki/review";
import { READ_MAX, attachmentOf, autoPick, collectMaterials, type CollectDeps, type Progress } from "./collect";

const file = (path: string, kind: api.ReviewFileKind, rel = path.split("/").pop()!): api.ReviewScanFile => ({
  path,
  rel,
  name: rel.split("/").pop()!,
  size: 10,
  kind,
  ext: rel.split(".").pop()!,
});

const read = (path: string, o: Partial<api.ReviewReadOut> = {}): api.ReviewReadOut => ({
  path,
  name: path.split("/").pop()!,
  kind: "text",
  label: "텍스트",
  text: `${path} 본문`,
  chars: 10,
  truncated: false,
  image: null,
  skip: null,
  ...o,
});

const mail = (path: string, images: api.ReviewImageFile[] = []): api.ParsedMail => ({
  path,
  dir: "/tmp/review/m",
  subject: "배포 요청",
  from: "홍길동",
  to: [],
  cc: [],
  date: null,
  text: "메일 본문",
  images,
  attachments: [],
});

function deps(over: Partial<CollectDeps> & { log?: string[] } = {}): CollectDeps & { log: string[] } {
  const log = over.log ?? [];
  return {
    log,
    scan: async (paths) => {
      log.push(`scan ${paths.join(",")}`);
      return paths.map((p) => ({
        path: p,
        name: p.split("/").pop()!,
        isDir: true,
        files: [file(`${p}/a.md`, "text", "a.md"), file(`${p}/b/c.docx`, "office", "b/c.docx"), file(`${p}/b/m.eml`, "eml", "b/m.eml")],
        truncated: false,
        missing: false,
      }));
    },
    readFile: async (path) => {
      log.push(`read ${path}`);
      return read(path);
    },
    parseEml: async (path) => {
      log.push(`eml ${path}`);
      return mail(path);
    },
    analyze: async ({ images }) => {
      log.push(`img ${images.map((i) => i.name).join(",")}`);
      return images.map((i): ImageNote => ({ path: i.path, name: i.name, text: `${i.name} 분석` }));
    },
    ...over,
  };
}

describe("자료 모으기", () => {
  it("글 → 첨부 순서, 폴더는 하위 이름순, 폴더 안 메일은 메일로", async () => {
    const d = deps();
    const progress: Progress[] = [];
    const out = await collectMaterials({
      text: "검토 부탁\n본문",
      pasted: [],
      pasteDir: null,
      attachments: [attachmentOf("C:\\in\\x.txt", false), attachmentOf("C:/in/docs/", true)],
      deps: d,
      onProgress: (p) => progress.push(p),
    });
    const m = out.input.materials;
    expect(out.input.subject).toBe("검토 부탁");
    expect(m.map((x) => [x.id, x.name, x.kind])).toEqual([
      ["m1", "입력한 글", "text"],
      ["m2", "x.txt", "file"],
      ["m3", "docs/a.md", "file"],
      ["m4", "docs/b/c.docx", "file"],
      ["m5", "docs/b/m.eml", "eml"],
    ]);
    expect(d.log).toEqual(["scan C:/in/docs", "read C:/in/x.txt", "read C:/in/docs/a.md", "read C:/in/docs/b/c.docx", "eml C:/in/docs/b/m.eml"]);
    expect(out.emls).toEqual(["C:/in/docs/b/m.eml"]);
    // 칸은 처음부터 전부 — 첫 진행에 다섯 칸, 첫 칸이 도는 중.
    expect(progress[0]!.slots).toHaveLength(5);
    expect(progress[0]!.slots[0]!.state).toBe("run");
    expect(progress.at(-1)!.slots.every((s) => s.state === "ok")).toBe(true);
  });

  it("DRM · 실패는 사유를 붙여 건너뛰고 다음으로 간다", async () => {
    const d = deps({
      readFile: async (path) => {
        if (path.endsWith("lock.docx")) return read(path, { skip: { code: "drm", reason: "DRM(SoftCamp) 으로 암호화된 파일로 보입니다" }, text: "" });
        if (path.endsWith("boom.txt")) throw { kind: "io", message: "읽기 오류" };
        return read(path);
      },
      parseEml: async () => {
        throw { kind: "invalid", message: "메일(.eml)로 읽히지 않습니다" };
      },
    });
    const out = await collectMaterials({
      text: "",
      pasted: [],
      pasteDir: null,
      attachments: [attachmentOf("/a/lock.docx", false), attachmentOf("/a/boom.txt", false), attachmentOf("/a/bad.eml", false), attachmentOf("/a/ok.md", false)],
      deps: d,
    });
    const m = out.input.materials;
    expect(m.map((x) => [x.name, x.status, x.code])).toEqual([
      ["lock.docx", "skip", "drm"],
      ["boom.txt", "fail", "failed"],
      ["bad.eml", "fail", "failed"],
      ["ok.md", "ok", undefined],
    ]);
    expect(m[0]!.reason).toContain("SoftCamp");
    expect(m[1]!.reason).toBe("읽기 오류");
    expect(m[2]!.reason).toContain("메일로 읽히지 않습니다");
    // 글이 없으면 제목은 첫 첨부 이름.
    expect(out.input.subject).toBe("lock.docx");
  });

  it("직접 올린 메일은 체크한 그림만, 그림 파일은 이미지 분석, 그림 합계 상한", async () => {
    const imgs: api.ReviewImageFile[] = Array.from({ length: 10 }, (_, k) => ({
      name: `s${k}.png`,
      mime: "image/png",
      path: `/tmp/review/m/${k}.png`,
      size: 10_000,
      inline: true,
    }));
    const d = deps({
      readFile: async (path) =>
        path.endsWith(".png") ? read(path, { kind: "image", label: "그림", text: "", image: { path: `/tmp/review/r${path}`, dir: "/tmp/review/r", size: 5 } }) : read(path),
    });
    const pasted: ReviewImage[] = Array.from({ length: 7 }, (_, k) => ({ path: `/tmp/review/p/${k}.png`, name: `p${k}.png`, size: 1, inline: true }));
    const eml = { ...attachmentOf("/a/req.eml", false), mail: mail("/a/req.eml", imgs), picked: imgs.slice(0, 8).map((i) => i.path) };
    const out = await collectMaterials({
      text: "글",
      pasted,
      pasteDir: "/tmp/review/p",
      attachments: [eml, attachmentOf("/a/shot.png", false), attachmentOf("/a/shot2.png", false)],
      deps: d,
    });
    const [text, m, shot, shot2] = out.input.materials;
    expect(text!.images).toHaveLength(7);
    // 붙여넣은 7 + 메일 8 = 15, 그림 파일 한 장 → 16 에서 멈춘다.
    expect(m!.images).toHaveLength(8);
    expect(shot!.status).toBe("ok");
    expect(shot!.images![0]!.text).toBe("shot.png 분석");
    expect(shot2!.status).toBe("skip");
    expect(shot2!.code).toBe("limit");
    expect(out.images).toHaveLength(16);
  });

  it("폴더 파일이 상한을 넘으면 나머지를 한 줄로 건너뛴다", async () => {
    const many = Array.from({ length: READ_MAX + 5 }, (_, k) => file(`/big/f${String(k).padStart(3, "0")}.md`, "text"));
    const d = deps({
      scan: async (paths) => paths.map((p) => ({ path: p, name: "big", isDir: true, files: many, truncated: false, missing: false })),
    });
    const out = await collectMaterials({ text: "", pasted: [], pasteDir: null, attachments: [attachmentOf("/big", true)], deps: d });
    const m = out.input.materials;
    expect(m).toHaveLength(READ_MAX + 1);
    expect(m.at(-1)!.code).toBe("limit");
    expect(m.at(-1)!.name).toBe("big/ 나머지 5개");
  });

  it("합계가 상한을 넘을 때만 긴 자료를 요약한다", async () => {
    const digested: string[] = [];
    const long = "가".repeat(15_000);
    const d = deps({
      readFile: async (path) => read(path, { text: path.endsWith("s.md") ? "짧음" : long, chars: 15_000 }),
      digest: async (m) => {
        digested.push(m.name);
        return `${m.name} 요약`;
      },
    });
    const att = ["/a/l1.md", "/a/l2.md", "/a/s.md"].map((p) => attachmentOf(p, false));
    const out = await collectMaterials({ text: "", pasted: [], pasteDir: null, attachments: att, deps: d });
    expect(digested).toEqual(["l1.md", "l2.md"]);
    expect(out.input.materials[0]!.digest).toBe("l1.md 요약");
    // 상한 안이면 부르지 않는다.
    digested.length = 0;
    await collectMaterials({ text: "", pasted: [], pasteDir: null, attachments: att.slice(0, 1), deps: d });
    expect(digested).toEqual([]);
  });

  it("파일별 리포트 — 켰을 때만, 글은 빼고 그림은 호출 없이, 리포트 요약이 줄이기를 대신한다", async () => {
    const asked: string[] = [];
    const digested: string[] = [];
    const parts: string[] = [];
    const long = "가".repeat(15_000);
    const d = deps({
      readFile: async (path) =>
        path.endsWith(".png")
          ? read(path, { kind: "image", label: "그림", text: "", image: { path: `/tmp/${path}`, dir: "/tmp/review/i", size: 9 } })
          : read(path, { text: path.endsWith("s.md") ? "짧음" : long, chars: 15_000 }),
      digest: async (m) => {
        digested.push(m.name);
        return `${m.name} 요약`;
      },
      report: async (m, o) => {
        asked.push(m.name);
        o.onPart?.(1, 1);
        return { body: `${m.name} 리포트`, summary: `${m.name} 핵심`, parts: 1 };
      },
    });
    const att = ["/a/l1.md", "/a/l2.md", "/a/s.md", "/a/p.png"].map((p) => attachmentOf(p, false));
    const progress: Progress[] = [];
    const out = await collectMaterials({
      text: "검토 부탁",
      pasted: [],
      pasteDir: null,
      attachments: att,
      deps: d,
      reports: true,
      onProgress: (p) => {
        progress.push(p);
        if (p.stage === "report") parts.push(p.note);
      },
    });
    expect(asked).toEqual(["l1.md", "l2.md", "s.md"]);
    const [txt, l1, , s, png] = out.input.materials;
    expect(txt!.report).toBeUndefined();
    expect(png!.report).toMatchObject({ parts: 0, body: "p.png 분석" });
    expect(s!.report?.summary).toBe("s.md 핵심");
    // 합계가 상한을 넘어도 리포트 요약이 있으면 줄이기를 부르지 않는다.
    expect(digested).toEqual([]);
    expect(l1!.digest).toBe("l1.md 핵심");
    expect(parts[0]).toBe("파일별 리포트 1/4 · l1.md");
    expect(progress.some((p) => p.stage === "report" && p.at === 1)).toBe(true);

    // 끄면 부르지 않는다.
    asked.length = 0;
    await collectMaterials({ text: "", pasted: [], pasteDir: null, attachments: att, deps: d });
    expect(asked).toEqual([]);
  });

  it("파일별 리포트 — 실패는 사유만 남기고 이어 가며, 호출 상한을 넘는 자료는 건너뛴다", async () => {
    let n = 0;
    const d = deps({
      readFile: async (path) => read(path, { text: path.includes("big") ? "가".repeat(REPORT_PART_CHARS * 4) : "본문", chars: 10 }),
      report: async (m) => {
        n++;
        if (m.name.startsWith("bad")) throw new Error("필터에 걸림");
        return { body: "ok", summary: "", parts: 1 };
      },
    });
    const many = ["/a/bad.md", ...Array.from({ length: 16 }, (_, i) => `/a/big${i}.md`)].map((p) => attachmentOf(p, false));
    const out = await collectMaterials({ text: "", pasted: [], pasteDir: null, attachments: many, deps: d, reports: true });
    const ms = out.input.materials;
    expect(ms[0]!.report?.error).toBe("리포트를 쓰지 못했습니다 — 필터에 걸림");
    // 큰 파일은 하나에 5회(4부분 + 합치기) — 80회 상한에서 15개(1 + 15×5 = 76)까지.
    expect(n).toBe(1 + 15);
    expect(ms[16]!.report?.error).toContain("AI 호출 80회까지");
  });

  it("취소하면 CANCELED 를 던진다", async () => {
    const c = new AbortController();
    const d = deps({
      readFile: async (path) => {
        c.abort();
        return read(path);
      },
    });
    await expect(
      collectMaterials({ text: "", pasted: [], pasteDir: null, attachments: [attachmentOf("/a/x.md", false), attachmentOf("/a/y.md", false)], deps: d, signal: c.signal }),
    ).rejects.toThrow(CANCELED);
  });

  it("첨부 모양 · 메일 그림 자동 고르기", () => {
    expect(attachmentOf("C:\\메일\\요청.EML", false)).toEqual({ path: "C:/메일/요청.EML", name: "요청.EML", kind: "eml" });
    expect(attachmentOf("/a/docs/", true)).toEqual({ path: "/a/docs", name: "docs", kind: "folder" });
    const im = (size: number, inline: boolean) => ({ name: "x", mime: "image/png", path: `${size}${inline}`, size, inline });
    expect(autoPick([im(100, true), im(5000, true), im(9000, false)])).toEqual(["5000true"]);
  });
});
