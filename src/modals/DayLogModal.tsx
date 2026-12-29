import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Box, CheckMark, Collapse, Input, Notice, TextArea, reducedMotion } from "../lib/ui";
import { TOAST } from "../lib/design";
import * as api from "../lib/api";
import { replaceEntry, upsertEntry, type DayEntry } from "../lib/daylog";
import { shortStamp, today } from "../lib/format";
import {
  PRICES,
  PRICE_LABEL,
  categoryView,
  draftOf,
  fmtMinutes,
  isDecided,
  totalsOf,
  workLabel,
  workOf,
  type WorkDraft,
  type WorkTotals,
} from "../lib/worklog";
import WorkFields from "../components/WorkFields";
import { useStore } from "../store/useStore";
import { useInline } from "../store/inlineStore";
import { useWorklog } from "../store/worklogStore";
import { GhostButton, Modal, ModalFooter, PrimaryButton, inputFocus, inputStyle, pressKeys } from "./Modal";

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

/** `2026-09-11` → `09-11 (목)`. 연도는 왼쪽 목록이 이미 최신순이라 줄마다 되풀이하지 않는다. */
function dayLabel(day: string): string {
  const d = new Date(`${day.slice(0, 10)}T12:00:00`);
  const wd = Number.isNaN(d.getTime()) ? "" : ` (${WEEKDAY[d.getDay()]})`;
  return `${shortStamp(day)}${wd}`;
}

// ---------------------------------------------------------------------------
// 지운 줄 — 확인을 묻지 않는 대신 토스트의 [되돌리기] 동안 숨겨만 두고, DB 에서는 토스트가 닫힌 뒤에 지운다
// (도크의 ✕ 와 같다). 팝업을 닫았다 열어도 그 시간 안이면 숨겨 두도록 모듈에 둔다.

/** 되돌리기를 기다리는 줄 — id → 그날. */
const gone = new Map<number, string>();
const goneSubs = new Set<() => void>();
let goneVer = 0;

function markGone(id: number, day: string | null): void {
  if (day) gone.set(id, day);
  else gone.delete(id);
  goneVer++;
  goneSubs.forEach((f) => f());
}

function useGone(): number {
  return useSyncExternalStore(
    (f) => {
      goneSubs.add(f);
      return () => goneSubs.delete(f);
    },
    () => goneVer,
  );
}

/**
 * DB 에서도 지워졌다 — 열린 팝업이 목록과 날짜 수를 고친 뒤 `done` 을 부른다(같은 틱에 숨김을 풀어야 수가
 * 한 번 두 번 빠지지 않는다). 팝업이 닫혀 있으면 `null`.
 */
let onRemoved: ((id: number, done: () => void) => Promise<void>) | null = null;

/**
 * 오늘의 한일 — 날짜별 기록.
 *
 * 도크는 오늘만 보여 준다. 어제와 그제를 보고 고치는 곳이 여기다.
 *
 * **왼쪽이 달력이 아니라 날짜 목록인 이유.** 이 화면에서 사람이 묻는 질문은 "지난 화요일에
 * 뭐 했지" 이고, 날짜와 건수가 한 줄에 붙은 목록이 그 답을 한눈에 준다. 월 격자는 코드가
 * 더 들고 빈 칸이 대부분인 화면을 그리며, 지난달로 넘어가려면 화살표를 눌러야 한다. 목록은
 * 그냥 아래로 거슬러 올라가면 된다.
 *
 * **과거도 제한 없이 고친다.** 빠뜨린 일을 나중에 적어 넣는 것이 이 기록의 주된 쓸 일이라,
 * 오늘만 쓸 수 있게 하면 도크와 다를 바가 없어진다.
 *
 * 줄마다 **카테고리 · 수행시간**을 칩으로 보이고, 눌러서 그 자리에서 정한다(`WorkFields`). 등록할 때 미룬 줄은
 * `미정` 으로 남고 아래 합계가 몇 건 남았는지 센다.
 */
export default function DayLogModal() {
  const day = useStore((s) => s.dayLogOpen);
  if (!day) return null;
  return <DayLogView day={day} />;
}

function DayLogView({ day }: { day: string }) {
  const s = useStore();
  useGone();
  const vault = s.settings.vault;

  const categories = useWorklog((x) => x.categories);
  useEffect(() => {
    void useWorklog.getState().load();
  }, []);

  const [days, setDays] = useState<api.DaySummary[]>([]);
  const [entries, setEntries] = useState<DayEntry[]>([]);
  /** 지금 보이는 목록의 날짜. 다른 날짜를 읽는 동안은 옛 목록을 흐리게 둔다. */
  const [shownDay, setShownDay] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  /** 펼쳐서 내용을 보고 있는 줄. 한 번에 하나다. */
  const [open, setOpen] = useState<number | null>(null);
  /** 카테고리 · 수행시간을 고치고 있는 줄. 한 번에 하나다. */
  const [working, setWorking] = useState<number | null>(null);
  const [adding, setAdding] = useState<{ title: string; body: string } | null>(null);
  /** 방금 적어 넣은 줄 — 한 번 빛난다. */
  const [fresh, setFresh] = useState<number | null>(null);
  const loadSeq = useRef(0);
  const addRef = useRef<HTMLDivElement | null>(null);

  /**
   * 날짜 목록은 구간을 넓게 잡아 통째로 읽는다. 개인의 업무 기록이라 날짜가 많아도 수백
   * 줄이고, `(vault_root, day)` 인덱스 위의 GROUP BY 는 그 정도에 값을 매길 일이 아니다.
   * 페이지를 나누면 "더 보기" 버튼이 하나 생기는데, 그 버튼이 막는 비용보다 비싸다.
   */
  const readDays = useCallback(() => api.dayIndex(vault, "0000-01-01", "9999-12-31"), [vault]);
  const reloadDays = useCallback(async () => {
    try {
      setDays(await readDays());
    } catch (e) {
      setErr(api.errMessage(e));
    }
  }, [readDays]);

  /** 그 날짜의 기록을 읽는다. 날짜를 빠르게 옮겨 다니면 늦게 온 옛 날짜의 답은 버린다. */
  const load = useCallback(
    async (target: string) => {
      const my = ++loadSeq.current;
      setLoading(true);
      const rows = await api.dayEntries(vault, target).then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
      if (my !== loadSeq.current) return;
      if ("r" in rows) {
        setEntries(rows.r);
        setErr("");
      } else {
        setEntries([]);
        setErr(api.errMessage(rows.e));
      }
      setShownDay(target);
      setLoading(false);
    },
    [vault],
  );

  // 열릴 때와 날짜를 바꿀 때 읽는다. 옛 목록은 새 목록이 올 때까지 흐리게 남긴다.
  useEffect(() => {
    setOpen(null);
    setWorking(null);
    setAdding(null);
    void reloadDays();
    void load(day);
  }, [day, reloadDays, load]);

  useEffect(() => {
    onRemoved = async (id, done) => {
      const next = await readDays().catch(() => null);
      setEntries((prev) => prev.filter((e) => e.id !== id));
      if (next) setDays(next);
      done();
    };
    return () => {
      onRemoved = null;
    };
  }, [readDays]);

  // 추가 폼은 목록 끝에 생긴다 — 긴 날이면 보이지 않으므로 그 자리까지 내려 준다.
  const isAdding = !!adding;
  useEffect(() => {
    if (isAdding) addRef.current?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [isAdding]);

  const close = () => s.set({ dayLogOpen: null });
  const inlineTemplates = useInline((st) => st.templates);
  const dock = s.dayLog;
  const inDock = (id: number) => dock.day === today() && dock.entries.some((e) => e.id === id);
  /** 되돌리기를 기다리는 줄은 숨긴다. 오늘 줄은 도크가 원본이다 — 도크로 돌아왔으면(되돌리기 · 다시 손댐) 보인다. */
  const hidden = (id: number) => gone.has(id) && !inDock(id);
  const visible = entries.filter((e) => !hidden(e.id));
  const goneOn = (d: string) => [...gone].filter(([id, g]) => g === d && !inDock(id)).length;
  const tplName = (id: string | null | undefined) => (id ? inlineTemplates.find((t) => t.id === id)?.name : undefined);
  const totals = totalsOf(visible, categories);
  /** 다른 날짜를 읽는 중 — 옛 목록을 흐리게 두고 누르지 못하게 한다. */
  const stale = loading && shownDay !== day;
  // 오늘 수는 도크가 원본이다 — 되돌리기를 기다리는 줄은 이미 빠져 있다.
  const todayCount =
    dock.day === today() ? dock.entries.length : (days.find((d) => d.day === today())?.count ?? 0);

  /**
   * 오늘의 줄을 고쳤으면 도크도 따라간다 — 같은 목록을 두 곳에서 보고 있다. 도크를 통째로 다시 읽지 않고
   * 그 줄만 끼운다: 다시 읽으면 되돌리기를 기다리며 숨겨 둔 줄까지 DB 에서 되살아난다.
   */
  const syncDock = (row: DayEntry, how: "add" | "edit") => {
    const st = useStore.getState();
    if (row.day !== today() || st.dayLog.day !== row.day) return;
    if (how === "add") st.set({ dayLog: upsertEntry(st.dayLog, row.day, row) });
    else st.set({ dayLog: replaceEntry(st.dayLog, row) });
  };

  /** 줄의 카테고리 · 수행시간을 적는다. 바뀐 것이 없으면 아무것도 쓰지 않는다(분 칸을 그냥 지나간 경우). */
  const setWork = async (e: DayEntry, draft: WorkDraft): Promise<boolean> => {
    const next = workOf(draft, categories, e.work);
    if ((next?.categoryId ?? null) === (e.work?.categoryId ?? null) && (next?.minutes ?? null) === (e.work?.minutes ?? null)) return true;
    const row = await useWorklog.getState().setWork(e.id, next);
    if (!row) return false;
    setEntries((prev) => prev.map((x) => (x.id === row.id ? row : x)));
    return true;
  };

  /**
   * 확인을 묻지 않는다. 모달 위에 모달을 겹치는 것은 이 앱에서 하지 않고, 도크의 ✕ 에도 확인이 없다 —
   * 지우는 것은 파일이 아니라 기록 한 줄이다. 대신 6초 동안 되돌릴 수 있다. 도크에 있는 오늘 줄은 도크의
   * 되돌리기(`dropEntry`)를 그대로 쓴다 — 그래야 도크와 팝업이 같은 줄을 함께 숨기고 함께 되살린다.
   */
  const remove = (e: DayEntry) => {
    if (open === e.id) setOpen(null);
    if (working === e.id) setWorking(null);
    markGone(e.id, e.day);
    if (inDock(e.id)) {
      s.dropEntry(e.id, { undo: true });
      return;
    }
    s.toast("기록 한 줄을 지웠습니다", e.at ? `${e.title} · ${e.at}` : e.title, TOAST.muted, {
      action: { label: "되돌리기", run: () => markGone(e.id, null) },
      onClose: () => {
        void api.removeDayEntry(e.id).then(
          () => (onRemoved ? onRemoved(e.id, () => markGone(e.id, null)) : markGone(e.id, null)),
          (err: unknown) => {
            markGone(e.id, null);
            useStore.getState().fail(err, "기록을 지우지 못했습니다");
          },
        );
      },
    });
  };

  const commitAdd = async () => {
    const draft = adding;
    if (!draft) return;
    const title = draft.title.trim();
    if (!title) return setAdding(null);
    setAdding(null);
    try {
      // `folder` 는 `null` 이다 — 업무와 연결되지 않은 자유 항목이다.
      //
      // 시각은 **오늘에만** 적는다. 지난 날짜에 손으로 넣는 줄의 `at` 은 그 일을 한 시각이
      // 아니라 적어 넣은 시각이므로, 적으면 틀린 값이 된다. 비워 두면 그 칸이 비어 보일
      // 뿐이고 그것이 사실에 가깝다.
      const at = day === today() ? hhmmNow() : "";
      const row = await api.noteDayEntry(vault, day, at, null, title, draft.body);
      setFresh(row.id);
      syncDock(row, "add");
      await load(day);
      await reloadDays();
    } catch (e) {
      setErr(api.errMessage(e));
    }
  };

  return (
    <Modal width={820} zIndex={72} onClose={close} panelStyle={{ height: 540 }}>
      <div
        style={{
          flex: "0 0 40px",
          display: "flex",
          alignItems: "center",
          gap: 9,
          padding: "0 14px",
          borderBottom: "1px solid #e6e2da",
          background: "#faf9f6",
        }}
      >
        <span style={{ fontSize: 14, fontWeight: 600 }}>오늘의 한일</span>
        <span style={{ fontSize: 11.5, color: "#6a665e" }}>날짜별 기록</span>
        <div style={{ flex: 1 }} />
        <span
          style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11, color: "#6a665e" }}
          title="기록은 ~/.contextflow/today.db 에 남습니다"
        >
          {day}
          {day === today() && " · 오늘"}
        </span>
      </div>

      <div style={{ flex: "1 1 auto", minHeight: 0, position: "relative", overflow: "hidden", display: "flex" }}>
        <div style={{ flex: "1 1 auto", minWidth: 0, minHeight: 0, display: "flex" }}>
          {/* -- 왼쪽: 날짜 목록 ------------------------------------------------ */}
          <div
            style={{
              flex: "0 0 190px",
              borderRight: "1px solid #e6e2da",
              background: "#faf9f6",
              overflowY: "auto",
              padding: "5px 0",
            }}
          >
            <DayRow
              day={today()}
              count={todayCount}
              on={day === today()}
              isToday
              onClick={() => void s.openDayLog(today())}
            />
            {days
              .filter((d) => d.day !== today())
              .map((d) => (
                <DayRow
                  key={d.day}
                  day={d.day}
                  count={Math.max(0, d.count - goneOn(d.day))}
                  on={day === d.day}
                  onClick={() => void s.openDayLog(d.day)}
                />
              ))}
            {!days.length && (
              <div style={{ padding: "8px 11px", fontSize: 11, color: "#6a665e", lineHeight: 1.6 }}>
                아직 쌓인 날짜가 없습니다
              </div>
            )}
          </div>

          {/* -- 오른쪽: 그 날짜의 항목 ----------------------------------------- */}
          <div style={{ flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column" }}>
            <div
              aria-busy={stale || undefined}
              style={{
                flex: "1 1 auto",
                minHeight: 0,
                overflowY: "auto",
                opacity: stale ? 0.5 : 1,
                transition: "opacity 140ms",
                pointerEvents: stale ? "none" : undefined,
              }}
            >
              {err && (
                <Notice tone="error" style={{ margin: "9px 12px 0 12px", fontSize: 11.5 }} onClose={() => setErr("")}>
                  {err}
                </Notice>
              )}
              {!loading && !visible.length && !adding && (
                <div
                  className="cf-fade"
                  style={{
                    padding: "14px 14px",
                    fontSize: 11.5,
                    color: "#6a665e",
                    lineHeight: 1.7,
                  }}
                >
                  이 날짜에는 기록이 없습니다.
                  <br />
                  아래 [항목 추가] 로 그날 한 일을 적어 넣을 수 있습니다 — 앱 밖에서 한 일도
                  그날의 기록이 됩니다.
                </div>
              )}
              {visible.map((e) => (
                <EntryRow
                  key={e.id}
                  entry={e}
                  inlineLabel={tplName(e.tplId)}
                  fresh={fresh === e.id}
                  working={working === e.id}
                  onWorkToggle={() => setWorking(working === e.id ? null : e.id)}
                  onWork={(d) => setWork(e, d)}
                  onLeave={close}
                  open={open === e.id}
                  onToggle={() => setOpen(open === e.id ? null : e.id)}
                  onRemove={() => remove(e)}
                  onSaved={(next) => {
                    setEntries((prev) => prev.map((x) => (x.id === next.id ? next : x)));
                    syncDock(next, "edit");
                  }}
                  onError={setErr}
                />
              ))}

              {adding && (
                <div
                  ref={addRef}
                  className="cf-enter"
                  style={{
                    margin: "9px 12px",
                    padding: 10,
                    border: "1px dashed #ddd8cf",
                    borderRadius: 6,
                    background: "#faf9f6",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
                  }}
                >
                  <Input
                    autoFocus
                    value={adding.title}
                    placeholder="무엇을 했습니까 (제목)"
                    onChange={(ev) => setAdding({ ...adding, title: ev.target.value })}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" && !ev.nativeEvent.isComposing) void commitAdd();
                      else if (ev.key === "Escape") {
                        // App 의 Escape 체인이 모달을 닫기 전에 여기서 소비한다.
                        ev.preventDefault();
                        setAdding(null);
                      }
                    }}
                    style={inputStyle}
                    focusStyle={inputFocus}
                  />
                  <TextArea
                    value={adding.body}
                    placeholder="내용 (선택)"
                    spellCheck={false}
                    onChange={(ev) => setAdding({ ...adding, body: ev.target.value })}
                    style={{ ...bodyStyle, minHeight: 64 }}
                    focusStyle={inputFocus}
                  />
                  <div style={{ display: "flex", gap: 7 }}>
                    <div style={{ flex: 1 }} />
                    <GhostButton onClick={() => setAdding(null)}>취소</GhostButton>
                    <PrimaryButton disabled={!adding.title.trim()} onClick={() => void commitAdd()}>
                      추가
                    </PrimaryButton>
                  </div>
                </div>
              )}
            </div>
            {visible.length > 0 && <Totals t={totals} />}
          </div>
        </div>
      </div>

      <ModalFooter>
        <GhostButton onClick={() => setAdding({ title: "", body: "" })}>＋ 항목 추가</GhostButton>
        <span style={{ fontSize: 11, color: "#6a665e" }}>{visible.length}건 · 제목을 누르면 내용이 열립니다</span>
        <div style={{ flex: 1 }} />
        <GhostButton
          onClick={() => {
            close();
            useStore.getState().setScreen("report");
          }}
          title="주 · 월 · 연으로 모아 보고 보고서를 만듭니다"
        >
          업무 리포트
        </GhostButton>
        <PrimaryButton onClick={close}>닫기</PrimaryButton>
      </ModalFooter>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function hhmmNow(): string {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const bodyStyle = {
  width: "100%",
  border: "1px solid #ddd8cf",
  borderRadius: 5,
  padding: "7px 9px",
  fontSize: 12,
  lineHeight: 1.7,
  outline: "none",
  color: "#3a3630",
  background: "#fff",
  resize: "vertical",
} as const;

function DayRow({
  day,
  count,
  on,
  isToday,
  onClick,
}: {
  day: string;
  count: number;
  on: boolean;
  isToday?: boolean;
  onClick: () => void;
}) {
  return (
    <Box
      onClick={onClick}
      title={day}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "0 9px 0 11px",
        height: 24,
        cursor: "pointer",
        background: on ? "#e9edf6" : "transparent",
        borderLeft: `2px solid ${on ? "#3a6fd8" : "transparent"}`,
      }}
      hover={on ? undefined : { background: "#f2efe9" }}
    >
      <span
        style={{
          fontFamily: "'Roboto Mono',monospace",
          fontSize: 11,
          color: on ? "#2f5cbb" : "#4e4a43",
          fontWeight: on ? 600 : 400,
          flex: "1 1 auto",
          minWidth: 0,
          whiteSpace: "nowrap",
        }}
      >
        {isToday ? "오늘" : dayLabel(day)}
      </span>
      <span
        style={{
          fontFamily: "'Roboto Mono',monospace",
          fontSize: 11.5,
          color: count ? "#6a665e" : "#c5c0b6",
          flex: "0 0 auto",
        }}
      >
        {count}
      </span>
    </Box>
  );
}

/**
 * 한 줄과 그 내용. 펼치면 제목과 내용이 그 자리에서 편집 가능해진다 — 2단 안에 또 2단을
 * 만들면 제목 목록이 읽을 수 없을 만큼 좁아진다. 펼치고 접는 것은 높이째 움직인다(`Collapse`).
 *
 * 저장은 **포커스가 떠날 때** 한다. 간단 메모장이 이미 그 규칙이고(`Notepad`), 글자마다
 * 커맨드를 부르지 않으면서 [저장] 버튼도 만들지 않는 방법이다. 값이 실제로 바뀌었을 때만
 * 부르므로, 그냥 지나가며 누른 줄은 아무것도 쓰지 않는다. 저장했으면 줄 머리에 "저장됨" 이 잠깐 뜬다 —
 * 포커스가 떠난 뒤라 눈이 칸에 없다.
 */
function EntryRow({
  entry,
  fresh,
  working,
  onWorkToggle,
  onWork,
  onLeave,
  open,
  onToggle,
  onRemove,
  onSaved,
  onError,
  inlineLabel,
}: {
  entry: DayEntry;
  /** 인라인 템플릿으로 남긴 줄의 표시(템플릿 이름). */
  inlineLabel?: string;
  /** 방금 적어 넣은 줄 — 한 번 빛난다. */
  fresh: boolean;
  /** 카테고리 · 수행시간 칸이 열려 있다. */
  working: boolean;
  onWorkToggle: () => void;
  /** 적었으면 `true`. */
  onWork: (draft: WorkDraft) => Promise<boolean>;
  /** 카테고리를 만들러 설정으로 간다 — 이 팝업을 닫는다. */
  onLeave: () => void;
  open: boolean;
  onToggle: () => void;
  onRemove: () => void;
  onSaved: (next: DayEntry) => void;
  onError: (message: string) => void;
}) {
  const [title, setTitle] = useState(entry.title);
  const [body, setBody] = useState(entry.body);
  /** 저장된 값. 바뀌었는지는 이것과 비교해서 안다. */
  const saved = useRef({ title: entry.title, body: entry.body });
  /** "저장됨" 칩 — 저장할 때마다 새로 뜬다. */
  const [savedN, setSavedN] = useState(0);
  useEffect(() => {
    if (!savedN) return;
    const t = window.setTimeout(() => setSavedN(0), 3100);
    return () => window.clearTimeout(t);
  }, [savedN]);

  // 날짜를 바꾸거나 바깥에서 다시 읽어 오면 초안을 버리고 새 값으로 맞춘다.
  useEffect(() => {
    setTitle(entry.title);
    setBody(entry.body);
    saved.current = { title: entry.title, body: entry.body };
  }, [entry.id, entry.title, entry.body]);

  const commit = async () => {
    const nextTitle = title.trim() || saved.current.title;
    if (nextTitle === saved.current.title && body === saved.current.body) return;
    try {
      const row = await api.editDayEntry(entry.id, nextTitle, body);
      saved.current = { title: row.title, body: row.body };
      setTitle(row.title);
      setSavedN((n) => n + 1);
      onSaved(row);
    } catch (e) {
      onError(api.errMessage(e));
      setTitle(saved.current.title);
      setBody(saved.current.body);
    }
  };

  return (
    <div className={fresh ? "cf-flash" : undefined} style={{ borderBottom: "1px solid #efece5" }}>
      <Box
        onClick={onToggle}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "0 8px 0 12px",
          height: 28,
          cursor: "pointer",
          background: open ? "#f7f5f1" : "transparent",
        }}
        hover={open ? undefined : { background: "#faf9f6" }}
      >
        <span
          style={{
            fontFamily: "'Roboto Mono',monospace",
            fontSize: 11.5,
            color: "#6a665e",
            flex: "0 0 32px",
          }}
        >
          {entry.at}
        </span>
        <span
          style={{
            fontSize: 12,
            color: "#3a3630",
            flex: "1 1 auto",
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {title}
        </span>
        {savedN > 0 && (
          <span
            key={savedN}
            role="status"
            className="cf-chip"
            style={{
              flex: "0 0 auto",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              color: "#256b47",
              whiteSpace: "nowrap",
            }}
          >
            <CheckMark size={9} />
            저장됨
          </span>
        )}
        {!entry.folder && (
          <span
            style={{
              fontSize: 11,
              color: "#6a665e",
              background: "#f0ece4",
              borderRadius: 3,
              padding: "0 4px",
              lineHeight: "15px",
              flex: "0 0 auto",
            }}
            title={inlineLabel ? "인라인 템플릿으로 남긴 기록입니다" : "업무와 연결되지 않은 기록입니다"}
          >
            {inlineLabel ?? "메모"}
          </span>
        )}
        {!!entry.body && !open && (
          <span style={{ fontSize: 9, color: "#c5c0b6", flex: "0 0 auto" }} title="내용이 있습니다">
            ●
          </span>
        )}
        <WorkChip entry={entry} on={working} onClick={onWorkToggle} />
        <span style={{ fontSize: 9, color: "#6a665e", flex: "0 0 auto" }}>{open ? "▲" : "▼"}</span>
        <Box
          onClick={(ev) => {
            ev.stopPropagation();
            onRemove();
          }}
          title="이 기록을 지웁니다"
          aria-label="이 기록을 지웁니다"
          style={{
            flex: "0 0 16px",
            width: 16,
            height: 16,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 3,
            fontSize: 11,
            color: "#c5c0b6",
          }}
          hover={{ background: "#e0dcd4", color: "#4e4a43" }}
        >
          ✕
        </Box>
      </Box>

      <Collapse open={working}>
        <WorkEditor key={entry.id} entry={entry} onWork={onWork} onLeave={onLeave} />
      </Collapse>

      <Collapse open={open}>
        <div
          style={{
            padding: "8px 12px 11px 12px",
            background: "#f7f5f1",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <Input
            value={title}
            onChange={(ev) => setTitle(ev.target.value)}
            onBlur={() => void commit()}
            style={inputStyle}
            focusStyle={inputFocus}
          />
          <TextArea
            value={body}
            placeholder="내용"
            spellCheck={false}
            onChange={(ev) => setBody(ev.target.value)}
            onBlur={() => void commit()}
            style={{ ...bodyStyle, minHeight: 96 }}
            focusStyle={inputFocus}
          />
          {entry.folder && (
            <div
              style={{
                fontFamily: "'Roboto Mono',monospace",
                fontSize: 11.5,
                color: "#6a665e",
                wordBreak: "break-all",
                lineHeight: 1.6,
              }}
            >
              {entry.folder}
            </div>
          )}
        </div>
      </Collapse>
    </div>
  );
}

/** 줄 끝의 `카테고리 · 시간` 칩 — 눌러서 고친다. 하나라도 정하지 않았으면 점선이다. */
function WorkChip({ entry, on, onClick }: { entry: DayEntry; on: boolean; onClick: () => void }) {
  const categories = useWorklog((s) => s.categories);
  const done = isDecided(entry.work);
  const c = categoryView(entry.work, categories);
  const press = (ev: { stopPropagation: () => void }) => {
    ev.stopPropagation();
    onClick();
  };
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-expanded={on}
      aria-label={`${entry.title} — 카테고리 · 수행시간: ${workLabel(entry.work, categories)}`}
      title={c?.price ? `${PRICE_LABEL[c.price]}${c.group ? ` · ${c.group}` : ""}${c.gone ? " · 지워진 카테고리" : ""}` : "카테고리와 수행시간을 정합니다"}
      className="cf-focus"
      onClick={press}
      onKeyDown={(ev) => {
        ev.stopPropagation();
        pressKeys(onClick)(ev);
      }}
      style={{
        flex: "0 1 auto",
        minWidth: 44,
        maxWidth: 230,
        overflow: "hidden",
        scrollbarGutter: "auto",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        textAlign: "center",
        fontSize: 11,
        lineHeight: "17px",
        padding: "0 7px",
        borderRadius: 4,
        cursor: "pointer",
        color: done ? "#2f5cbb" : "#6a665e",
        background: done ? "#eef3fd" : "#fff",
        border: `1px ${done || on ? "solid" : "dashed"} ${on ? "#3a6fd8" : done ? "#d9e4fa" : "#cfcabf"}`,
      }}
      hover={{ border: `1px ${done || on ? "solid" : "dashed"} #3a6fd8` }}
    >
      {workLabel(entry.work, categories)}
    </Box>
  );
}

/** 칩을 누르면 줄 아래에 열리는 칸 — 고르는 즉시 저장한다. */
function WorkEditor({ entry, onWork, onLeave }: { entry: DayEntry; onWork: (draft: WorkDraft) => Promise<boolean>; onLeave: () => void }) {
  const [draft, setDraft] = useState<WorkDraft>(() => draftOf(entry.work));
  // 다른 자리에서 고친 값도 따라간다.
  useEffect(() => setDraft(draftOf(entry.work)), [entry.work]);
  const commit = async (next: WorkDraft) => {
    if (!(await onWork(next))) setDraft(draftOf(entry.work));
  };
  return (
    <div style={{ padding: "9px 12px 11px 52px", background: "#f7f5f1" }}>
      <WorkFields value={draft} prev={entry.work} onChange={setDraft} onCommit={(d) => void commit(d)} onLeave={onLeave} autoFocus />
    </div>
  );
}

/** 하루의 합계 — 시간, 대가 구분별, 카테고리별, 아직 정하지 않은 건수. */
function Totals({ t }: { t: WorkTotals }) {
  const dot = <span style={{ color: "#d5d0c6" }}>·</span>;
  return (
    <div
      style={{
        flex: "0 0 auto",
        borderTop: "1px solid #e6e2da",
        background: "#fdfcfa",
        padding: "7px 12px",
        fontSize: 11.5,
        lineHeight: 1.7,
        color: "#6a665e",
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 7, flexWrap: "wrap" }}>
        <span style={{ fontWeight: 600, color: "#23211e" }}>합계 {t.minutes ? fmtMinutes(t.minutes) : "—"}</span>
        {PRICES.filter((p) => t.byPrice[p] > 0).map((p) => (
          <span key={p} style={{ display: "inline-flex", gap: 7 }}>
            {dot}
            {PRICE_LABEL[p]} {fmtMinutes(t.byPrice[p])}
          </span>
        ))}
        <span style={{ flex: 1 }} />
        {t.pending > 0 && <span style={{ color: "#8f5d17" }}>미정 {t.pending}건</span>}
      </div>
      {t.byCategory.length > 0 && (
        <div style={{ display: "flex", gap: "0 12px", flexWrap: "wrap", maxHeight: 40, overflowY: "auto" }}>
          {t.byCategory.map((c) => (
            <span key={c.id || "none"} style={{ whiteSpace: "nowrap" }}>
              {c.name} <span style={{ color: "#3a3630" }}>{c.minutes ? fmtMinutes(c.minutes) : "시간 미정"}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
