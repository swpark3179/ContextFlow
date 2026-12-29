import { useMemo, useState } from "react";
import { TEXT } from "../../lib/design";
import type { WorkType } from "../../lib/api";
import {
  METRIC_LABEL,
  share,
  UNCLASSIFIED,
  type CatSum,
  type Metric,
  type Stats,
  type TypeSum,
  type UnitSum,
} from "../../lib/report/stats";
import { Box, Collapse, Input, Popover } from "../../lib/ui";
import { fmtMinutes, PRICE_LABEL } from "../../lib/worklog";
import { inputFocus, inputStyle, pressKeys } from "../../modals/Modal";
import { useReport } from "../../store/reportStore";
import { isArchived, useStore } from "../../store/useStore";
import { Bar } from "./Charts";

/** 유형을 펼쳤을 때 처음 보이는 업무 수. */
const UNITS_SHOWN = 12;

const amount = (x: { count: number; minutes: number }, metric: Metric) =>
  metric === "count" ? `${x.count}건` : x.minutes ? fmtMinutes(x.minutes) : "-";
/** 고르지 않은 쪽 지표 — 곁에 흐리게 적는다. */
const other = (x: { count: number; minutes: number }, metric: Metric) =>
  metric === "count" ? (x.minutes ? fmtMinutes(x.minutes) : "시간 미정") : `${x.count}건`;

function LinkButton({ text, onClick, title }: { text: string; onClick: () => void; title?: string }) {
  return (
    <Box
      role="button"
      tabIndex={0}
      className="cf-focus"
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onKeyDown={pressKeys(onClick)}
      style={{ fontSize: 11.5, color: TEXT.sub, padding: "2px 6px", borderRadius: 4, cursor: "pointer", whiteSpace: "nowrap" }}
      hover={{ background: "#f2efe9", color: TEXT.ink }}
    >
      {text}
    </Box>
  );
}

/** 카테고리마다 한 칸 — 그 안의 유형을 막대로, 누르면 업무가 펼쳐진다. */
export default function TypeList({ stats, types, metric }: { stats: Stats; types: WorkType[]; metric: Metric }) {
  // 막대의 길이는 화면 전체에서 견준다 — 카테고리마다 따로 재면 작은 카테고리의 막대가 큰 것처럼 보인다.
  const max = Math.max(1, ...stats.categories.flatMap((c) => c.types.map((t) => t[metric])));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {stats.categories.map((c) => (
        <CategoryCard key={c.id || "none"} c={c} whole={stats[metric]} max={max} types={types} metric={metric} />
      ))}
    </div>
  );
}

function CategoryCard({ c, whole, max, types, metric }: { c: CatSum; whole: number; max: number; types: WorkType[]; metric: Metric }) {
  return (
    <section aria-label={c.name} style={{ border: "1px solid #e6e2da", borderRadius: 7, background: "#fff" }}>
      <header
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: 8,
          padding: "9px 14px",
          borderBottom: "1px solid #f0ede7",
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 600, color: c.id ? TEXT.ink : TEXT.sub }}>{c.name}</span>
        <span style={{ fontSize: 11.5, color: TEXT.sub }}>
          {[c.price ? PRICE_LABEL[c.price] : "", c.group].filter(Boolean).join(" · ")}
        </span>
        {c.guessed > 0 && (
          <span title="카테고리를 고르지 않은 줄 — 설정의 카테고리 매핑으로 추정했습니다" style={{ fontSize: 11.5, color: TEXT.warn }}>
            추정 {c.guessed}건
          </span>
        )}
        <span style={{ marginLeft: "auto", fontSize: 12.5, fontWeight: 600 }}>{amount(c, metric)}</span>
        <span style={{ fontSize: 11.5, color: TEXT.sub }}>
          {other(c, metric)} · {METRIC_LABEL[metric]}의 {share(c[metric], whole)}%
        </span>
      </header>
      <div style={{ padding: "4px 6px 6px" }}>
        {c.types.map((t) => (
          <TypeRow key={t.key || "none"} t={t} max={max} types={types} metric={metric} />
        ))}
      </div>
    </section>
  );
}

function TypeRow({ t, max, types, metric }: { t: TypeSum; max: number; types: WorkType[]; metric: Metric }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const toggle = () => setOpen((v) => !v);
  const units = all ? t.units : t.units.slice(0, UNITS_SHOWN);
  return (
    <div>
      <Box
        role="button"
        tabIndex={0}
        className="cf-focus"
        aria-expanded={open}
        aria-label={`${t.name} ${amount(t, metric)}`}
        onClick={toggle}
        onKeyDown={pressKeys(toggle)}
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(150px, 230px) minmax(80px, 1fr) 76px 136px",
          alignItems: "center",
          gap: 10,
          padding: "5px 8px",
          borderRadius: 5,
          cursor: "pointer",
          background: open ? "#faf9f6" : undefined,
        }}
        hover={{ background: "#f7f5f1" }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span aria-hidden style={{ flex: "0 0 10px", fontSize: 10, color: TEXT.hint }}>
            {open ? "▾" : "▸"}
          </span>
          <span
            title={t.name}
            style={{
              fontSize: 12.5,
              color: t.key ? TEXT.ink : TEXT.sub,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {t.name}
          </span>
          {t.inline && (
            <span
              title="인라인 템플릿으로 남긴 업무 — 템플릿이 곧 유형입니다"
              style={{ flex: "0 0 auto", fontSize: 10.5, color: TEXT.sub, background: "#f2efe9", borderRadius: 3, padding: "1px 5px" }}
            >
              인라인
            </span>
          )}
        </span>
        <Bar value={t[metric]} max={max} muted={t.key === UNCLASSIFIED} />
        <span style={{ fontSize: 12.5, fontWeight: 600, textAlign: "right", whiteSpace: "nowrap" }}>{amount(t, metric)}</span>
        <span style={{ fontSize: 11.5, color: TEXT.sub, whiteSpace: "nowrap" }}>
          {t.inline ? `${t.days}일` : `업무 ${t.units.length}개`} · {other(t, metric)}
        </span>
      </Box>
      <Collapse open={open}>
        {open && (
          <div style={{ padding: "2px 8px 8px 24px" }}>
            {t.id !== null && <RenameType id={t.id} name={t.name} types={types} />}
            {t.inline ? (
              <InlineRows t={t} />
            ) : (
              <>
                {units.map((u) => (
                  <UnitRow key={u.key} u={u} types={types} typeName={t.key ? t.name : null} metric={metric} />
                ))}
                {t.units.length > units.length && (
                  <LinkButton text={`업무 ${t.units.length - units.length}개 더 보기`} onClick={() => setAll(true)} />
                )}
              </>
            )}
          </div>
        )}
      </Collapse>
    </div>
  );
}

/** 유형 이름 바꾸기. 이미 있는 이름을 적으면 그 유형으로 합쳐진다는 것을 누르기 전에 알린다. */
function RenameType({ id, name, types }: { id: number; name: string; types: WorkType[] }) {
  const rename = useReport((s) => s.rename);
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <div style={{ marginLeft: -6 }}>
        <LinkButton text="유형 이름 바꾸기" onClick={() => setDraft(name)} />
      </div>
    );
  }
  const next = draft.trim();
  const twin = types.find((t) => t.id !== id && t.name.toLowerCase() === next.toLowerCase());
  const close = () => setDraft(null);
  const save = () => {
    close();
    if (next && next !== name) void rename(id, next);
  };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 0 6px", flexWrap: "wrap" }}>
      <Input
        autoFocus
        value={draft}
        aria-label="업무 유형 이름"
        maxLength={40}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        }}
        style={{ ...inputStyle, width: 220, height: 26, fontSize: 12 }}
        focusStyle={inputFocus}
      />
      <LinkButton text={twin ? "합치기" : "바꾸기"} onClick={save} />
      <LinkButton text="그만두기" onClick={close} />
      {twin && <span style={{ fontSize: 11.5, color: TEXT.warn }}>이미 있는 유형입니다 — 업무가 모두 '{twin.name}' 으로 옮겨집니다</span>}
    </div>
  );
}

/** 인라인 템플릿의 기록 — 최근 것부터. */
function InlineRows({ t }: { t: TypeSum }) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => t.units.flatMap((u) => u.rows).reverse(), [t]);
  const shown = all ? rows : rows.slice(0, UNITS_SHOWN);
  return (
    <>
      {shown.map((r) => (
        <div key={r.id} style={{ display: "flex", gap: 10, padding: "3px 0", fontSize: 12 }}>
          <span style={{ flex: "0 0 auto", fontFamily: "'Roboto Mono',monospace", fontSize: 11.5, color: TEXT.sub }}>{r.day}</span>
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.title}>
            {r.title}
          </span>
        </div>
      ))}
      {rows.length > shown.length && <LinkButton text={`${rows.length - shown.length}건 더 보기`} onClick={() => setAll(true)} />}
    </>
  );
}

function UnitRow({ u, types, typeName, metric }: { u: UnitSum; types: WorkType[]; typeName: string | null; metric: Metric }) {
  const [picking, setPicking] = useState(false);
  const task = useStore((s) => (u.folder ? s.tasks.find((t) => t.folder === u.folder) : undefined));
  const open = () => {
    if (!task) return;
    const s = useStore.getState();
    if (isArchived(task, s.settings.archDays)) void s.peekArchived(task.folder);
    else {
      s.setScreen("workspace");
      void s.selectTask(task.folder);
    }
  };
  const when = u.first === u.last ? u.last.slice(5) : `${u.first.slice(5)} ~ ${u.last.slice(5)}`;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "2px 0", fontSize: 12, minHeight: 24 }}>
      {task ? (
        <Box
          role="button"
          tabIndex={0}
          className="cf-focus"
          title={`${u.title} — 업무 열기`}
          onClick={open}
          onKeyDown={pressKeys(open)}
          style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer", borderRadius: 3 }}
          hover={{ color: "#2f5cbb", textDecoration: "underline" }}
        >
          {u.title}
        </Box>
      ) : (
        <span title={u.title} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: TEXT.body }}>
          {u.title}
        </span>
      )}
      <span style={{ marginLeft: "auto", flex: "0 0 auto", color: TEXT.sub, fontSize: 11.5 }}>
        {amount(u, metric)}
        {u.days > 1 ? ` · ${u.days}일` : ""} · {when}
      </span>
      <span style={{ position: "relative", flex: "0 0 auto" }}>
        <LinkButton
          text={typeName ? "유형 옮기기" : "유형 정하기"}
          title={u.source === "ai" ? "AI 가 정한 유형입니다" : u.source === "user" ? "직접 정한 유형입니다 — AI 가 바꾸지 않습니다" : undefined}
          onClick={() => setPicking(true)}
        />
        {picking && <TypePicker unit={u} types={types} current={typeName} onClose={() => setPicking(false)} />}
      </span>
    </div>
  );
}

/** 있는 유형에서 고르거나 새 이름을 적는다. */
function TypePicker({ unit, types, current, onClose }: { unit: UnitSum; types: WorkType[]; current: string | null; onClose: () => void }) {
  const assign = useReport((s) => s.assign);
  const [q, setQ] = useState("");
  const name = q.trim();
  const found = types.filter((t) => t.name !== current && t.name.toLowerCase().includes(name.toLowerCase()));
  const exact = types.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const pick = (to: string | null) => {
    onClose();
    void assign(unit.entryId, to);
  };
  const item = (key: string, text: string, to: string | null, muted = false) => (
    <Box
      key={key}
      role="menuitem"
      tabIndex={0}
      className="cf-focus"
      onClick={() => pick(to)}
      onKeyDown={pressKeys(() => pick(to))}
      style={{ padding: "5px 8px", borderRadius: 4, fontSize: 12, cursor: "pointer", color: muted ? TEXT.sub : TEXT.ink }}
      hover={{ background: "#f2efe9" }}
    >
      {text}
    </Box>
  );
  return (
    <Popover onClose={onClose} origin="top right" style={{ right: 0, top: 24, width: 250 }}>
      <Input
        autoFocus
        value={q}
        maxLength={40}
        aria-label="업무 유형 찾기 또는 새로 만들기"
        placeholder="유형 찾기 · 새 이름 적기"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && name && !e.nativeEvent.isComposing) pick(exact?.name ?? name);
        }}
        style={{ ...inputStyle, width: "100%", height: 27, fontSize: 12, marginBottom: 4 }}
        focusStyle={inputFocus}
      />
      <div style={{ maxHeight: 220, overflowY: "auto" }}>
        {name && !exact && item("new", `새 유형 '${name}' 만들기`, name)}
        {found.map((t) => item(String(t.id), t.name, t.name))}
        {!found.length && !name && <div style={{ padding: "5px 8px", fontSize: 11.5, color: TEXT.sub }}>아직 유형이 없습니다. 이름을 적으면 만들어집니다.</div>}
        {current && item("none", "미분류로 되돌리기", null, true)}
      </div>
    </Popover>
  );
}
