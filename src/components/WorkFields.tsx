import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { TEXT } from "../lib/design";
import { Box, Input } from "../lib/ui";
import {
  MAX_MINUTES,
  PRICE_LABEL,
  categoryGroups,
  fmtMinutes,
  type DayWork,
  type WorkDraft,
} from "../lib/worklog";
import { pressKeys } from "../modals/Modal";
import { useWorklog } from "../store/worklogStore";

/** 자주 쓰는 수행시간(분). */
const QUICK = [30, 60, 120, 240];

const box: CSSProperties = {
  height: 28,
  border: "1px solid #ddd8cf",
  borderRadius: 5,
  padding: "0 8px",
  fontSize: 12.5,
  outline: "none",
  background: "#fff",
  color: TEXT.ink,
  boxSizing: "border-box",
};

// 테두리는 줄여 쓰기(`border`) 하나로만 — `borderColor` 와 섞으면 초점이 떠날 때 테두리 색이 풀린다.
const focus: CSSProperties = { border: "1px solid #3a6fd8", boxShadow: "0 0 0 2px #e6eefc" };

const name: CSSProperties = { fontSize: 12, color: TEXT.body, whiteSpace: "nowrap" };

/**
 * 카테고리 · 수행시간 두 칸 — 업무 보드의 등록 팝업, 인라인 카드의 상세 입력, 오늘의 한일 팝업이 함께 쓴다.
 *
 * 둘 다 비워 둘 수 있다(미정 — 나중에 오늘의 한일에서 정한다). `onChange` 는 값이 바뀔 때마다 부르고, `onCommit` 은
 * 다 고른 순간에만 부른다 — 목록에서 골랐을 때, 시간 단추를 눌렀을 때, 분 칸을 떠나거나 Enter 를 눌렀을 때. 바로
 * 저장하는 쪽(오늘의 한일)이 `onCommit` 을 쓴다.
 */
export default function WorkFields({
  value,
  prev,
  onChange,
  onCommit,
  onEnter,
  onLeave,
  autoFocus,
}: {
  value: WorkDraft;
  /** 저장돼 있는 값 — 지워진 카테고리를 고른 줄이면 그 이름을 목록에 남겨 보인다. */
  prev?: DayWork | null;
  onChange: (next: WorkDraft) => void;
  onCommit?: (next: WorkDraft) => void;
  /** 분 칸의 Enter — 팝업의 굵은 단추. */
  onEnter?: () => void;
  /** 설정으로 가려고 이 화면을 떠난다 — 대화상자가 스스로 닫는다. */
  onLeave?: () => void;
  autoFocus?: boolean;
}) {
  const categories = useWorklog((s) => s.categories);
  const loaded = useWorklog((s) => s.loaded);
  const error = useWorklog((s) => s.error);
  useEffect(() => {
    void useWorklog.getState().load();
  }, []);
  const groups = useMemo(() => categoryGroups(categories), [categories]);
  const picked = categories.find((c) => c.id === value.categoryId);
  const none = loaded && !categories.length;
  const lost = value.categoryId && !picked && prev?.categoryId === value.categoryId ? prev : null;

  /** 분 칸에 친 글자. 값이 밖에서 바뀌면(시간 단추 · 되돌림) 따라간다. */
  const [text, setText] = useState(value.minutes ? String(value.minutes) : "");
  useEffect(() => {
    setText((cur) => ((Number(cur) || null) === value.minutes ? cur : value.minutes ? String(value.minutes) : ""));
  }, [value.minutes]);

  const put = (next: WorkDraft, done: boolean) => {
    onChange(next);
    if (done) onCommit?.(next);
  };
  const typed = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 4);
    const n = Math.min(MAX_MINUTES, Number(digits) || 0);
    setText(digits ? String(n) : "");
    put({ ...value, minutes: n || null }, false);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    onCommit?.(value);
    onEnter?.();
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", alignItems: "center", gap: "8px 10px" }}>
      <span style={name}>카테고리</span>
      <div style={{ minWidth: 0 }}>
        {none && !lost ? (
          <div style={{ fontSize: 12, color: TEXT.sub, lineHeight: 1.6 }}>
            아직 만든 카테고리가 없습니다.{" "}
            <Box
              role="button"
              tabIndex={0}
              onClick={() => {
                onLeave?.();
                useWorklog.getState().openSettings();
              }}
              onKeyDown={pressKeys(() => {
                onLeave?.();
                useWorklog.getState().openSettings();
              })}
              className="cf-focus"
              style={{ display: "inline", color: "#2f5cbb", cursor: "pointer" }}
              hover={{ textDecoration: "underline" }}
            >
              설정에서 만들기
            </Box>
          </div>
        ) : (
          <select
            aria-label="업무량 카테고리"
            autoFocus={autoFocus}
            value={value.categoryId ?? ""}
            onChange={(e) => put({ ...value, categoryId: e.target.value || null }, true)}
            style={{ ...box, width: "100%", padding: "0 6px", cursor: "pointer", color: value.categoryId ? TEXT.ink : TEXT.sub }}
          >
            <option value="">미정 — 나중에 고르기</option>
            {lost && <option value={lost.categoryId!}>{lost.categoryName || "이름 없음"} (지워진 카테고리)</option>}
            {groups.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </div>
      {error ? (
        <>
          <span />
          <span style={{ fontSize: 11, color: TEXT.warn, lineHeight: 1.5 }}>카테고리를 읽지 못했습니다 — {error}</span>
        </>
      ) : picked ? (
        <>
          <span />
          <span style={{ fontSize: 11, color: TEXT.hint, lineHeight: 1.5, marginTop: -4 }}>
            {PRICE_LABEL[picked.price]}
            {picked.hint && ` · ${picked.hint}`}
          </span>
        </>
      ) : null}

      <span style={name}>수행시간</span>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <Input
          aria-label="수행시간(분)"
          autoFocus={autoFocus && none && !lost}
          inputMode="numeric"
          value={text}
          placeholder="미정"
          onChange={(e) => typed(e.target.value)}
          onBlur={() => onCommit?.(value)}
          onKeyDown={onKey}
          style={{ ...box, width: 62, textAlign: "right", fontFamily: "'Roboto Mono',monospace", fontSize: 12 }}
          focusStyle={focus}
        />
        <span style={{ fontSize: 12, color: TEXT.sub }}>분</span>
        {QUICK.map((n) => {
          const on = value.minutes === n;
          const press = () => put({ ...value, minutes: on ? null : n }, true);
          return (
            <Box
              key={n}
              role="button"
              aria-pressed={on}
              tabIndex={0}
              className="cf-focus"
              // 분 칸의 초점을 빼앗지 않는다 — 빼앗으면 떠나는 저장과 누른 저장이 겹친다.
              onMouseDown={(e) => e.preventDefault()}
              onClick={press}
              onKeyDown={pressKeys(press)}
              style={{
                height: 24,
                padding: "0 9px",
                display: "flex",
                alignItems: "center",
                borderRadius: 4,
                fontSize: 11.5,
                cursor: "pointer",
                whiteSpace: "nowrap",
                border: `1px solid ${on ? "#cddcf8" : "#ddd8cf"}`,
                background: on ? "#eef3fd" : "#fff",
                color: on ? "#2f5cbb" : "#6a665e",
                fontWeight: on ? 600 : 400,
              }}
              hover={on ? undefined : { background: "#f2efe9" }}
            >
              {fmtMinutes(n)}
            </Box>
          );
        })}
        {!!value.minutes && value.minutes >= 60 && !QUICK.includes(value.minutes) && (
          <span style={{ fontSize: 11.5, color: TEXT.hint }}>{fmtMinutes(value.minutes)}</span>
        )}
      </div>
    </div>
  );
}
