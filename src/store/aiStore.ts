import { create } from "zustand";
import {
  DEFAULT_SLOTS,
  SLOT_INFO,
  SLOT_KEYS,
  featureSlot,
  PINNED_SLOT,
  looksLikeGuid,
  modelLabel,
  type AiFeature,
  type AiNotice,
  type AiRoute,
  type AiSettings,
  type FabrixConfig,
  type ModelInfo,
  type ModelSlots,
  type ProbeReport,
  type PromptPack,
  type SlotKey,
} from "../lib/ai";
import * as api from "../lib/api";

/**
 * AI 연결 상태 — FabriX Chat API 하나.
 *
 * Vault · 업무 상태(`useStore`)와 수명이 달라 스토어를 분리한다 — 업무를 오가도 연결은
 * 그대로 남아야 하고, 반대로 연결을 고쳤다고 Vault 를 다시 읽을 이유가 없다.
 *
 * `settings` 는 `ai.json` 의 사본이고 **백엔드가 원본을 소유한다.** 모든 `save*` 는
 * 커맨드가 돌려준 전체 설정으로 갈아치운다 — 프런트가 부분 병합하면 백엔드가 이월한
 * 모델 캐시를 지운다.
 */
interface AiState {
  settings: AiSettings | null;
  /** 모델 목록(라이브 또는 캐시). */
  models: ModelInfo[];
  modelsSource: "live" | "cache" | "none";
  modelsError: string | null;
  modelsLoading: boolean;
  /** 설정되어 있는 `FABRIX_*` 환경변수 이름 — 설정 화면이 비어 있어도 환경변수로 연결될 수 있다. */
  envKeys: string[];
  /** 최초 1회 로딩이 끝났는지 — 설정 화면이 "연결 없음"을 성급히 띄우지 않도록 */
  ready: boolean;
  error: string | null;
  /**
   * `~/.contextflow/prompts/` 의 팩 목록.
   *
   * 배선(`settings.prompts`)과 같은 파일을 쓰므로 스토어를 따로 두지 않는다 — 둘이
   * 갈라지면 두 스토어가 같은 ai.json 을 서로 덮어쓴다.
   */
  packs: PromptPack[];
  packError: string | null;

  refreshAll: () => Promise<void>;
  /** 모델 목록. `force` 면 라이브로 다시 받는다(실패하면 캐시와 사유). */
  loadModels: (force?: boolean) => Promise<void>;
  saveFabrix: (config: FabrixConfig | null) => Promise<void>;
  /** 연결 테스트. 성공하면 백엔드가 모델 캐시를 고쳐 두므로 목록을 다시 읽는다. */
  probe: (model?: string) => Promise<ProbeReport>;
  saveSlots: (slots: ModelSlots) => Promise<void>;
  /** 기능의 모델 — 슬롯 이름 · 모델 id. 빈 값은 기본 슬롯. */
  saveFeature: (feature: AiFeature, value: string) => Promise<void>;
  dismissNotice: (id: AiNotice) => Promise<void>;
  loadPacks: () => Promise<void>;
  savePromptHook: (stage: string, files: string[]) => Promise<void>;
}

const ENV_NEEDED = ["FABRIX_ENDPOINT_URL", "FABRIX_CLIENT_KEY", "FABRIX_OPENAPI_TOKEN"];

/**
 * 연결 정보가 있는가 — 설정의 엔드포인트 · 두 키, 또는 같은 이름의 환경변수(레퍼런스와 같은 규칙).
 * 실제로 닿는지는 [연결 테스트] 가 확인한다. 없으면 AI 기능은 `null`(= AI 없이 간다)을 받는다.
 */
export function connected(s: Pick<AiState, "settings" | "envKeys">): boolean {
  const f = s.settings?.fabrix;
  const has = (v: string | null | undefined, env: string) => !!v?.trim() || s.envKeys.includes(env);
  return (
    has(f?.endpointUrl, ENV_NEEDED[0]) && has(f?.clientKey, ENV_NEEDED[1]) && has(f?.openapiToken, ENV_NEEDED[2])
  );
}

/** 슬롯의 모델 id. */
export function slotModel(s: Pick<AiState, "settings">, slot: SlotKey): string {
  return s.settings?.slots?.[slot]?.trim() || DEFAULT_SLOTS[slot];
}

/** 기능이 고른 것 — 슬롯 이름 또는 모델 id. 지정이 없으면 기능의 기본 슬롯. */
export function featureChoice(s: Pick<AiState, "settings">, feature: AiFeature): string {
  return PINNED_SLOT[feature] ?? (s.settings?.features?.[feature]?.trim() || featureSlot(feature));
}

/** 선택(슬롯 이름 · 모델 id) → 모델 id. */
export function resolveChoice(s: Pick<AiState, "settings">, choice: string): string | null {
  if ((SLOT_KEYS as string[]).includes(choice)) return slotModel(s, choice as SlotKey);
  return looksLikeGuid(choice) ? choice : null;
}

/**
 * 기능 하나가 쓸 모델. 연결이 없으면 `null` — 호출부는 `null` 을 "AI 없이 간다(로컬 유사도 · 빈 초안)" 로 읽는다.
 * 이 결과에 `prompt` · `systemPrompt` 를 펼쳐 붙여 `runWithRetry` 에 넘긴다.
 */
export function routeRun(s: Pick<AiState, "settings" | "envKeys">, feature: AiFeature): AiRoute | null {
  if (!connected(s)) return null;
  const model = resolveChoice(s, featureChoice(s, feature));
  return model ? { model } : null;
}

/** 유사 업무 추천이 쓸 모델. */
export function activeRun(s: Pick<AiState, "settings" | "envKeys">): AiRoute | null {
  return routeRun(s, "recommend");
}

/** 화면에 적을 사정 — 어느 모델을 쓰는지, 왜 못 쓰는지. */
export interface RouteInfo {
  run: AiRoute | null;
  /** `route` = 기능별 지정 · `default` = 기능의 기본 슬롯 · `none` = 연결 없음 */
  via: "route" | "default" | "none";
  /** 슬롯 이름(`기본` · `복잡한 분석` · `한국어 문서`) 또는 `지정 모델`. */
  name: string | null;
  /** 모델의 표시 이름. FabriX 의 id 는 GUID 라 그대로 보이면 무슨 모델인지 알 수 없다. */
  modelLabel: string | null;
}

export function routeInfo(s: Pick<AiState, "settings" | "envKeys" | "models">, feature: AiFeature): RouteInfo {
  const run = routeRun(s, feature);
  if (!run) return { run: null, via: "none", name: null, modelLabel: null };
  const choice = featureChoice(s, feature);
  const name = (SLOT_KEYS as string[]).includes(choice) ? SLOT_INFO[choice as SlotKey].label : "지정 모델";
  const via = s.settings?.features?.[feature]?.trim() ? "route" : "default";
  return { run, via, name, modelLabel: modelLabel(s.models, run.model) };
}

export const useAi = create<AiState>((set, get) => ({
  settings: null,
  models: [],
  modelsSource: "none",
  modelsError: null,
  modelsLoading: false,
  envKeys: [],
  ready: false,
  error: null,
  packs: [],
  packError: null,

  refreshAll: async () => {
    try {
      const [settings, envKeys] = await Promise.all([api.getAiSettings(), api.fabrixEnvKeys().catch(() => [])]);
      set({ settings, envKeys, error: null });
      // 팩 목록은 실패해도 연결을 막지 않는다 — 별도 오류 칸에 담는다.
      void get().loadPacks();
      // 캐시 우선(force 없음) — 앱을 열 때마다 사내 게이트웨이를 때리지 않는다.
      await get().loadModels(false);
    } catch (err) {
      set({ error: api.errMessage(err) });
    } finally {
      set({ ready: true });
    }
  },

  loadModels: async (force = false) => {
    set({ modelsLoading: true });
    try {
      const r = await api.fabrixModels(force);
      set({ models: r.models, modelsSource: r.source, modelsError: r.error });
    } catch (err) {
      set({ modelsError: api.errMessage(err) });
    } finally {
      set({ modelsLoading: false });
    }
  },

  loadPacks: async () => {
    try {
      set({ packs: await api.listPromptPacks(), packError: null });
    } catch (err) {
      set({ packError: api.errMessage(err) });
    }
  },

  savePromptHook: async (stage, files) => {
    set({ settings: await api.setPromptHook(stage, files) });
  },

  saveFabrix: async (config) => {
    const settings = await api.setFabrixConfig(config);
    // 연결 값이 바뀌면 백엔드가 모델 캐시를 버린다 — 화면의 목록도 비운다(옛 계정의 모델이 남지 않게).
    set({ settings, models: settings.fabrix?.models ?? [], modelsSource: settings.fabrix?.models?.length ? "cache" : "none" });
  },

  probe: async (model) => {
    const report = await api.fabrixProbe(model);
    if (report.models.length) set({ models: report.models, modelsSource: "live", modelsError: null });
    try {
      set({ settings: await api.getAiSettings() });
    } catch {
      /* 사본 갱신 실패는 다음 저장이 바로잡는다 */
    }
    return report;
  },

  saveSlots: async (slots) => {
    set({ settings: await api.setAiSlots(slots) });
  },

  saveFeature: async (feature, value) => {
    set({ settings: await api.setAiFeature(feature, value) });
  },

  dismissNotice: async (id) => {
    set({ settings: await api.dismissAiNotice(id) });
  },
}));
