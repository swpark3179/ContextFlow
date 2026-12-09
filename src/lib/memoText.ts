/**
 * 업무 보드 메모의 굵게 — 본문에는 마크다운 `**…**` 로 남는다(Obsidian 캔버스도 같은 글을 굵게 그린다).
 *
 * * 고치는 동안(textarea)에는 `**` 가 그대로 보이고, Ctrl+B · [B] 가 고른 부분을 감싸거나 푼다(`toggleBold`).
 * * 보기에서는 `boldSegments` 로 `**…**` 만 굵게 그린다. 그 밖의 마크다운은 지금처럼 글자 그대로다.
 *
 * 메모 하나 전체의 굵게는 여기가 아니라 글자 모양(`board.ts` 의 `cfTextBold`)이 맡는다.
 */

/**
 * 글 바꾸기 한 번 — `[from, to)` 를 `insert` 로 바꾸고, 바꾼 뒤의 선택은 `[start, end)`.
 * 고치기 창은 이것을 `execCommand("insertText")` 로 적용해 웹뷰의 되돌리기(Ctrl+Z)가 그대로 듣게 한다.
 */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
  start: number;
  end: number;
}

const MARK = "**";

/** `edit` 를 적용한 글(시험 · 되돌리기 없이 쓸 때). */
export function applyEdit(text: string, e: TextEdit): string {
  return text.slice(0, e.from) + e.insert + text.slice(e.to);
}

/** 앞뒤 공백을 뺀 안쪽 범위 — `** 글**` 은 마크다운에서 굵게가 되지 않는다. */
function trimRange(text: string, a: number, b: number): [number, number] {
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return [a, b];
}

const wrapped = (s: string) => s.length >= 4 && s.startsWith(MARK) && s.endsWith(MARK);

/** 줄 하나(공백을 뺀 내용)가 `**…**` 로 감싸여 있는가. */
function lineWrapped(line: string): boolean {
  return wrapped(line.trim());
}

/** 줄 하나를 감싸거나(`on`) 푼다. 빈 줄은 그대로. 앞뒤 공백은 밖에 둔다. */
function setLine(line: string, on: boolean): string {
  const [a, b] = trimRange(line, 0, line.length);
  if (a === b) return line;
  const core = line.slice(a, b);
  const inner = wrapped(core) ? core.slice(2, -2) : core;
  return line.slice(0, a) + (on ? `${MARK}${inner}${MARK}` : inner) + line.slice(b);
}

/** 커서 자리의 낱말(공백이 아닌 글자 덩어리) 범위. 없으면 `[pos, pos]`. */
function wordAt(text: string, pos: number): [number, number] {
  let a = pos;
  let b = pos;
  while (a > 0 && !/\s/.test(text[a - 1])) a--;
  while (b < text.length && !/\s/.test(text[b])) b++;
  return [a, b];
}

/** `pos` 를 품은 `**…**` 덩어리(표시 포함) — 없으면 `null`. */
function boldSpanAt(text: string, pos: number): [number, number] | null {
  let at = 0;
  for (const [s, bold] of boldSegments(text)) {
    const len = bold ? s.length + 4 : s.length;
    if (bold && pos >= at && pos <= at + len) return [at, at + len];
    at += len;
  }
  return null;
}

/**
 * Ctrl+B — 고른 부분을 `**` 로 감싸거나, 이미 굵으면 푼다.
 *
 * * 선택이 없으면: 커서가 `**…**` 안이면 그것을 풀고, 아니면 커서 자리의 낱말을 감싼다. 낱말도 없으면 `****` 를
 *   넣고 커서를 가운데 둔다(이어서 치는 글이 굵다).
 * * 선택이 있으면: 선택이 `**…**` 이거나 바로 바깥에 `**` 가 붙어 있으면 푼다. 아니면 감싼다 — 여러 줄이면 줄마다
 *   따로 감싼다(마크다운 굵게는 문단을 넘지 못한다). 모든 줄이 이미 굵으면 모두 푼다.
 */
export function toggleBold(text: string, selStart: number, selEnd: number): TextEdit {
  let start = Math.max(0, Math.min(selStart, selEnd, text.length));
  let end = Math.max(start, Math.min(Math.max(selStart, selEnd), text.length));

  if (start === end) {
    const span = boldSpanAt(text, start);
    if (span) {
      const [a, b] = span;
      const inner = text.slice(a + 2, b - 2);
      const caret = Math.min(Math.max(start - 2, a), a + inner.length);
      return { from: a, to: b, insert: inner, start: caret, end: caret };
    }
    const [a, b] = wordAt(text, start);
    if (a === b) return { from: start, to: start, insert: MARK + MARK, start: start + 2, end: start + 2 };
    const word = text.slice(a, b);
    return { from: a, to: b, insert: `${MARK}${word}${MARK}`, start: start + 2, end: start + 2 };
  }

  // 바로 바깥에 붙은 표시 — `**[글]**` 처럼 표시 안쪽만 골랐다.
  if (text.slice(start - 2, start) === MARK && text.slice(end, end + 2) === MARK && end - start > 0) {
    const inner = text.slice(start, end);
    return { from: start - 2, to: end + 2, insert: inner, start: start - 2, end: end - 2 };
  }

  const sel = text.slice(start, end);
  const lines = sel.split("\n");
  if (lines.length === 1) {
    const [a, b] = trimRange(text, start, end);
    if (a === b) return { from: start, to: end, insert: sel, start, end };
    const core = text.slice(a, b);
    if (wrapped(core)) {
      const inner = core.slice(2, -2);
      return { from: a, to: b, insert: inner, start: a, end: a + inner.length };
    }
    return { from: a, to: b, insert: `${MARK}${core}${MARK}`, start: a, end: b + 4 };
  }

  const filled = lines.filter((l) => l.trim());
  const allOn = filled.length > 0 && filled.every(lineWrapped);
  const insert = lines.map((l) => setLine(l, !allOn)).join("\n");
  return { from: start, to: end, insert, start, end: start + insert.length };
}

/**
 * 보기용 — 글을 `[조각, 굵게?]` 로 나눈다. `**` 바로 안쪽이 공백이거나, 짝이 없거나, 빈 줄을 넘는 것은 굵게로
 * 보지 않고 글자 그대로 둔다. 굵은 조각에는 표시(`**`)가 빠져 있다.
 */
export function boldSegments(text: string): [string, boolean][] {
  const out: [string, boolean][] = [];
  const re = /\*\*(?=\S)((?:(?!\*\*)[\s\S])*?\S)\*\*/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1].includes("\n\n")) {
      // 문단을 넘는 짝 — 앞의 `**` 는 글자 그대로 두고 그 뒤부터 다시 찾는다.
      re.lastIndex = m.index + 2;
      continue;
    }
    if (m.index > last) out.push([text.slice(last, m.index), false]);
    out.push([m[1], true]);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push([text.slice(last), false]);
  return out;
}
