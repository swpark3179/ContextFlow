import { workOf } from "../lib/worklog";
import { useStore } from "../store/useStore";
import { useWorklog } from "../store/worklogStore";
import RegisterTodayModal, { type RegisterText } from "./RegisterTodayModal";

const TEXT: RegisterText = {
  heading: "업무 완료",
  action: "완료",
  later: "나중에 정하고 완료",
  laterTitle: "카테고리와 수행시간은 그대로 두고 완료합니다",
  emptyHint: "지금 정하지 않아도 됩니다. 오늘의 한일에서 나중에 고를 수 있습니다",
};

/**
 * 업무를 완료하기 전에 카테고리 · 수행시간을 정하는 팝업 — 업무 보드의 [오늘의 한일로 등록] 과 같은 판이다.
 *
 * 확정해야 완료가 시작된다. [취소] · Esc 면 업무는 그대로다. 확정하면 곧바로 닫는다 — 저장 · 보관이 도는 동안은
 * 상태 배지의 "보관하는 중" 이 말한다(`completing`).
 */
export default function CompleteModal() {
  const ask = useStore((s) => s.completeAsk);
  if (!ask) return null;
  return (
    <RegisterTodayModal
      key={ask.folder}
      title={ask.title}
      initial={ask.initial}
      prev={ask.prev}
      text={TEXT}
      onSave={async (draft) => {
        const st = useStore.getState();
        // 완료는 열린 업무에 한다 — 그사이 다른 업무가 열렸으면 닫기만 한다.
        if (st.activeFolder === ask.folder)
          void st.setStatus("completed", { work: workOf(draft, useWorklog.getState().categories, ask.prev) });
        return true;
      }}
      onClose={() => useStore.setState({ completeAsk: null })}
    />
  );
}
