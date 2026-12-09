import { create } from "zustand";
import * as api from "../lib/api";
import { TOAST } from "../lib/design";
import { CANCELED } from "../lib/runOnce";
import { learnFile } from "../lib/wiki/learn";
import { routeRun, useAi } from "./aiStore";
import { useStore } from "./useStore";
import { useWiki } from "./wikiStore";

/**
 * 파일 학습 큐 — PC 의 파일 · 폴더를 위키에 학습시킨다(`lib/wiki/learn.ts`).
 *
 * **업무 반영 큐(`wikiStore`)와 따로 돈다.** 폴더 하나에 파일이 수백 개일 수 있는데, 같은 큐에 넣으면 그동안 완료한
 * 업무의 반영이 몇 시간씩 밀린다. 그래서 두 큐는 동시에 돌고, 이 큐 안에서만 한 번에 한 건이다. 둘이 같은 위키
 * 페이지를 고쳐도 잃는 것은 없다 — 읽은 뒤 바뀐 페이지는 백엔드가 덮어쓰지 않고(`base_hash`), 쓰기 자체는 한 번에
 * 하나씩 줄 선다(`wiki.rs` `APPLY`).
 *
 * 큐는 파일에 남기지 않는다(`wikiStore` 와 같은 원칙). 진실은 소스 페이지의 서명(`origin_sig`)에 있어서, 앱을 다시
 * 열고 같은 폴더를 넣으면 이미 학습했고 바뀌지 않은 파일은 "변경 없음" 으로 건너뛴다.
 */

export type LearnState = "queued" | "running" | "done" | "failed" | "canceled" | "skipped";

export interface LearnItem {
  /** 경로 키(`wiki_files::origin_key`) — 같은 파일은 한 줄. */
  key: string;
  path: string;
  name: string;
  /** 고른 폴더 기준 상대 경로. */
  rel: string;
  size: number;
  kind: "text" | "eml";
  /** 넣은 묶음(고른 파일 · 폴더 하나)의 id. */
  batch: string;
  state: LearnState;
  /** 진행 단계 한 줄 — "소스 페이지 쓰는 중" 등. */
  step: string;
  error?: string;
  /** 건너뛴 사유 · 덧붙은 사정(잘림 등). */
  note?: string;
  /** 쓴 페이지 수(성공 시). */
  written?: number;
  startedAt?: number;
  finishedAt?: number;
}

/** 넣은 묶음 — 고른 폴더(또는 파일 여럿) 하나. 화면이 이것으로 접고 편다. */
export interface LearnBatch {
  id: string;
  /** 폴더 이름 · "파일 n개". */
  label: string;
  /** 고른 경로들. */
  paths: string[];
  at: number;
  /** 읽지 않는 형식이라 넣지 않은 파일 — 확장자 · 사유별 건수. */
  skipped: api.LearnScan["skipped"];
  truncated: boolean;
}

export interface AddResult {
  added: number;
  /** 학습했고 바뀌지 않아 건너뛴 파일. */
  unchanged: number;
  /** 이미 큐에 있는 파일. */
  queued: number;
  /** 형식 · 크기 때문에 넣지 않은 파일. */
  ignored: number;
  truncated: boolean;
}

interface LearnStoreState {
  items: LearnItem[];
  batches: LearnBatch[];
  running: boolean;
  /** 지금 파일을 마친 뒤 멈춰 있다. */
  paused: boolean;
  /** 고른 경로를 펼치는 중. */
  scanning: boolean;
  /** 이번에 큐를 비우는 동안의 진행 — 끝난 건수와 넣은 건수. 도는 동안만 있다. */
  progress: { done: number; total: number; startedAt: number } | null;

  /** 파일 · 폴더를 펼쳐 큐에 넣는다. `force` 면 바뀌지 않은 파일도 다시 학습한다. */
  addPaths: (paths: string[], opts?: { force?: boolean }) => Promise<AddResult | null>;
  pause: () => void;
  resume: () => void;
  /** 도는 학습을 끊고 대기 중인 것을 모두 취소로. */
  cancel: () => void;
  retry: (key: string) => void;
  remove: (key: string) => void;
  clearFinished: () => void;
}

/** 지금 도는 학습의 취소 손잡이. 상태가 아니라 손잡이라 스토어 밖에 둔다. */
let controller: AbortController | null = null;
let batchTally = { done: 0, failed: 0, pages: 0 };
let batchSeq = 0;

const isOpen = (s: LearnState) => s === "queued" || s === "running";

/** 경로 하나의 마지막 이름 — 폴더 이름표. */
const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/**
 * 펼친 목록 → 큐에 넣을 항목. 이미 큐에 있는 파일(대기 · 도는 중)은 빼고, `force` 가 아니면 학습한 서명과 같은 파일은
 * `skipped`("변경 없음")로 넣는다 — 화면에서 넣은 폴더의 파일이 모두 보이게. 순수 함수(시험).
 */
export function planAdd(
  files: api.LearnFile[],
  batch: string,
  current: LearnItem[],
  learned: api.WikiFileState[],
  force: boolean,
): { items: LearnItem[]; counts: Omit<AddResult, "ignored" | "truncated"> } {
  const busy = new Set(current.filter((i) => isOpen(i.state)).map((i) => i.key));
  const sigs = new Map(learned.map((f) => [f.key, f.sig]));
  const items: LearnItem[] = [];
  let added = 0;
  let unchanged = 0;
  let queued = 0;
  for (const f of files) {
    if (busy.has(f.key)) {
      queued++;
      continue;
    }
    const same = !force && sigs.get(f.key) === f.sig;
    if (same) unchanged++;
    else added++;
    items.push({
      key: f.key,
      path: f.path,
      name: f.name,
      rel: f.rel,
      size: f.size,
      kind: f.kind,
      batch,
      state: same ? "skipped" : "queued",
      step: "",
      note: same ? "변경 없음 — 이미 학습했습니다" : undefined,
    });
  }
  return { items, counts: { added, unchanged, queued } };
}

export const useLearn = create<LearnStoreState>((set, get) => {
  // 키는 큐 안에서 한 줄뿐이다 — 넣을 때 같은 파일의 끝난 줄을 새 줄로 바꾼다(`addPaths`).
  const patch = (key: string, p: Partial<LearnItem>) =>
    set((s) => ({ items: s.items.map((i) => (i.key === key ? { ...i, ...p } : i)) }));

  const pump = async () => {
    if (get().running || get().paused) return;
    const total = get().items.filter((i) => i.state === "queued").length;
    if (!total) return;
    // 일시정지에서 이어 가면 앞서 끝낸 몫을 그대로 센다.
    const prev = get().progress;
    set({
      running: true,
      progress: prev ? { ...prev, total: prev.done + total } : { done: 0, total, startedAt: Date.now() },
    });
    try {
      for (;;) {
        if (get().paused) break;
        const next = get().items.find((i) => i.state === "queued");
        if (!next) break;

        const st = useStore.getState().settings;
        const route = routeRun(useAi.getState(), "wiki.learn");
        if (!route) {
          set((s) => ({
            items: s.items.map((i) =>
              i.state === "queued"
                ? { ...i, state: "failed", step: "", error: "파일 학습에 쓸 AI 연결이 없습니다 — 설정 → AI 에서 FabriX 연결을 저장하세요" }
                : i,
            ),
          }));
          batchTally.failed += 1;
          break;
        }

        controller = new AbortController();
        patch(next.key, { state: "running", step: "준비 중", error: undefined, startedAt: Date.now(), finishedAt: undefined });
        try {
          const ai = useAi.getState();
          const out = await learnFile({
            root: st.vault,
            path: next.path,
            route,
            depth: st.wikiDepth,
            maxPages: st.wikiMaxPages,
            ai: { packs: ai.packs, settings: ai.settings },
            signal: controller.signal,
            onStep: (step) => patch(next.key, { step }),
          });
          const n = out.result.written.length;
          patch(next.key, {
            state: "done",
            step: "",
            written: n,
            note: out.truncated ? "앞부분만 학습했습니다(원본이 깁니다)" : undefined,
            finishedAt: Date.now(),
          });
          batchTally.done += 1;
          batchTally.pages += n;
        } catch (e) {
          const msg = api.errMessage(e);
          if (msg === CANCELED || controller.signal.aborted) {
            patch(next.key, { state: "canceled", step: "", finishedAt: Date.now() });
          } else {
            patch(next.key, { state: "failed", step: "", error: msg, finishedAt: Date.now() });
            batchTally.failed += 1;
          }
        } finally {
          controller = null;
          set((s) => (s.progress ? { progress: { ...s.progress, done: s.progress.done + 1 } } : {}));
        }
        // 한 건 끝날 때마다 위키 카탈로그를 다시 읽는다 — 다음 학습이 방금 만든 페이지를 보고 링크하고, 위키 화면의
        // 목록 · 학습된 파일이 함께 늘어난다.
        await useWiki.getState().refresh();
      }
    } finally {
      const stoppedByPause = get().paused && get().items.some((i) => i.state === "queued");
      set({ running: false, progress: stoppedByPause ? get().progress : null });
      const { done, failed, pages } = batchTally;
      if (!stoppedByPause) batchTally = { done: 0, failed: 0, pages: 0 };
      if (!stoppedByPause && (done || failed)) {
        const toast = useStore.getState().toast;
        const go = { label: "보기", run: () => openLearn() };
        if (failed && !done) toast("파일 학습 실패", `${failed}건 · 위키 → 파일 학습에서 사유를 볼 수 있습니다`, TOAST.danger, { action: go });
        else if (failed) toast("파일 학습 일부 실패", `성공 ${done}건(페이지 ${pages}장) · 실패 ${failed}건`, TOAST.warn, { action: go });
        else toast("파일을 위키에 학습했습니다", `파일 ${done}건 · 페이지 ${pages}장`, TOAST.violet, { action: go });
      }
    }
  };

  return {
    items: [],
    batches: [],
    running: false,
    paused: false,
    scanning: false,
    progress: null,

    addPaths: async (paths, opts) => {
      const list = paths.map((p) => p.trim()).filter(Boolean);
      if (!list.length) return null;
      const toast = useStore.getState().toast;
      if (!useStore.getState().settings.vault) {
        toast("Vault 를 먼저 고르세요", "위키는 Vault 의 Wiki/ 폴더에 쌓입니다", TOAST.warn);
        return null;
      }
      set({ scanning: true });
      try {
        const scan = await api.wikiScanPaths(list);
        // 학습한 서명을 견주려면 최신 상태가 필요하다 — 없으면 한 번 읽는다.
        if (!useWiki.getState().status) await useWiki.getState().refresh();
        const learned = useWiki.getState().status?.files ?? [];
        const id = `b${Date.now().toString(36)}-${++batchSeq}`;
        const { items, counts } = planAdd(scan.files, id, get().items, learned, !!opts?.force);
        const ignored = scan.skipped.reduce((n, s) => n + s.count, 0);
        const label = list.length === 1 ? baseName(list[0]) : `${baseName(list[0])} 외 ${list.length - 1}곳`;
        if (items.length || ignored) {
          set((s) => {
            const fresh = new Set(items.map((i) => i.key));
            return {
              // 같은 파일의 지난 결과(끝난 줄)는 새 줄로 바꾼다.
              items: [...s.items.filter((i) => !fresh.has(i.key) || isOpen(i.state)), ...items],
              batches: [...s.batches, { id, label, paths: list, at: Date.now(), skipped: scan.skipped, truncated: scan.truncated }],
              // 도는 중에 넣은 것은 이번 몫에 더한다.
              progress: s.progress ? { ...s.progress, total: s.progress.total + counts.added } : s.progress,
            };
          });
        }
        if (scan.missing.length) toast("찾지 못한 경로가 있습니다", scan.missing.slice(0, 3).join("\n"), TOAST.warn);
        if (!scan.files.length) {
          toast(
            "학습할 파일이 없습니다",
            ignored ? `텍스트 · .eml 파일만 읽습니다 — 다른 형식 ${ignored}개는 넣지 않았습니다` : "고른 곳에 파일이 없습니다",
            TOAST.muted,
          );
        } else if (!counts.added) {
          toast("새로 학습할 파일이 없습니다", `변경 없음 ${counts.unchanged}개${counts.queued ? ` · 이미 대기 ${counts.queued}개` : ""}`, TOAST.muted);
        } else {
          const tail = [
            counts.unchanged ? `변경 없음 ${counts.unchanged}` : "",
            ignored ? `다른 형식 ${ignored}` : "",
            scan.truncated ? "상한 2000개에서 끊음" : "",
          ]
            .filter(Boolean)
            .join(" · ");
          toast(`파일 ${counts.added}개를 학습 큐에 넣었습니다`, tail || "업무 반영과 따로 돕니다", TOAST.violet, {
            action: { label: "보기", run: () => openLearn() },
          });
        }
        void pump();
        return { ...counts, ignored, truncated: scan.truncated };
      } catch (e) {
        useStore.getState().fail(e, "파일 목록을 만들지 못했습니다");
        return null;
      } finally {
        set({ scanning: false });
      }
    },

    pause: () => set({ paused: true }),
    resume: () => {
      set({ paused: false });
      void pump();
    },

    cancel: () => {
      set((s) => ({
        paused: false,
        items: s.items.map((i) => (i.state === "queued" ? { ...i, state: "canceled", step: "" } : i)),
        // 멈춰 있던 중이면 도는 것이 없으니 진행도 여기서 걷는다(돌고 있으면 `pump` 가 끝날 때 걷는다).
        progress: s.running ? s.progress : null,
      }));
      if (!get().running) batchTally = { done: 0, failed: 0, pages: 0 };
      controller?.abort();
    },

    retry: (key) => {
      const it = get().items.find((i) => i.key === key);
      if (!it || isOpen(it.state)) return;
      set((s) => ({
        items: s.items.map((i) => (i.key === key ? { ...i, state: "queued", step: "", error: undefined, note: undefined } : i)),
        progress: s.progress ? { ...s.progress, total: s.progress.total + 1 } : s.progress,
      }));
      void pump();
    },

    remove: (key) =>
      set((s) => ({ items: s.items.filter((i) => i.key !== key || i.state === "running") })),

    clearFinished: () =>
      set((s) => {
        const items = s.items.filter((i) => isOpen(i.state));
        const live = new Set(items.map((i) => i.batch));
        return { items, batches: s.batches.filter((b) => live.has(b.id)) };
      }),
  };
});

/** 위키 화면의 [파일 학습] 탭을 연다(사이드바 · 토스트에서). */
export function openLearn() {
  useWiki.getState().openTab("learn");
  useStore.getState().setScreen("wiki");
}
