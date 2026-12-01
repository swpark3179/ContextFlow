/**
 * 정정 기록 — `Wiki/CORRECTIONS.md`(Rust `wiki::note_correction` 가 덧붙인다)를 읽어 프롬프트에 싣는다(순수 함수).
 *
 * 반영 · 정정이 이 목록을 보고 같은 잘못을 되살리지 않는다. 업무 원본에는 틀린 값이 그대로 남아 있을 수 있어서,
 * 다시 반영하면 바로잡은 내용이 원본대로 되돌아가기 쉽다 — 그것을 막는 장치다.
 *
 * 형식:
 * ```
 * ## [2026-12-01 14:03] [[DNS]] [[task-…]]
 * - 틀린 내용: 1.2.3.4
 * - 바른 내용: 1.2.3.5
 * - 사유: 오타
 * ```
 */

export interface CorrectionEntry {
  at: string;
  /** 고친 페이지의 이름(stem). */
  pages: string[];
  wrong: string;
  right: string;
  reason: string;
}

export function parseCorrections(md: string): CorrectionEntry[] {
  const out: CorrectionEntry[] = [];
  let cur: CorrectionEntry | null = null;
  for (const raw of md.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    const head = /^##\s*\[([^\]]+)\]\s*(.*)$/.exec(line);
    if (head) {
      if (cur) out.push(cur);
      const pages = [...head[2]!.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)].map((m) => m[1]!.trim());
      cur = { at: head[1]!.trim(), pages, wrong: "", right: "", reason: "" };
      continue;
    }
    if (!cur) continue;
    const item = /^-\s*(틀린 내용|바른 내용|사유)\s*:\s*(.*)$/.exec(line);
    if (!item) continue;
    const v = item[2]!.trim();
    if (item[1] === "틀린 내용") cur.wrong = v;
    else if (item[1] === "바른 내용") cur.right = v;
    else cur.reason = v;
  }
  if (cur) out.push(cur);
  return out.filter((e) => e.right);
}

/**
 * 이번 작업에 걸린 정정 — 고친 페이지가 겹치거나, 틀린 내용이 이번 글(원본 · 페이지 본문)에 그대로 나오는 것.
 * 최근 것부터 `cap` 개.
 */
export function relevantCorrections(
  all: CorrectionEntry[],
  stems: string[],
  text: string,
  cap = 10,
): CorrectionEntry[] {
  const want = new Set(stems.map((s) => s.toLowerCase()));
  const low = text.toLowerCase();
  return all
    .filter((e) => e.pages.some((p) => want.has(p.toLowerCase())) || (e.wrong.length >= 3 && low.includes(e.wrong.toLowerCase())))
    .slice(-cap)
    .reverse();
}

/** 프롬프트 블록 — 비었으면 빈 글. */
export function correctionsBlock(list: CorrectionEntry[]): string {
  if (!list.length) return "";
  return [
    "# 반드시 지킬 정정 (사람이 바로잡은 내용 — 원본에 옛 값이 남아 있어도 바른 내용으로 씁니다)",
    "",
    ...list.map((e) => {
      const parts = [e.wrong ? `틀린 내용: ${e.wrong}` : "", `바른 내용: ${e.right}`, e.reason ? `사유: ${e.reason}` : ""];
      return `- ${parts.filter(Boolean).join(" → ")}${e.pages.length ? ` (${e.pages.map((p) => `[[${p}]]`).join(" ")})` : ""}`;
    }),
    "",
  ].join("\n");
}
