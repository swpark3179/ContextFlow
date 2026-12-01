/**
 * 렌더된 글에서 문장을 찾아 칠한다 — AI 답의 근거 문장(`wikicite`)을 위키 페이지에서 보여 줄 때 쓴다.
 *
 * DOM 을 바꾸지 않는다(React 가 그린 트리에 `<mark>` 를 끼우면 다음 렌더에서 어긋난다). 대신 CSS Custom
 * Highlight API(`CSS.highlights`, WebView2 · Chromium 105+)로 범위만 칠한다. 지원하지 않는 환경이면 칠하지 않고
 * 그 자리로 굴리기만 한다.
 */

/** 모델이 인용하면서 남기기 쉬운 마크다운 기호를 벗긴다(렌더된 글에는 없다). */
export function plainQuote(q: string): string {
  return q
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/[*_`]+/g, "")
    .replace(/^\s*(?:[-*>]|\d+[.)])\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * `root` 아래 글에서 `quote` 가 처음 나오는 범위. 여러 글 노드에 걸쳐도 찾는다(굵게 · 링크로 쪼개진 문장).
 * 그대로 없으면 앞부분(최소 8자)을 줄여 가며 찾는다 — 모델이 끝을 조금 바꿔 옮겼을 때.
 */
export function findTextRange(root: HTMLElement, quote: string): Range | null {
  const q = plainQuote(quote).toLowerCase();
  if (q.length < 4) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    nodes.push({ node: t, start: text.length });
    text += t.data;
  }
  // 공백을 하나로 접은 글과 원래 위치의 대응표.
  const map: number[] = [];
  let flat = "";
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      if (space) continue;
      space = true;
      flat += " ";
    } else {
      space = false;
      flat += c.toLowerCase();
    }
    map.push(i);
  }
  let needle = q;
  let at = flat.indexOf(needle);
  while (at < 0 && needle.length > 8) {
    needle = needle.slice(0, Math.max(8, Math.floor(needle.length * 0.7)));
    at = flat.indexOf(needle);
  }
  if (at < 0) return null;
  const from = map[at]!;
  const to = map[at + needle.length - 1]! + 1;
  const locate = (pos: number) => {
    let hit = nodes[0]!;
    for (const n of nodes) {
      if (n.start <= pos) hit = n;
      else break;
    }
    return { node: hit.node, offset: Math.min(pos - hit.start, hit.node.data.length) };
  };
  const a = locate(from);
  const b = locate(to);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  return range;
}

type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };

function registry(): HighlightRegistry | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  return css?.highlights && typeof (globalThis as { Highlight?: unknown }).Highlight === "function" ? css.highlights : null;
}

/** 범위를 이름으로 칠한다(`::highlight(name)` 스타일은 `global.css`). `null` 이면 지운다. */
export function paintRange(name: string, range: Range | null): boolean {
  const reg = registry();
  if (!reg) return false;
  if (!range) {
    reg.delete(name);
    return true;
  }
  const H = (globalThis as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight;
  reg.set(name, new H(range));
  return true;
}
