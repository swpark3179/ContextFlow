/**
 * 업무 보드의 인라인 템플릿 카드 — 상세 입력 대화상자(`InlineDetailModal`)와 머문 툴팁(`InlineTip`).
 *
 * 카드는 칸이 빈 채로 놓이고, [상세 입력] 에서 칸 값과 상세 내용을 채워 저장하는 순간 오늘의 한일 인라인 기록이
 * 된다(그 줄 id 를 카드가 든다). 다시 열면 [상세 수정] — 같은 줄을 고친다. 저장은 `Board` 가 맡는다(`onSave`).
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as RKE } from "react";
import * as api from "../lib/api";
import type { InlineData } from "../lib/board";
import { TEXT } from "../lib/design";
import { checkValue, missingFields, parsePattern, recentValues, render, type InlineTemplate } from "../lib/inline";
import { Box, Input, TextArea } from "../lib/ui";
import { Modal } from "../modals/Modal";
import { useStore } from "../store/useStore";
import { shortDay, type InlineState } from "./BoardCards";

const BLUE = "#2f5cbb";
// 테두리는 줄여 쓰기(`border`) 하나로만 — 겉 스타일과 섞어 쓰면 React 가 다시 그릴 때 어긋난다.
const focusStyle = { border: "1px solid #3a6fd8", boxShadow: "0 0 0 3px rgba(58,111,216,.12)" };

/** 기록 상태 한 줄 — 툴팁과 대화상자의 머리가 같이 쓴다. */
export function inlineStatusLine(state: InlineState, data: InlineData, at: string | null): string {
  if (state === "ok") return `오늘의 한일 · ${shortDay(data.day)}${at ? ` ${at}` : ""}에 기록`;
  if (state === "gone") return "남긴 기록이 지워졌습니다 — 상세 입력을 저장하면 오늘 날짜로 다시 남깁니다";
  if (state === "loading") return "기록 확인 중…";
  return "기록 전 — 우클릭 → 상세 입력";
}

/**
 * 상세 입력 · 수정 — 칸마다 한 줄(고르는 칸은 고르기, 나머지는 최근 값 자동완성), 문장 미리보기, 상세 내용. 빈 칸이
 * 있으면 저장 대신 흔든다. Enter(글 칸) · Ctrl+Enter(어디서나) = 저장, Esc = 닫기.
 */
export function InlineDetailModal({
  tpl,
  data,
  state,
  onSave,
  onClose,
}: {
  tpl: InlineTemplate;
  data: InlineData;
  state: InlineState;
  /** 저장 — 성공하면 `true`(대화상자를 닫는다). */
  onSave: (vals: Record<string, string>, note: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const vault = useStore((s) => s.settings.vault);
  const { fields } = useMemo(() => parsePattern(tpl.pattern), [tpl.pattern]);
  const [vals, setVals] = useState<Record<string, string>>(() => ({ ...data.vals }));
  const [note, setNote] = useState(data.note);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const [recent, setRecent] = useState<Record<string, string[]>>({});
  useEffect(() => {
    let alive = true;
    api
      .inlineRecords(vault, tpl.id, 40)
      .then((rows) => {
        if (alive) setRecent(recentValues(rows, tpl.id));
      })
      .catch(() => {
        /* 자동완성이 없을 뿐 */
      });
    return () => {
      alive = false;
    };
  }, [vault, tpl.id]);

  const missing = missingFields(fields, vals);
  const recorded = data.entry !== null && state !== "gone";
  const dirty = note !== data.note || fields.some((f) => (vals[f.name] ?? "") !== (data.vals[f.name] ?? ""));

  const submit = async () => {
    if (busy) return;
    if (missing.length) {
      setShake((x) => x + 1);
      return;
    }
    if (recorded && !dirty) {
      onClose();
      return;
    }
    setBusy(true);
    const ok = await onSave(
      Object.fromEntries(fields.map((f) => [f.name, (vals[f.name] ?? "").trim()])),
      note.trim(),
    );
    setBusy(false);
    if (ok) onClose();
  };

  const onKey = (e: RKE, field: boolean) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Enter" && (field || e.ctrlKey || e.metaKey)) {
      // 칸에서 받았으면 판(바깥 div)이 다시 받지 않게.
      e.preventDefault();
      e.stopPropagation();
      void submit();
    }
  };

  return (
    <Modal width={460} onClose={onClose} label={`${tpl.name} 상세 입력`}>
      <div
        onKeyDown={(e) => onKey(e, false)}
        style={{ display: "flex", flexDirection: "column", gap: 12, padding: "16px 18px 14px" }}
      >
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <span aria-hidden style={{ color: BLUE, fontSize: 13 }}>
            ⚡
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: TEXT.ink }}>
              {tpl.name} · {recorded ? "상세 수정" : "상세 입력"}
            </div>
            <div style={{ fontSize: 11.5, color: state === "gone" ? TEXT.warn : TEXT.hint, marginTop: 2 }}>
              {recorded
                ? "저장하면 오늘의 한일의 같은 기록을 고칩니다(날짜 · 순서는 그대로)"
                : state === "gone"
                  ? inlineStatusLine(state, data, null)
                  : "저장하면 오늘의 한일에 한 줄로 남습니다 — i-WMS 입력 대상"}
            </div>
          </div>
        </div>

        <div
          key={shake}
          className={shake ? "cf-shake" : undefined}
          style={{ display: "grid", gridTemplateColumns: "auto 1fr", alignItems: "center", gap: "7px 10px" }}
        >
          {fields.map((f, idx) => {
            const v = vals[f.name] ?? "";
            const warn = checkValue(f, v);
            const empty = shake > 0 && missing.includes(f.name);
            const set = (next: string) => setVals((cur) => ({ ...cur, [f.name]: next }));
            const style = {
              height: 28,
              border: `1px solid ${warn || empty ? "#e0b4ab" : "#d9d4ca"}`,
              borderRadius: 5,
              padding: "0 8px",
              fontSize: 12.5,
              color: TEXT.ink,
              background: "#fff",
              outline: "none",
              minWidth: 0,
            } as const;
            const listId = `bd-inl-${tpl.id}-${idx}`;
            return (
              <FieldRow key={f.name} name={f.name} warn={warn}>
                {f.type === "choice" ? (
                  <select
                    aria-label={f.name}
                    autoFocus={idx === 0}
                    value={v}
                    onChange={(e) => set(e.target.value)}
                    onKeyDown={(e) => onKey(e, true)}
                    style={style}
                  >
                    <option value="">고르기</option>
                    {f.options.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : (
                  <>
                    <Input
                      aria-label={f.name}
                      autoFocus={idx === 0}
                      value={v}
                      placeholder={f.type === "text" ? f.name : `${f.name} (${f.type})`}
                      list={recent[f.name]?.length ? listId : undefined}
                      spellCheck={false}
                      onChange={(e) => set(e.target.value)}
                      onKeyDown={(e) => onKey(e, true)}
                      style={style}
                      focusStyle={focusStyle}
                    />
                    {recent[f.name]?.length ? (
                      <datalist id={listId}>
                        {recent[f.name]!.map((r) => (
                          <option key={r} value={r} />
                        ))}
                      </datalist>
                    ) : null}
                  </>
                )}
              </FieldRow>
            );
          })}
          {!fields.length && (
            <div style={{ gridColumn: "1 / -1", fontSize: 12, color: TEXT.hint }}>칸이 없는 템플릿입니다 — 문장 그대로 남깁니다.</div>
          )}
        </div>

        <div
          style={{
            padding: "8px 10px",
            borderRadius: 6,
            background: "#f6f8fd",
            border: "1px solid #e1e8f7",
            fontSize: 12.5,
            lineHeight: 1.5,
            color: TEXT.ink,
            wordBreak: "break-word",
          }}
        >
          <div style={{ fontSize: 10.5, color: TEXT.hint, marginBottom: 2 }}>오늘의 한일에 남을 문장</div>
          {render(tpl.pattern, vals)}
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 12, color: TEXT.body, fontWeight: 600 }}>
            상세 내용 <span style={{ fontWeight: 400, color: TEXT.hint }}>(선택 — 기록의 내용 칸)</span>
          </span>
          <TextArea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={4}
            placeholder="무엇을 · 왜 · 결과 — 나중에 툴팁과 오늘의 한일에서 다시 봅니다"
            style={{
              resize: "vertical",
              minHeight: 72,
              border: "1px solid #d9d4ca",
              borderRadius: 5,
              padding: "6px 8px",
              fontSize: 12.5,
              lineHeight: 1.55,
              color: TEXT.ink,
              fontFamily: "inherit",
              outline: "none",
            }}
            focusStyle={focusStyle}
          />
        </label>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 11, color: missing.length && shake ? TEXT.warn : TEXT.hint }}>
            {missing.length ? `빈 칸: ${missing.join(" · ")}` : "Ctrl+Enter = 저장 · Esc = 닫기"}
          </span>
          <div style={{ flex: 1 }} />
          <Btn onClick={onClose}>취소</Btn>
          <Btn primary off={busy} onClick={() => void submit()}>
            {busy ? "저장 중…" : recorded ? "고치기" : "저장 · 기록"}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

function FieldRow({ name, warn, children }: { name: string; warn: string | null; children: React.ReactNode }) {
  return (
    <>
      <span style={{ fontSize: 12, color: TEXT.body, whiteSpace: "nowrap" }}>{name}</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        {children}
        {warn && <span style={{ fontSize: 10.5, color: TEXT.warn }}>{warn} — 그래도 남길 수 있습니다</span>}
      </div>
    </>
  );
}

function Btn({ primary, off, onClick, children }: { primary?: boolean; off?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-disabled={off || undefined}
      onClick={() => {
        if (!off) onClick();
      }}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !off) {
          e.preventDefault();
          e.stopPropagation();
          onClick();
        }
      }}
      className="cf-focus"
      style={{
        height: 28,
        padding: "0 14px",
        display: "flex",
        alignItems: "center",
        borderRadius: 5,
        fontSize: 12.5,
        fontWeight: primary ? 600 : 400,
        border: primary ? "none" : "1px solid #ddd8cf",
        background: primary ? (off ? "#9db4e6" : "#3a6fd8") : "#fff",
        color: primary ? "#fff" : TEXT.body,
        cursor: off ? "default" : "pointer",
        userSelect: "none",
      }}
      hover={off ? undefined : primary ? { background: "#2f5cbb" } : { background: "#f4f1ec" }}
    >
      {children}
    </Box>
  );
}

/**
 * 인라인 카드에 머물면 뜨는 툴팁 — 템플릿 이름, 문장, 칸 값, 상세 내용, 기록 상태. 카드의 오른쪽(모자라면 왼쪽)에
 * 붙는다. 눌러지지 않는다(`pointerEvents: none`).
 */
export function InlineTip({
  rect,
  tpl,
  data,
  state,
  at,
}: {
  rect: DOMRect;
  tpl: InlineTemplate | undefined;
  data: InlineData;
  state: InlineState;
  /** 기록의 시각 `HH:MM`(알면). */
  at: string | null;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    const w = el?.offsetWidth ?? 280;
    const h = el?.offsetHeight ?? 160;
    const right = rect.right + 10;
    const x = right + w <= window.innerWidth - 8 ? right : Math.max(8, rect.left - 10 - w);
    const y = Math.max(8, Math.min(rect.top, window.innerHeight - h - 8));
    setPos({ x, y });
  }, [rect]);
  const fields = tpl ? parsePattern(tpl.pattern).fields : [];
  return (
    <div
      ref={ref}
      role="tooltip"
      style={{
        position: "fixed",
        left: pos?.x ?? -9999,
        top: pos?.y ?? -9999,
        width: 280,
        zIndex: 70,
        pointerEvents: "none",
        background: "#fff",
        border: "1px solid #d5dbe8",
        borderRadius: 7,
        boxShadow: "0 8px 24px rgba(35,33,30,.16)",
        padding: "9px 11px",
        fontSize: 12,
        color: TEXT.body,
        lineHeight: 1.5,
        animation: "cfFadeIn 120ms linear",
      }}
    >
      <div style={{ fontWeight: 600, color: BLUE, marginBottom: 3 }}>⚡ {tpl?.name ?? "없는 템플릿"}</div>
      <div style={{ color: TEXT.ink, marginBottom: 6, wordBreak: "break-word" }}>
        {tpl ? render(tpl.pattern, data.vals) : "템플릿이 지워졌습니다"}
      </div>
      {fields.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "1px 8px", fontSize: 11.5, marginBottom: 6 }}>
          {fields.map((f) => (
            <FieldValue key={f.name} name={f.name} value={data.vals[f.name] ?? ""} />
          ))}
        </div>
      )}
      {data.note.trim() && (
        <div
          style={{
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            maxHeight: 140,
            overflow: "hidden",
            fontSize: 11.5,
            color: TEXT.body,
            borderTop: "1px solid #f0ede7",
            paddingTop: 5,
            marginBottom: 6,
          }}
        >
          {data.note.trim()}
        </div>
      )}
      <div style={{ fontSize: 10.5, color: state === "ok" ? "#2f7d55" : state === "gone" ? TEXT.warn : TEXT.hint }}>
        {inlineStatusLine(state, data, at)}
        {state === "ok" && " · 우클릭 → 상세 수정"}
      </div>
    </div>
  );
}

function FieldValue({ name, value }: { name: string; value: string }) {
  return (
    <>
      <span style={{ color: TEXT.hint }}>{name}</span>
      <span style={{ color: value ? TEXT.ink : TEXT.off, wordBreak: "break-word" }}>{value || "—"}</span>
    </>
  );
}
