import { useEffect, useMemo, useState } from "react";
import { Box, Collapse, Input } from "../lib/ui";
import { BLUE, GREEN, TEXT } from "../lib/design";
import * as api from "../lib/api";
import type { DayEntry } from "../lib/daylog";
import { today } from "../lib/format";
import {
  blankTemplate,
  parsePattern,
  render,
  statsOf,
  type InlineStats,
  type InlineTemplate,
} from "../lib/inline";
import { PRICE_LABEL, categoryKey } from "../lib/iwms/types";
import { scheduleLedgers, useInline } from "../store/inlineStore";
import { useIwms } from "../store/iwmsStore";
import { useStore } from "../store/useStore";

const card = { border: "1px solid #e6e2da", borderRadius: 7, background: "#fff" } as const;
const field = {
  height: 28,
  border: "1px solid #ddd8cf",
  borderRadius: 5,
  padding: "0 9px",
  fontSize: 12.5,
  outline: "none",
  background: "#fff",
  color: TEXT.ink,
  width: "100%",
  boxSizing: "border-box",
} as const;
const focus = { borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" };
const label = { fontSize: 12, fontWeight: 500, marginBottom: 4, color: TEXT.body } as const;
const hint = { fontSize: 11.5, color: TEXT.sub, lineHeight: 1.6 } as const;

const TYPE_LABEL = { text: "글", ip: "IP", url: "주소", number: "숫자", choice: "고르기" } as const;

/** 패턴을 칸 강조로 그린다. */
function PatternView({ pattern }: { pattern: string }) {
  const { parts } = parsePattern(pattern);
  return (
    <span style={{ lineHeight: 1.7 }}>
      {parts.map((p, i) =>
        p.kind === "text" ? (
          <span key={i}>{p.text}</span>
        ) : (
          <span
            key={i}
            style={{
              display: "inline-block",
              padding: "0 5px",
              margin: "0 1px",
              borderRadius: 3,
              background: "#eef3fd",
              color: "#2f5cbb",
              fontSize: "0.95em",
            }}
          >
            {p.field.name}
          </span>
        ),
      )}
    </span>
  );
}

/** 최근 8주 막대 — 이번 주가 오른쪽 끝. */
function Weeks({ weeks }: { weeks: number[] }) {
  const max = Math.max(1, ...weeks);
  return (
    <div aria-label={`최근 8주 ${weeks.join(", ")}건`} style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 22 }}>
      {weeks.map((n, i) => (
        <div
          key={i}
          title={`${7 - i === 0 ? "이번 주" : `${7 - i}주 전`} ${n}건`}
          className="cf-mv"
          style={{
            width: 6,
            height: `${Math.max(2, (n / max) * 22)}px`,
            borderRadius: 1.5,
            background: i === 7 ? BLUE : n ? "#b9c9ec" : "#ece8e0",
            transition: "height var(--m-base) var(--e-out)",
          }}
        />
      ))}
    </div>
  );
}

/**
 * 인라인 템플릿 — 값만 바뀌는 짧은 일을 업무 · 문서 없이 한 줄로 기록하고 건수를 쌓는다.
 *
 * 여기서 문장 패턴을 만들고 고친다. 기록은 사이드바 "오늘의 한일" 의 ＋(또는 `/`)에서 칸만 채워 남긴다.
 * 남긴 기록은 오늘의 한일 줄이 되고(i-WMS 에는 템플릿 · 날짜별 한 행으로 묶여 간다), 위키에는 템플릿마다
 * 기록 대장 페이지가 생겨 위키 검색으로 값("test1.com")을 찾을 수 있다.
 */
export default function InlineTemplates() {
  const inl = useInline();
  const vault = useStore((s) => s.settings.vault);
  const [editing, setEditing] = useState<InlineTemplate | null>(null);
  const [openRecords, setOpenRecords] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const day = today();

  useEffect(() => {
    void inl.load();
    void inl.refreshCounts();
    // 카드의 "i-WMS 카테고리 고정" 표시용 — 아직 읽지 않았으면 읽는다.
    if (!useIwms.getState().settings) void useIwms.getState().load();
    // 처음 열 때 한 번 — 다른 날 팝업에서 지운 기록까지 건수에 맞춘다.
  }, []);

  const live = inl.templates.filter((t) => !t.archived);
  const archived = inl.templates.filter((t) => t.archived);
  const all = useMemo(() => {
    const sum = { today: 0, week: 0, month: 0, total: 0 };
    for (const t of inl.templates) {
      const s = statsOf(inl.counts, t.id, day);
      sum.today += s.today;
      sum.week += s.week;
      sum.month += s.month;
      sum.total += s.total;
    }
    return sum;
  }, [inl.templates, inl.counts, day]);

  return (
    <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "18px 22px", background: "#fdfcfa" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-.2px" }}>인라인 템플릿 · 짧은 일 기록</div>
          <div style={{ fontSize: 12.5, color: "#8a857c", marginTop: 3, lineHeight: 1.6, maxWidth: 680 }}>
            “DNS 서버에 test1.com 을 1.2.3.4 에 맵핑” 처럼 값만 바뀌는 일은 업무를 만들지 않고 한 줄로 남깁니다.
            사이드바 <b>오늘의 한일</b>의 ＋ 에서 템플릿을 고르거나 <code>/</code> 로 불러 칸만 채우면 됩니다.
          </div>
        </div>
        <Box
          role="button"
          tabIndex={0}
          onClick={() => setEditing(blankTemplate())}
          style={{
            flex: "0 0 auto",
            height: 29,
            padding: "0 13px",
            display: "flex",
            alignItems: "center",
            gap: 5,
            borderRadius: 5,
            background: BLUE,
            color: "#fff",
            fontSize: 12.5,
            fontWeight: 600,
            cursor: "pointer",
          }}
          hover={{ background: "#2f5cbb" }}
        >
          <span style={{ fontSize: 14, lineHeight: 1 }}>+</span> 인라인 템플릿 추가
        </Box>
      </div>

      <div style={{ display: "flex", gap: 8, margin: "14px 0 12px 0", flexWrap: "wrap" }}>
        {[
          { k: "오늘", v: all.today, c: BLUE },
          { k: "이번 주", v: all.week, c: "#3a3630" },
          { k: "이번 달", v: all.month, c: "#2f6f80" },
          { k: "누적 기록", v: all.total, c: GREEN },
        ].map((st) => (
          <div key={st.k} style={{ ...card, flex: "0 0 auto", minWidth: 112, borderRadius: 6, padding: "9px 12px" }}>
            <div style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 20, fontWeight: 600, color: st.c, lineHeight: 1.1 }}>
              {st.v}
            </div>
            <div style={{ fontSize: 11.5, color: TEXT.sub, marginTop: 3 }}>{st.k}</div>
          </div>
        ))}
      </div>

      <Collapse open={!!editing}>
        {editing && (
          <Editor
            key={editing.id || "new"}
            initial={editing}
            onClose={() => setEditing(null)}
            onSave={async (t) => {
              if (await inl.save(t)) setEditing(null);
            }}
          />
        )}
      </Collapse>

      {inl.error && <div style={{ ...hint, color: "#9b4b42", marginBottom: 8 }}>{inl.error}</div>}

      {!live.length && !editing && (
        <div className="cf-fade" style={{ ...card, padding: "26px 18px", textAlign: "center", ...hint }}>
          아직 인라인 템플릿이 없습니다.
          <br />
          자주 하는 짧은 일을 문장으로 적고, 바뀌는 값을 <code>{"{칸 이름}"}</code> 으로 감싸 보세요 — 예:{" "}
          <code>{"DNS 서버에 {도메인:url} 을 {IP:ip} 에 맵핑"}</code>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {live.map((t, i) => (
          <TemplateCard
            key={t.id}
            t={t}
            stats={statsOf(inl.counts, t.id, day)}
            index={i}
            vault={vault}
            open={openRecords === t.id}
            onToggle={() => setOpenRecords(openRecords === t.id ? null : t.id)}
            onEdit={() => setEditing(t)}
          />
        ))}
      </div>

      {archived.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <Box
            role="button"
            tabIndex={0}
            onClick={() => setShowArchived((v) => !v)}
            style={{ ...hint, cursor: "pointer", display: "inline-flex", gap: 6 }}
            hover={{ color: TEXT.ink }}
          >
            {showArchived ? "▾" : "▸"} 보관한 템플릿 {archived.length}개
          </Box>
          <Collapse open={showArchived}>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8, opacity: 0.85 }}>
              {archived.map((t, i) => (
                <TemplateCard
                  key={t.id}
                  t={t}
                  stats={statsOf(inl.counts, t.id, day)}
                  index={i}
                  vault={vault}
                  open={openRecords === t.id}
                  onToggle={() => setOpenRecords(openRecords === t.id ? null : t.id)}
                  onEdit={() => setEditing(t)}
                />
              ))}
            </div>
          </Collapse>
        </div>
      )}
    </div>
  );
}

function ActionLink({ text, onClick, danger }: { text: string; onClick: () => void; danger?: boolean }) {
  return (
    <Box
      role="button"
      tabIndex={0}
      className="cf-focus"
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      style={{ fontSize: 11.5, color: danger ? "#9b4b42" : TEXT.sub, padding: "2px 6px", borderRadius: 4, cursor: "pointer", whiteSpace: "nowrap" }}
      hover={{ background: "#f2efe9", color: danger ? "#7f3a32" : TEXT.ink }}
    >
      {text}
    </Box>
  );
}

function TemplateCard({
  t,
  stats,
  index,
  vault,
  open,
  onToggle,
  onEdit,
}: {
  t: InlineTemplate;
  stats: InlineStats;
  index: number;
  vault: string;
  open: boolean;
  onToggle: () => void;
  onEdit: () => void;
}) {
  const inl = useInline();
  // `?? []` 는 셀렉터 밖에서 — 셀렉터가 부를 때마다 새 배열을 돌려주면 zustand 5(useSyncExternalStore)가
  // 값이 바뀐 줄 알고 끝없이 다시 그려 화면이 하얗게 멈춘다(i-WMS 설정을 아직 읽지 않았을 때).
  const designated = useIwms((s) => s.settings?.categories) ?? [];
  const iwms = t.iwmsKey ? designated.find((d) => categoryKey(d) === t.iwmsKey) : undefined;
  return (
    <div className="cf-enter" style={{ ...card, animationDelay: `${Math.min(index, 8) * 35}ms` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "11px 14px" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t.name}</span>
            {t.category && <span style={{ fontSize: 11, color: TEXT.sub }}>{t.category}</span>}
            <span style={{ fontSize: 11, color: TEXT.hint }}>
              건당 {t.minutes}분{iwms ? ` · i-WMS ${iwms.task}(${PRICE_LABEL[iwms.priceType as "O" | "N"] ?? iwms.priceType})` : ""}
            </span>
          </div>
          <div style={{ fontSize: 12, color: TEXT.body, marginTop: 3 }}>
            <PatternView pattern={t.pattern} />
          </div>
        </div>
        <div style={{ display: "flex", gap: 14, alignItems: "center", flex: "0 0 auto" }}>
          {(
            [
              ["오늘", stats.today],
              ["주", stats.week],
              ["월", stats.month],
              ["누적", stats.total],
            ] as const
          ).map(([k, v]) => (
            <div key={k} style={{ textAlign: "right", minWidth: 28 }}>
              <div style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 14, fontWeight: 600, color: k === "오늘" && v ? BLUE : TEXT.ink }}>
                {v}
              </div>
              <div style={{ fontSize: 10.5, color: TEXT.hint }}>{k}</div>
            </div>
          ))}
          <Weeks weeks={stats.weeks} />
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 2, padding: "0 10px 8px 10px" }}>
        <ActionLink text={open ? "기록 접기" : `기록 보기${stats.total ? ` (${stats.total})` : ""}`} onClick={onToggle} />
        <ActionLink text="고치기" onClick={onEdit} />
        <ActionLink text={t.archived ? "다시 쓰기" : "보관"} onClick={() => void inl.archive(t.id, !t.archived)} />
        {stats.total === 0 && <ActionLink text="지우기" danger onClick={() => void inl.remove(t.id)} />}
        <span style={{ marginLeft: "auto", fontSize: 11, color: TEXT.hint }}>{stats.last ? `최근 ${stats.last}` : "기록 없음"}</span>
      </div>
      <Collapse open={open}>{open && <Records vault={vault} t={t} />}</Collapse>
    </div>
  );
}

/** 한 템플릿의 기록 — 값으로 찾고, 지운다. */
function Records({ vault, t }: { vault: string; t: InlineTemplate }) {
  const [rows, setRows] = useState<DayEntry[] | null>(null);
  const [q, setQ] = useState("");
  const fail = useStore((s) => s.fail);
  const refreshCounts = useInline((s) => s.refreshCounts);
  const counts = useInline((s) => s.counts);
  useEffect(() => {
    let alive = true;
    api.inlineRecords(vault, t.id).then(
      (r) => alive && setRows(r),
      (e) => alive && fail(e, "기록을 읽지 못했습니다"),
    );
    return () => {
      alive = false;
    };
    // 건수가 바뀌면(도크에서 새로 남김) 다시 읽는다.
  }, [vault, t.id, counts, fail]);
  const shown = (rows ?? []).filter((r) => !q.trim() || r.title.toLowerCase().includes(q.trim().toLowerCase()));
  const drop = async (id: number) => {
    try {
      await api.removeDayEntry(id);
      setRows((r) => r?.filter((x) => x.id !== id) ?? r);
      const st = useStore.getState();
      if (st.dayLog.entries.some((e) => e.id === id)) st.dropEntry(id);
      await refreshCounts();
      scheduleLedgers();
    } catch (e) {
      fail(e, "기록을 지우지 못했습니다");
    }
  };
  return (
    <div style={{ borderTop: "1px solid #f0ede7", padding: "8px 14px 12px 14px" }}>
      <Input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="값으로 찾기 — 예: test1.com"
        aria-label={`${t.name} 기록 찾기`}
        style={{ ...field, height: 26, fontSize: 12, marginBottom: 8, maxWidth: 320 }}
        focusStyle={focus}
      />
      {!rows ? (
        <div style={hint}>읽는 중…</div>
      ) : !shown.length ? (
        <div style={hint}>{rows.length ? "맞는 기록이 없습니다." : "아직 기록이 없습니다 — 사이드바 오늘의 한일 ＋ 에서 남기세요."}</div>
      ) : (
        <div style={{ maxHeight: 260, overflow: "auto" }}>
          {shown.map((r, i) => (
            <div
              key={r.id}
              className="cf-reveal-host"
              style={{
                display: "grid",
                gridTemplateColumns: "92px 48px 1fr 40px",
                gap: 8,
                alignItems: "center",
                padding: "4px 2px",
                borderBottom: i < shown.length - 1 ? "1px solid #f4f1ec" : "none",
                fontSize: 12,
              }}
            >
              <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11.5, color: TEXT.sub }}>{r.day}</span>
              <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 11.5, color: TEXT.hint }}>{r.at}</span>
              <span style={{ color: TEXT.ink, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.title}>
                {r.title}
              </span>
              <span className="cf-reveal">
                <ActionLink text="지움" danger onClick={() => void drop(r.id)} />
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 템플릿 만들기 · 고치기 — 문장을 쓰면 칸을 읽어 미리 보여 준다. */
function Editor({
  initial,
  onClose,
  onSave,
}: {
  initial: InlineTemplate;
  onClose: () => void;
  onSave: (t: InlineTemplate) => Promise<void>;
}) {
  const [t, setT] = useState<InlineTemplate>(initial);
  const [busy, setBusy] = useState(false);
  const tasks = useStore((s) => s.tasks);
  const iw = useIwms();
  useEffect(() => {
    if (!iw.settings) void iw.load().catch(() => {});
  }, []);
  const categories = useMemo(
    () => [...new Set(tasks.map((x) => x.category).filter((c): c is string => !!c))].sort(),
    [tasks],
  );
  const { fields } = parsePattern(t.pattern);
  const sample = Object.fromEntries(
    fields.map((f) => [f.name, f.type === "choice" ? (f.options[0] ?? "") : f.type === "ip" ? "1.2.3.4" : f.type === "url" ? "test1.com" : f.type === "number" ? "3" : f.name]),
  );
  const ok = t.name.trim() && t.pattern.trim();
  const designated = iw.settings?.categories ?? [];
  const set = (patch: Partial<InlineTemplate>) => setT((cur) => ({ ...cur, ...patch }));

  return (
    <div className="cf-enter" style={{ ...card, padding: 14, marginBottom: 12, borderColor: "#cddcf8", boxShadow: "0 2px 10px rgba(58,111,216,.08)" }}>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>{initial.id ? "인라인 템플릿 고치기" : "새 인라인 템플릿"}</div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)", gap: 12 }}>
        <div>
          <div style={label}>이름</div>
          <Input autoFocus value={t.name} onChange={(e) => set({ name: e.target.value })} placeholder="DNS 매핑" style={field} focusStyle={focus} />
        </div>
        <div>
          <div style={label}>문장 — 바뀌는 값은 {"{칸}"}</div>
          <Input
            value={t.pattern}
            onChange={(e) => set({ pattern: e.target.value })}
            placeholder="DNS 서버에 {도메인:url} 을 {IP:ip} 에 맵핑"
            spellCheck={false}
            style={field}
            focusStyle={focus}
          />
        </div>
      </div>
      <div style={{ ...hint, marginTop: 6 }}>
        <code>{"{이름}"}</code> 글 칸 · <code>{"{이름:ip}"}</code> <code>{"{이름:url}"}</code> <code>{"{이름:number}"}</code> 형식을 확인하는 칸 ·{" "}
        <code>{"{이름:운영|개발}"}</code> 고르는 칸
      </div>
      {t.pattern.trim() && (
        <div className="cf-fade" style={{ marginTop: 10, padding: "8px 10px", borderRadius: 6, background: "#faf9f6", fontSize: 12 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
            {fields.length ? (
              fields.map((f) => (
                <span key={f.name} className="cf-pop" style={{ fontSize: 11, padding: "1px 7px", borderRadius: 10, background: "#eef3fd", color: "#2f5cbb" }}>
                  {f.name} · {TYPE_LABEL[f.type]}
                  {f.options.length ? ` (${f.options.join("/")})` : ""}
                </span>
              ))
            ) : (
              <span style={{ ...hint, color: TEXT.warn }}>칸이 없습니다 — 바뀌는 값을 {"{ }"} 로 감싸세요.</span>
            )}
          </div>
          <div style={{ color: TEXT.sub }}>
            기록 예: <span style={{ color: TEXT.ink }}>{render(t.pattern, sample)}</span>
          </div>
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.4fr) 110px", gap: 12, marginTop: 12 }}>
        <div>
          <div style={label}>카테고리 (선택)</div>
          <Input
            list="inline-tpl-categories"
            value={t.category ?? ""}
            onChange={(e) => set({ category: e.target.value || null })}
            placeholder="인프라/DNS"
            style={field}
            focusStyle={focus}
          />
          <datalist id="inline-tpl-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
        <div>
          <div style={label}>i-WMS 카테고리 고정 (선택)</div>
          <select
            value={t.iwmsKey ?? ""}
            onChange={(e) => set({ iwmsKey: e.target.value || null })}
            style={{ ...field, padding: "0 6px", cursor: "pointer" }}
          >
            <option value="">고정하지 않음 — 카테고리 매핑 · AI 가 고름</option>
            {designated.map((d) => (
              <option key={categoryKey(d)} value={categoryKey(d)}>
                [{PRICE_LABEL[d.priceType as "O" | "N"] ?? d.priceType}] {d.ciName} · {d.task}
              </option>
            ))}
          </select>
        </div>
        <div>
          <div style={label}>건당 분</div>
          <Input
            type="number"
            min={0}
            max={1440}
            step={5}
            value={t.minutes}
            onChange={(e) => set({ minutes: Math.max(0, Math.min(1440, Math.round(Number(e.target.value) || 0))) })}
            style={{ ...field, fontFamily: "'Roboto Mono',monospace" }}
            focusStyle={focus}
          />
        </div>
      </div>
      <div style={{ ...hint, marginTop: 6 }}>
        i-WMS 업무량 입력에서는 같은 날 같은 템플릿의 기록을 한 행으로 묶고, 분은 건당 분 × 건수를 기준으로 잡습니다.
      </div>
      <div style={{ display: "flex", gap: 6, marginTop: 12, justifyContent: "flex-end" }}>
        <ActionLink text="취소" onClick={onClose} />
        <Box
          role="button"
          tabIndex={0}
          onClick={async () => {
            if (!ok || busy) return;
            setBusy(true);
            await onSave(t);
            setBusy(false);
          }}
          style={{
            height: 28,
            padding: "0 14px",
            display: "flex",
            alignItems: "center",
            borderRadius: 5,
            background: ok ? BLUE : "#e9e6df",
            color: ok ? "#fff" : TEXT.hint,
            fontSize: 12.5,
            fontWeight: 600,
            cursor: ok ? "pointer" : "default",
          }}
          hover={ok ? { background: "#2f5cbb" } : undefined}
        >
          {busy ? "저장 중" : "저장"}
        </Box>
      </div>
    </div>
  );
}
