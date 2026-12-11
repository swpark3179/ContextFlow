/**
 * 요청 분석 결과를 **기존 업무 · 서브업무에 넣기**.
 *
 * * 대상 — 보드에 오른 업무(기본: 보드에서 고른 카드). 그 업무의 서브 노트(`subCandidates`)를 골라 그 노트를 먼저 보게 할 수 있다.
 * * [AI 가 알맞은 자리에] — 업무 문서(index.md + 고른 노트, 없으면 노트 앞쪽 몇 개)를 다시 읽고 리포트의 핵심을 알맞은 섹션에,
 *   처리 제안은 할 일로, 진행 사실은 `진행 기록` 에 넣는 안을 만든다(`placeRound`). 파일마다 바뀌는 줄을 보고(켜기 · 끄기) [적용].
 *   덧붙이기만 한다 — 지우거나 고치지 않고, 같은 줄은 두 번 넣지 않으며, Run Log 와 frontmatter 는 건드리지 않는다.
 * * [새 서브업무 노트로] — 리포트 전체를 그 업무 폴더의 노트로 만들고 보드에 서브업무 카드로 놓는다(그림 · 원본 메일 포함).
 *   파일별 리포트가 있으면 창에서 고른 범위(요약 · 원본 · 둘 다)로 싣는다.
 * * 파일별 리포트가 있으면 [AI 가 알맞은 자리에] 에도 "리포트 원본도 노트로 남기기" — 핵심은 자리에 넣고, 전문은 서브업무 노트로.
 *
 * [적용] · [서브업무 만들기] 는 창이 숨고 리포트가 잔상으로 그 업무 카드(또는 새 서브 카드)로 날아가는 동안 쓴다(`launch`).
 *
 * 적용은 열린 업무면 편집기와 같은 길(`applyToTaskFile` — 고치던 글 위에 얹는다)로, 아니면 디스크를 다시 읽어 그 위에 얹는다.
 * 그 업무에 저장하지 않은 고침이 있으면 쓰지 않는다(덮어쓰게 되므로).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../lib/api";
import type { TaskMeta } from "../lib/api";
import { applyBriefFile, planFiles, type BriefPlan } from "../lib/assist/brief";
import { placeCandidates, placeRound, type PlaceRoundResult } from "../lib/assist/place";
import { subCandidates } from "../lib/board";
import { label as catLabel } from "../lib/category";
import type { ReportScope } from "../lib/wiki/review";
import { AI, DANGER, TEXT } from "../lib/design";
import type { FlightKind } from "../lib/flight";
import { joinPath, today } from "../lib/format";
import { overviewOf } from "../lib/iwms/material";
import { injectionFor } from "../lib/promptPacks";
import { CANCELED } from "../lib/runOnce";
import { Box, Input } from "../lib/ui";
import FlowAnim, { atLeast } from "../components/FlowAnim";
import { DiffStats, DiffView } from "../screens/wiki/PageTools";
import { routeInfo, routeRun, useAi } from "../store/aiStore";
import { applyBrief, readTaskText } from "../store/assistStore";
import { useStore, type NewTaskAttach } from "../store/useStore";
import { Notice, RouteLabel, chipStyle } from "./AssistParts";
import { GhostButton, PrimaryButton, inputFocus, inputStyle, labelStyle } from "./Modal";

type Phase = "pick" | "plan" | "preview" | "note";

export interface ReviewPlaceProps {
  tasks: TaskMeta[];
  defaultTaskId: string | null;
  /** 리포트 제목(업무 제안의 제목 또는 요청 제목). */
  title: string;
  /** 넣을 리포트(마크다운). */
  report: string;
  /** 새 서브업무 노트로 만들 때의 노트 — `scope` 가 없으면 창에서 고른 범위. */
  attach: (name: string, scope?: ReportScope) => NewTaskAttach;
  /** 파일별 리포트가 있다 — 원본을 노트로도 남길지 묻는다. */
  hasReports: boolean;
  /** 창에서 고른 범위의 이름(노트 안내에) — 리포트가 없으면 빈 글. */
  scopeLabel: string;
  /** 노트를 만들고 서브업무 카드로 놓는다 — 카드 id(실패하면 `null`). */
  addSub: (task: TaskMeta, attach: NewTaskAttach) => Promise<string | null>;
  /** 썼다 — 보드가 미리보기를 다시 읽고 알린다. 내려앉을 카드 id 들. */
  onPlaced: (task: TaskMeta, paths: string[]) => string[];
  /** 창을 숨기고 `work` 동안 리포트 잔상을 띄웠다가 돌려받은 카드로 날린다. 실패하면 오류 글(창이 다시 펴진다). */
  launch: (o: { kind: FlightKind; label: string; note: string; work: () => Promise<string[]> }) => Promise<string | null>;
  onCancel: () => void;
}

/** 다른 업무(열리지 않은)의 파일 하나에 계획을 얹어 쓴다. 저장하지 않은 고침이 있으면 던진다. */
async function writeClosed(folder: string, rel: string, plan: BriefPlan): Promise<void> {
  const f = planFiles(plan).find((x) => x.path === rel);
  if (!f) return;
  const dirty = (d?: { text: string; saved: string }) => !!d && d.text !== d.saved;
  const cached = useStore.getState().uiCache[folder];
  if (cached ? dirty(cached.docs[rel]) : false) throw new Error(`${rel} 에 저장하지 않은 고침이 있습니다 — 그 업무를 열어 저장한 뒤 다시 하세요`);
  if (!cached) {
    // 이번에 열지 않은 업무 — 스냅샷에 저장 전 글이 남아 있으면 다음에 열 때 그 글이 되살아나 이번 것을 덮는다.
    const snap = (await api.loadSnapshot(folder).catch(() => null)) as { docs?: Record<string, { text: string; saved: string }> } | null;
    if (dirty(snap?.docs?.[rel])) throw new Error(`${rel} 에 저장하지 않은 고침(맥락 복원)이 있습니다 — 그 업무를 열어 저장한 뒤 다시 하세요`);
  }
  const path = joinPath(folder, rel);
  const disk = await api.readTextFile(path);
  const next = applyBriefFile(disk, f.blocks, f.checks).text;
  if (next !== disk) await api.writeTextFile(path, next);
  // 깨끗한 캐시 버퍼는 버린다 — 그 업무를 다시 열면 디스크에서 새로 읽는다.
  useStore.setState((s) => {
    const ui = s.uiCache[folder];
    const d = ui?.docs[rel];
    if (!ui || !d || d.text !== d.saved) return {};
    const { [rel]: _stale, ...rest } = ui.docs;
    return { uiCache: { ...s.uiCache, [folder]: { ...ui, docs: rest } } };
  });
}

/** 켠 파일만 남긴 계획. */
const onlyPaths = (plan: BriefPlan, keep: Set<string>): BriefPlan => ({
  blocks: plan.blocks.filter((b) => keep.has(b.path)),
  checks: plan.checks.filter((c) => keep.has(c.path)),
});

export default function ReviewPlace(props: ReviewPlaceProps) {
  const ai = useAi();
  const info = routeInfo(ai, "board.place");
  const [query, setQuery] = useState("");
  const [taskId, setTaskId] = useState<string | null>(props.defaultTaskId ?? (props.tasks.length === 1 ? props.tasks[0].id : null));
  const task = props.tasks.find((t) => t.id === taskId) ?? null;
  const [notes, setNotes] = useState<{ folder: string; list: string[] } | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("pick");
  const [res, setRes] = useState<PlaceRoundResult | null>(null);
  const [on, setOn] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [noteName, setNoteName] = useState(props.title);
  /** [AI 가 알맞은 자리에] 와 함께 파일별 리포트 원본을 서브업무 노트로도 남긴다. */
  const [keepFull, setKeepFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);

  // 고른 업무의 서브 노트 목록.
  useEffect(() => {
    setFocus(null);
    if (!task) return setNotes(null);
    let alive = true;
    void api
      .listTaskFiles(task.folder)
      .then((files) => alive && setNotes({ folder: task.folder, list: subCandidates(files) }))
      .catch(() => alive && setNotes({ folder: task.folder, list: [] }));
    return () => {
      alive = false;
    };
  }, [task?.folder]);

  const list = useMemo(
    () =>
      props.tasks
        .filter((t) => !query.trim() || `${t.title} ${t.category ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()))
        .slice(0, 8),
    [props.tasks, query],
  );

  const plan = async () => {
    if (!task) return;
    const route = routeRun(useAi.getState(), "board.place");
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setPhase("plan");
    setError(null);
    try {
      const subs = notes?.folder === task.folder ? notes.list : subCandidates(await api.listTaskFiles(task.folder));
      const docs: { path: string; text: string }[] = [];
      for (const p of placeCandidates(subs, focus)) {
        try {
          docs.push({ path: p, text: await readTaskText(task.folder, p) });
        } catch {
          // 지워졌거나 읽지 못한 노트 — 후보가 하나 줄 뿐이다.
        }
      }
      if (!docs.some((d) => d.path === "index.md")) throw new Error("업무의 index.md 를 읽지 못했습니다");
      const a = useAi.getState();
      const r = await atLeast(
        placeRound(
          {
            route,
            task: { title: task.title, tags: task.tags, category: task.category ?? null, overview: overviewOf(docs.find((d) => d.path === "index.md")!.text) },
            title: props.title,
            report: props.report,
            docs,
            focus,
            today: today(),
            inject: injectionFor("task.brief", a.packs, a.settings),
          },
          { signal: c.signal },
        ),
        900,
      );
      if (c.signal.aborted || r.error === CANCELED) return;
      if (r.error) {
        setError(r.error);
        setPhase("pick");
        return;
      }
      setRes(r);
      setOn(new Set(r.changes.map((x) => x.path)));
      setPhase("preview");
    } catch (e) {
      if (!c.signal.aborted) {
        setError(api.errMessage(e));
        setPhase("pick");
      }
    } finally {
      if (ctrl.current === c) ctrl.current = null;
    }
  };

  const apply = async () => {
    if (!task || !res?.plan) return;
    const keep = new Set(res.changes.filter((x) => on.has(x.path)).map((x) => x.path));
    if (!keep.size) return;
    const p = onlyPaths(res.plan, keep);
    const full = keepFull && props.hasReports;
    setError(null);
    setBusy(true);
    const err = await props.launch({
      kind: "place",
      label: task.title,
      note: `${keep.size}개 파일에 넣는 중${full ? " · 리포트 원본 노트" : ""}`,
      work: async () => {
        if (useStore.getState().activeFolder === task.folder) {
          await applyBrief(task.folder, p);
        } else {
          for (const f of planFiles(p)) {
            try {
              await writeClosed(task.folder, f.path, p);
            } catch (e) {
              const msg = api.errMessage(e);
              throw new Error(msg.includes(f.path) ? msg : `${f.path} — ${msg}`);
            }
          }
          if (keep.has("index.md")) await useStore.getState().resyncIndexDocs([task.folder]);
        }
        const ids = props.onPlaced(task, [...keep]);
        if (full) {
          const sub = await props.addSub(task, props.attach(`${props.title} — 파일별 리포트`, "full"));
          if (sub) ids.push(sub);
        }
        return ids;
      },
    });
    setBusy(false);
    if (err) setError(`${err} — 앞서 쓴 파일은 그대로 두었습니다. 다시 눌러도 같은 줄은 겹치지 않습니다`);
  };

  const makeNote = async () => {
    if (!task || !noteName.trim()) return;
    setError(null);
    setBusy(true);
    const err = await props.launch({
      kind: "sub",
      label: noteName.trim(),
      note: "서브업무 노트를 만드는 중",
      work: async () => {
        const id = await props.addSub(task, props.attach(noteName.trim()));
        if (!id) throw new Error("서브업무를 만들지 못했습니다 — 위 알림의 사유를 확인하세요");
        return [id];
      },
    });
    setBusy(false);
    if (err) setError(err);
  };

  const draft = res?.draft ?? null;
  const shown = res?.changes ?? [];
  const missed = shown.reduce((n, x) => n + x.missed, 0);
  const fellBack = shown.reduce((n, x) => n + x.fellBack, 0);

  // ── 자리 찾는 중 — AI 를 기다린다(창 안 애니메이션) ─────────────────────────────
  if (phase === "plan") {
    return (
      <div style={panel}>
        <FlowAnim kind="place" title={task?.title ?? ""} phase="plan" caption={`${task?.title ?? ""} 문서를 다시 읽고 넣을 자리를 찾는 중`} />
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <GhostButton
            onClick={() => {
              ctrl.current?.abort();
              setPhase("pick");
            }}
          >
            멈추기
          </GhostButton>
        </div>
      </div>
    );
  }

  return (
    <div style={panel}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>기존 업무에 넣기</span>
        <span style={{ fontSize: 11.5, color: TEXT.hint }}>업무 문서를 다시 읽고 알맞은 자리에 덧붙입니다 — 적용 전에 바뀌는 줄을 봅니다</span>
        <div style={{ flex: 1 }} />
        {phase !== "note" && <RouteLabel info={info} />}
      </div>

      {phase !== "preview" && (
        <>
          <div style={{ display: "flex", gap: 10, minHeight: 0 }}>
            <div style={{ flex: "1 1 50%", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={labelStyle}>어느 업무에?</div>
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="업무 찾기" style={inputStyle} focusStyle={inputFocus} />
              <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 168, overflow: "auto" }}>
                {list.map((t) => (
                  <Box
                    key={t.id}
                    role="radio"
                    aria-checked={taskId === t.id}
                    onClick={() => setTaskId(t.id)}
                    style={{
                      padding: "5px 8px",
                      borderRadius: 5,
                      fontSize: 12.5,
                      cursor: "pointer",
                      background: taskId === t.id ? "#eef3fd" : undefined,
                      color: taskId === t.id ? "#2f5cbb" : TEXT.ink,
                    }}
                    hover={taskId === t.id ? undefined : { background: "#f4f1ec" }}
                  >
                    {t.title}
                    {t.category && <span style={{ color: TEXT.hint, fontSize: 11 }}> · {catLabel(t.category)}</span>}
                  </Box>
                ))}
                {!list.length && <div style={{ fontSize: 12, color: TEXT.hint, padding: 6 }}>맞는 업무가 없습니다</div>}
              </div>
            </div>
            <div style={{ flex: "1 1 50%", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={labelStyle}>어떻게?</div>
              <div style={{ display: "flex", gap: 6 }}>
                <Box role="radio" aria-checked={phase !== "note"} onClick={() => setPhase("pick")} style={chipStyle(phase !== "note")}>
                  AI 가 알맞은 자리에
                </Box>
                <Box role="radio" aria-checked={phase === "note"} onClick={() => setPhase("note")} style={chipStyle(phase === "note")}>
                  새 서브업무 노트로
                </Box>
              </div>
              {phase === "note" ? (
                <>
                  <div style={{ fontSize: 11.5, color: TEXT.sub, lineHeight: 1.55 }}>
                    리포트 전체를 그 업무 폴더의 노트로 만들고(그림 · 원본 메일 포함{props.scopeLabel ? ` · 파일별 리포트는 ${props.scopeLabel}` : ""}) 보드에
                    서브업무 카드로 놓습니다.
                  </div>
                  <div style={labelStyle}>노트 이름</div>
                  <Input value={noteName} onChange={(e) => setNoteName(e.target.value)} style={inputStyle} focusStyle={inputFocus} />
                </>
              ) : (
                <>
                  <div style={{ fontSize: 11.5, color: TEXT.sub, lineHeight: 1.55 }}>
                    index.md 와 서브 노트를 읽고, 핵심은 맞는 섹션에 · 처리 제안은 할 일로 · 진행된 사실은 진행 기록에 덧붙입니다.
                  </div>
                  <div style={labelStyle}>먼저 볼 서브 노트</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5, maxHeight: 96, overflow: "auto" }}>
                    <Box role="radio" aria-checked={focus === null} onClick={() => setFocus(null)} style={chipStyle(focus === null)}>
                      알아서(앞쪽 노트)
                    </Box>
                    {(notes?.folder === task?.folder ? (notes?.list ?? []) : []).map((p) => (
                      <Box key={p} role="radio" aria-checked={focus === p} onClick={() => setFocus(p)} style={chipStyle(focus === p)} title={p}>
                        {p.replace(/\.md$/i, "")}
                      </Box>
                    ))}
                    {!task && <span style={{ fontSize: 11.5, color: TEXT.hint }}>업무를 먼저 고르세요</span>}
                    {task && notes?.folder === task.folder && !notes.list.length && <span style={{ fontSize: 11.5, color: TEXT.hint }}>서브 노트가 없습니다 — index.md 에 넣습니다</span>}
                  </div>
                  {props.hasReports && <KeepFull on={keepFull} set={setKeepFull} />}
                </>
              )}
            </div>
          </div>
          {phase !== "note" && !info.run && <Notice tone="warn">'기존 업무에 넣기' 에 쓸 AI 연결이 없습니다 — 설정 → AI 연결에서 고르세요.</Notice>}
        </>
      )}

      {phase === "preview" && res && task && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {props.hasReports && <KeepFull on={keepFull} set={setKeepFull} />}
          <div style={{ fontSize: 12.5, color: TEXT.ink, lineHeight: 1.6 }}>
            <b>{task.title}</b>
            {draft?.summary ? ` — ${draft.summary}` : ""}
          </div>
          {(missed > 0 || fellBack > 0 || (draft?.unplaced ?? 0) > 0) && (
            <div style={{ fontSize: 11.5, color: TEXT.warn }}>
              {[fellBack + (draft?.unplaced ?? 0) > 0 && `고른 자리를 찾지 못해 기본 섹션에 넣은 것 ${fellBack + (draft?.unplaced ?? 0)}`, missed > 0 && `그 사이 바뀌어 체크하지 못한 할 일 ${missed}`]
                .filter(Boolean)
                .join(" · ")}
            </div>
          )}
          {!shown.length && <Notice tone="muted">넣을 새 내용이 없습니다 — 이미 업무 문서에 있는 내용입니다.</Notice>}
          {shown.map((x) => (
            <div key={x.path} style={{ border: "1px solid #ece8e0", borderRadius: 6, overflow: "hidden" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 9px", background: "#faf9f6", borderBottom: "1px solid #f0ede7" }}>
                <Box
                  role="checkbox"
                  aria-checked={on.has(x.path)}
                  onClick={() =>
                    setOn((cur) => {
                      const n = new Set(cur);
                      if (n.has(x.path)) n.delete(x.path);
                      else n.add(x.path);
                      return n;
                    })
                  }
                  style={{ fontSize: 12, cursor: "pointer", color: on.has(x.path) ? "#2f5cbb" : TEXT.hint, fontWeight: 600 }}
                >
                  {on.has(x.path) ? "☑" : "☐"} {x.path}
                </Box>
                <DiffStats before={x.before} after={x.after} />
              </div>
              {on.has(x.path) && <DiffView before={x.before} after={x.after} maxHeight={220} />}
            </div>
          ))}
          {draft?.sub && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, border: `1px solid ${AI.softBd}`, background: AI.soft, borderRadius: 6, padding: "6px 9px" }}>
              <span style={{ fontSize: 11.5, color: AI.fg, flex: 1, minWidth: 0 }}>
                AI 제안: 리포트 전체를 ‘{draft.sub.name}’ 노트로도 남기면 좋겠습니다{draft.sub.why ? ` — ${draft.sub.why}` : ""}
              </span>
              <GhostButton
                onClick={() => {
                  setNoteName(draft.sub!.name);
                  setPhase("note");
                }}
              >
                새 서브업무 노트로
              </GhostButton>
            </div>
          )}
        </div>
      )}

      {error && <div style={{ fontSize: 11.5, color: DANGER.fg, lineHeight: 1.55 }}>{error}</div>}

      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", alignItems: "center" }}>
        {phase === "preview" && (
          <GhostButton onClick={() => setPhase("pick")} title="대상 · 노트를 바꿔 다시 만든다">
            다른 자리로
          </GhostButton>
        )}
        <div style={{ flex: 1 }} />
        <GhostButton onClick={props.onCancel}>취소</GhostButton>
        {phase === "pick" && (
          <PrimaryButton onClick={() => void plan()} disabled={!task || !info.run}>
            넣을 자리 찾기
          </PrimaryButton>
        )}
        {phase === "preview" && (
          <>
            <GhostButton onClick={() => void plan()}>다시 만들기</GhostButton>
            <PrimaryButton onClick={() => void apply()} disabled={busy || !res?.changes.some((x) => on.has(x.path))}>
              적용
            </PrimaryButton>
          </>
        )}
        {phase === "note" && (
          <PrimaryButton onClick={() => void makeNote()} disabled={busy || !task || !noteName.trim()}>
            서브업무 만들기
          </PrimaryButton>
        )}
      </div>
    </div>
  );
}

/** "리포트 원본도 노트로 남기기" — 핵심은 업무 문서의 자리에, 파일별 리포트 전문은 서브업무 노트로. */
function KeepFull({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return (
    <Box role="checkbox" aria-checked={on} onClick={() => set(!on)} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 11.5, color: on ? AI.fg : TEXT.sub, cursor: "pointer" }}>
      <span style={{ fontWeight: 600 }}>{on ? "☑" : "☐"}</span>
      리포트 원본도 이 업무의 서브업무 노트로 남기기 <span style={{ color: TEXT.hint }}>— 자리에는 핵심 요약만 넣습니다</span>
    </Box>
  );
}

const panel: React.CSSProperties = {
  border: "1px solid #ece8e0",
  borderRadius: 7,
  padding: "10px 12px",
  display: "flex",
  flexDirection: "column",
  gap: 10,
};
