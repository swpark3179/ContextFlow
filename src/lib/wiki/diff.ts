/**
 * 줄 단위 비교 — 위키 정정안 · 이전 판을 지금 판과 견줘 보여 준다(순수 함수).
 *
 * LCS(최장 공통 부분열)로 같은 줄을 맞추고 나머지를 지움 · 더함으로 나눈다. 위키 페이지는 수백 줄이라 O(n·m) 표로
 * 충분하다(상한을 넘으면 앞뒤 같은 줄만 걷어 내고 가운데를 통째로 바뀐 것으로 본다).
 */

export type DiffOp = { kind: "same" | "del" | "add"; text: string };

const CELL_CAP = 1_500_000;

export function lineDiff(before: string, after: string): DiffOp[] {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  // 앞뒤의 같은 줄은 표 밖에서 걷어 낸다.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const out: DiffOp[] = a.slice(0, head).map((text) => ({ kind: "same", text }));

  if (midA.length * midB.length > CELL_CAP) {
    out.push(...midA.map((text) => ({ kind: "del" as const, text })), ...midB.map((text) => ({ kind: "add" as const, text })));
  } else {
    const n = midA.length;
    const m = midB.length;
    // lcs[i][j] = midA[i..] 와 midB[j..] 의 LCS 길이.
    const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i]![j] = midA[i] === midB[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ kind: "same", text: midA[i]! });
        i++;
        j++;
      } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
        out.push({ kind: "del", text: midA[i]! });
        i++;
      } else {
        out.push({ kind: "add", text: midB[j]! });
        j++;
      }
    }
    while (i < n) out.push({ kind: "del", text: midA[i++]! });
    while (j < m) out.push({ kind: "add", text: midB[j++]! });
  }
  out.push(...a.slice(a.length - tail).map((text) => ({ kind: "same" as const, text })));
  return out;
}

/** 바뀐 줄 수 — `+3 −1`. */
export function diffStats(ops: DiffOp[]): { added: number; removed: number } {
  return {
    added: ops.filter((o) => o.kind === "add").length,
    removed: ops.filter((o) => o.kind === "del").length,
  };
}

export type DiffRow = DiffOp | { kind: "gap"; hidden: number };

/** 바뀐 줄 둘레 `context` 줄만 남기고 나머지 같은 줄은 "n줄 같음" 으로 접는다. */
export function foldDiff(ops: DiffOp[], context = 2): DiffRow[] {
  const keep = ops.map(() => false);
  ops.forEach((o, i) => {
    if (o.kind === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const out: DiffRow[] = [];
  let hidden = 0;
  ops.forEach((o, i) => {
    if (keep[i]) {
      if (hidden) out.push({ kind: "gap", hidden });
      hidden = 0;
      out.push(o);
    } else hidden++;
  });
  if (hidden) out.push({ kind: "gap", hidden });
  return out;
}
