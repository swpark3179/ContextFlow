/**
 * 위키링크 해석 — Rust `wiki.rs` 의 `link_targets` · `stem_of` 와 같은 규칙.
 *
 * 링크 대상은 페이지의 **stem**(확장자를 뺀 파일 이름)이고 대소문자를 가리지 않는다.
 * `Wiki/` 접두사나 `topics/…` 같은 경로형도 받는다(색인 · 규약이 그렇게 쓴다).
 */
import type { WikiPageMeta } from "../api";

export interface WikiLink {
  target: string;
  label: string;
}

/** `[[대상|별칭]]` · `[[대상#제목]]` 들. 줄을 넘는 것은 링크가 아니다. */
export function extractWikiLinks(md: string): WikiLink[] {
  const out: WikiLink[] = [];
  for (const m of md.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    const [rawTarget, ...rest] = m[1]!.split("|");
    const target = (rawTarget ?? "").split(/[#^]/)[0]!.trim();
    if (!target) continue;
    out.push({ target, label: rest.join("|").trim() || target });
  }
  return out;
}

/** 제목 비교용 정규화 — `stem_of` 를 흉내 낸다(괄호 제거 · 공백 접기 · 소문자). */
export function normTitle(title: string): string {
  return title
    .replace(/[[\]]/g, " ")
    .replace(/[\\/:*?"<>|#^]/g, "-")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/** 링크 대상 → 페이지. 루트 파일(index · log · SCHEMA)과 못 찾은 대상은 `null`. */
export function resolveLink(target: string, pages: WikiPageMeta[]): WikiPageMeta | null {
  let t = target.trim().replace(/\.md$/i, "").replace(/\\/g, "/");
  t = t.replace(/^wiki\//i, "");
  const low = t.toLowerCase();
  if (low.includes("/")) {
    return pages.find((p) => p.path.replace(/\.md$/i, "").toLowerCase() === low) ?? null;
  }
  return pages.find((p) => p.stem.toLowerCase() === low) ?? null;
}

/** 제목으로 기존 페이지를 찾는다 — 계획의 "만들기" 가 사실은 "고치기" 인지 가린다. */
export function findByTitle(title: string, pages: WikiPageMeta[]): WikiPageMeta | null {
  const n = normTitle(title);
  if (!n) return null;
  return (
    pages.find((p) => p.kind !== "source" && (normTitle(p.title) === n || p.stem.toLowerCase() === n)) ??
    null
  );
}

/**
 * 이 페이지를 가리키는 페이지(역링크) — 페이지마다의 나가는 링크(`PageMeta.links`)를 뒤집는다. 색인 · 로그는
 * 페이지 목록에 없으므로 저절로 빠진다. 제목순.
 */
export function backlinks(page: WikiPageMeta, pages: WikiPageMeta[]): WikiPageMeta[] {
  return pages
    .filter((p) => p.path !== page.path && p.links.some((l) => resolveLink(l, pages)?.path === page.path))
    .sort((a, b) => a.title.localeCompare(b.title, "ko"));
}

/**
 * 관련 페이지 — 링크로 이어지지 않았지만 같은 근거 업무 · 같은 태그를 나눠 가진 페이지. 근거 업무 하나는 태그
 * 하나의 두 배로 친다(같은 일에서 나온 지식이다). 이미 링크로 오가는 페이지 · 자기 자신은 뺀다.
 */
export function relatedPages(page: WikiPageMeta, pages: WikiPageMeta[], limit = 6): WikiPageMeta[] {
  const linked = new Set<string>([
    page.path,
    ...page.links.map((l) => resolveLink(l, pages)?.path).filter((x): x is string => !!x),
    ...backlinks(page, pages).map((p) => p.path),
  ]);
  const sources = new Set(page.sources);
  if (page.taskId) sources.add(page.taskId);
  const tags = new Set(page.tags.map((t) => t.toLowerCase()));
  return pages
    .filter((p) => !linked.has(p.path))
    .map((p) => {
      const shared =
        2 * [...p.sources, ...(p.taskId ? [p.taskId] : [])].filter((s) => sources.has(s)).length +
        p.tags.filter((t) => tags.has(t.toLowerCase())).length;
      return { p, shared };
    })
    .filter((x) => x.shared > 0)
    .sort((a, b) => b.shared - a.shared || b.p.updated.localeCompare(a.p.updated))
    .slice(0, limit)
    .map((x) => x.p);
}

/**
 * 깨진 링크의 가장 가까운 페이지 — 제목 · stem 의 글자 바이그램 Dice 가 가장 높은 것(0.5 이상). 점검의
 * "링크 고치기" 제안이 쓴다.
 */
export function closestPage(target: string, pages: WikiPageMeta[]): WikiPageMeta | null {
  const grams = (s: string) => {
    const t = normTitle(s).replace(/\s+/g, "");
    const out = new Map<string, number>();
    for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) ?? 0) + 1);
    return out;
  };
  const dice = (a: Map<string, number>, b: Map<string, number>) => {
    let both = 0;
    let total = 0;
    for (const v of a.values()) total += v;
    for (const v of b.values()) total += v;
    for (const [k, v] of a) both += Math.min(v, b.get(k) ?? 0);
    return total ? (2 * both) / total : 0;
  };
  const g = grams(target);
  let best: { p: WikiPageMeta; s: number } | null = null;
  for (const p of pages) {
    const s = Math.max(dice(g, grams(p.title)), dice(g, grams(p.stem)));
    if (!best || s > best.s) best = { p, s };
  }
  return best && best.s >= 0.5 ? best.p : null;
}
