/**
 * 요청 분석의 **자료 모으기** — 입력한 글과 첨부 경로(메일 · 파일 · 폴더)를 차례로 읽어 자료(`Material`) 목록으로 만든다.
 *
 * 순서는 ① 입력한 글(붙여넣은 그림은 이미지 분석) → ② 첨부를 올린 순서대로:
 *
 * * 메일(.eml) — 예전 요청 검토와 같다. 머리 줄 · 본문, 체크한(없으면 4KB 이상 본문) 그림을 이미지 분석.
 * * 폴더 — 하위 경로를 이름순으로 모두(`review_scan`). 안의 메일은 위와 같이, 나머지는 파일처럼.
 * * 파일 — 내용을 읽는다(`review_read_file` — 텍스트 · Office · hwpx). 그림 파일은 이미지 분석.
 *
 * DRM 으로 보이는 파일 · 읽지 못한 파일 · 상한을 넘은 파일은 **사유를 붙여 건너뛰고** 다음으로 간다. 하나가 실패해도 분석은
 * 이어 간다.
 *
 * 다 읽으면 (켰을 때) **파일별 상세 리포트**를 자료마다 쓴다(`fileReport` — 그림 자료는 호출 없이 그림 분석 글). 파일 수 ·
 * 호출 수에 상한이 있고, 넘는 자료는 사유만 남긴다(종합 분석에는 그대로 들어간다). 끝으로 자료가 많아 프롬프트 상한
 * (`MATERIALS_CAP`)을 넘으면 긴 자료를 줄인다 — 리포트가 있으면 그 핵심 요약을 쓰고, 없을 때만 요약을 부른다(`digestMaterial`).
 *
 * 바깥(Tauri · AI)은 `CollectDeps` 로 받는다 — 테스트가 가짜를 넣는다.
 */
import type * as api from "../api";
import { CANCELED } from "../runOnce";
import {
  DIGEST_MIN,
  IMAGE_MAX,
  MATERIALS_CAP,
  REPORT_CALLS_MAX,
  REPORT_FILES_MAX,
  bodyOf,
  imageQuestion,
  imageReport,
  reportCalls,
  reportable,
  subjectOf,
  type FileReport,
  type ImageNote,
  type Material,
  type ReviewImage,
  type ReviewInput,
} from "../wiki/review";

/** 한 번에 읽는 첨부 파일 수(폴더 안 파일 포함). */
export const READ_MAX = 200;
/** 한 번에 분석하는 그림 수(붙여넣은 그림 · 메일 그림 · 그림 파일 합계). */
export const IMAGES_TOTAL_MAX = 16;
/** 요약 호출 상한 — 넘는 자료는 앞부분만 싣는다. */
export const DIGEST_CALLS_MAX = 24;
/** 처음부터 켜 두는 메일 본문 그림의 최소 크기 — 서명 · 로고 같은 작은 그림은 끈다. */
export const AUTO_PICK_MIN = 4 * 1024;

/** 창에 올린 첨부 경로 하나. */
export interface Attachment {
  path: string;
  name: string;
  kind: "eml" | "folder" | "file";
  /** 펼친 목록(폴더 · 파일). 올릴 때 한 번 펼쳐 줄의 요약에 쓰고, 분석할 때 다시 펼친다. */
  scan?: api.ReviewScanRoot;
  /** 직접 올린 메일 — 올릴 때 푼다(그림 썸네일 · 체크). */
  mail?: api.ParsedMail;
  /** 메일에서 체크한 그림(임시 경로). 없으면 자동 고르기. */
  picked?: string[];
  /** 올릴 때 생긴 문제(경로 없음 · 메일로 안 읽힘) — 분석 때는 실패 자료가 된다. */
  error?: string;
}

/** 메일 본문 그림 자동 고르기 — 4KB 이상 본문 그림, 최대 `IMAGE_MAX`. */
export function autoPick(images: api.ReviewImageFile[]): string[] {
  return images
    .filter((i) => i.inline && i.size >= AUTO_PICK_MIN)
    .slice(0, IMAGE_MAX)
    .map((i) => i.path);
}

/** 경로 → 첨부 줄의 기본 모양(펼치기 전). */
export function attachmentOf(path: string, isDir: boolean): Attachment {
  const norm = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const name = norm.split("/").pop() || norm;
  return { path: norm, name, kind: isDir ? "folder" : /\.eml$/i.test(name) ? "eml" : "file" };
}

export interface CollectDeps {
  scan: (paths: string[]) => Promise<api.ReviewScanRoot[]>;
  readFile: (path: string, dir: string | null) => Promise<api.ReviewReadOut>;
  parseEml: (path: string) => Promise<api.ParsedMail>;
  analyze: (o: { images: ReviewImage[]; question: string; dir: string | null; signal?: AbortSignal }) => Promise<ImageNote[]>;
  /** 긴 자료 하나를 줄인다. 없으면 줄이지 않는다(앞부분만 실린다). */
  digest?: (m: Material, subject: string, signal?: AbortSignal) => Promise<string>;
  /** 자료 하나의 상세 리포트를 쓴다(`fileReport`). `onPart` 는 부분 i/N(합치기는 N+1). */
  report?: (
    m: Material,
    o: { subject: string; request: string; signal?: AbortSignal; onPart?: (n: number, total: number) => void },
  ) => Promise<FileReport>;
}

/** 자료 하나의 진행 — 창의 애니메이션 · 목록이 그린다. */
export type SlotState = "wait" | "run" | "ok" | "skip" | "fail";
export interface Slot {
  /** 자료 id 가 정해지기 전에도 줄을 그리려고 둔 열쇠. */
  key: string;
  name: string;
  kind: Material["kind"] | "folder";
  state: SlotState;
  reason?: string;
}

export interface Progress {
  stage: "read" | "report" | "digest";
  slots: Slot[];
  /** 지금 다루는 칸(없으면 -1). */
  at: number;
  /** 한 줄 설명 — `읽는 중 3/12 · 절차.docx`. */
  note: string;
}

export interface CollectInput {
  text: string;
  /** 붙여넣은 그림(체크한 것). */
  pasted: ReviewImage[];
  pasteDir: string | null;
  attachments: Attachment[];
  deps: CollectDeps;
  signal?: AbortSignal;
  onProgress?: (p: Progress) => void;
  /** 새로 생긴 검토 임시 회차(그림 · 메일) — 창을 닫을 때 지운다. */
  onDir?: (dir: string) => void;
  /** 파일별 상세 리포트를 쓴다(`deps.report` 가 있어야 한다). */
  reports?: boolean;
}

export interface Collected {
  input: ReviewInput;
  /** 분석한 그림의 임시 경로(업무로 등록하면 복사한다). */
  images: string[];
  /** 직접 · 폴더 안에서 읽은 원본 메일 경로. */
  emls: string[];
}

function canceled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error(CANCELED);
}

const errText = (e: unknown) => {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
};

/** 한 일 — 계획 칸 하나와 그것을 처리하는 법. */
interface Job {
  slot: Slot;
  root: number;
  run: () => Promise<Material[]>;
}

/**
 * 글과 첨부를 차례로 읽어 자료 목록을 만든다. 취소하면 `CANCELED` 를 던진다. 실패한 파일은 던지지 않고 자료(`fail`)로 남긴다.
 */
export async function collectMaterials(o: CollectInput): Promise<Collected> {
  const { deps, signal } = o;
  const subject = subjectOf(
    o.text,
    o.attachments.map((a) => a.mail?.subject || a.name),
  );
  let imageDir: string | null = o.pasteDir;
  let imagesLeft = IMAGES_TOTAL_MAX;
  const usedImages: string[] = [];
  const emls: string[] = [];
  const dirs = new Set<string>();
  const noteDir = (d: string | null | undefined) => {
    if (!d || dirs.has(d)) return;
    dirs.add(d);
    o.onDir?.(d);
    imageDir ??= d;
  };

  /** 그림을 상한 안에서 분석한다. 남은 장 수는 돌려준다. */
  const analyze = async (images: ReviewImage[], question: string): Promise<{ notes: ImageNote[]; left: number }> => {
    const take = images.slice(0, Math.max(0, imagesLeft));
    imagesLeft -= take.length;
    if (!take.length) return { notes: [], left: images.length };
    const notes = await deps.analyze({ images: take, question, dir: imageDir, signal });
    usedImages.push(...take.map((t) => t.path));
    return { notes, left: images.length - take.length };
  };

  const mailMaterial = async (mail: api.ParsedMail, picked: string[] | undefined, root: number, name: string): Promise<Material> => {
    noteDir(mail.dir);
    emls.push(mail.path);
    const chosen = mail.images.filter((i) => (picked ?? autoPick(mail.images)).includes(i.path));
    const { notes, left } = await analyze(chosen, imageQuestion(mail.subject || subject, "메일"));
    return {
      id: "",
      kind: "eml",
      name,
      type: "메일",
      path: mail.path,
      root,
      status: "ok",
      text: mail.text,
      chars: [...mail.text].length,
      mail: {
        subject: mail.subject,
        from: mail.from,
        to: mail.to,
        cc: mail.cc,
        date: mail.date,
        attachments: mail.attachments,
        emlPath: mail.path,
      },
      images: notes,
      imagesLeft: left || undefined,
    };
  };

  const failed = (name: string, kind: Material["kind"], root: number, path: string | undefined, reason: string, code = "failed"): Material => ({
    id: "",
    kind,
    name,
    type: kind === "eml" ? "메일" : "파일",
    path,
    root,
    status: code === "failed" ? "fail" : "skip",
    code,
    reason,
    text: "",
  });

  /** 파일 하나(메일이면 메일로). */
  const fileMaterial = async (path: string, name: string, kind: api.ReviewFileKind, root: number): Promise<Material> => {
    if (kind === "eml") {
      try {
        return await mailMaterial(await deps.parseEml(path), undefined, root, name);
      } catch (e) {
        if (signal?.aborted) throw e;
        return failed(name, "eml", root, path, `메일로 읽히지 않습니다 — ${errText(e)}`);
      }
    }
    let out: api.ReviewReadOut;
    try {
      out = await deps.readFile(path, imageDir);
    } catch (e) {
      if (signal?.aborted) throw e;
      return failed(name, "file", root, path, errText(e));
    }
    const base: Material = {
      id: "",
      kind: out.kind === "image" ? "image" : "file",
      name,
      type: out.label,
      path,
      root,
      status: "ok",
      text: out.text,
      chars: out.chars,
      truncated: out.truncated || undefined,
    };
    if (out.skip) return { ...base, status: out.skip.code === "failed" ? "fail" : "skip", code: out.skip.code, reason: out.skip.reason, text: "" };
    if (out.image) {
      noteDir(out.image.dir);
      if (imagesLeft <= 0) return { ...base, status: "skip", code: "limit", reason: `그림은 한 번에 ${IMAGES_TOTAL_MAX}장까지 분석합니다` };
      const { notes } = await analyze(
        [{ path: out.image.path, name, size: out.image.size, inline: false }],
        imageQuestion(subject, "자료"),
      );
      const n = notes[0];
      if (!n?.text.trim()) return { ...base, status: "fail", code: "failed", reason: `그림을 분석하지 못했습니다 — ${n?.error ?? "응답 없음"}`, images: notes };
      return { ...base, text: "", images: notes };
    }
    return base;
  };

  // ── 계획 — 칸을 먼저 다 세운다(애니메이션이 처음부터 전부 그린다) ─────────────────────────
  const jobs: Job[] = [];
  const pasted = o.pasted;
  if (o.text.trim() || pasted.length) {
    jobs.push({
      slot: { key: "text", name: "입력한 글", kind: "text", state: "wait" },
      root: -1,
      run: async () => {
        const { notes, left } = await analyze(pasted, imageQuestion(subject, "요청"));
        return [
          {
            id: "",
            kind: "text",
            name: "입력한 글",
            type: "글",
            root: -1,
            status: "ok",
            text: o.text.trim(),
            chars: [...o.text.trim()].length,
            images: notes,
            imagesLeft: left || undefined,
          },
        ];
      },
    });
  }

  // 폴더는 분석할 때 다시 펼친다 — 올린 뒤 바뀌었을 수 있다.
  const folders = o.attachments.filter((a) => a.kind === "folder" && !a.error);
  const fresh = folders.length ? await deps.scan(folders.map((f) => f.path)).catch(() => [] as api.ReviewScanRoot[]) : [];
  canceled(signal);
  let reads = 0;
  o.attachments.forEach((a, root) => {
    if (a.error) {
      jobs.push({
        slot: { key: `a${root}`, name: a.name, kind: a.kind === "folder" ? "folder" : a.kind === "eml" ? "eml" : "file", state: "wait" },
        root,
        run: async () => [failed(a.name, a.kind === "eml" ? "eml" : "file", root, a.path, a.error!)],
      });
      return;
    }
    if (a.kind === "eml") {
      reads++;
      jobs.push({
        slot: { key: `a${root}`, name: a.mail?.subject || a.name, kind: "eml", state: "wait" },
        root,
        run: async () => {
          if (a.mail) return [await mailMaterial(a.mail, a.picked, root, a.name)];
          return [await fileMaterial(a.path, a.name, "eml", root)];
        },
      });
      return;
    }
    if (a.kind === "file") {
      reads++;
      const kind = a.scan?.files[0]?.kind ?? "other";
      jobs.push({
        slot: { key: `a${root}`, name: a.name, kind: kind === "image" ? "image" : "file", state: "wait" },
        root,
        run: async () => [await fileMaterial(a.path, a.name, kind, root)],
      });
      return;
    }
    // 폴더 — 안의 파일 하나가 칸 하나.
    const scan = fresh.find((f) => f.path === a.path) ?? a.scan;
    if (!scan || scan.missing) {
      jobs.push({
        slot: { key: `a${root}`, name: a.name, kind: "folder", state: "wait" },
        root,
        run: async () => [failed(a.name, "file", root, a.path, "폴더를 찾지 못했습니다")],
      });
      return;
    }
    if (!scan.files.length) {
      jobs.push({
        slot: { key: `a${root}`, name: a.name, kind: "folder", state: "wait" },
        root,
        run: async () => [failed(`${a.name}/`, "file", root, a.path, "폴더에 읽을 파일이 없습니다", "empty")],
      });
      return;
    }
    const room = Math.max(0, READ_MAX - reads);
    const take = scan.files.slice(0, room);
    reads += take.length;
    take.forEach((f, k) => {
      const name = `${a.name}/${f.rel}`;
      jobs.push({
        slot: { key: `a${root}.${k}`, name, kind: f.kind === "eml" ? "eml" : f.kind === "image" ? "image" : "file", state: "wait" },
        root,
        run: async () => [await fileMaterial(f.path, name, f.kind, root)],
      });
    });
    const over = scan.files.length - take.length + (scan.truncated ? 1 : 0);
    if (over > 0) {
      jobs.push({
        slot: { key: `a${root}.over`, name: `${a.name}/ 나머지`, kind: "folder", state: "wait" },
        root,
        run: async () => [
          failed(
            `${a.name}/ 나머지 ${scan.truncated ? `${over - 1}개 이상` : `${over}개`}`,
            "file",
            root,
            a.path,
            `한 번에 파일 ${READ_MAX}개까지 읽습니다 — 나머지는 건너뜀`,
            "limit",
          ),
        ],
      });
    }
  });

  const slots = jobs.map((j) => j.slot);
  const emit = (stage: Progress["stage"], at: number, note: string) => o.onProgress?.({ stage, slots: slots.map((s) => ({ ...s })), at, note });

  // ── 읽기 ────────────────────────────────────────────────────────────────
  const materials: Material[] = [];
  /** 자료 → 그것을 읽은 칸(리포트 · 요약 단계가 그 칸을 다시 가리킨다). */
  const slotOf = new Map<Material, number>();
  for (const [k, job] of jobs.entries()) {
    canceled(signal);
    job.slot.state = "run";
    emit("read", k, `읽는 중 ${k + 1}/${jobs.length} · ${job.slot.name}`);
    let got: Material[];
    try {
      got = await job.run();
    } catch (e) {
      if (signal?.aborted || errText(e) === CANCELED) throw new Error(CANCELED);
      got = [failed(job.slot.name, job.slot.kind === "folder" ? "file" : job.slot.kind, job.root, undefined, errText(e))];
    }
    canceled(signal);
    const worst = got.find((m) => m.status !== "ok") ?? got[0];
    job.slot.state = worst?.status ?? "fail";
    job.slot.reason = worst?.reason;
    for (const m of got) slotOf.set(m, k);
    materials.push(...got);
  }
  materials.forEach((m, i) => (m.id = `m${i + 1}`));
  emit("read", -1, "자료를 다 읽었습니다");

  // ── 파일별 상세 리포트 — 순서대로, 파일 수 · 호출 수 상한 안에서 ─────────────────────────
  if (o.reports && deps.report) {
    const list = materials.filter(reportable);
    let calls = 0;
    let files = 0;
    for (const [k, m] of list.entries()) {
      canceled(signal);
      const at = slotOf.get(m) ?? -1;
      if (m.kind === "image") {
        m.report = imageReport(m);
        continue;
      }
      const need = reportCalls(m);
      if (files >= REPORT_FILES_MAX || calls + need > REPORT_CALLS_MAX) {
        m.report = {
          body: "",
          summary: "",
          parts: 0,
          error: `한 번에 파일 ${REPORT_FILES_MAX}개 · AI 호출 ${REPORT_CALLS_MAX}회까지 리포트를 씁니다 — 이 자료는 종합 리포트에만 들어갑니다`,
        };
        continue;
      }
      files++;
      calls += need;
      const slot = at >= 0 ? slots[at] : undefined;
      if (slot) slot.state = "run";
      const head = `파일별 리포트 ${k + 1}/${list.length} · ${m.name}`;
      emit("report", at, head);
      try {
        m.report = await deps.report(m, {
          subject,
          request: o.text,
          signal,
          onPart: (n, total) => {
            if (total > 1) emit("report", at, `${head} (${n > total ? "합치는 중" : `부분 ${n}/${total}`})`);
          },
        });
      } catch (e) {
        if (signal?.aborted || errText(e) === CANCELED) throw new Error(CANCELED);
        m.report = { body: "", summary: "", parts: 0, error: `리포트를 쓰지 못했습니다 — ${errText(e)}` };
      }
      if (slot) slot.state = "ok";
    }
    emit("report", -1, "파일별 리포트를 다 썼습니다");
  }

  // ── 줄이기 — 합계가 상한을 넘을 때만, 긴 것부터가 아니라 순서대로. 리포트의 핵심 요약이 있으면 그것으로 ─────────
  const ok = materials.filter((m) => m.status === "ok");
  const total = ok.reduce((n, m) => n + [...bodyOf(m)].length, 0);
  if (total > MATERIALS_CAP) {
    const long = ok.filter((m) => [...m.text].length > DIGEST_MIN);
    for (const m of long) if (m.report?.summary.trim()) m.digest = m.report.summary.trim();
    const rest = deps.digest ? long.filter((m) => !m.digest).slice(0, DIGEST_CALLS_MAX) : [];
    for (const [k, m] of rest.entries()) {
      canceled(signal);
      emit("digest", slotOf.get(m) ?? -1, `자료 줄이는 중 ${k + 1}/${rest.length} · ${m.name}`);
      try {
        m.digest = await deps.digest!(m, subject, signal);
      } catch (e) {
        if (signal?.aborted || errText(e) === CANCELED) throw new Error(CANCELED);
        // 줄이지 못하면 본문 앞부분이 실린다(`allocate`).
      }
    }
    if (rest.length) emit("digest", -1, "자료를 줄였습니다");
  }

  return { input: { subject, materials }, images: usedImages, emls };
}
