import { useEffect, useMemo, useRef } from "react";
import MarkdownView, { Segmented } from "../components/MarkdownView";
import * as api from "../lib/api";
import { copyText } from "../lib/clipboard";
import { TEXT, TOAST } from "../lib/design";
import { today } from "../lib/format";
import { mdParse } from "../lib/markdown";
import { classifyCalls } from "../lib/report/classify";
import { ongoing, periodLabel, periodOf, rangeLabel, type PeriodKind } from "../lib/report/period";
import { previewText, type ReportData } from "../lib/report/render";
import { share, type Metric, type Totals } from "../lib/report/stats";
import { writeCalls } from "../lib/report/write";
import { AiWaitBar, Box, BusyLabel, Caret, fmtSec, Notice } from "../lib/ui";
import { fmtMinutes } from "../lib/worklog";
import { RouteLabel } from "../modals/AssistParts";
import { GhostButton, PrimaryButton, pressKeys } from "../modals/Modal";
import { routeInfo, useAi } from "../store/aiStore";
import { useInline } from "../store/inlineStore";
import { dataFor, REPORT_DIR, useReport } from "../store/reportStore";
import { useStore } from "../store/useStore";
import { useWorklog } from "../store/worklogStore";
import { TrendChart } from "./report/Charts";
import TypeList from "./report/TypeList";

/**
 * 업무 리포트 — 오늘의 한일을 주 · 월 · 연으로 모아 **어떤 종류의 일이 많았나** 를 보고, 그것으로 보고서를 쓴다.
 *
 * 두 칸이다. **통계**는 앱이 세므로 AI 가 없어도 다 보인다 — AI 는 유형의 이름을 붙이는 데만 쓰이고, 붙인 이름은
 * 여기서 고친다. **보고서**는 그 통계와 업무의 내용을 AI 에 주어 쓰게 한 글에 앱이 표를 끼운 것이다.
 */
export default function Report() {
  const { period, metric, tab, range, rangeKey, error, load, setKind, move, goToday, setMetric, setTab } = useReport();
  const vault = useStore((s) => s.settings.vault);
  const tasks = useStore((s) => s.tasks);
  const entries = useStore((s) => s.dayLog.entries);
  const dayLogOpen = useStore((s) => s.dayLogOpen);
  const templates = useInline((s) => s.templates);
  const categories = useWorklog((s) => s.categories);
  const info = routeInfo(useAi(), "report.write");
  const now = today();

  // 도크에서 새로 남기거나 날짜 팝업에서 고치고 닫으면 다시 센다.
  useEffect(() => {
    if (!dayLogOpen) void load();
  }, [vault, entries, dayLogOpen, load]);

  const data = useMemo(
    () => (range && rangeKey === period.key ? dataFor(range, period, metric) : null),
    // `dataFor` 가 스토어에서 읽는 것들도 바뀌면 다시 센다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [range, rangeKey, period, metric, tasks, templates, categories, now],
  );
  // 다음 기간을 읽는 동안 앞의 것을 흐리게 둔다 — 빈 화면이 번쩍이지 않게.
  const last = useRef<ReportData | null>(null);
  if (data) last.current = data;
  const shown = data ?? last.current;

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: "#fdfcfa" }}>
      <header style={{ flex: "0 0 auto", padding: "16px 22px 0", borderBottom: "1px solid #e6e2da" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", minHeight: 28 }}>
          <h1 style={{ margin: 0, fontSize: 16, fontWeight: 600, letterSpacing: "-.2px" }}>업무 리포트</h1>
          <Segmented
            label="기간"
            seg={42}
            height={22}
            pad={2}
            font={{ fontSize: 12 }}
            value={period.kind}
            onPick={(id) => setKind(id as PeriodKind)}
            options={[
              { id: "week", label: "주" },
              { id: "month", label: "월" },
              { id: "year", label: "연" },
            ]}
          />
          <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
            <Arrow dir={-1} onClick={() => move(-1)} />
            <span aria-live="polite" style={{ minWidth: 176, textAlign: "center", fontSize: 13, fontWeight: 600 }}>
              {periodLabel(period)}
              {period.kind !== "year" && (
                <span style={{ fontWeight: 400, fontSize: 12, color: TEXT.sub }}> · {rangeLabel(period.from, period.to)}</span>
              )}
            </span>
            <Arrow dir={1} onClick={() => move(1)} disabled={period.to >= now} />
          </div>
          {periodOf(period.kind, now).key !== period.key && <GhostButton onClick={goToday}>오늘로</GhostButton>}
          <div style={{ flex: 1 }} />
          {/* 창이 좁아 줄이 바뀌어도 이름과 스위치는 함께 간다. */}
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12, color: TEXT.sub }}>기준</span>
            <Segmented
              label="많고 적음의 기준"
              seg={62}
              height={22}
              pad={2}
              font={{ fontSize: 12 }}
              value={metric}
              onPick={(id) => setMetric(id as Metric)}
              options={[
                { id: "count", label: "건수" },
                { id: "minutes", label: "수행시간" },
              ]}
            />
          </div>
        </div>
        <div role="tablist" aria-label="업무 리포트" style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 10 }}>
          <Tab text="통계" on={tab === "stats"} onClick={() => setTab("stats")} />
          <Tab text="보고서" on={tab === "report"} onClick={() => setTab("report")} />
          <div style={{ flex: 1 }} />
          <RouteLabel info={info} />
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "16px 22px 40px" }}>
        <div style={{ maxWidth: 940, margin: "0 auto" }}>
          {error && <Notice tone="error">기록을 읽지 못했습니다 — {error}</Notice>}
          {shown && (
            <div style={{ opacity: data ? 1 : 0.5, transition: "opacity var(--m-quick)" }}>
              {tab === "stats" ? <StatsView data={shown} /> : <ReportView data={shown} connected={!!info.run} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Arrow({ dir, onClick, disabled }: { dir: -1 | 1; onClick: () => void; disabled?: boolean }) {
  const run = () => !disabled && onClick();
  return (
    <Box
      role="button"
      tabIndex={disabled ? -1 : 0}
      className="cf-focus"
      aria-label={dir < 0 ? "앞 기간" : "다음 기간"}
      aria-disabled={disabled || undefined}
      onClick={run}
      onKeyDown={pressKeys(run)}
      style={{
        width: 26,
        height: 26,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 5,
        color: disabled ? "#cfcabf" : TEXT.body,
        cursor: disabled ? "default" : "pointer",
      }}
      hover={disabled ? undefined : { background: "#f2efe9" }}
    >
      <svg aria-hidden width="8" height="12" viewBox="0 0 8 12">
        <path
          d={dir < 0 ? "M6.5 1.5 2 6l4.5 4.5" : "M1.5 1.5 6 6l-4.5 4.5"}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </Box>
  );
}

function Tab({ text, on, onClick }: { text: string; on: boolean; onClick: () => void }) {
  return (
    <Box
      role="tab"
      tabIndex={0}
      className="cf-focus"
      aria-selected={on}
      onClick={onClick}
      onKeyDown={pressKeys(onClick)}
      style={{
        padding: "6px 10px 7px",
        fontSize: 13,
        fontWeight: on ? 600 : 400,
        color: on ? TEXT.ink : TEXT.sub,
        borderBottom: `2px solid ${on ? "#3a6fd8" : "transparent"}`,
        marginBottom: -1,
        cursor: "pointer",
      }}
      hover={{ color: TEXT.ink }}
    >
      {text}
    </Box>
  );
}

/** 지금 도는 일 — 다른 기간의 것이면 어느 기간인지 밝힌다. */
function JobBar({ here }: { here: string }) {
  const job = useReport((s) => s.job);
  const cancel = useReport((s) => s.cancel);
  if (!job) return null;
  const label = !job.chars && job.thinking ? "생각하는 중" : job.step;
  return (
    <AiWaitBar
      since={job.startedAt}
      label={job.period.key === here ? label : `${periodLabel(job.period)} — ${label}`}
      chars={job.chars}
      thinking={job.thinking}
      onCancel={cancel}
      style={{ margin: "0 0 12px" }}
    />
  );
}

function Problem({ kinds }: { kinds: ("classify" | "write")[] }) {
  const problem = useReport((s) => s.problem);
  const key = useReport((s) => s.period.key);
  if (!problem || problem.key !== key || !kinds.includes(problem.kind)) return null;
  return (
    <Notice
      tone={problem.tone === "muted" ? "info" : problem.tone}
      style={{ marginBottom: 12 }}
      onClose={() => useReport.setState({ problem: null })}
    >
      {problem.text}
    </Notice>
  );
}

const card = { border: "1px solid #e6e2da", borderRadius: 7, background: "#fff" } as const;

/* ── 통계 ──────────────────────────────────────────── */

function StatsView({ data }: { data: ReportData }) {
  const { stats, prev, metric } = data;
  const types = useReport((s) => s.range?.types ?? NO_TYPES);
  const job = useReport((s) => s.job);
  const classify = useReport((s) => s.classify);
  const info = routeInfo(useAi(), "report.classify");
  if (!stats.count) {
    return (
      <div style={{ ...card, padding: "40px 18px", textAlign: "center", fontSize: 12.5, color: TEXT.sub, lineHeight: 1.8 }}>
        이 기간에 남긴 오늘의 한일이 없습니다.
        <br />
        업무를 고치거나 오늘의 한일에 적으면 여기에 모입니다.
      </div>
    );
  }
  const left = stats.unclassified.length;
  const paid = stats.byPrice.O[metric];
  const unpaid = stats.byPrice.N[metric];
  const whole = stats[metric];
  return (
    <>
      <JobBar here={data.period.key} />
      <Problem kinds={["classify"]} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(132px, 1fr))", gap: 10 }}>
        <Tile label="기록 건수" value={`${stats.count}건`} now={stats} prev={prev} pick="count" fmt={(n) => `${n}건`} />
        <Tile label="업무 수" value={`${stats.units}개`} now={stats} prev={prev} pick="units" fmt={(n) => `${n}개`} />
        <Tile label="수행시간" value={stats.minutes ? fmtMinutes(stats.minutes) : "기록 없음"} now={stats} prev={prev} pick="minutes" fmt={fmtMinutes} />
        <Tile label="기록한 날" value={`${stats.days}일`} now={stats} prev={prev} pick="days" fmt={(n) => `${n}일`} />
      </div>
      <Caveats data={data} />

      <h2 style={heading}>추이</h2>
      <div style={{ ...card, padding: "10px 14px 12px" }}>
        <TrendChart data={data.trend} metric={metric} today={data.today} />
      </div>

      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <h2 style={heading}>업무 종류</h2>
        {paid + unpaid > 0 && (
          <span style={{ fontSize: 12, color: TEXT.sub }}>
            대가포함 {share(paid, whole)}% · 대가미포함 {share(unpaid, whole)}%
            {whole > paid + unpaid ? ` · 카테고리 미정 ${share(whole - paid - unpaid, whole)}%` : ""}
          </span>
        )}
      </div>
      {left > 0 && !job && (
        <div
          style={{
            ...card,
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "9px 14px",
            marginBottom: 10,
            fontSize: 12.5,
            flexWrap: "wrap",
          }}
        >
          <span style={{ flex: "1 1 300px", minWidth: 0, lineHeight: 1.6 }}>
            유형을 나누지 않은 업무가 <b>{left}개</b> 있습니다. AI 가 같은 종류의 일끼리 묶고, 나눈 결과는 기억해 다음 기간에도 씁니다.
            <span style={{ color: TEXT.sub }}> 업무 제목 · 카테고리 · 적어 둔 내용이 FabriX 로 나갑니다.</span>
          </span>
          {info.run ? (
            <>
              <span style={{ fontSize: 11.5, color: TEXT.sub }}>AI 호출 약 {classifyCalls(left)}회</span>
              <PrimaryButton onClick={() => void classify()}>AI 로 유형 나누기</PrimaryButton>
            </>
          ) : (
            <NoAi />
          )}
        </div>
      )}
      <TypeList stats={stats} types={types} metric={metric} />
    </>
  );
}

const NO_TYPES: api.WorkType[] = [];
const heading = { margin: "20px 0 8px", fontSize: 13.5, fontWeight: 600 } as const;

function NoAi() {
  const open = () => useStore.getState().setScreen("settings");
  return (
    <>
      <span style={{ fontSize: 12, color: TEXT.sub }}>AI 연결이 없습니다</span>
      <GhostButton onClick={open}>설정 열기</GhostButton>
    </>
  );
}

/** 요약 수치 하나와 직전 기간과의 차이. 늘고 주는 것이 좋고 나쁨이 아니라서 색을 입히지 않는다. */
function Tile({
  label,
  value,
  now,
  prev,
  pick,
  fmt,
}: {
  label: string;
  value: string;
  now: Totals;
  prev: ReportData["prev"];
  pick: keyof Totals;
  fmt: (n: number) => string;
}) {
  const diff = prev ? now[pick] - prev.stats[pick] : 0;
  return (
    <div style={{ ...card, padding: "10px 14px" }}>
      <div style={{ fontSize: 12, color: TEXT.sub }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 600, lineHeight: 1.35, letterSpacing: "-.3px" }}>{value}</div>
      <div style={{ fontSize: 11.5, color: TEXT.sub, marginTop: 1 }}>
        {prev ? `${prev.label}보다 ${diff === 0 ? "그대로" : `${fmt(Math.abs(diff))} ${diff > 0 ? "많음" : "적음"}`}` : "견줄 직전 기록 없음"}
      </div>
    </div>
  );
}

/** 숫자를 어디까지 믿을 수 있는지 — 추정과 빈 값을 숨기지 않는다. */
function Caveats({ data }: { data: ReportData }) {
  const { stats, period, today: now } = data;
  const notes = [
    ongoing(period, now) && `${rangeLabel(period.from, now)} 까지의 기록`,
    stats.noTime > 0 && `수행시간을 적지 않은 기록 ${stats.noTime}건은 시간 합계에 없음`,
    stats.guessed > 0 && `카테고리를 고르지 않은 ${stats.guessed}건은 매핑으로 추정`,
    stats.noCategory > 0 && `카테고리를 알 수 없는 기록 ${stats.noCategory}건`,
  ].filter(Boolean);
  if (!notes.length) return null;
  return <div style={{ marginTop: 8, fontSize: 11.5, color: TEXT.sub, lineHeight: 1.7 }}>{notes.join(" · ")}</div>;
}

/* ── 보고서 ────────────────────────────────────────── */

function ReportView({ data, connected }: { data: ReportData; connected: boolean }) {
  const key = useReport((s) => s.period.key);
  const draft = useReport((s) => s.drafts[s.period.key]);
  const job = useReport((s) => s.job);
  const saving = useReport((s) => s.saving);
  const write = useReport((s) => s.write);
  const save = useReport((s) => s.save);
  const writing = job?.kind === "write" && job.period.key === key ? job : null;
  const partial = writing?.partial ?? "";
  const text = partial ? previewText(partial, data.works) : (draft?.text ?? "");
  const blocks = useMemo(() => mdParse(text), [text]);

  const copy = async () => {
    if (!draft) return;
    const ok = await copyText(draft.text);
    const st = useStore.getState();
    if (ok) st.toast("보고서를 복사했습니다", "마크다운 글입니다", TOAST.ok);
    else st.toast("복사하지 못했습니다", "글을 골라 직접 복사해 주세요", TOAST.warn);
  };
  const openNote = async () => {
    if (!draft?.savedPath) return;
    const st = useStore.getState();
    try {
      await api.openInObsidian(st.settings.vault, draft.savedPath);
    } catch (e) {
      st.fail(e, "Obsidian 에서 열지 못했습니다");
    }
  };

  const left = data.stats.unclassified.length;
  const calls = classifyCalls(left) + writeCalls(data.works);
  const make = (label: string) =>
    connected ? (
      <PrimaryButton onClick={() => void write()} disabled={!!job || !data.stats.count}>
        {label}
      </PrimaryButton>
    ) : (
      <NoAi />
    );

  return (
    <>
      <JobBar here={key} />
      <Problem kinds={["write"]} />

      {!draft && !writing && (
        <div style={{ ...card, padding: "28px 24px", fontSize: 12.5, lineHeight: 1.8, color: TEXT.body }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: TEXT.ink, marginBottom: 6 }}>
            {periodLabel(data.period)} 보고서가 아직 없습니다
          </div>
          {data.stats.count ? (
            <>
              기록 {data.stats.count}건 · 업무 {data.stats.units}개로 핵심 요약, 주요 성과, 기술적으로 유의미한 업무를 앞에 두고 업무 종류별 통계를 뒤에
              붙인 보고서를 씁니다. 표의 수치는 앱이 계산하고 AI 는 글만 씁니다.
              <div style={{ color: TEXT.sub, marginTop: 4 }}>
                {left > 0 ? `먼저 유형을 나누지 않은 업무 ${left}개를 나눕니다. ` : ""}
                AI 호출 약 {calls}회. 업무 제목 · 카테고리 · 수행시간과 적어 둔 내용이 FabriX 로 나갑니다(메일 주소 · 전화번호는 가립니다).
              </div>
            </>
          ) : (
            "이 기간에 남긴 오늘의 한일이 없어 보고서를 쓸 수 없습니다."
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 14 }}>{make("보고서 만들기")}</div>
        </div>
      )}

      {draft && !writing && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
            {draft.savedPath ? (
              <GhostButton onClick={() => void openNote()} title={draft.savedPath}>
                Obsidian 에서 열기
              </GhostButton>
            ) : (
              <PrimaryButton onClick={() => void save()} busy={saving}>
                <BusyLabel busy={saving} color="#fff" idle="Vault 에 저장">
                  저장하는 중
                </BusyLabel>
              </PrimaryButton>
            )}
            <GhostButton onClick={() => void copy()}>복사</GhostButton>
            {connected && (
              <GhostButton onClick={() => void write()} disabled={!!job}>
                다시 만들기
              </GhostButton>
            )}
            <span style={{ fontSize: 11.5, color: TEXT.sub }}>
              {draft.savedPath
                ? `${REPORT_DIR} 에 저장됨`
                : `저장하면 ${REPORT_DIR} 에 노트로 남습니다${draft.tookMs !== null ? ` · 만드는 데 ${fmtSec(draft.tookMs)}` : ""}`}
            </span>
          </div>
          {draft.warnings.length > 0 && (
            <Notice tone="warn" style={{ marginBottom: 10 }}>
              {draft.warnings.join("\n")}
            </Notice>
          )}
        </>
      )}

      {text && (
        <article style={{ ...card, padding: "14px 26px 24px", opacity: writing && !partial ? 0.55 : 1 }}>
          <MarkdownView blocks={blocks} inline />
          {partial && <Caret />}
        </article>
      )}
    </>
  );
}
