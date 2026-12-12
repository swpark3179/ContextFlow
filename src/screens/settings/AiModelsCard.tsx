import { useEffect, useRef, useState } from "react";
import { AiSignal, AiStep, Box, Collapse, Input, Select } from "../../lib/ui";
import { AI, TEXT } from "../../lib/design";
import {
  AI_FEATURES,
  PINNED_SLOT,
  SLOT_INFO,
  SLOT_KEYS,
  featureSlot,
  looksLikeGuid,
  modelLabel,
  modelMeta,
  type AiFeature,
  type ModelInfo,
  type SlotKey,
} from "../../lib/ai";
import { CANCELED, runOnce, type RunResult } from "../../lib/runOnce";
import { connected, featureChoice, resolveChoice, slotModel, useAi } from "../../store/aiStore";
import { useStore } from "../../store/useStore";
import { Btn, cardStyle, headStyle, hintStyle, inputFocus, inputMono } from "./shared";

/**
 * 시험 대화의 질문. 답이 짧고 모델마다 다르게 나오는 것을 고른다 — "OK" 만 돌려받으면
 * 정말 그 모델이 답했는지 가려낼 수 없다.
 */
const TEST_PROMPT = "연결 확인용 질문입니다. 당신이 어떤 모델인지 한국어 한두 문장으로 소개해 주세요.";
const TEST_SYSTEM = "짧고 정확하게 답합니다.";

const selectStyle = { ...inputMono, padding: "0 6px", minWidth: 0, flex: 1, cursor: "pointer" } as const;

interface TestState {
  key: string;
  label: string;
  model: string;
  running: boolean;
  text: string;
  thinking: number;
  startedAt: number;
  endedAt?: number;
  result: RunResult | null;
}

/** 모델 고르기 — 목록 + 목록에 없는 현재 값 + 직접 입력(GUID). */
function ModelSelect({
  value,
  models,
  onPick,
  label,
}: {
  value: string;
  models: ModelInfo[];
  onPick: (id: string) => void;
  label: string;
}) {
  const known = models.some((m) => m.id === value);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  if (typing) {
    const ok = looksLikeGuid(text);
    return (
      <span style={{ display: "flex", gap: 4, flex: 1, minWidth: 0 }}>
        <Input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && ok) {
              onPick(text.trim());
              setTyping(false);
            } else if (e.key === "Escape") setTyping(false);
          }}
          placeholder="모델 id (GUID)"
          aria-label={`${label} 모델 id`}
          spellCheck={false}
          style={{ ...inputMono, flex: 1, minWidth: 0, borderColor: text && !ok ? "#e0b4ab" : undefined }}
          focusStyle={inputFocus}
        />
        <Btn
          label="적용"
          disabled={!ok}
          onClick={() => {
            onPick(text.trim());
            setTyping(false);
          }}
        />
      </span>
    );
  }
  return (
    <Select
      aria-label={`${label} 모델`}
      value={value}
      onChange={(e) => {
        if (e.target.value === "__type") setTyping(true);
        else onPick(e.target.value);
      }}
      style={selectStyle}
    >
      {!known && <option value={value}>{modelLabel(models, value)} (목록에 없음)</option>}
      {models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
          {m.context ? ` · ${m.context}` : ""}
        </option>
      ))}
      <option value="__type">모델 id 직접 입력…</option>
    </Select>
  );
}

/**
 * 모델 — 슬롯 셋(기본 · 복잡한 분석 · 한국어 문서)에 FabriX 모델을 고르고, 기능마다 어느 슬롯을 쓸지 정한다.
 *
 * 슬롯의 모델을 바꾸면 그 슬롯을 쓰는 기능이 모두 따라간다. 기능 줄에서 다른 슬롯이나 특정 모델을 고를 수
 * 있고, 줄마다 [시험] 으로 그 기능이 실제로 쓸 모델에 짧은 질문을 보내 본다.
 */
export default function AiModelsCard() {
  const ai = useAi();
  const fail = useStore((s) => s.fail);
  const [test, setTest] = useState<TestState | null>(null);
  const [openFeature, setOpenFeature] = useState<AiFeature | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const ready = connected(ai);
  const models = ai.models;
  const slots = ai.settings?.slots;

  const guard = (p: Promise<void>) => void p.catch((e) => fail(e, "모델 설정을 저장하지 못했습니다"));
  const pickSlot = (slot: SlotKey, id: string) => {
    if (!slots) return;
    guard(ai.saveSlots({ ...slots, [slot]: id }));
  };

  const runTest = (key: string, label: string, model: string) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    const startedAt = Date.now();
    setTest({ key, label, model, running: true, text: "", thinking: 0, startedAt, result: null });
    const mine = (t: TestState | null) => !!t && t.startedAt === startedAt;
    void runOnce(
      // 추론 모델은 답보다 생각을 먼저 길게 쓴다 — 너무 작으면 생각만 하다 끝난다.
      { model, prompt: TEST_PROMPT, systemPrompt: TEST_SYSTEM, maxTokens: 2048, temperature: 0.2 },
      {
        signal: ctl.signal,
        onPartial: (text) => setTest((t) => (mine(t) ? { ...t!, text } : t)),
        onThinking: (n) => setTest((t) => (mine(t) ? { ...t!, thinking: n } : t)),
      },
    ).then((result) =>
      setTest((t) => (mine(t) ? { ...t!, running: false, text: result.text, result, endedAt: Date.now() } : t)),
    );
  };

  const testButton = (key: string, label: string, model: string | null) => (
    <Btn
      label="시험"
      ai
      busy={test?.key === key && test.running}
      busyLabel="묻는 중"
      disabled={!ready || !model || (!!test?.running && test.key !== key)}
      onClick={() => model && runTest(key, label, model)}
    />
  );

  return (
    <div style={cardStyle}>
      <div style={{ ...headStyle, display: "flex", alignItems: "center", gap: 8 }}>
        <span>모델</span>
        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8, letterSpacing: 0, fontWeight: 400 }}>
          <span style={{ fontSize: 11, color: TEXT.sub }}>
            {ai.modelsSource === "live" ? "방금 조회한 목록" : ai.modelsSource === "cache" ? "지난 조회 목록" : "목록 없음"}
            {models.length ? ` · ${models.length}개` : ""}
          </span>
          <Btn
            label="목록 새로고침"
            busy={ai.modelsLoading}
            busyLabel="조회 중"
            disabled={!ready}
            onClick={() => void ai.loadModels(true)}
          />
        </span>
      </div>

      <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 14 }}>
        {ai.modelsError && (
          <div className="cf-enter" style={{ ...hintStyle, color: "#9b4b42", whiteSpace: "pre-wrap" }}>
            모델 목록을 받지 못했습니다 — {ai.modelsError}
          </div>
        )}
        {!ready && <div style={hintStyle}>위 FabriX 연결을 저장하면 모델을 고르고 시험할 수 있습니다.</div>}

        {/* 슬롯 */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>모델 슬롯</div>
          {slots &&
            SLOT_KEYS.map((k) => {
              const id = slotModel(ai, k);
              const meta = modelMeta(models.find((m) => m.id === id));
              return (
                <div key={k} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ flex: "0 0 150px", minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>{SLOT_INFO[k].label}</div>
                    <div style={{ ...hintStyle, fontSize: 11 }}>{SLOT_INFO[k].note}</div>
                  </div>
                  <ModelSelect value={id} models={models} label={SLOT_INFO[k].label} onPick={(m) => pickSlot(k, m)} />
                  <span style={{ flex: "0 0 150px", fontSize: 11, color: TEXT.sub, fontFamily: "'Roboto Mono',monospace" }}>{meta}</span>
                  {testButton(`slot:${k}`, `${SLOT_INFO[k].label} 슬롯`, id)}
                </div>
              );
            })}
        </div>

        {/* 기능별 */}
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>기능별 모델</div>
          {AI_FEATURES.map((f) => {
            const choice = featureChoice(ai, f.id);
            const def = featureSlot(f.id);
            const custom = !(SLOT_KEYS as string[]).includes(choice);
            const model = resolveChoice(ai, choice);
            const pinned = PINNED_SLOT[f.id];
            const open = !pinned && openFeature === f.id;
            return (
              <div key={f.id} style={{ borderTop: "1px solid #f4f1ec", padding: "8px 0" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ flex: "0 0 150px", minWidth: 0 }} title={f.note}>
                    <div style={{ fontSize: 12.5, fontWeight: 500 }}>{f.label}</div>
                  </div>
                  {pinned ? (
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                      <span
                        style={{
                          height: 24,
                          padding: "0 9px",
                          display: "flex",
                          alignItems: "center",
                          borderRadius: 4,
                          fontSize: 11.5,
                          whiteSpace: "nowrap",
                          border: "1px solid #cddcf8",
                          background: "#eef3fd",
                          color: "#2f5cbb",
                          fontWeight: 600,
                        }}
                      >
                        {SLOT_INFO[pinned].label}
                        <span style={{ marginLeft: 4, fontSize: 10.5, color: TEXT.hint, fontWeight: 400 }}>고정</span>
                      </span>
                      <span style={{ fontSize: 11, color: TEXT.hint }}>이 기능은 늘 이 슬롯의 모델을 씁니다</span>
                    </div>
                  ) : (
                    <div role="radiogroup" aria-label={`${f.label} 모델`} style={{ display: "flex", gap: 4, flexWrap: "wrap", flex: 1 }}>
                      {SLOT_KEYS.map((k) => {
                        const on = !custom && choice === k;
                        return (
                          <Box
                            key={k}
                            role="radio"
                            aria-checked={on}
                            tabIndex={0}
                            onClick={() => {
                              setOpenFeature(null);
                              guard(ai.saveFeature(f.id, k === def ? "" : k));
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                guard(ai.saveFeature(f.id, k === def ? "" : k));
                              }
                            }}
                            className="cf-focus"
                            style={{
                              height: 24,
                              padding: "0 9px",
                              display: "flex",
                              alignItems: "center",
                              borderRadius: 4,
                              fontSize: 11.5,
                              cursor: "pointer",
                              whiteSpace: "nowrap",
                              border: `1px solid ${on ? "#cddcf8" : "#e6e2da"}`,
                              background: on ? "#eef3fd" : "#fff",
                              color: on ? "#2f5cbb" : TEXT.body,
                              fontWeight: on ? 600 : 400,
                              transition: "background var(--m-quick) linear, border-color var(--m-quick) linear",
                            }}
                            hover={on ? undefined : { background: "#f7f5f1" }}
                          >
                            {SLOT_INFO[k].label}
                            {k === def && <span style={{ marginLeft: 4, fontSize: 10.5, color: TEXT.hint, fontWeight: 400 }}>기본</span>}
                          </Box>
                        );
                      })}
                      <Box
                        role="radio"
                        aria-checked={custom}
                        tabIndex={0}
                        onClick={() => setOpenFeature(open ? null : f.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setOpenFeature(open ? null : f.id);
                          }
                        }}
                        className="cf-focus"
                        style={{
                          height: 24,
                          padding: "0 9px",
                          display: "flex",
                          alignItems: "center",
                          borderRadius: 4,
                          fontSize: 11.5,
                          cursor: "pointer",
                          border: `1px solid ${custom ? "#cddcf8" : "#e6e2da"}`,
                          background: custom ? "#eef3fd" : "#fff",
                          color: custom ? "#2f5cbb" : TEXT.sub,
                          fontWeight: custom ? 600 : 400,
                        }}
                        hover={custom ? undefined : { background: "#f7f5f1" }}
                      >
                        모델 지정…
                      </Box>
                    </div>
                  )}
                  <span
                    title={model ?? ""}
                    style={{ flex: "0 0 150px", fontSize: 11.5, color: TEXT.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                  >
                    {model ? modelLabel(models, model) : "—"}
                  </span>
                  {testButton(`feature:${f.id}`, f.label, model)}
                </div>
                <div style={{ ...hintStyle, fontSize: 11, marginLeft: 160, marginTop: 2 }}>{f.note}</div>
                <Collapse open={open}>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: 160, marginTop: 6 }}>
                    <ModelSelect
                      value={custom ? choice : (model ?? "")}
                      models={models}
                      label={f.label}
                      onPick={(id) => {
                        setOpenFeature(null);
                        guard(ai.saveFeature(f.id, id));
                      }}
                    />
                  </div>
                </Collapse>
              </div>
            );
          })}
        </div>

        {test && <TestPanel test={test} models={models} onStop={() => abort.current?.abort()} />}
      </div>
    </div>
  );
}

function TestPanel({ test, models, onStop }: { test: TestState; models: ModelInfo[]; onStop: () => void }) {
  const r = test.result;
  const secs = (((test.endedAt ?? Date.now()) - test.startedAt) / 1000).toFixed(1);
  const failed = r && !r.ok && r.error !== CANCELED;
  return (
    <div
      className="cf-enter"
      role="status"
      aria-live="polite"
      style={{
        border: `1px solid ${test.running ? AI.softBd : failed ? "#eccfca" : "#e6e2da"}`,
        background: test.running ? AI.soft : "#fdfcfa",
        borderRadius: 6,
        padding: "9px 11px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
        transition: "background var(--m-base) linear, border-color var(--m-base) linear",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
        {test.running && <AiSignal size={6} />}
        <span style={{ fontWeight: 600 }}>{test.label}</span>
        <span style={{ color: TEXT.sub }}>· {modelLabel(models, test.model)}</span>
        <span style={{ marginLeft: "auto", fontFamily: "'Roboto Mono',monospace", fontSize: 11, color: TEXT.sub }}>
          {test.running ? (test.thinking ? `생각 ${test.thinking}자 · ` : "") : ""}
          {secs}초
        </span>
        {test.running && <Btn label="멈춤" onClick={onStop} />}
      </div>
      {test.running && !test.text && <AiStep>{test.thinking ? "생각하는 중" : "응답 기다리는 중"}</AiStep>}
      {test.text && <div style={{ fontSize: 12.5, lineHeight: 1.7, whiteSpace: "pre-wrap", color: TEXT.ink }}>{test.text}</div>}
      {r && r.ok && !test.text.trim() && (
        <div style={{ ...hintStyle, color: TEXT.warn }}>응답은 왔지만 답이 비었습니다 — 추론만 하다 출력 상한에 닿았을 수 있습니다.</div>
      )}
      {failed && <div style={{ ...hintStyle, color: "#9b4b42", whiteSpace: "pre-wrap" }}>{r!.error}</div>}
      {r?.error === CANCELED && <div style={hintStyle}>멈췄습니다.</div>}
    </div>
  );
}
