/**
 * 파일 학습 — PC 의 파일 하나(텍스트 · .eml)를 위키에 옮겨 쓴다. 업무 반영(`pipeline.ts` `ingestTask`)과 같은 순서다.
 *
 * 1. 원본 읽기(`wiki_read_file` — 메일은 머리 줄 · 본문 · 첨부 이름으로 풀린다).
 * 2. 관련 페이지 검색 · 정정 기록 · 사람이 고친 소스 페이지.
 * 3. 호출 A — 소스 페이지 + 계획(`buildFileSourcePrompt`).
 * 4. 호출 B(깊이 `full` 이고 계획에 페이지가 있을 때) — 관련 페이지 고치기(`buildIntegratePrompt`).
 * 5. `wiki_apply` 한 번(op `learn`) — 그 전에는 아무것도 쓰지 않는다. 실패 · 취소하면 위키는 그대로다.
 */
import * as api from "../api";
import { injectionFor } from "../promptPacks";
import { CANCELED, runWithRetry } from "../runOnce";
import { guessSummary, parsePageBlocks } from "./blocks";
import { correctionsBlock, relevantCorrections } from "./corrections";
import { readCorrections, type PackSource, type Route } from "./pipeline";
import {
  INTEGRATE_MAX_TOKENS,
  SOURCE_MAX_TOKENS,
  WIKI_TEMPERATURE,
  buildFileSourcePrompt,
  buildIntegratePrompt,
  buildWikiSystemPrompt,
  parsePlan,
} from "./prompts";

export interface LearnOptions {
  root: string;
  /** 원본 파일의 절대 경로. */
  path: string;
  route: Route;
  depth: "light" | "full";
  maxPages: number;
  ai: PackSource;
  signal?: AbortSignal;
  onStep?: (step: string) => void;
}

export interface LearnOutcome {
  result: api.WikiApplyResult;
  /** log.md 에도 남긴 부가 사정(잘림 · 관련 페이지 실패 …). */
  notes: string[];
  /** 원본이 길어 앞부분만 실었다. */
  truncated: boolean;
}

function canceled(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error(CANCELED);
}

export async function learnFile(o: LearnOptions): Promise<LearnOutcome> {
  const step = (s: string) => o.onStep?.(s);
  const notes: string[] = [];

  step("원본 읽는 중");
  await api.wikiInit(o.root);
  const bundle = await api.wikiReadFile(o.root, o.path);
  if (!bundle.text.trim()) throw new Error("읽을 내용이 없습니다(빈 파일이거나 글자가 없습니다)");
  if (bundle.truncated) {
    notes.push(`원본이 길어 앞 ${[...bundle.text].length.toLocaleString()}자만 학습했습니다(전체 ${bundle.chars.toLocaleString()}자)`);
  }
  const [schema, status] = await Promise.all([
    api.readTextFile(`${o.root}/Wiki/SCHEMA.md`).catch(() => ""),
    api.wikiStatus(o.root, 0),
  ]);
  const pages = status.pages;
  const title = bundle.origin.name.replace(/\.[^.]+$/, "") || bundle.origin.name;
  const query = [title, bundle.text.slice(0, 600)].join(" ");
  const related = await api.wikiSearch(o.root, query, 30).catch(() => [] as api.WikiHit[]);
  canceled(o.signal);

  const corrections = await readCorrections(o.root);
  const srcCorrections = correctionsBlock(
    relevantCorrections(corrections, [bundle.sourceStem, ...related.slice(0, 10).map((h) => h.stem)], bundle.text),
  );
  const existingSource = pages.find((p) => p.kind === "source" && p.originKey === bundle.key);
  const editedSource = existingSource?.edited
    ? (await api.wikiReadPages(o.root, [existingSource.path]).catch(() => []))[0]
    : undefined;
  canceled(o.signal);

  const base = { model: o.route.model, systemPrompt: buildWikiSystemPrompt(), temperature: WIKI_TEMPERATURE };
  const inject = injectionFor("wiki.learn", o.ai.packs, o.ai.settings);

  // ── 호출 A: 소스 페이지 + 계획 ───────────────────────────────────────────
  step("소스 페이지 쓰는 중");
  const a = await runWithRetry(
    {
      ...base,
      maxTokens: SOURCE_MAX_TOKENS,
      prompt: buildFileSourcePrompt({
        schema,
        bundle,
        related,
        pages,
        depth: o.depth,
        maxPages: o.maxPages,
        inject,
        corrections: srcCorrections,
        edited: editedSource?.content,
      }),
    },
    { signal: o.signal },
  );
  canceled(o.signal);
  if (!a.ok && !a.text.trim()) throw new Error(a.error ?? "응답이 비어 있습니다");
  const src = parsePageBlocks(a.text).get("source");
  if (!src || !src.body.trim()) {
    throw new Error(
      a.truncated
        ? "응답이 출력 길이 상한에서 잘려 소스 페이지를 받지 못했습니다 (설정에서 출력 토큰 상한을 올려 보세요)"
        : "출력 형식(<<<PAGE source>>> 블록)을 지키지 않았습니다",
    );
  }
  if (!src.complete) notes.push("소스 페이지 응답이 잘려 뒷부분이 빠졌을 수 있습니다");
  const plan = parsePlan(a.text, { maxPages: o.maxPages, light: o.depth === "light", pages });
  if (!plan && o.depth === "full") notes.push("학습 계획을 읽지 못해 소스 페이지만 썼습니다");

  const writes: api.WikiPageWrite[] = [
    {
      kind: "source",
      title,
      body: src.body,
      summary: plan?.summary || src.summary || guessSummary(src.body),
      tags: plan?.tags ?? [],
      baseHash: editedSource?.hash ?? null,
    },
  ];
  if (editedSource) notes.push("사람이 고친 소스 페이지 — 고친 내용을 유지하며 합쳤습니다");

  // ── 호출 B: 관련 페이지 ─────────────────────────────────────────────────
  const items = plan?.pages ?? [];
  if (o.depth === "full" && items.length) {
    step(`관련 페이지 ${items.length}장 고치는 중`);
    const paths = items.filter((it) => it.existing).map((it) => it.existing!.path);
    const current = paths.length ? await api.wikiReadPages(o.root, paths) : [];
    const byPath = Object.fromEntries(current.map((p) => [p.path, p]));
    canceled(o.signal);
    const b = await runWithRetry(
      {
        ...base,
        maxTokens: INTEGRATE_MAX_TOKENS,
        prompt: buildIntegratePrompt({
          schema,
          title,
          sourceStem: bundle.sourceStem,
          sourceBody: src.body,
          items,
          current: Object.fromEntries(current.map((p) => [p.path, p.content])),
          pages,
          reingest: bundle.reingest,
          inject,
          corrections: correctionsBlock(
            relevantCorrections(corrections, items.map((it) => it.existing?.stem ?? it.title), current.map((c) => c.content).join("\n")),
          ),
        }),
      },
      { signal: o.signal },
    );
    canceled(o.signal);
    if (!b.text.trim()) {
      notes.push(`관련 페이지를 고치지 못했습니다: ${b.error ?? "응답 없음"}`);
    } else {
      const blocks = parsePageBlocks(b.text);
      items.forEach((it, n) => {
        const blk = blocks.get(String(n + 1));
        if (!blk || !blk.body.trim()) {
          notes.push(`응답에 없어 쓰지 못함: ${it.title}`);
          return;
        }
        if (!blk.complete) {
          notes.push(`응답이 잘려 쓰지 못함: ${it.title}`);
          return;
        }
        const cur = it.existing ? byPath[it.existing.path] : undefined;
        writes.push({
          kind: it.type,
          title: it.title,
          body: blk.body,
          summary: blk.summary || guessSummary(blk.body),
          baseHash: cur?.hash ?? null,
        });
      });
    }
  }

  canceled(o.signal);
  step("위키에 쓰는 중");
  const result = await api.wikiApply(o.root, {
    op: "learn",
    title: bundle.origin.name,
    pages: writes,
    log: notes,
    origin: { path: bundle.origin.path, sig: bundle.sig, modified: bundle.origin.modified },
  });
  return { result, notes, truncated: bundle.truncated };
}
