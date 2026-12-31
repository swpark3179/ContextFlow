import { useEffect, useRef, useState } from "react";
import WorkFields from "../components/WorkFields";
import { TEXT } from "../lib/design";
import type { DayWork, WorkDraft } from "../lib/worklog";
import { GhostButton, Modal, ModalFooter, PrimaryButton, useSubmit } from "./Modal";

export interface RegisterText {
  heading: string;
  /** 굵은 단추. */
  action: string;
  /** 미정으로 두고 이어 가는 단추와 그 설명. `edit` 에는 없다. */
  later?: string;
  laterTitle?: string;
  /** 둘 다 비어 있을 때의 안내. */
  emptyHint: string;
}

const REGISTER_TEXT: RegisterText = {
  heading: "오늘의 한일로 등록",
  action: "등록",
  later: "나중에 정하기",
  laterTitle: "카테고리와 수행시간을 미정으로 두고 등록합니다",
  emptyHint: "지금 정하지 않아도 됩니다. 오늘의 한일에서 나중에 고를 수 있습니다",
};

const EDIT_TEXT: RegisterText = {
  heading: "카테고리 · 수행시간",
  action: "저장",
  emptyHint: "비워 두고 저장하면 미정으로 돌아갑니다",
};

/**
 * 업무 보드의 [오늘의 한일로 등록] — 카테고리와 수행시간을 정하는 작은 팝업.
 *
 * 정하지 않아도 등록할 수 있다([나중에 정하기]). 그 줄은 `미정` 으로 남아 오늘의 한일이나 카드의 우클릭 메뉴에서
 * 다시 정한다. 둘 중 하나만 정해도 [등록] 된다. 이미 등록한 줄을 고칠 때(`edit`)는 [저장] 하나만 둔다.
 *
 * 업무를 완료할 때도 이 팝업을 쓴다(`CompleteModal`) — 다른 것은 글(`text`)뿐이다.
 *
 * Ctrl+Enter = 굵은 단추, 분 칸에서는 Enter 도. Esc = 닫기(등록하지 않는다).
 */
export default function RegisterTodayModal({
  title,
  body,
  initial,
  prev,
  edit = false,
  text = edit ? EDIT_TEXT : REGISTER_TEXT,
  onSave,
  onClose,
}: {
  /** 오늘의 한일에 남을 제목. */
  title: string;
  /** 함께 남을 내용(메모의 나머지 줄 등). */
  body?: string;
  /** 처음 골라 둘 값 — 업무 카테고리의 매핑 · 템플릿의 기본값 · 이미 적어 둔 값. */
  initial: WorkDraft;
  prev?: DayWork | null;
  /** 이미 등록한 줄의 카테고리 · 수행시간을 고친다. */
  edit?: boolean;
  /** 제목 · 단추 · 안내 글. 생략하면 보드의 등록(고치기)의 것. */
  text?: RegisterText;
  /** 등록 · 저장. 성공하면 `true`(팝업을 닫는다). */
  onSave: (draft: WorkDraft) => Promise<boolean>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [busy, submit] = useSubmit();
  const empty = !draft.categoryId && !draft.minutes;
  const send = (d: WorkDraft) =>
    void submit(async () => {
      if (await onSave(d)) onClose();
    });

  // 판의 빈 곳을 눌러 초점이 칸 밖에 있어도 듣는다. App 의 Esc 체인은 `defaultPrevented` 면 건너뛴다.
  const live = useRef({ send, draft, empty, busy, onClose });
  live.current = { send, draft, empty, busy, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const l = live.current;
      if (e.defaultPrevented || e.isComposing || l.busy) return;
      if (e.key === "Escape") {
        e.preventDefault();
        l.onClose();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && (edit || !l.empty)) {
        e.preventDefault();
        l.send(l.draft);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [edit]);

  return (
    <Modal width={440} panelStyle={{ scrollbarGutter: "auto" }} onClose={() => !busy && onClose()} label={text.heading}>
      <div style={{ padding: "15px 18px 16px", display: "flex", flexDirection: "column", gap: 13 }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 600, color: TEXT.ink }}>{text.heading}</div>
          <div style={{ fontSize: 12.5, color: TEXT.body, marginTop: 5, lineHeight: 1.5, wordBreak: "break-word" }}>{title}</div>
          {body?.trim() && (
            <div
              title={body}
              style={{ fontSize: 11.5, color: TEXT.hint, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {body.trim().replace(/\s*\n\s*/g, " · ")}
            </div>
          )}
        </div>
        <WorkFields
          value={draft}
          prev={prev}
          onChange={setDraft}
          onEnter={() => (edit || !empty) && send(draft)}
          onLeave={onClose}
          autoFocus
        />
        {/* 다 정하면 할 말이 없지만 자리는 지킨다 — 줄이 사라지면 판이 줄어 단추가 움직인다. */}
        <div style={{ fontSize: 11, color: TEXT.hint, lineHeight: 1.5, minHeight: 17 }}>
          {empty
            ? text.emptyHint
            : !draft.categoryId
              ? "카테고리는 미정으로 남습니다"
              : !draft.minutes
                ? "수행시간은 미정으로 남습니다"
                : ""}
        </div>
      </div>
      <ModalFooter>
        <GhostButton onClick={onClose} disabled={busy}>
          취소
        </GhostButton>
        <div style={{ flex: 1 }} />
        {!edit && (
          <GhostButton onClick={() => send({ categoryId: null, minutes: null })} disabled={busy} title={text.laterTitle}>
            {text.later}
          </GhostButton>
        )}
        <PrimaryButton onClick={() => send(draft)} disabled={!edit && empty} busy={busy} minWidth={72}>
          {text.action}
        </PrimaryButton>
      </ModalFooter>
    </Modal>
  );
}
