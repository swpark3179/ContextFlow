/**
 * **잔상 비행** — 창 안의 무엇(요청 분석 리포트)이 창이 닫히며 보드의 카드 · 칩으로 옮겨 가는 모습.
 *
 * `document.body` 에 고정 위치 잔상 하나를 붙여 WAAPI 로 움직인다:
 *
 * 1. **접힘** — 출발 rect(리포트 영역) 크기에서 그 종류의 작은 시트 크기로 줄어든다(가운데는 그대로).
 * 2. **대기** — `work`(실제 쓰기)가 도는 동안 그 자리에서 살짝 떠 있다(위아래로 숨 쉬듯). 실패하면 잔상이 흔들리며
 *    사라지고 오류를 그대로 던진다 — 부르는 쪽이 창을 다시 편다.
 * 3. **비행** — `to()` 가 준 목표 rect 까지 위로 휘는 곡선으로 날아가며 목표 크기로 바뀐다. 목표가 없으면 제자리에서 옅어진다.
 * 4. **착지** — 목표 위에서 살짝 부풀며 스며들 듯 사라지고 `onLand`(보드가 카드를 빛낸다).
 *
 * 동작 줄이기면 잔상 없이 쓰기 → 착지만 한다. 모양은 종류마다 다르다: task = 파란 띠 카드, sub = 점선 카드, place = 리포트
 * 시트, wiki = 보라 시트, memo = 노란 메모.
 *
 * 창을 접고 펼 때(`shrinkInto` · `growFrom`)는 판 자체를 옮긴다 — 접으면 판의 사본이 진행 알약 자리로 줄어들고, 펴면 판이
 * 알약 자리에서 제 크기로 자란다.
 */
import { AI, MARK, STATUS, TEXT } from "./design";
import { EASE_OUT, reducedMotion } from "./ui";

export type FlightKind = "task" | "sub" | "place" | "wiki" | "memo";

export interface FlightOpts {
  from: DOMRect;
  kind: FlightKind;
  /** 잔상에 적는 한 줄(업무 제목 · 파일 이름). */
  label?: string;
  /** 쓰는 동안의 한 줄 — 잔상 아래에 작게. */
  note?: string;
  /** 실제 쓰기 — 잔상이 떠 있는 동안 돈다. */
  work?: () => Promise<void>;
  /** 쓰기가 끝난 뒤 목표 rect(카메라 이동 포함). `null` 이면 제자리에서 옅어진다. */
  to: () => Promise<DOMRect | null> | DOMRect | null;
  onLand?: () => void;
}

const BLUE = STATUS["in-progress"];
/** 접힌 시트의 크기 — 종류마다. */
const SIZE: Record<FlightKind, { w: number; h: number }> = {
  task: { w: 230, h: 74 },
  sub: { w: 210, h: 58 },
  place: { w: 150, h: 180 },
  wiki: { w: 150, h: 180 },
  memo: { w: 210, h: 140 },
};

const LOOK: Record<FlightKind, { bg: string; bd: string; band?: string; line: string; dash?: boolean }> = {
  task: { bg: "#fff", bd: BLUE.bd, band: BLUE.dot, line: "#dfe6f5" },
  sub: { bg: "#fbfcff", bd: BLUE.dot, line: "#dfe6f5", dash: true },
  place: { bg: "#fff", bd: AI.bd, band: AI.dot, line: AI.track },
  wiki: { bg: AI.bg, bd: AI.dot, band: AI.dot, line: AI.bd },
  memo: { bg: "#fcf8e1", bd: "#d4b83c", line: "#e6d68a" },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const done = (a: Animation) => a.finished.catch(() => undefined);

function ghostOf(kind: FlightKind, label?: string, note?: string): { el: HTMLDivElement; note: HTMLDivElement } {
  const look = LOOK[kind];
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  el.className = "cf-flight";
  Object.assign(el.style, {
    position: "fixed",
    zIndex: "90",
    pointerEvents: "none",
    boxSizing: "border-box",
    background: look.bg,
    border: `1.5px ${look.dash ? "dashed" : "solid"} ${look.bd}`,
    borderRadius: kind === "memo" ? "3px" : "8px",
    boxShadow: "0 14px 34px rgba(35,33,30,.22)",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "10px 12px",
    willChange: "left, top, width, height, opacity, transform",
  } satisfies Partial<CSSStyleDeclaration>);
  if (look.band) {
    const band = document.createElement("div");
    Object.assign(band.style, { position: "absolute", left: "0", top: "0", bottom: "0", width: "4px", background: look.band });
    el.appendChild(band);
  }
  if (label) {
    const t = document.createElement("div");
    t.textContent = label;
    Object.assign(t.style, {
      fontSize: "12.5px",
      fontWeight: "600",
      color: kind === "wiki" ? AI.fg : kind === "memo" ? MARK.ink : TEXT.ink,
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
      flex: "0 0 auto",
    });
    el.appendChild(t);
  }
  [88, 72, 94, 60, 80, 66].forEach((w) => {
    const l = document.createElement("div");
    Object.assign(l.style, { height: "5px", width: `${w}%`, borderRadius: "3px", background: look.line, flex: "0 0 auto" });
    el.appendChild(l);
  });
  const n = document.createElement("div");
  Object.assign(n.style, {
    position: "fixed",
    zIndex: "90",
    pointerEvents: "none",
    fontSize: "11.5px",
    color: AI.fg,
    background: "rgba(255,255,255,.92)",
    border: `1px solid ${AI.softBd}`,
    borderRadius: "10px",
    padding: "2px 9px",
    whiteSpace: "nowrap",
    opacity: "0",
    transform: "translateX(-50%)",
  } satisfies Partial<CSSStyleDeclaration>);
  n.textContent = note ?? "";
  return { el, note: n };
}

const box = (r: { left: number; top: number; width: number; height: number }) => ({
  left: `${r.left}px`,
  top: `${r.top}px`,
  width: `${r.width}px`,
  height: `${r.height}px`,
});

/** 잔상을 날린다 — 쓰기(`work`)가 실패하면 그 오류를 던진다. */
export async function fly(o: FlightOpts): Promise<void> {
  if (reducedMotion() || typeof Element.prototype.animate !== "function") {
    await o.work?.();
    await o.to();
    o.onLand?.();
    return;
  }
  const size = SIZE[o.kind];
  const cx = o.from.left + o.from.width / 2;
  const cy = o.from.top + o.from.height / 2;
  const folded = { left: cx - size.w / 2, top: cy - size.h / 2, width: size.w, height: size.h };
  const { el, note } = ghostOf(o.kind, o.label, o.note);
  Object.assign(el.style, box(folded));
  document.body.appendChild(el);
  document.body.appendChild(note);
  const cleanup = () => {
    el.remove();
    note.remove();
  };
  try {
    // ① 접힘 — 리포트 크기에서 시트 크기로.
    await done(
      el.animate([{ ...box(o.from), opacity: 0.6 }, { ...box(folded), opacity: 1 }], { duration: 300, easing: EASE_OUT, fill: "forwards" }),
    );
    // ② 대기 — 쓰는 동안 떠 있다.
    let bob: Animation | null = null;
    if (o.work) {
      const slow = setTimeout(() => {
        if (!o.note) return;
        Object.assign(note.style, { left: `${cx}px`, top: `${folded.top + folded.height + 10}px` });
        note.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, fill: "forwards" });
      }, 450);
      bob = el.animate([{ transform: "translateY(0)" }, { transform: "translateY(-5px)" }, { transform: "translateY(0)" }], {
        duration: 1400,
        iterations: Infinity,
        easing: "ease-in-out",
      });
      try {
        await o.work();
      } catch (e) {
        clearTimeout(slow);
        bob.cancel();
        // 실패 — 흔들리며 사라진다.
        await done(
          el.animate(
            [
              { transform: "translateX(0)", opacity: 1 },
              { transform: "translateX(-6px)", opacity: 1, offset: 0.25 },
              { transform: "translateX(6px)", opacity: 0.8, offset: 0.55 },
              { transform: "translateX(0)", opacity: 0 },
            ],
            { duration: 360, easing: "ease-out", fill: "forwards" },
          ),
        );
        throw e;
      } finally {
        clearTimeout(slow);
        note.remove();
      }
      bob.cancel();
    }
    // ③ 비행 — 목표로 휘어 날아간다.
    const target = await o.to();
    if (!target || !target.width) {
      await done(el.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.9)" }], { duration: 220, easing: EASE_OUT, fill: "forwards" }));
      o.onLand?.();
      return;
    }
    const tx = target.left + target.width / 2;
    const ty = target.top + target.height / 2;
    const dist = Math.hypot(tx - cx, ty - cy);
    const lift = Math.min(160, 40 + dist * 0.18);
    const mid = {
      left: (cx + tx) / 2 - (size.w + target.width) / 4,
      top: Math.min(cy, ty) - lift - (size.h + target.height) / 4,
      width: (size.w + target.width) / 2,
      height: (size.h + target.height) / 2,
    };
    const ms = Math.round(Math.min(820, 460 + dist * 0.35));
    await done(
      el.animate(
        [
          { ...box(folded), opacity: 1 },
          { ...box(mid), opacity: 1, offset: 0.45 },
          { ...box(target), opacity: 0.92 },
        ],
        { duration: ms, easing: "cubic-bezier(.45,0,.25,1)", fill: "forwards" },
      ),
    );
    // ④ 착지 — 살짝 부풀며 스며든다.
    o.onLand?.();
    await done(el.animate([{ opacity: 0.92, transform: "scale(1)" }, { opacity: 0, transform: "scale(1.06)" }], { duration: 220, easing: EASE_OUT, fill: "forwards" }));
  } finally {
    cleanup();
  }
}

/** `a` 를 `b` 자리로 옮기는 transform(왼쪽 위 기준). */
const toward = (a: DOMRect, b: DOMRect) =>
  `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${Math.max(0.02, b.width / a.width)}, ${Math.max(0.02, b.height / a.height)})`;

/**
 * 접기 — 판(`el`)의 사본을 지금 자리에 붙이고(판 자체는 부르는 쪽이 곧바로 숨긴다), 다음 그림에서 `to()`(진행 알약) 자리로
 * 줄어들며 옅어지게 한다.
 */
export function shrinkInto(el: HTMLElement | null | undefined, to: () => DOMRect | null | undefined) {
  if (!el || reducedMotion() || typeof Element.prototype.animate !== "function") return;
  const from = el.getBoundingClientRect();
  if (!from.width || !from.height) return;
  const ghost = el.cloneNode(true) as HTMLElement;
  ghost.setAttribute("aria-hidden", "true");
  ghost.removeAttribute("id");
  Object.assign(ghost.style, {
    position: "fixed",
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    margin: "0",
    zIndex: "90",
    pointerEvents: "none",
    animation: "none",
    transformOrigin: "0 0",
  });
  document.body.appendChild(ghost);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const r = to();
      if (!r || !r.width) {
        void done(ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" })).then(() => ghost.remove());
        return;
      }
      const a = ghost.animate(
        [
          { transform: "none", opacity: 1 },
          { transform: toward(from, r), opacity: 0.2 },
        ],
        { duration: 300, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" },
      );
      void done(a).then(() => ghost.remove());
    }),
  );
}

/** 펴기 — 판(`el`)이 `from`(진행 알약) 자리에서 제 크기로 자란다. 바탕(판의 부모)은 옅게 들어온다. */
export function growFrom(el: HTMLElement | null | undefined, from: DOMRect | null | undefined) {
  if (!el || !from || !from.width || reducedMotion() || typeof Element.prototype.animate !== "function") return;
  const to = el.getBoundingClientRect();
  if (!to.width || !to.height) return;
  el.animate([{ transform: toward(to, from), opacity: 0.3, transformOrigin: "0 0" }, { transform: "none", opacity: 1, transformOrigin: "0 0" }], {
    duration: 300,
    easing: EASE_OUT,
  });
  el.parentElement?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "linear" });
}

/** 칩 · 카드가 착지를 받아 한 번 뛴다(`cf-land`). */
export function bump(el: Element | null | undefined) {
  if (!el || reducedMotion()) return;
  el.classList.remove("cf-land");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("cf-land");
  void sleep(500).then(() => el.classList.remove("cf-land"));
}
