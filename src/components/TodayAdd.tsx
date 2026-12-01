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

/**
 * 오늘의 한일에 적어 넣기 — 자유 한 줄, 또는 **인라인 템플릿**으로 빠르게.
 *
 * 칸 아래에 템플릿 칩이 있다(오늘 건수와 함께). 칩을 누르거나 `/` 로 시작해 이름을 치고 Enter 하면 입력 줄이
 * 문장 속 칸 입력으로 바뀐다("DNS 서버에 [____] 을 [____] 에 맵핑"). Tab 으로 칸을 옮기고 Enter 로 남긴다 —
 * 남긴 뒤에도 같은 템플릿이 열려 있어 연달아 남길 수 있다. Esc 는 자유 입력으로 돌아간다.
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
  const counts = useInline((s) => s.counts);
  const setScreen = useStore((s) => s.setScreen);
  const live = templates.filter((t) => !t.archived);
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<InlineTemplate | null>(null);

  // 명령 팔레트가 부른 템플릿 — 받으면 지운다(다음에 도크를 열 때 다시 고르지 않게).
  const quick = useInline((s) => s.quick);
  useEffect(() => {
    if (!quick) return;
    const t = templates.find((x) => x.id === quick.id);
    if (t) setPicked(t);
    useInline.setState({ quick: null });
  }, [quick, templates]);

  const query = draft.startsWith("/") ? draft.slice(1).trim().toLowerCase() : "";
  const shown = draft.startsWith("/") ? live.filter((t) => t.name.toLowerCase().includes(query)) : live;
  const day = today();

  const commitFree = async () => {
    const text = draft.trim();
    if (!text) return onClose();
    if (draft.startsWith("/")) {
      if (shown[0]) {
        setPicked(shown[0]);
        setDraft("");
      }
      return;
    }
    setDraft("");
    if (!(await onFree(text))) setDraft(text);
  };

  if (picked) {
    return (
      <InlineForm
        template={picked}
        onBack={() => {
          setPicked(null);
          requestAnimationFrame(() => inputRef.current?.focus());
        }}
      />
    );
  }

  return (
    <div style={{ padding: "2px 6px 5px 6px", display: "flex", flexDirection: "column", gap: 5 }}>
      <Input
        ref={inputRef}
        value={draft}
        aria-label="오늘 한 일"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            void commitFree();
          } else if (e.key === "Escape") {
            // 겹친 레이어를 닫는 App 의 Esc 사슬로 넘기지 않는다.
            e.preventDefault();
            e.stopPropagation();
            setDraft("");
            onClose();
          }
        }}
        onBlur={(e) => {
          // 칩을 누르러 가는 길이면 닫지 않는다.
          if (!draft.trim() && !e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) onClose();
        }}
        placeholder={live.length ? "무엇을 했습니까 — / 로 템플릿" : "무엇을 했습니까 — Enter 로 추가"}
        style={inputStyle}
        focusStyle={focusStyle}
      />
      {shown.length > 0 && (
        <div role="list" aria-label="인라인 템플릿" style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {shown.slice(0, 8).map((t, i) => (
            <Box
              key={t.id}
              role="button"
              tabIndex={0}
              className="cf-focus cf-enter"
              title={`${t.pattern} — 눌러서 칸만 채워 기록`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setPicked(t);
                setDraft("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setPicked(t);
                }
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                height: 21,
                padding: "0 7px",
                borderRadius: 11,
                border: `1px solid ${i === 0 && query ? "#cddcf8" : "#e2ddd3"}`,
                background: i === 0 && query ? "#eef3fd" : "#fff",
                fontSize: 11,
                color: TEXT.body,
                cursor: "pointer",
                animationDelay: `${Math.min(i, 6) * 30}ms`,
                maxWidth: "100%",
              }}
              hover={{ background: "#f4f1ec", borderColor: "#d5cfc4" }}
            >
              <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.name}</span>
              <Count n={statsOf(counts, t.id, day).today} />
            </Box>
          ))}
        </div>
      )}
      {!live.length && (
        <Box
          role="button"
          tabIndex={0}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            useInline.getState().setTab("inline");
            setScreen("templates");
          }}
          style={{ fontSize: 10.5, color: TEXT.hint, cursor: "pointer", alignSelf: "flex-start" }}
          hover={{ color: BLUE }}
        >
          자주 하는 짧은 일은 인라인 템플릿으로 — 템플릿 화면에서 만들기 →
        </Box>
      )}
    </div>
  );
}

/** 문장 속 칸 입력. */
function InlineForm({ template, onBack }: { template: InlineTemplate; onBack: () => void }) {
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
    <div className="cf-enter" style={{ padding: "3px 6px 6px 6px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: BLUE, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {template.name}
        </span>
        <span style={{ fontSize: 10.5, color: TEXT.hint, whiteSpace: "nowrap" }}>
          오늘 <Count n={n} />건
        </span>
        <Box
          role="button"
          tabIndex={0}
          aria-label="템플릿 닫기"
          onClick={onBack}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onBack();
            }
          }}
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
        <span>{missing.length ? `빈 칸: ${missing.join(" · ")}` : "Enter 로 기록 · Esc 로 돌아가기"}</span>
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
