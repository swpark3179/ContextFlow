import { useEffect, useRef, useState } from "react";
import { AiSignal, AiStep, Box, Collapse, Input, Spinner, TextArea } from "../../lib/ui";
import { AI, TEXT } from "../../lib/design";
import * as api from "../../lib/api";
import { applyCorrection, proposeCorrection, type CorrectionProposal } from "../../lib/wiki/pipeline";
import { routeInfo, useAi } from "../../store/aiStore";
import { useStore } from "../../store/useStore";
import { useWiki } from "../../store/wikiStore";
import { DiffStats, DiffView, toolBtn } from "./PageTools";

/** 정정을 여는 자리가 넘겨 주는 것 — 고른 문장 · AI 답 · 점검 지적. */
export interface CorrectInit {
  wrong: string;
  right?: string;
  reason?: string;
  /** 먼저 볼 페이지(지금 페이지 · 답의 인용 · 점검이 짚은 페이지). */
  paths: string[];
  /** 정정을 부른 맥락(AI 답 · 점검 지적) — 모델에게 함께 보인다. */
  context?: string;
  /** 어디서 왔는가 — 머리 문구. */
  from: "page" | "answer" | "lint";
}

const hint = { fontSize: 11.5, color: TEXT.sub, lineHeight: 1.6 } as const;
const field = {
  width: "100%",
  boxSizing: "border-box",
  border: "1px solid #ddd8cf",
  borderRadius: 5,
  padding: "6px 9px",
  fontSize: 12.5,
  outline: "none",
  background: "#fff",
  color: TEXT.ink,
  lineHeight: 1.55,
} as const;
const focus = { borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" };

type Phase = "form" | "running" | "review" | "applying" | "done";

/**
 * 잘못 저장된 정보 정정 — 틀린 내용 · 바른 내용을 받아, 같은 내용을 담은 페이지를 모두 찾아 AI 가 바로잡은 안을
 * 만들고, **페이지마다 바뀐 줄을 보여 사람이 고른 것만** 쓴다. 쓴 정정은 `CORRECTIONS.md` 에 남아 다음 반영 ·
 * 정정이 같은 잘못을 되살리지 않는다. 위키 화면 오른쪽에 미끄러져 들어온다.
 */
export function CorrectPanel({
  init,
  onClose,
  onOpen,
}: {
  init: CorrectInit;
  onClose: () => void;
  onOpen: (path: string) => void;
}) {
  const s = useStore();
  const ai = useAi();
  const info = routeInfo(ai, "wiki.correct");
  const [wrong, setWrong] = useState(init.wrong);
  const [right, setRight] = useState(init.right ?? "");
  const [reason, setReason] = useState(init.reason ?? "");
  const [phase, setPhase] = useState<Phase>("form");
  const [step, setStep] = useState("");
  const [proposals, setProposals] = useState<CorrectionProposal[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [openDiff, setOpenDiff] = useState<string | null>(null);
  const [looked, setLooked] = useState<api.WikiPageMeta[]>([]);
  const [summary, setSummary] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<api.WikiApplyResult | null>(null);
  const abort = useRef<AbortController | null>(null);
  const rightRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    rightRef.current?.focus();
    return () => abort.current?.abort();
  }, []);

  const run = async () => {
    if (!info.run || !right.trim()) return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase("running");
    setError(null);
    try {
      const out = await proposeCorrection({
        root: s.settings.vault,
        route: info.run,
        ai: { packs: ai.packs, settings: ai.settings },
        wrong,
        right,
        reason,
        context: init.context,
        focus: init.paths,
        signal: ctl.signal,
        onStep: setStep,
      });
      setProposals(out.proposals);
      setPicked(new Set(out.proposals.map((p) => p.path)));
      setOpenDiff(out.proposals[0]?.path ?? null);
      setLooked(out.looked);
      setSummary(out.summary);
      setPhase("review");
    } catch (e) {
      if (ctl.signal.aborted) return;
      setError(api.errMessage(e));
      setPhase("form");
    }
  };

  const apply = async () => {
    const chosen = proposals.filter((p) => picked.has(p.path));
    if (!chosen.length) return;
    setPhase("applying");
    try {
      const r = await applyCorrection({
        root: s.settings.vault,
        proposals: chosen,
        note: { wrong: wrong.trim(), right: right.trim(), reason: reason.trim() },
        summary,
      });
      await useWiki.getState().refresh();
      setResult(r);
      setPhase("done");
      if (r.written.length) s.toast("위키를 정정했습니다", `${r.written.length}장 · 정정 기록에 남겼습니다`, "#5fbf8d");
    } catch (e) {
      setError(api.errMessage(e));
      setPhase("review");
    }
  };

  const title = init.from === "answer" ? "답의 틀린 내용 정정" : init.from === "lint" ? "점검 지적 고치기" : "이 내용 정정";

  return (
    <div
      className="cf-screen-r"
      role="dialog"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        width: "min(640px, 100%)",
        background: "#fff",
        borderLeft: "1px solid #e6e2da",
        boxShadow: "-12px 0 32px rgba(35,33,30,.10)",
        display: "flex",
        flexDirection: "column",
        zIndex: 20,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", borderBottom: "1px solid #e6e2da", background: "#faf9f6" }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{title}</span>
        <span style={{ ...hint, fontSize: 11 }}>같은 내용을 담은 페이지를 함께 바로잡습니다</span>
        <Box role="button" tabIndex={0} aria-label="닫기" style={{ ...toolBtn, marginLeft: "auto" }} hover={{ background: "#f2efe9" }} onClick={onClose}>
          닫기
        </Box>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
        {init.context && (
          <details style={{ ...hint }}>
            <summary style={{ cursor: "pointer" }}>정정을 부른 맥락 보기</summary>
            <div style={{ whiteSpace: "pre-wrap", marginTop: 4, padding: "6px 9px", background: "#faf9f6", borderRadius: 5 }}>{init.context}</div>
          </details>
        )}
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 500 }}>틀린 내용</span>
          <TextArea
            rows={2}
            value={wrong}
            onChange={(e) => setWrong(e.target.value)}
            disabled={phase !== "form"}
            placeholder="위키에 잘못 적힌 문장이나 값 — 예: test1.com 은 1.2.3.4"
            style={{ ...field, resize: "vertical", background: phase === "form" ? "#fff" : "#faf9f6" }}
            focusStyle={focus}
          />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 500 }}>바른 내용</span>
          <TextArea
            ref={rightRef}
            rows={2}
            value={right}
            onChange={(e) => setRight(e.target.value)}
            disabled={phase !== "form"}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void run();
            }}
            placeholder="바로잡은 내용 — 예: test1.com 은 1.2.3.5 (Ctrl+Enter 로 정정안 만들기)"
            style={{ ...field, resize: "vertical", background: phase === "form" ? "#fff" : "#faf9f6" }}
            focusStyle={focus}
          />
        </label>
        <Input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          disabled={phase !== "form"}
          placeholder="사유(선택) — 정정 기록에 남습니다"
          style={{ ...field, height: 30 }}
          focusStyle={focus}
        />

        {phase === "form" && (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Box
              role="button"
              tabIndex={0}
              aria-disabled={!info.run || !right.trim()}
              onClick={() => void run()}
              style={{
                ...toolBtn,
                height: 30,
                padding: "0 14px",
                fontWeight: 600,
                color: info.run && right.trim() ? AI.fg : "#b5afa2",
                border: `1px solid ${info.run && right.trim() ? AI.bd : "#e0dcd4"}`,
                background: info.run && right.trim() ? AI.bg : "#fff",
                cursor: info.run && right.trim() ? "pointer" : "default",
              }}
            >
              AI 로 정정안 만들기
            </Box>
            <span style={hint}>
              {info.run ? `FabriX ${info.modelLabel} · 고칠 페이지를 찾아 바로잡은 안을 보여 드립니다(쓰기 전에 고릅니다)` : "AI 연결이 없습니다 — 페이지의 [고치기] 로 직접 고칠 수 있습니다"}
            </span>
          </div>
        )}
        {error && (
          <div role="alert" style={{ ...hint, color: "#8d3b33", background: "#fbeeec", borderRadius: 5, padding: "6px 9px" }}>
            {error}
          </div>
        )}

        {phase === "running" && (
          <div className="cf-fade" style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderRadius: 6, background: AI.soft, border: `1px solid ${AI.softBd}` }}>
            <AiSignal size={6} />
            <AiStep>{step || "정정안 만드는 중"}</AiStep>
            <Box role="button" tabIndex={0} style={{ ...toolBtn, marginLeft: "auto" }} onClick={() => { abort.current?.abort(); setPhase("form"); }}>
              멈춤
            </Box>
          </div>
        )}

        {(phase === "review" || phase === "applying") && (
          <section className="cf-enter" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>
              정정안 {proposals.length}장
              {summary && <span style={{ ...hint, fontWeight: 400, marginLeft: 8 }}>— {summary}</span>}
            </div>
            {!proposals.length && (
              <div style={hint}>
                살펴본 {looked.length}장에서 바꿀 곳을 찾지 못했습니다. 틀린 내용을 페이지에 적힌 그대로 적거나, 페이지를 연 뒤 [고치기] 로 직접
                고쳐 보세요.
              </div>
            )}
            {proposals.map((p, i) => {
              const on = picked.has(p.path);
              const open = openDiff === p.path;
              return (
                <div key={p.path} className="cf-enter" style={{ border: `1px solid ${on ? "#cddcf8" : "#ece8e0"}`, borderRadius: 6, animationDelay: `${i * 40}ms`, transition: "border-color var(--m-quick) linear" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px" }}>
                    <input
                      type="checkbox"
                      checked={on}
                      aria-label={`${p.title} 정정 적용`}
                      onChange={() =>
                        setPicked((cur) => {
                          const next = new Set(cur);
                          if (next.has(p.path)) next.delete(p.path);
                          else next.add(p.path);
                          return next;
                        })
                      }
                    />
                    <Box role="link" tabIndex={0} style={{ fontSize: 12.5, fontWeight: 500, color: "#2f5cbb", cursor: "pointer" }} onClick={() => onOpen(p.path)}>
                      {p.title}
                    </Box>
                    <DiffStats before={p.before} after={p.after} />
                    <Box role="button" tabIndex={0} aria-expanded={open} style={{ ...toolBtn, marginLeft: "auto" }} hover={{ background: "#f2efe9" }} onClick={() => setOpenDiff(open ? null : p.path)}>
                      {open ? "바뀐 줄 접기" : "바뀐 줄 보기"}
                    </Box>
                  </div>
                  <Collapse open={open}>
                    <div style={{ padding: "0 10px 10px" }}>
                      <DiffView before={p.before} after={p.after} />
                    </div>
                  </Collapse>
                </div>
              );
            })}
            {looked.length > proposals.length && proposals.length > 0 && (
              <div style={{ ...hint, fontSize: 11 }}>
                함께 살펴봤지만 바꿀 곳이 없던 페이지: {looked.filter((l) => !proposals.some((p) => p.path === l.path)).map((l) => l.title).join(", ")}
              </div>
            )}
            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
              <Box role="button" tabIndex={0} style={toolBtn} hover={{ background: "#f2efe9" }} onClick={() => setPhase("form")}>
                다시 쓰기
              </Box>
              <Box
                role="button"
                tabIndex={0}
                aria-disabled={!picked.size || phase === "applying"}
                onClick={() => void apply()}
                style={{ ...toolBtn, height: 30, padding: "0 14px", background: picked.size ? "#3a6fd8" : "#e9e6df", color: picked.size ? "#fff" : TEXT.hint, border: "none", fontWeight: 600, cursor: picked.size ? "pointer" : "default" }}
                hover={picked.size ? { background: "#2f5cbb" } : undefined}
              >
                {phase === "applying" && <Spinner color="#fff" />}
                고른 {picked.size}장 고치기
              </Box>
            </div>
          </section>
        )}

        {phase === "done" && result && (
          <section className="cf-enter" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: "#256b47" }}>✓ {result.written.length}장을 고쳤습니다</div>
            {result.written.map((w) => (
              <Box key={w.path} role="link" tabIndex={0} style={{ fontSize: 12, color: "#2f5cbb", cursor: "pointer" }} onClick={() => onOpen(w.path)}>
                {w.title}
              </Box>
            ))}
            {result.skipped.map((k, i) => (
              <div key={i} style={{ ...hint, color: TEXT.warn }}>
                건너뜀 — {k.title}: {k.reason}
              </div>
            ))}
            <div style={hint}>정정 기록(Wiki/CORRECTIONS.md)에 남겨, 다음 반영이 같은 잘못을 되살리지 않습니다. 고친 페이지의 [기록] 에서 되돌릴 수 있습니다.</div>
            <div>
              <Box role="button" tabIndex={0} style={{ ...toolBtn, display: "inline-flex" }} hover={{ background: "#f2efe9" }} onClick={onClose}>
                닫기
              </Box>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
