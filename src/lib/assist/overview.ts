import { composeDiscardBody } from "../daylog";
import { splitFrontmatter } from "../markdown";

/** 개요 상한. 길면 AI 가 판단할 신호가 묻힌다. */
export const OVERVIEW_CAP = 600;
const RUN_LOG_HEADING = "## 실행 이력 (Run Log)";

/**
 * `index.md` → 개요(앞 `cap` 자) — AI 에게 업무가 무엇인지 알리는 재료. 앱이 만든 `## 개요` 머리말과 Run Log 절은
 * 빼고, 코드 블록은 `(코드 생략)` 으로 접는다 — 설정 파일 · SQL 은 잡음이고 상한만 먹는다.
 */
export function overviewOf(indexText: string, cap = OVERVIEW_CAP): string {
  const { body } = splitFrontmatter(indexText);
  const cut = body.indexOf(RUN_LOG_HEADING);
  const main = composeDiscardBody("", cut >= 0 ? body.slice(0, cut) : body);
  const text = main
    .replace(/```[\s\S]*?(```|$)/g, "(코드 생략)")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > cap ? `${text.slice(0, cap)}…` : text;
}
