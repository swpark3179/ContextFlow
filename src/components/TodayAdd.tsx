import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Box, Input } from "../lib/ui";
import { BLUE, TEXT } from "../lib/design";
import { today } from "../lib/format";
import {
  checkValue,
  missingFields,
  parsePattern,
  recentValues,
  statsOf,
  type InlineTemplate,
} from "../lib/inline";
import { useInline } from "../store/inlineStore";
import { useStore } from "../store/useStore";

const inputStyle = {
  width: "100%",
  height: 24,
  border: "1px solid #ddd8cf",
  borderRadius: 4,
  background: "#fff",
  padding: "0 7px",
  fontSize: 11.5,
  color: "#23211e",
  outline: "none",
} as const;
const focusStyle = { borderColor: "#3a6fd8", boxShadow: "0 0 0 2px #e6eefc" };

/** 숫자가 바뀔 때마다 한 번 튀는 건수. */
function Count({ n }: { n: number }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const last = useRef(n);
  useEffect(() => {
    const el = ref.current;
    if (el && n > last.current) {
      el.classList.remove("cf-bump");
      void el.offsetWidth;
      el.classList.add("cf-bump");
    }
    last.current = n;
  }, [n]);
  return (
    <span ref={ref} style={{ display: "inline-block", fontFamily: "'Roboto Mono',monospace", fontSize: 10.5, color: TEXT.hint }}>
      {n}
    </span>
  );
}

/** 패널 안의 단추 — Enter · Space 로도 누른다. */
function press(fn: () => void) {
  return (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };
}

/** 인라인 템플릿 표시 — 번개 하나. 색은 부모 글자색을 따른다. */
function Bolt() {
  return (
    <svg aria-hidden width="10" height="11" viewBox="0 0 10 11" style={{ flex: "0 0 auto" }}>
      <path d="M5.8 0.8 1.6 6.2h3l-.9 4 4.7-5.6H5.3l.5-3.8Z" fill="currentColor" />
    </svg>
  );
}

/** `‹` 한 단계 뒤로. */
function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-label={label}
      title={`${label} (Esc)`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      onKeyDown={press(onClick)}
      className="cf-focus"
      style={{
        flex: "0 0 auto",
        width: 18,
        height: 20,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 3,
        fontSize: 13,
        color: TEXT.sub,
        cursor: "pointer",
      }}
      hover={{ background: "#ece8e1", color: "#3a3630" }}
    >
      ‹
    </Box>
  );
}

/**
 * 추가 패널의 단계. 한 번에 한 가지만 보인다 — 예전에는 ＋ 를 누르면 자유 입력칸 아래에 템플릿 칩이 전부
 * 깔려, 한 줄 적으려던 사람도 칩 더미를 지나가야 했고 칩이 도크의 목록 · 머리 단추와 섞여 보였다.
 *
 * * `free` — 자유 한 줄. 템플릿은 **한 줄**(`⚡ 인라인 템플릿으로 기록 ›`)로만 있음을 알린다.
 * * `pick` — 그 줄을 눌렀거나 `/` 를 쳤을 때 비로소 템플릿 목록(찾기 · ↑↓ · Enter).
 * * `fill` — 고른 템플릿의 문장 속 칸 입력(`InlineForm`).
 *
 * Esc 와 `‹` 는 한 단계씩 뒤로 간다(fill → pick → free → 닫기).
 */
type Step = { kind: "free" } | { kind: "pick"; query: string } | { kind: "fill"; template: InlineTemplate };

/**
 * 오늘의 한일에 적어 넣기 — 자유 한 줄, 또는 **인라인 템플릿**으로 빠르게.
 *
 * 도크 머리의 ＋ 가 연다. 목록과 다른 판(흰 카드)으로 뜬다 — 무엇이 "적는 곳" 이고 무엇이 "적힌 것" 인지가
 * 바탕으로 갈린다. 고른 템플릿은 남긴 뒤에도 열려 있어 연달아 남길 수 있다.
 */
export default function TodayAdd({
  inputRef,
  onFree,
  onClose,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  /** 자유 한 줄을 남긴다. 실패하면 `false`(쓴 글을 돌려놓는다). */
  onFree: (text: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const templates = useInline((s) => s.templates);
  const live = templates.filter((t) => !t.archived);
  const [step, setStep] = useState<Step>({ kind: "free" });
  const panelRef = useRef<HTMLDivElement | null>(null);

  // 명령 팔레트가 부른 템플릿 — 곧장 칸 입력으로 간다. 받으면 지운다(다음에 도크를 열 때 다시 고르지 않게).
  const quick = useInline((s) => s.quick);
  useEffect(() => {
    if (!quick) return;
    const t = templates.find((x) => x.id === quick.id);
    if (t) setStep({ kind: "fill", template: t });
    useInline.setState({ quick: null });
  }, [quick, templates]);

  /** 초점이 패널 밖으로 나갔는가 — 다른 곳을 누르면 빈 패널은 닫힌다. */
  const leaving = (e: React.FocusEvent) => !panelRef.current?.contains(e.relatedTarget as Node | null);

  return (
    <div
      ref={panelRef}
      role="group"
      aria-label="오늘의 한일에 추가"
      style={{
        margin: "1px 5px 6px 5px",
        padding: 6,
        border: "1px solid #e2ddd3",
        borderRadius: 5,
        background: "#fff",
        boxShadow: "0 1px 2px rgba(35,33,30,.06)",
      }}
    >
      {step.kind === "free" && (
        <FreeStep
          key="free"
          inputRef={inputRef}
          count={live.length}
          onFree={onFree}
          onClose={onClose}
          onPick={(query) => setStep({ kind: "pick", query })}
          leaving={leaving}
        />
      )}
      {step.kind === "pick" && (
        <PickStep
          key="pick"
          templates={live}
          query={step.query}
          onQuery={(query) => setStep({ kind: "pick", query })}
          onPick={(template) => setStep({ kind: "fill", template })}
          onBack={() => {
            setStep({ kind: "free" });
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          onClose={onClose}
          leaving={leaving}
        />
      )}
      {step.kind === "fill" && (
        <InlineForm
          key={`fill-${step.template.id}`}
          template={step.template}
          onBack={() => setStep({ kind: "pick", query: "" })}
          onClose={onClose}
        />
      )}
    </div>
  );
}

/** 1단계 — 자유 한 줄. 템플릿은 한 줄로만 알린다. */
function FreeStep({
  inputRef,
  count,
  onFree,
  onClose,
  onPick,
  leaving,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  count: number;
  onFree: (text: string) => Promise<boolean>;
  onClose: () => void;
  onPick: (query: string) => void;
  leaving: (e: React.FocusEvent) => boolean;
}) {
  const setScreen = useStore((s) => s.setScreen);
  const [draft, setDraft] = useState("");

  const commit = async () => {
    const text = draft.trim();
    if (!text) return onClose();
    setDraft("");
    if (!(await onFree(text))) setDraft(text);
  };

  return (
    <div className="cf-enter" style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <Input
        ref={inputRef}
        autoFocus
        value={draft}
        aria-label="오늘 한 일"
        onChange={(e) => {
          // `/` 로 시작하면 곧장 템플릿 고르기로 — 뒤에 친 글자는 찾을 이름이다(예전 손버릇 그대로).
          if (count && e.target.value.startsWith("/")) {
            onPick(e.target.value.slice(1));
            return;
          }
          setDraft(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            void commit();
          } else if (e.key === "Escape") {
            // 겹친 레이어를 닫는 App 의 Esc 사슬로 넘기지 않는다.
            e.preventDefault();
            e.stopPropagation();
            setDraft("");
            onClose();
          }
        }}
        onBlur={(e) => {
          if (!draft.trim() && leaving(e)) onClose();
        }}
        placeholder="무엇을 했습니까 — Enter 로 추가"
        style={inputStyle}
        focusStyle={focusStyle}
      />
      {count > 0 ? (
        <Box
          role="button"
          tabIndex={0}
          className="cf-focus"
          title="인라인 템플릿 목록 열기 — 입력칸에서 / 를 쳐도 됩니다"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick("")}
          onKeyDown={press(() => onPick(""))}
          onBlur={(e) => {
            if (!draft.trim() && leaving(e)) onClose();
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            height: 22,
            padding: "0 6px",
            borderRadius: 4,
            fontSize: 11,
            color: BLUE,
            cursor: "pointer",
          }}
          hover={{ background: "#eef3fd" }}
        >
          <Bolt />
          <span style={{ whiteSpace: "nowrap" }}>인라인 템플릿으로 기록</span>
          <span style={{ fontFamily: "'Roboto Mono',monospace", fontSize: 10.5, color: TEXT.hint }}>{count}</span>
          <span aria-hidden style={{ marginLeft: "auto", fontSize: 12 }}>
            ›
          </span>
        </Box>
      ) : (
        <Box
          role="button"
          tabIndex={0}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            useInline.getState().setTab("inline");
            setScreen("templates");
          }}
          onKeyDown={press(() => {
            useInline.getState().setTab("inline");
            setScreen("templates");
          })}
          style={{ fontSize: 10.5, color: TEXT.hint, cursor: "pointer", alignSelf: "flex-start", padding: "0 2px" }}
          hover={{ color: BLUE }}
        >
          자주 하는 짧은 일은 인라인 템플릿으로 — 템플릿 화면에서 만들기 →
        </Box>
      )}
    </div>
  );
}

/** 2단계 — 템플릿 고르기. 찾기칸에 초점, ↑↓ 로 옮기고 Enter 로 고른다. */
function PickStep({
  templates,
  query,
  onQuery,
  onPick,
  onBack,
  onClose,
  leaving,
}: {
  templates: InlineTemplate[];
  query: string;
  onQuery: (q: string) => void;
  onPick: (t: InlineTemplate) => void;
  onBack: () => void;
  onClose: () => void;
  leaving: (e: React.FocusEvent) => boolean;
}) {
  const counts = useInline((s) => s.counts);
  const setScreen = useStore((s) => s.setScreen);
  const day = today();
  const q = query.trim().toLowerCase();
  const shown = q ? templates.filter((t) => t.name.toLowerCase().includes(q)) : templates;
  const [at, setAt] = useState(0);
  const cur = Math.min(at, Math.max(0, shown.length - 1));
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    const el = listRef.current?.children[cur] as HTMLElement | undefined;
    el?.scrollIntoView?.({ block: "nearest" });
  }, [cur]);

  return (
    <div className="cf-enter" style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <BackButton label="직접 적기로 돌아가기" onClick={onBack} />
        <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, fontWeight: 600, color: BLUE, whiteSpace: "nowrap" }}>
          <Bolt />
          템플릿 고르기
        </span>
      </div>
      <Input
        autoFocus
        value={query}
        aria-label="템플릿 이름으로 찾기"
        aria-controls="today-add-templates"
        aria-activedescendant={shown[cur] ? `today-add-tpl-${shown[cur].id}` : undefined}
        placeholder="이름으로 찾기 — ↑↓ · Enter"
        spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setAt(Math.min(cur + 1, shown.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setAt(Math.max(cur - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (shown[cur]) onPick(shown[cur]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onBack();
          }
        }}
        onBlur={(e) => {
          if (leaving(e)) onClose();
        }}
        style={inputStyle}
        focusStyle={focusStyle}
      />
      <div
        ref={listRef}
        id="today-add-templates"
        role="listbox"
        aria-label="인라인 템플릿"
        style={{ maxHeight: 5 * 24, overflowY: "auto", display: "flex", flexDirection: "column" }}
      >
        {shown.map((t, i) => (
          <Box
            key={t.id}
            id={`today-add-tpl-${t.id}`}
            role="option"
            aria-selected={i === cur}
            title={t.pattern}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setAt(i)}
            onClick={() => onPick(t)}
            className="cf-enter"
            style={{
              flex: "0 0 24px",
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "0 6px",
              borderRadius: 4,
              fontSize: 11.5,
              color: TEXT.body,
              background: i === cur ? "#eef3fd" : "transparent",
              cursor: "pointer",
              animationDelay: `${Math.min(i, 6) * 25}ms`,
            }}
          >
            <span style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.name}</span>
            <span style={{ fontSize: 10.5, color: TEXT.hint, whiteSpace: "nowrap" }}>
              오늘 <Count n={statsOf(counts, t.id, day).today} />
            </span>
          </Box>
        ))}
        {!shown.length && (
          <div style={{ padding: "4px 6px", fontSize: 11, color: TEXT.hint }}>‘{query.trim()}’ 에 맞는 템플릿이 없습니다</div>
        )}
      </div>
      <Box
        role="button"
        tabIndex={0}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          useInline.getState().setTab("inline");
          setScreen("templates");
        }}
        onKeyDown={press(() => {
          useInline.getState().setTab("inline");
          setScreen("templates");
        })}
        style={{ fontSize: 10.5, color: TEXT.hint, cursor: "pointer", alignSelf: "flex-end", padding: "0 2px" }}
        hover={{ color: BLUE }}
      >
        템플릿 관리 →
      </Box>
    </div>
  );
}

/** 문장 속 칸 입력. */
function InlineForm({
  template,
  onBack,
  onClose,
}: {
  template: InlineTemplate;
  /** 템플릿 목록으로 한 단계 뒤로(Esc · `‹`). */
  onBack: () => void;
  /** 추가 패널을 닫는다(✕). */
  onClose: () => void;
}) {
  const record = useInline((s) => s.record);
  const counts = useInline((s) => s.counts);
  const entries = useStore((s) => s.dayLog.entries);
  const { parts, fields } = useMemo(() => parsePattern(template.pattern), [template.pattern]);
  const recent = useMemo(() => recentValues(entries, template.id), [entries, template.id]);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const firstRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  useEffect(() => firstRef.current?.focus(), [template.id]);

  const missing = missingFields(fields, vals);
  const n = statsOf(counts, template.id, today()).today;

  const submit = async () => {
    if (busy) return;
    if (missing.length) {
      setShake((x) => x + 1);
      return;
    }
    setBusy(true);
    const row = await record(template.id, vals);
    setBusy(false);
    if (row) {
      // 고르는 칸은 남겨 둔다 — 같은 환경에 연달아 남기는 일이 흔하다.
      setVals((v) => Object.fromEntries(fields.filter((f) => f.type === "choice").map((f) => [f.name, v[f.name] ?? ""])));
      requestAnimationFrame(() => firstRef.current?.focus());
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onBack();
    }
  };

  let fieldIndex = 0;
  return (
    <div className="cf-enter">
      <div style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 4 }}>
        <BackButton label="템플릿 목록으로" onClick={onBack} />
        <span
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            minWidth: 0,
            fontSize: 11,
            fontWeight: 600,
            color: BLUE,
            whiteSpace: "nowrap",
          }}
        >
          <Bolt />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{template.name}</span>
        </span>
        <span style={{ fontSize: 10.5, color: TEXT.hint, whiteSpace: "nowrap" }}>
          오늘 <Count n={n} />건
        </span>
        <Box
          role="button"
          tabIndex={0}
          aria-label="추가 닫기"
          title="닫기"
          onClick={onClose}
          onKeyDown={press(onClose)}
          style={{ marginLeft: "auto", padding: "0 4px", borderRadius: 3, fontSize: 11, color: TEXT.sub, cursor: "pointer" }}
          hover={{ background: "#e0dcd4" }}
        >
          ✕
        </Box>
      </div>
      <div
        key={shake}
        className={shake ? "cf-shake" : undefined}
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "4px 3px",
          padding: "6px 7px",
          border: "1px solid #cddcf8",
          borderRadius: 5,
          background: "#fff",
          fontSize: 11.5,
          lineHeight: 1.5,
          color: TEXT.ink,
        }}
      >
        {parts.map((p, i) => {
          if (p.kind === "text") return <span key={i}>{p.text}</span>;
          const f = p.field;
          const idx = fieldIndex++;
          const v = vals[f.name] ?? "";
          const warn = checkValue(f, v);
          const set = (next: string) => setVals((cur) => ({ ...cur, [f.name]: next }));
          const common = {
            "aria-label": f.name,
            title: warn ?? f.name,
            onKeyDown: onKey,
            className: "cf-pop",
            style: {
              animationDelay: `${idx * 50}ms`,
              height: 22,
              minWidth: 52,
              width: `${Math.max(5, Math.min(22, (v || f.name).length + 2))}ch`,
              maxWidth: "100%",
              border: `1px solid ${warn ? "#e0b4ab" : missing.includes(f.name) && shake ? "#e0b4ab" : "#d9d4ca"}`,
              borderRadius: 4,
              padding: "0 5px",
              fontSize: 11.5,
              background: v ? "#fff" : "#f9f8f5",
              color: TEXT.ink,
              outline: "none",
              transition: "width var(--m-quick) var(--e-out), border-color var(--m-quick) linear",
            } as const,
          };
          if (f.type === "choice") {
            return (
              <select
                key={i}
                ref={idx === 0 ? (el) => void (firstRef.current = el) : undefined}
                value={v}
                onChange={(e) => set(e.target.value)}
                {...common}
              >
                <option value="">{f.name}</option>
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            );
          }
          const listId = `inl-${template.id}-${idx}`;
          return (
            <span key={i} style={{ display: "inline-flex" }}>
              <Input
                ref={idx === 0 ? (el) => void (firstRef.current = el) : undefined}
                value={v}
                placeholder={f.name}
                list={recent[f.name]?.length ? listId : undefined}
                spellCheck={false}
                onChange={(e) => set(e.target.value)}
                focusStyle={focusStyle}
                {...common}
              />
              {recent[f.name]?.length ? (
                <datalist id={listId}>
                  {recent[f.name]!.map((r) => (
                    <option key={r} value={r} />
                  ))}
                </datalist>
              ) : null}
            </span>
          );
        })}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4, fontSize: 10.5, color: TEXT.hint }}>
        <span>{missing.length ? `빈 칸: ${missing.join(" · ")}` : "Enter 로 기록 · Esc 로 목록"}</span>
        <Box
          role="button"
          tabIndex={0}
          onClick={() => void submit()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              void submit();
            }
          }}
          style={{
            marginLeft: "auto",
            height: 20,
            padding: "0 9px",
            display: "flex",
            alignItems: "center",
            borderRadius: 4,
            background: missing.length ? "#e9e6df" : BLUE,
            color: missing.length ? TEXT.hint : "#fff",
            fontWeight: 600,
            cursor: missing.length ? "default" : "pointer",
            transition: "background var(--m-quick) linear",
          }}
        >
          {busy ? "기록 중" : "기록"}
        </Box>
      </div>
    </div>
  );
}
