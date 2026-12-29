import { create } from "zustand";
import * as api from "../lib/api";
import { TOAST } from "../lib/design";
import { joinPath, nowStamp, today } from "../lib/format";
import { classifyUnits } from "../lib/report/classify";
import { detailLoader, reportData, unitsToClassify } from "../lib/report/material";
import { periodLabel, periodOf, periodStem, shiftPeriod, type Period, type PeriodKind } from "../lib/report/period";
import { noteToText, renderReport, type ReportData } from "../lib/report/render";
import type { Metric } from "../lib/report/stats";
import { writeReport } from "../lib/report/write";
import { CANCELED } from "../lib/runOnce";
import { routeRun, useAi } from "./aiStore";
import { useInline } from "./inlineStore";
import { useStore } from "./useStore";
import { useWorklog } from "./worklogStore";

/**
 * 업무 리포트 — 고른 기간의 기록과, 유형 나누기 · 보고서 쓰기.
 *
 * 화면이 아니라 여기서 AI 를 부르는 까닭은 오래 걸리기 때문이다. 다른 화면에 가 있어도 이어지고, 끝나면 토스트로
 * 알린다. 일은 **시작할 때의 기간**에 묶인다 — 도는 동안 다른 달로 넘어가도 섞이지 않는다.
 *
 * 보고서는 저장하기 전까지 메모리에만 있다. Vault 의 파일은 [저장] 이 쓰고, 기간을 열 때 저장해 둔 것이 있으면 읽어
 * 보여 준다.
 */

/** Vault 안의 자리. `Reports/` 는 요청 분석의 리포트도 쓴다. */
export const REPORT_DIR = "Reports/업무 리포트";

export interface ReportDraft {
  /** 화면 · 복사용 마크다운. */
  text: string;
  /** 저장할 노트(속성 · Obsidian 링크까지). */
  note: string;
  warnings: string[];
  tookMs: number | null;
  /** 저장했으면 그 경로. */
  savedPath: string | null;
}

export interface ReportJob {
  kind: "classify" | "write";
  period: Period;
  step: string;
  startedAt: number;
  chars: number;
  thinking: number;
  /** 지금까지 받은 보고서 글. */
  partial: string;
}

interface ReportState {
  period: Period;
  metric: Metric;
  tab: "stats" | "report";
  /** 읽어 온 Vault. */
  vault: string;
  /** 직전 기간의 첫날부터 이 기간의 끝까지. */
  range: api.DayRange | null;
  /** `range` 가 어느 기간의 것인가 — 기간을 바꾼 직후에는 옛것이다. */
  rangeKey: string;
  error: string;
  job: ReportJob | null;
  /** 마지막 일이 실패했거나 남긴 경고. */
  problem: { key: string; kind: ReportJob["kind"]; tone: "error" | "warn" | "muted"; text: string } | null;
  /** 기간 키 → 보고서. */
  drafts: Record<string, ReportDraft>;
  saving: boolean;

  load: () => Promise<void>;
  setKind: (kind: PeriodKind) => void;
  move: (by: -1 | 1) => void;
  goToday: () => void;
  setMetric: (metric: Metric) => void;
  setTab: (tab: "stats" | "report") => void;
  classify: () => Promise<void>;
  write: () => Promise<void>;
  cancel: () => void;
  /** 업무 하나의 유형을 정한다(`null` = 미분류로). */
  assign: (entryId: number, name: string | null) => Promise<void>;
  /** 유형의 이름을 바꾼다. 있는 이름이면 합쳐진다. */
  rename: (id: number, name: string) => Promise<void>;
  save: () => Promise<void>;
}

let seq = 0;
let ctl: AbortController | null = null;

export function reportPath(vault: string, p: Period): string {
  return joinPath(vault, REPORT_DIR, `${periodStem(p)}.md`);
}

/** 화면과 보고서가 함께 쓰는 집계. */
export function dataFor(range: api.DayRange, period: Period, metric: Metric): ReportData {
  return reportData({
    period,
    today: today(),
    range,
    ctx: {
      metric,
      tasks: useStore.getState().tasks,
      templates: useInline.getState().templates,
      categories: useWorklog.getState().categories,
    },
  });
}

/** 직전 기간까지 한 번에 읽는다 — 비교에 쓴다. */
async function fetchRange(vault: string, p: Period): Promise<api.DayRange> {
  await Promise.all([useInline.getState().load(), useWorklog.getState().load()]);
  return api.dayRange(vault, shiftPeriod(p, -1).from, p.to);
}

export const useReport = create<ReportState>((set, get) => {
  const patchJob = (patch: Partial<ReportJob>) => set((s) => (s.job ? { job: { ...s.job, ...patch } } : {}));

  /** 저장해 둔 보고서가 있으면 불러온다. 방금 만든 것이 있으면 그대로 둔다. */
  const loadSaved = async (vault: string, p: Period) => {
    if (get().drafts[p.key]) return;
    const path = reportPath(vault, p);
    try {
      if (!(await api.pathExists(path))) return;
      const note = await api.readTextFile(path);
      if (get().vault !== vault || get().drafts[p.key]) return;
      set((s) => ({
        drafts: { ...s.drafts, [p.key]: { text: noteToText(note), note, warnings: [], tookMs: null, savedPath: path } },
      }));
    } catch {
      /* 못 읽으면 없는 것과 같다 — 다시 만들어 저장하면 옛 파일은 `.history` 로 간다 */
    }
  };

  const go = (period: Period) => {
    set({ period, error: "" });
    void get().load();
  };

  /** 유형이 없는 업무를 나눈다. 나눌 것이 없으면 아무것도 하지 않는다. 남은 것이 있으면 그 까닭. */
  const classifyPeriod = async (vault: string, period: Period, signal: AbortSignal): Promise<string | null> => {
    const range = await fetchRange(vault, period);
    const data = dataFor(range, period, get().metric);
    const units = unitsToClassify(data, useStore.getState().tasks);
    if (!units.length) return null;
    const route = routeRun(useAi.getState(), "report.classify");
    if (!route) throw new Error("AI 연결이 없습니다 — 설정 → AI 연결에서 FabriX 를 연결하세요");
    const r = await classifyUnits({
      units,
      known: range.types.map((t) => t.name),
      route,
      signal,
      save: (items) => api.assignWorkTypes(vault, items, "ai"),
      onBatch: (i, total) =>
        patchJob({ step: `업무 유형을 나누는 중${total > 1 ? ` (${i + 1}/${total})` : ""}`, chars: 0, thinking: 0 }),
      onPartial: (t) => patchJob({ chars: t.length }),
      onThinking: (n) => patchJob({ thinking: n }),
    });
    return r.warning;
  };

  /** 한 번에 하나만 돌린다. 끝나면 화면의 기록을 다시 읽는다. */
  const run = async (kind: ReportJob["kind"], work: (vault: string, period: Period, signal: AbortSignal) => Promise<void>) => {
    if (get().job) return;
    const vault = useStore.getState().settings.vault;
    const { period } = get();
    if (!vault) return;
    const mine = new AbortController();
    ctl = mine;
    set({
      job: { kind, period, step: "기록을 읽는 중", startedAt: Date.now(), chars: 0, thinking: 0, partial: "" },
      problem: null,
    });
    try {
      await work(vault, period, mine.signal);
    } catch (e) {
      const msg = api.errMessage(e);
      const canceled = msg === CANCELED || mine.signal.aborted;
      if (get().vault === vault) {
        set({ problem: { key: period.key, kind, tone: canceled ? "muted" : "error", text: canceled ? CANCELED : msg } });
        if (!canceled) announce(period, kind === "write" ? "보고서를 만들지 못했습니다" : "업무 유형을 나누지 못했습니다", msg, TOAST.danger);
      }
    } finally {
      if (ctl === mine) {
        ctl = null;
        set({ job: null });
      }
      void get().load();
    }
  };

  /** 다른 화면에 가 있으면 토스트로 알린다. */
  const announce = (period: Period, title: string, sub: string, color: string) => {
    const st = useStore.getState();
    if (st.screen === "report" && get().period.key === period.key) return;
    st.toast(title, sub, color, {
      action: {
        label: "보기",
        run: () => {
          useStore.getState().setScreen("report");
          set({ period });
          void get().load();
        },
      },
    });
  };

  return {
    period: periodOf("week", today()),
    metric: "count",
    tab: "stats",
    vault: "",
    range: null,
    rangeKey: "",
    error: "",
    job: null,
    problem: null,
    drafts: {},
    saving: false,

    load: async () => {
      const vault = useStore.getState().settings.vault;
      if (!vault) return;
      if (vault !== get().vault) {
        ctl?.abort();
        set({ vault, range: null, rangeKey: "", drafts: {}, problem: null });
      }
      const { period } = get();
      const my = ++seq;
      void loadSaved(vault, period);
      try {
        const range = await fetchRange(vault, period);
        if (my === seq) set({ range, rangeKey: period.key, error: "" });
      } catch (e) {
        if (my === seq) set({ error: api.errMessage(e) });
      }
    },

    // 보던 기간의 첫날을 품는 주 · 달 · 해로. 오늘을 보고 있었으면 오늘로 — 12월에서 [주] 를 누르면 이번 주가 나온다.
    setKind: (kind) => {
      const { period } = get();
      if (kind === period.kind) return;
      const now = today();
      go(periodOf(kind, period.from <= now && now <= period.to ? now : period.from));
    },
    move: (by) => go(shiftPeriod(get().period, by)),
    goToday: () => go(periodOf(get().period.kind, today())),
    setMetric: (metric) => set({ metric }),
    setTab: (tab) => set({ tab }),

    classify: () =>
      run("classify", async (vault, period, signal) => {
        const left = await classifyPeriod(vault, period, signal);
        if (left) set({ problem: { key: period.key, kind: "classify", tone: "warn", text: left } });
        announce(period, "업무 유형을 나눴습니다", periodLabel(period), TOAST.violet);
      }),

    write: () =>
      run("write", async (vault, period, signal) => {
        const t0 = Date.now();
        const ai = useAi.getState();
        const route = routeRun(ai, "report.write");
        if (!route) throw new Error("AI 연결이 없습니다 — 설정 → AI 연결에서 FabriX 를 연결하세요");
        const warnings: string[] = [];
        try {
          const left = await classifyPeriod(vault, period, signal);
          if (left) warnings.push(left);
        } catch (e) {
          if (signal.aborted) throw e;
          // 유형이 없어도 보고서는 쓸 수 있다 — 표에 미분류로 나오고 그 까닭을 밝힌다.
          warnings.push(`업무 유형을 나누지 못해 미분류로 셌습니다 — ${api.errMessage(e)}`);
        }
        const metric = get().metric;
        const data = dataFor(await fetchRange(vault, period), period, metric);
        if (!data.stats.count) throw new Error("이 기간에 남긴 기록이 없습니다");
        const r = await writeReport({
          data,
          route,
          ai: { packs: ai.packs, settings: ai.settings },
          loadDetail: detailLoader(vault, useStore.getState().tasks),
          signal,
          onStep: (step) => patchJob({ step, chars: 0, thinking: 0 }),
          onPartial: (t) => patchJob({ chars: t.length, partial: t }),
          onThinking: (n) => patchJob({ thinking: n }),
        });
        if (get().vault !== vault) return;
        const { text, note } = renderReport(r.aiText, data, { vault, stamp: nowStamp() });
        set((s) => ({
          drafts: {
            ...s.drafts,
            [period.key]: { text, note, warnings: [...warnings, ...r.warnings], tookMs: Date.now() - t0, savedPath: null },
          },
        }));
        announce(period, "보고서를 만들었습니다", periodLabel(period), TOAST.violet);
      }),

    cancel: () => ctl?.abort(),

    assign: async (entryId, name) => {
      try {
        await api.assignWorkTypes(get().vault, [{ entryId, name }], "user");
      } catch (e) {
        useStore.getState().fail(e, "업무 유형을 바꾸지 못했습니다");
      }
      await get().load();
    },

    rename: async (id, name) => {
      const before = get().range?.types.find((t) => t.id === id)?.name ?? "";
      try {
        const kept = await api.renameWorkType(get().vault, id, name);
        if (kept.id !== id) useStore.getState().toast("업무 유형을 합쳤습니다", `${before} → ${kept.name}`, TOAST.ok);
      } catch (e) {
        useStore.getState().fail(e, "업무 유형의 이름을 바꾸지 못했습니다");
      }
      await get().load();
    },

    save: async () => {
      const { vault, period, drafts, saving } = get();
      const draft = drafts[period.key];
      if (!draft || saving) return;
      const path = reportPath(vault, period);
      set({ saving: true });
      try {
        // 같은 기간을 다시 만들었거나 Obsidian 에서 고쳤으면 앞의 것을 `.history` 에 남기고 쓴다.
        const old = (await api.pathExists(path)) ? await api.readTextFile(path) : null;
        if (old !== null && old !== draft.note) {
          const stamp = `${nowStamp().replace(":", "")}${String(new Date().getSeconds()).padStart(2, "0")}`;
          await api.writeTextFile(joinPath(vault, REPORT_DIR, ".history", `${periodStem(period)} ${stamp}.md`), old);
        }
        if (old !== draft.note) await api.writeTextFile(path, draft.note);
        set((s) => ({ drafts: { ...s.drafts, [period.key]: { ...draft, savedPath: path } } }));
        useStore.getState().toast("보고서를 저장했습니다", `${REPORT_DIR}/${periodStem(period)}.md`, TOAST.ok);
      } catch (e) {
        useStore.getState().fail(e, "보고서를 저장하지 못했습니다");
      } finally {
        set({ saving: false });
      }
    },
  };
});
