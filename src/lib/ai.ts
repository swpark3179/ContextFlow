/**
 * AI 연결 계층의 타입과 표시 헬퍼 — Rust 쪽(`ai_settings.rs` · `fabrix/` · `run.rs`)과 1:1.
 *
 * AI 연결은 **FabriX Chat API 하나**다(바탕화면 FabrixSample2 방식). 모델은 슬롯 셋(기본 · 복잡한 분석 ·
 * 한국어 문서)에 고르고, 기능마다 어느 슬롯(또는 특정 모델)을 쓸지 정한다. 예전의 LLM 게이트웨이(api-llm)와
 * 로컬 CLI(Claude Code · Codex) 연결은 걷어 냈다.
 */

/** FabriX 모델 하나 — 모델 목록 응답의 이름과 설명 메타(`[Context]` · `[Speed]` · `[Price]`). */
export interface ModelInfo {
  /** 채팅 요청의 `modelIds` 에 넣는 GUID. */
  id: string;
  label: string;
  description?: string;
  context?: string;
  speed?: string;
  price?: string;
  cutoff?: string;
  tools?: string[];
  created?: number;
}

/* ── 모델 슬롯 ─────────────────────────────────────── */

export type SlotKey = "simple" | "complex" | "writing";

export interface ModelSlots {
  simple: string;
  complex: string;
  writing: string;
}

/** 레퍼런스의 기본 모델 셋(`fabrix/config.py`) — Rust `fabrix::config` 와 같다. */
export const DEFAULT_SLOTS: ModelSlots = {
  simple: "019a774a-c6ad-7518-b37c-d651c2696c66",
  complex: "019f23a1-46aa-7fa5-a6ab-391127fea7e6",
  writing: "01992d20-4584-752b-a3aa-4d17612e8df9",
};

export const SLOT_KEYS: SlotKey[] = ["simple", "complex", "writing"];

export const SLOT_INFO: Record<SlotKey, { label: string; note: string; fallback: string }> = {
  simple: { label: "기본", note: "간단한 질의 · 빠른 응답 · 테스트", fallback: "gpt-oss-120b(Mid)" },
  complex: { label: "복잡한 분석", note: "긴 입력 · 여러 단계 판단", fallback: "Glm 5.2" },
  writing: { label: "한국어 문서", note: "한국어 문서 작성 · 요약(추론 없이 바로 답)", fallback: "Samsung 2.3 37B" },
};

/* ── 기능 ──────────────────────────────────────────── */

/** 모델을 고를 수 있는 기능 — Rust `ai_settings::FEATURES` 와 1:1. */
export type AiFeature =
  | "recommend"
  | "wiki.ingest"
  | "wiki.query"
  | "wiki.lint"
  | "wiki.web"
  | "wiki.correct"
  | "task.guide"
  | "task.brief"
  | "task.issue"
  | "wiki.learn"
  | "board.review"
  | "board.memo"
  | "board.place"
  | "board.arrange"
  | "report.classify"
  | "report.write";

/**
 * 기능과 기본 슬롯. 긴 입력을 오래 쓰는 일(반영 · 점검 · 정정 · 가이드)은 복잡한 분석, 한국어 문서를 쓰는 일
 * (간략 입력 정리 · 이슈)은 한국어 문서, 짧게 판단하는 일은 기본 슬롯이 맡는다. 설정에서 기능마다 바꾼다.
 */
export const AI_FEATURES: { id: AiFeature; label: string; note: string; slot: SlotKey }[] = [
  { id: "recommend", label: "유사 업무 추천", note: "새 업무 제목으로 비슷한 업무를 골라 순위를 매기는 일", slot: "simple" },
  {
    id: "wiki.ingest",
    label: "위키 반영",
    note: "완료한 업무를 읽어 위키 페이지를 쓰는 일 — 입력이 길고 출력도 길다",
    slot: "complex",
  },
  { id: "wiki.query", label: "위키 질의", note: "위키 페이지를 찾아 읽고 답하는 일", slot: "simple" },
  { id: "wiki.lint", label: "위키 점검", note: "위키 전체에서 모순 · 낡은 내용 · 빠진 연결을 찾는 일", slot: "complex" },
  {
    id: "wiki.correct",
    label: "위키 정정",
    note: "잘못 저장된 내용을 바로잡고, 같은 내용을 담은 다른 페이지도 함께 고치는 일",
    slot: "complex",
  },
  {
    id: "wiki.web",
    label: "웹 검색 정리",
    note: "위키 질의 중 브라우저로 가져온 웹 페이지에서 필요한 사실만 추리는 일 — 입력이 길고 잡음이 많다",
    slot: "simple",
  },
  {
    id: "task.guide",
    label: "위키 가이드",
    note: "위키 페이지를 읽고 지금 업무의 진행 순서 · 주의할 점을 쓰는 일",
    slot: "complex",
  },
  {
    id: "task.brief",
    label: "간략 입력 정리",
    note: "한두 줄 입력을 정리해 적을 파일 · 섹션을 고르고 빠진 것을 묻는 일",
    slot: "writing",
  },
  {
    id: "task.issue",
    label: "이슈 추가",
    note: "새로 생긴 이슈를 정리해 새 파일을 만들거나 기존 파일에 적는 일",
    slot: "writing",
  },
  {
    id: "wiki.learn",
    label: "파일 학습",
    note: "PC 의 파일 · 폴더(텍스트 · 메일)를 읽어 위키 페이지를 쓰는 일 — 업무 반영과 따로 도는 큐",
    slot: "complex",
  },
  {
    id: "board.review",
    label: "요청 분석",
    note: "보드에서 받은 요청 · 첨부(글 · 메일 · 파일 · 폴더)를 1차로 상세 분석하고, 그 리포트로 위키에 다시 물어 처리 방법을 제안하는 일 — 늘 복잡한 분석 모델",
    slot: "complex",
  },
  {
    id: "board.memo",
    label: "분석 메모 요약",
    note: "요청 분석 결과를 보드 메모 길이(150 · 300 · 600자)로 줄이는 일",
    slot: "writing",
  },
  {
    id: "board.place",
    label: "기존 업무에 넣기",
    note: "요청 분석 결과를 기존 업무 · 서브업무 문서의 알맞은 섹션과 진행 기록에 정리해 넣는 일",
    slot: "writing",
  },
  {
    id: "board.arrange",
    label: "AI 로 배치",
    note: "보드에서 고른 카드 · 메모를 의미별로 묶고 흐름 방향을 정하는 일 — 좌표는 앱이 계산하고, 화살표로 이어진 것은 늘 함께 둔다",
    slot: "simple",
  },
  {
    id: "report.classify",
    label: "업무 유형 분류",
    note: "업무 리포트에서 오늘의 한일을 같은 종류의 일끼리 묶고 이름을 붙이는 일 — 처음 보는 업무만 묻는다",
    slot: "simple",
  },
  {
    id: "report.write",
    label: "업무 리포트 작성",
    note: "주 · 월 · 연 기록에서 기술적으로 유의미한 업무를 고르고 보고서를 쓰는 일 — 수치와 표는 앱이 계산한다",
    slot: "complex",
  },
];

export function featureSlot(feature: AiFeature): SlotKey {
  return AI_FEATURES.find((f) => f.id === feature)?.slot ?? "simple";
}

/**
 * 설정과 상관없이 늘 이 슬롯을 쓰는 기능. 요청 분석은 자료를 깊게 읽고 위키에 다시 물어야 해서 복잡한 분석 모델로 고정한다
 * (예전 설정에 다른 슬롯 · 모델이 저장돼 있어도 무시한다).
 */
export const PINNED_SLOT: Partial<Record<AiFeature, SlotKey>> = { "board.review": "complex" };

/* ── 설정 ──────────────────────────────────────────── */

/** FabriX Chat API 연결 — 레퍼런스 `.env` 의 항목과 같다. */
export interface FabrixConfig {
  /** 발급받은 Chat API 엔드포인트(`…/api-chat`). */
  endpointUrl: string;
  /** OpenAPI 경로 접두사. 비우면 `openapi/chat/v1`. */
  prefixPath?: string;
  /** `x-fabrix-client` 헤더(JWT). */
  clientKey?: string | null;
  /** `x-openapi-token` 헤더. `Bearer ` 가 빠져 있으면 백엔드가 붙인다. */
  openapiToken?: string | null;
  /** 모델 이름 · 설명 언어(`ko` · `en`). */
  lang?: string;
  allowInvalidCerts: boolean;
  /** 출력 토큰 상한 **재정의**. 값이 있으면 모든 호출이 이 값을 쓴다. */
  maxOutputTokens?: number | null;
  /** 백엔드 소유 캐시 — 프런트는 읽기만 하고 보내지 않는다. */
  models?: ModelInfo[];
}

/** 프롬프트 팩 배선 — 훅 이름 → 적용 순서대로의 팩 파일명. */
export interface PromptConfig {
  hooks: Record<string, string[]>;
}

/** 마이그레이션이 남긴 한 번짜리 알림. */
export type AiNotice = "legacy-gateway" | "local-cli-removed";

export const NOTICE_TEXT: Record<AiNotice, string> = {
  "legacy-gateway":
    "예전 설정은 LLM 게이트웨이(api-llm) 방식이었습니다. 이제 FabriX Chat API 만 씁니다 — 엔드포인트를 Chat API 주소(…/api-chat)로 바꾸고 [연결 테스트] 를 눌러 주세요.",
  "local-cli-removed":
    "로컬 CLI(Claude Code · Codex) 연결은 더 이상 쓰지 않습니다. 그 연결을 쓰던 기능은 FabriX 의 기본 슬롯으로 바뀌었습니다.",
};

export interface AiSettings {
  version: number;
  prompts?: PromptConfig | null;
  fabrix?: FabrixConfig | null;
  slots: ModelSlots;
  /** 기능 → 슬롯 이름 또는 모델 id. 없으면 그 기능의 기본 슬롯. */
  features?: Partial<Record<AiFeature, string>>;
  notices?: AiNotice[];
}

/** 모델 목록 조회 결과(`fabrix_models`). */
export interface ModelsResult {
  models: ModelInfo[];
  source: "live" | "cache" | "none";
  error: string | null;
}

/** 연결 테스트(`fabrix_probe`). */
export interface ProbeStep {
  id: "models" | "chat";
  label: string;
  ok: boolean;
  ms: number;
  detail: string;
}

export interface ProbeReport {
  ok: boolean;
  baseUrl: string;
  steps: ProbeStep[];
  models: ModelInfo[];
}

/** `.env` 가져오기 초안(`fabrix_import_env`). */
export interface EnvDraft {
  endpointUrl: string;
  prefixPath: string;
  clientKey: string;
  openapiToken: string;
  lang: string;
  defaultModelId: string;
  complexModelId: string;
  found: string[];
}

/** `~/.contextflow/prompts/` 에서 읽어 온 프롬프트 팩 (Rust `prompts::PromptPack` 미러). */
export interface PromptPack {
  /** 파일명 — 설정에 저장되는 키. */
  file: string;
  name: string;
  description: string;
  /** 프런트마터 힌트. 실제 적용은 설정이 정한다. */
  stage: string;
  body: string;
  chars: number;
  truncated: boolean;
  /** 읽기 실패 사유. 있으면 주입 대상에서 제외된다. */
  error: string | null;
}

/* ── 실행 ──────────────────────────────────────────── */

export type RunEvent =
  | { type: "status"; label: string; model?: string | null; sessionId?: string | null }
  | { type: "textDelta"; delta: string }
  | { type: "thinkingDelta"; delta: string }
  | { type: "usage"; inputTokens?: number; outputTokens?: number }
  /**
   * 모델이 출력 토큰 상한에 닿아 답변이 중간에 끊겼다. `error` 가 아니다 — 스트림은
   * 정상 종료하고 받은 데까지는 쓸 수 있다. 이 신호가 있어야 "형식을 지키세요" 대신
   * "짧게 줄여서 다시" 라고 물을 수 있다.
   */
  | { type: "truncated" }
  /** 답이 한 글자도 없이 끝났다 — 무엇이 왔는지(종료 사유 · 추론 글자 수 · 쓰지 않은 이벤트). 까닭을 보이는 데만 쓴다. */
  | { type: "trace"; note: string }
  /**
   * 실패. `permanent` 면 다시 보내도 같다(설정 · 인증 · 모델 · 콘텐츠 필터) — `runWithRetry` 가 재시도하지
   * 않는다. `retryAfterMs` 는 429 의 `Retry-After`.
   */
  | { type: "error"; message: string; code?: string | null; permanent?: boolean; retryAfterMs?: number | null }
  | { type: "end"; code: number | null; status: string };

/** 이전 대화 한 턴 — FabriX `contents` 교대 배열의 앞부분이 된다. */
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface RunArgs {
  /** FabriX 모델 id — `routeRun` 이 기능의 슬롯에서 푼다. */
  model: string;
  prompt: string;
  systemPrompt: string;
  /** 이전 대화. 마지막 질문은 `prompt` 다. */
  history?: ChatTurn[];
  /** 출력 토큰 상한. 생략하면 8,192. */
  maxTokens?: number | null;
  /** 샘플링 온도. 생략하면 0.4. */
  temperature?: number | null;
}

/** 기능이 쓸 모델 — `routeRun` 의 결과. 이것에 `prompt` 등을 펼쳐 붙여 `runWithRetry` 에 넘긴다. */
export interface AiRoute {
  model: string;
}

/* ── 표시용 헬퍼 ───────────────────────────────────── */

/** 모델 id 가 GUID 모양인가 — FabriX Chat API 의 모델 id 는 GUID 다(숫자 id 는 api-llm 전용). */
export function looksLikeGuid(id: string): boolean {
  const hex = id.trim().replace(/-/g, "");
  return hex.length === 32 && /^[0-9a-f]+$/i.test(hex);
}

/** 모델 id → 표시 이름. 목록에 없으면 기본 모델 이름이나 id 앞부분. */
export function modelLabel(models: ModelInfo[], id: string): string {
  const m = models.find((x) => x.id === id);
  if (m) return m.label;
  const slot = SLOT_KEYS.find((k) => DEFAULT_SLOTS[k] === id);
  if (slot) return SLOT_INFO[slot].fallback;
  return id.length > 13 ? `${id.slice(0, 8)}…` : id;
}

/** 모델 한 줄 설명 — `128K · Fast · Low`. */
export function modelMeta(m: ModelInfo | undefined): string {
  if (!m) return "";
  return [m.context, m.speed && `속도 ${m.speed}`, m.price && `비용 ${m.price}`].filter(Boolean).join(" · ");
}

/** `출력 토큰 상한` 입력 → 값. 너무 작은 값은 답변을 통째로 잘라먹으므로 거른다. */
export function parseMaxTokens(text: string): number | null {
  const n = Number(text.trim().replace(/[,_\s]/g, ""));
  if (!Number.isFinite(n) || n < 256) return null;
  return Math.min(200_000, Math.round(n));
}
