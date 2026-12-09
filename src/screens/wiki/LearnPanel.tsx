/**
 * 위키 화면의 [파일 학습] 탭 — PC 의 파일 · 폴더를 위키에 학습시키는 큐(`learnStore`)와 그 진행.
 *
 * * 위: [파일 추가] · [폴더 추가](하위 폴더 포함). 파일 · 폴더를 위키 화면에 끌어 놓아도 된다(`App.tsx`).
 * * 진행 막대: 파일 한 칸 — 완료 · 실패 · 건너뜀 · 도는 중 · 대기를 색으로. 옆에 `n/m · 남은 k · 경과`.
 * * 지금 파일: 이름 · 폴더 · 단계. 큐 조작: [일시정지 / 재개] · [취소] · [끝난 것 치우기].
 * * 묶음(넣은 폴더)별 목록 — 접고 펴며, 줄마다 상태 · [다시] · [빼기]. 읽지 않은 형식은 건수만.
 * * 학습된 파일(`status.files`) — 원본이 바뀌었거나(다시 학습) 사라진 것을 보여 준다.
 *
 * 업무 반영 큐와 따로 돈다 — 여기 넣은 파일이 많아도 완료한 업무의 반영은 기다리지 않는다.
 */
import { useEffect, useMemo, useState } from "react";
import * as api from "../../lib/api";
import { AI, TEXT, TOAST } from "../../lib/design";
import { AiSignal, AiStep, Box } from "../../lib/ui";
import { routeInfo, useAi } from "../../store/aiStore";
import { useLearn, type LearnItem, type LearnState } from "../../store/learnStore";
import { useStore } from "../../store/useStore";
import { useWiki } from "../../store/wikiStore";
import { smallBtn } from "./WikiPanels";

const STATE_LABEL: Record<LearnState, string> = {
  queued: "대기",
  running: "학습 중",
  done: "완료",
  failed: "실패",
  canceled: "취소",
  skipped: "건너뜀",
};

const STATE_COLOR: Record<LearnState, string> = {
  queued: "#d9d4ca",
  running: AI.dot,
  done: TOAST.ok,
  failed: TOAST.danger,
  canceled: "#b9b3a8",
  skipped: "#ece8e0",
};

const STATE_INK: Record<LearnState, string> = {
  queued: TEXT.sub,
  running: AI.fg,
  done: "#2e8a57",
  failed: "#c04a4a",
  canceled: TEXT.hint,
  skipped: TEXT.hint,
};

/** `mm:ss` · `h:mm:ss`. */
function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** 1초마다 다시 그린다(경과 시간) — 도는 동안만. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

/** 파일 한 칸씩 — 많으면 칸이 가늘어지고, 300개를 넘으면 상태별 비율 막대로 접는다. */
function SegmentBar({ items }: { items: LearnItem[] }) {
  if (!items.length) return null;
  if (items.length > 300) {
    const order: LearnState[] = ["done", "skipped", "failed", "canceled", "running", "queued"];
    return (
      <div style={{ display: "flex", height: 10, borderRadius: 3, overflow: "hidden", background: "#f2efe9" }}>
        {order.map((st) => {
          const n = items.filter((i) => i.state === st).length;
          return n ? <span key={st} title={`${STATE_LABEL[st]} ${n}`} style={{ flex: n, background: STATE_COLOR[st] }} /> : null;
        })}
      </div>
    );
  }
  return (
    <div role="img" aria-label="파일별 진행" style={{ display: "flex", gap: items.length > 80 ? 0 : 2, height: 10 }}>
      {items.map((i) => (
        <span
          key={i.key}
          title={`${i.rel} — ${STATE_LABEL[i.state]}${i.error ? ` · ${i.error}` : ""}`}
          className={i.state === "running" ? "cf-shim" : undefined}
          style={{
            flex: 1,
            minWidth: 1,
            borderRadius: items.length > 80 ? 0 : 2,
            background: STATE_COLOR[i.state],
            transition: "background 240ms linear",
          }}
        />
      ))}
    </div>
  );
}

export function LearnPanel({ onOpen }: { onOpen: (path: string) => void }) {
  const l = useLearn();
  const ai = useAi();
  const files = useWiki((w) => w.status?.files ?? NO_FILES);
  const route = routeInfo(ai, "wiki.learn");
  const depth = useStore((s) => s.settings.wikiDepth);
  const maxPages = useStore((s) => s.settings.wikiMaxPages);
  const now = useTick(l.running);
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const [showLearned, setShowLearned] = useState(false);

  const counts = useMemo(() => {
    const c: Record<LearnState, number> = { queued: 0, running: 0, done: 0, failed: 0, canceled: 0, skipped: 0 };
    for (const i of l.items) c[i.state]++;
    return c;
  }, [l.items]);
  const current = l.items.find((i) => i.state === "running");
  const work = l.items.filter((i) => i.state !== "skipped");
  const finished = l.items.some((i) => i.state !== "queued" && i.state !== "running");
  const remaining = counts.queued + counts.running;
  const changed = files.filter((f) => f.state !== "fresh");

  const pick = async (directory: boolean) => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const got = await open({
      directory,
      multiple: true,
      title: directory ? "학습할 폴더 — 하위 폴더까지" : "학습할 파일 — 텍스트 · .eml",
      filters: directory
        ? undefined
        : [{ name: "텍스트 · 메일", extensions: ["md", "txt", "eml", "csv", "json", "log", "html", "xml", "yaml", "yml", "sql", "ps1", "py", "ts", "js"] }],
    });
    const list = Array.isArray(got) ? got : got ? [got] : [];
    if (list.length) void l.addPaths(list);
  };

  const byBatch = useMemo(() => {
    const m = new Map<string, LearnItem[]>();
    for (const i of l.items) (m.get(i.batch) ?? m.set(i.batch, []).get(i.batch)!).push(i);
    return m;
  }, [l.items]);

  return (
    <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "14px 18px 24px", display: "flex", flexDirection: "column", gap: 14 }}>
      {/* ── 넣기 ─────────────────────────────────────────────── */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Box
          role="button"
          onClick={() => void pick(true)}
          style={{ ...smallBtn, color: AI.fg, border: `1px solid ${AI.bd}`, fontWeight: 600 }}
          hover={{ background: AI.bg }}
        >
          폴더 추가
        </Box>
        <Box role="button" onClick={() => void pick(false)} style={smallBtn} hover={{ background: "#f2efe9" }}>
          파일 추가
        </Box>
        {l.scanning && (
          <span style={{ fontSize: 11.5, color: AI.fg, display: "flex", alignItems: "center", gap: 6 }}>
            <AiSignal size={6} />
            <AiStep>파일 목록 만드는 중</AiStep>
          </span>
        )}
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: TEXT.hint }}>
          {route.run
            ? `${route.name} · ${route.modelLabel} · ${depth === "full" ? `관련 페이지 최대 ${maxPages}장` : "소스 페이지만"}`
            : route.via === "route"
              ? `지정한 학습 연결(${route.name})을 지금 쓸 수 없습니다`
              : "학습에 쓸 AI 연결이 없습니다 — 설정 → 기능별 AI 연결"}
        </span>
      </div>
      <div style={{ fontSize: 11.5, lineHeight: 1.6, color: TEXT.hint, marginTop: -6 }}>
        텍스트 계열(md · txt · csv · 코드 …)과 메일(.eml)을 읽습니다. 폴더는 하위 폴더까지 펼치고 점 폴더 · node_modules 같은 빌드
        폴더는 건너뜁니다. 파일 하나가 위키의 소스 한 장이 되고, 학습한 파일은 바뀌지 않는 한 다시 넣어도 건너뜁니다. 업무 반영과
        따로 돌아 완료한 업무의 반영을 막지 않습니다. 파일 · 폴더를 이 화면에 끌어 놓아도 됩니다.
      </div>

      {/* ── 진행 ─────────────────────────────────────────────── */}
      {l.items.length > 0 && (
        <div style={{ border: "1px solid #ece8e0", borderRadius: 8, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10, background: "#fff" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: TEXT.ink, display: "flex", alignItems: "center", gap: 6 }}>
              {l.running && <AiSignal size={7} />}
              {l.running ? "학습 중" : l.paused && counts.queued ? "일시정지" : remaining ? "대기" : "끝"}
            </span>
            <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 12.5, color: AI.fg, fontWeight: 600 }}>
              {counts.done + counts.failed + counts.canceled}/{work.length}
            </span>
            <span style={{ fontSize: 11.5, color: TEXT.sub }}>
              {[
                remaining ? `남은 ${remaining}` : "",
                counts.done ? `완료 ${counts.done}` : "",
                counts.failed ? `실패 ${counts.failed}` : "",
                counts.skipped ? `변경 없음 ${counts.skipped}` : "",
                counts.canceled ? `취소 ${counts.canceled}` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {l.progress && <span style={{ fontSize: 11.5, color: TEXT.hint }}>경과 {clock(now - l.progress.startedAt)}</span>}
            <div style={{ flex: 1 }} />
            {l.running && !l.paused && (
              <Box role="button" onClick={l.pause} title="지금 파일을 마친 뒤 멈춘다" style={smallBtn} hover={{ background: "#f2efe9" }}>
                일시정지
              </Box>
            )}
            {l.paused && (
              <Box role="button" onClick={l.resume} style={{ ...smallBtn, color: AI.fg, border: `1px solid ${AI.bd}` }} hover={{ background: AI.bg }}>
                {l.running ? "멈추는 중 — 이어 하기" : "재개"}
              </Box>
            )}
            {remaining > 0 && (
              <Box role="button" onClick={l.cancel} title="도는 파일을 끊고 대기 중인 것을 모두 취소" style={smallBtn} hover={{ background: "#f2efe9" }}>
                취소
              </Box>
            )}
            {finished && !l.running && (
              <Box role="button" onClick={l.clearFinished} style={smallBtn} hover={{ background: "#f2efe9" }}>
                끝난 것 치우기
              </Box>
            )}
          </div>
          <SegmentBar items={l.items} />
          <div style={{ display: "flex", gap: 12, fontSize: 10.5, color: TEXT.hint, flexWrap: "wrap" }}>
            {(["done", "running", "queued", "failed", "skipped"] as LearnState[]).map((st) => (
              <span key={st} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: STATE_COLOR[st] }} />
                {STATE_LABEL[st]}
              </span>
            ))}
          </div>
          {current && (
            <div
              className="cf-enter"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 10px",
                borderRadius: 6,
                background: AI.soft,
                border: `1px solid ${AI.softBd}`,
              }}
            >
              <AiSignal size={7} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: TEXT.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={current.path}>
                  {current.name}
                </div>
                <div style={{ fontSize: 11, color: TEXT.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {current.rel !== current.name ? `${current.rel} · ` : ""}
                  <AiStep>{current.step || "준비 중"}</AiStep>
                </div>
              </div>
              {current.startedAt && (
                <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11, color: TEXT.sub }}>{clock(now - current.startedAt)}</span>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── 묶음별 목록 ───────────────────────────────────────── */}
      {l.batches
        .slice()
        .reverse()
        .map((b) => {
          const list = byBatch.get(b.id) ?? [];
          if (!list.length && !b.skipped.length) return null;
          const closed = shut[b.id] ?? list.length > 12;
          const done = list.filter((i) => i.state === "done").length;
          const ignored = b.skipped.reduce((n, s) => n + s.count, 0);
          return (
            <div key={b.id} style={{ border: "1px solid #ece8e0", borderRadius: 8, background: "#fff" }}>
              <Box
                role="button"
                aria-expanded={!closed}
                onClick={() => setShut((v) => ({ ...v, [b.id]: !closed }))}
                style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 12px", cursor: "pointer", userSelect: "none" }}
                hover={{ background: "#faf9f6" }}
              >
                <span style={{ fontSize: 11, color: TEXT.hint, width: 10 }}>{closed ? "▸" : "▾"}</span>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: TEXT.ink }} title={b.paths.join("\n")}>
                  {b.label}
                </span>
                <span style={{ fontSize: 11.5, color: TEXT.sub }}>
                  파일 {list.length} · 완료 {done}
                  {ignored ? ` · 다른 형식 ${ignored}` : ""}
                  {b.truncated ? " · 2000개에서 끊음" : ""}
                </span>
                <div style={{ flex: 1 }} />
                <span style={{ width: 120 }}>
                  <SegmentBar items={list} />
                </span>
              </Box>
              {!closed && (
                <div style={{ borderTop: "1px solid #f0ede7", padding: "4px 0" }}>
                  {list.map((i) => (
                    <div key={i.key} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "4px 12px 4px 30px", fontSize: 11.5, lineHeight: 1.5 }}>
                      <span style={{ flex: "0 0 52px", color: STATE_INK[i.state], fontWeight: 600 }}>{STATE_LABEL[i.state]}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ color: TEXT.ink, wordBreak: "break-all" }} title={i.path}>
                          {i.rel}
                          {i.kind === "eml" && <span style={{ color: TEXT.hint }}> · 메일</span>}
                          {i.state === "running" && i.step && (
                            <span>
                              {" · "}
                              <AiStep>{i.step}</AiStep>
                            </span>
                          )}
                          {i.state === "done" && <span style={{ color: TEXT.sub }}> · 페이지 {i.written ?? 0}장</span>}
                        </div>
                        {i.error && <div style={{ color: "#c04a4a", wordBreak: "break-word" }}>{i.error}</div>}
                        {i.note && <div style={{ color: TEXT.hint }}>{i.note}</div>}
                      </div>
                      {(i.state === "failed" || i.state === "canceled" || i.state === "skipped") && (
                        <Box style={{ color: "#2f5cbb", cursor: "pointer", flex: "0 0 auto" }} onClick={() => l.retry(i.key)}>
                          {i.state === "skipped" ? "그래도 학습" : "다시"}
                        </Box>
                      )}
                      {i.state !== "running" && (
                        <Box style={{ color: TEXT.hint, cursor: "pointer", flex: "0 0 auto" }} hover={{ color: TEXT.ink }} onClick={() => l.remove(i.key)}>
                          빼기
                        </Box>
                      )}
                    </div>
                  ))}
                  {b.skipped.length > 0 && (
                    <div style={{ padding: "6px 12px 6px 30px", fontSize: 11, color: TEXT.hint, lineHeight: 1.6 }}>
                      넣지 않은 파일 —{" "}
                      {b.skipped.map((s) => `${s.ext ? `.${s.ext}` : "확장자 없음"} ${s.count}개(${s.reason})`).join(" · ")}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

      {!l.items.length && !l.batches.length && (
        <div style={{ padding: "26px 10px", textAlign: "center", fontSize: 12, color: TEXT.hint, border: "1px dashed #e0dcd4", borderRadius: 8 }}>
          학습 큐가 비어 있습니다 — [폴더 추가] 로 시작하세요.
        </div>
      )}

      {/* ── 학습된 파일 ────────────────────────────────────────── */}
      {files.length > 0 && (
        <div style={{ border: "1px solid #ece8e0", borderRadius: 8, background: "#fff" }}>
          <Box
            role="button"
            aria-expanded={showLearned}
            onClick={() => setShowLearned((v) => !v)}
            style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 12px", cursor: "pointer", userSelect: "none" }}
            hover={{ background: "#faf9f6" }}
          >
            <span style={{ fontSize: 11, color: TEXT.hint, width: 10 }}>{showLearned ? "▾" : "▸"}</span>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: TEXT.ink }}>학습된 파일</span>
            <span style={{ fontSize: 11.5, color: TEXT.sub }}>
              {files.length}
              {changed.length ? ` · 바뀜 · 사라짐 ${changed.length}` : ""}
            </span>
            <div style={{ flex: 1 }} />
            {changed.some((f) => f.state === "stale") && (
              <Box
                role="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void l.addPaths(changed.filter((f) => f.state === "stale").map((f) => f.path));
                }}
                style={{ ...smallBtn, color: AI.fg, border: `1px solid ${AI.bd}` }}
                hover={{ background: AI.bg }}
              >
                바뀐 파일 다시 학습
              </Box>
            )}
          </Box>
          {showLearned && (
            <div style={{ borderTop: "1px solid #f0ede7", padding: "4px 0" }}>
              {files
                .slice()
                .sort((a, b) => (a.state === b.state ? b.updated.localeCompare(a.updated) : a.state === "fresh" ? 1 : -1))
                .map((f) => (
                  <div key={f.key} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 12px 4px 30px", fontSize: 11.5 }}>
                    <span
                      style={{
                        flex: "0 0 52px",
                        fontWeight: 600,
                        color: f.state === "fresh" ? "#2e8a57" : f.state === "stale" ? TEXT.warn : "#c04a4a",
                      }}
                    >
                      {f.state === "fresh" ? "최신" : f.state === "stale" ? "바뀜" : "사라짐"}
                    </span>
                    <Box
                      style={{ flex: 1, minWidth: 0, color: "#2f5cbb", cursor: "pointer", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                      title={`${f.path}\n→ ${f.page}`}
                      onClick={() => onOpen(f.page)}
                    >
                      {f.title}
                      <span style={{ color: TEXT.hint }}> · {f.path}</span>
                    </Box>
                    <span style={{ color: TEXT.hint, flex: "0 0 auto" }}>{f.updated.slice(0, 10)}</span>
                    {f.state === "stale" && (
                      <Box style={{ color: "#2f5cbb", cursor: "pointer", flex: "0 0 auto" }} onClick={() => void l.addPaths([f.path])}>
                        다시 학습
                      </Box>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const NO_FILES: api.WikiFileState[] = [];
