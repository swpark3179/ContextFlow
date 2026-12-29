import { create } from "zustand";
import * as api from "../lib/api";
import { TOAST } from "../lib/design";
import { replaceEntry, upsertEntry, type DayEntry } from "../lib/daylog";
import { hhmm, today } from "../lib/format";
import { render, statsOf, type InlineCount, type InlineTemplate } from "../lib/inline";
import { templateDraft, workOf, type WorkDraft } from "../lib/worklog";
import { useStore } from "./useStore";
import { useWiki } from "./wikiStore";
import { useWorklog } from "./worklogStore";

/**
 * 인라인 템플릿 — 정의와 건수. 기록 자체는 오늘의 한일 줄이라 `useStore.dayLog` 가 들고 있다.
 *
 * 기록이 바뀌면(남김 · 되돌림 · 도크에서 지움) 건수를 다시 세고, 잠시 뒤 위키 대장(`Wiki/ledgers/`)을 다시
 * 쓴다 — 대장 쓰기는 몰아서 한 번만(연달아 세 건을 남겨도 한 번).
 */
interface InlineState {
  templates: InlineTemplate[];
  counts: InlineCount[];
  /** 읽어 온 Vault — 다르면 다시 읽는다. */
  vault: string | null;
  error: string | null;
  /** 방금 기록한 템플릿 id 와 횟수 — 칩의 숫자가 한 번 튄다. */
  pulse: { id: string; n: number } | null;
  /** 명령 팔레트가 부른 빠른 기록 — 도크가 열려 그 템플릿의 칸 입력을 띄운다. 받은 쪽이 지운다. */
  quick: { id: string; n: number } | null;
  requestRecord: (id: string) => void;
  /** 템플릿 화면의 탭 — 도크의 "만들기" 가 인라인 탭으로 바로 보낸다. */
  tab: "task" | "inline";
  setTab: (tab: "task" | "inline") => void;

  load: (force?: boolean) => Promise<void>;
  refreshCounts: () => Promise<void>;
  save: (t: InlineTemplate) => Promise<InlineTemplate | null>;
  archive: (id: string, archived: boolean) => Promise<void>;
  remove: (id: string) => Promise<boolean>;
  /**
   * 칸을 채워 한 줄 남긴다(`body` = 상세 내용, 업무 보드의 인라인 카드). 카테고리 · 수행시간은 `work` 로 고른 값이고,
   * 주지 않으면 템플릿의 기본값(고정한 카테고리 · 건당 분)이다. 성공하면 그 줄.
   */
  record: (tplId: string, vals: Record<string, string>, opts?: { body?: string; work?: WorkDraft }) => Promise<DayEntry | null>;
  /**
   * 남긴 줄의 칸 값 · 상세 내용을 고친다(날짜 · 순서는 그대로) — 업무 보드의 인라인 카드 [상세 수정]. 줄이 지워져
   * 있으면 `"gone"`(부르는 쪽이 새로 남긴다), 그 밖의 실패는 알리고 `null`.
   */
  edit: (entryId: number, tplId: string, vals: Record<string, string>, body: string) => Promise<DayEntry | "gone" | null>;
}

let ledgerTimer: ReturnType<typeof setTimeout> | undefined;
let ledgerBusy = false;
let ledgerAgain = false;

/** 위키 대장 다시 쓰기 — 1.5초 몰아서, 한 번에 하나만. 실패는 조용히(다음 기록이 다시 쓴다). */
export function scheduleLedgers() {
  clearTimeout(ledgerTimer);
  ledgerTimer = setTimeout(async () => {
    if (ledgerBusy) {
      ledgerAgain = true;
      return;
    }
    ledgerBusy = true;
    try {
      const vault = useStore.getState().settings.vault;
      if (vault && (await api.syncInlineLedgers(vault)) > 0) void useWiki.getState().refresh();
    } catch {
      /* 위키 폴더를 못 쓰는 Vault — 기록은 이미 DB 에 있다 */
    } finally {
      ledgerBusy = false;
      if (ledgerAgain) {
        ledgerAgain = false;
        scheduleLedgers();
      }
    }
  }, 1500);
}

export const useInline = create<InlineState>((set, get) => ({
  templates: [],
  counts: [],
  vault: null,
  error: null,
  pulse: null,
  tab: "task",
  setTab: (tab) => set({ tab }),
  quick: null,
  requestRecord: (id) => set((s) => ({ quick: { id, n: (s.quick?.n ?? 0) + 1 } })),

  load: async (force = false) => {
    const vault = useStore.getState().settings.vault;
    if (!vault || (!force && get().vault === vault)) return;
    try {
      const [templates, counts] = await Promise.all([api.inlineTemplates(vault), api.inlineCounts(vault)]);
      set({ templates, counts, vault, error: null });
    } catch (e) {
      set({ error: api.errMessage(e), vault });
    }
  },

  refreshCounts: async () => {
    const vault = useStore.getState().settings.vault;
    if (!vault) return;
    try {
      set({ counts: await api.inlineCounts(vault) });
    } catch {
      /* 다음 기록이 다시 센다 */
    }
  },

  save: async (t) => {
    const vault = useStore.getState().settings.vault;
    try {
      const saved = await api.saveInlineTemplate(vault, t);
      const rest = get().templates.filter((x) => x.id !== saved.id);
      const templates = [...rest, saved].sort(
        (a, b) => Number(a.archived) - Number(b.archived) || a.sort - b.sort,
      );
      set({ templates });
      scheduleLedgers();
      return saved;
    } catch (e) {
      useStore.getState().fail(e, "인라인 템플릿을 저장하지 못했습니다");
      return null;
    }
  },

  archive: async (id, archived) => {
    const t = get().templates.find((x) => x.id === id);
    if (t) await get().save({ ...t, archived });
  },

  remove: async (id) => {
    const vault = useStore.getState().settings.vault;
    try {
      await api.deleteInlineTemplate(vault, id);
      set({ templates: get().templates.filter((x) => x.id !== id) });
      scheduleLedgers();
      return true;
    } catch (e) {
      useStore.getState().fail(e, "인라인 템플릿을 지우지 못했습니다");
      return false;
    }
  },

  record: async (tplId, vals, opts) => {
    const st = useStore.getState();
    const tpl = get().templates.find((t) => t.id === tplId);
    if (!tpl) return null;
    const title = render(tpl.pattern, vals);
    const day = today();
    try {
      let row = await api.recordInline(st.settings.vault, day, hhmm(), tplId, title, vals, opts?.body);
      useStore.setState({ dayLog: upsertEntry(useStore.getState().dayLog, day, row) });
      await useWorklog.getState().load();
      const cats = useWorklog.getState().categories;
      const work = workOf(opts?.work ?? templateDraft(tpl, cats), cats);
      // 카테고리를 못 적어도 기록은 남았다 — `setWork` 가 알리고, 오늘의 한일에서 다시 정한다.
      if (work) row = (await useWorklog.getState().setWork(row.id, work)) ?? row;
      await get().refreshCounts();
      const n = statsOf(get().counts, tplId, day).today;
      const id = row.id;
      set({ pulse: { id: tplId, n: (get().pulse?.n ?? 0) + 1 } });
      scheduleLedgers();
      st.toast(`${tpl.name} · 오늘 ${n}건째`, title, TOAST.info, {
        action: {
          label: "되돌리기",
          run: () => {
            useStore.getState().dropEntry(id);
            void get().refreshCounts().then(scheduleLedgers);
          },
        },
      });
      return row;
    } catch (e) {
      st.fail(e, "기록을 남기지 못했습니다");
      return null;
    }
  },

  edit: async (entryId, tplId, vals, body) => {
    const st = useStore.getState();
    const tpl = get().templates.find((t) => t.id === tplId);
    if (!tpl) return null;
    const title = render(tpl.pattern, vals);
    try {
      const row = await api.editInlineEntry(entryId, title, vals, body);
      useStore.setState({ dayLog: replaceEntry(useStore.getState().dayLog, row) });
      scheduleLedgers();
      st.toast(`${tpl.name} · 기록을 고쳤습니다`, title, TOAST.info);
      return row;
    } catch (e) {
      if (api.errKind(e) === "not_found") return "gone";
      st.fail(e, "기록을 고치지 못했습니다");
      return null;
    }
  },
}));

/**
 * 도크 · 팝업에서 인라인 기록 줄이 지워지면 건수와 대장을 다시 맞춘다. 오늘 목록의 인라인 줄 id 들을 서명으로
 * 본다 — 다른 줄이 바뀌는 것(업무 손댐)은 무시한다.
 */
let lastSig = "";
useStore.subscribe((s) => {
  // Vault 를 갈아탔으면 그 Vault 의 템플릿을 읽는다(처음 읽은 뒤에만 — 부팅 전에는 `App` 이 부른다).
  const inl = useInline.getState();
  if (inl.vault && s.settings.vault && inl.vault !== s.settings.vault) void inl.load(true);
  const sig = s.dayLog.entries
    .filter((e) => e.tplId)
    .map((e) => e.id)
    .join(",");
  if (sig === lastSig) return;
  const shrank = lastSig.split(",").filter(Boolean).length > sig.split(",").filter(Boolean).length;
  lastSig = sig;
  if (shrank) {
    void useInline.getState().refreshCounts();
    scheduleLedgers();
  }
});
