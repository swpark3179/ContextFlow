import { useState } from "react";
import { BLUE, TEXT } from "../../lib/design";
import type { BucketSum, Metric } from "../../lib/report/stats";
import { EASE_OUT } from "../../lib/ui";
import { fmtMinutes } from "../../lib/worklog";

/** 유형을 나누지 않은 업무의 막대 — 뜻이 있는 색이 아니라 "아직" 이라는 회색. */
export const BAR_MUTED = "#c4beb2";

/** 축 없이 막대 위에 적는 값 — `3.5시간` 처럼 짧게. */
function short(n: number, metric: Metric): string {
  if (metric === "count") return String(n);
  return n < 60 ? `${n}분` : `${Math.round(n / 6) / 10}시간`;
}

/**
 * 추이 — 구간마다 막대 하나. 값은 하나뿐이라 색도 하나고, 막대마다 값을 적으므로 세로축을 두지 않는다.
 * 올리거나 초점을 주면 두 값(건수 · 수행시간)을 함께 보인다. 아직 오지 않은 구간은 흐린 이름만 남긴다.
 */
export function TrendChart({ data, metric, today }: { data: BucketSum[]; metric: Metric; today: string }) {
  const [at, setAt] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((b) => b[metric]));
  const H = 96;
  return (
    <div role="list" aria-label="기간 안의 추이" style={{ display: "flex", paddingTop: 20 }}>
      {data.map((b, i) => {
        const future = b.from > today;
        const n = b[metric];
        const h = n ? Math.max(3, Math.round((n / max) * H)) : 0;
        const on = at === i && !future;
        return (
          <div
            key={b.key}
            role="listitem"
            tabIndex={future ? -1 : 0}
            className="cf-focus"
            aria-label={future ? `${b.label} 아직` : `${b.label} ${b.count}건, ${fmtMinutes(b.minutes)}`}
            onMouseEnter={() => setAt(i)}
            onMouseLeave={() => setAt(null)}
            onFocus={() => setAt(i)}
            onBlur={() => setAt(null)}
            style={{ flex: "1 1 0", minWidth: 0, position: "relative", borderRadius: 4 }}
          >
            <div
              style={{
                height: H,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "flex-end",
                borderBottom: "1px solid #e0dcd4",
              }}
            >
              {n > 0 && (
                <span style={{ flex: "0 0 auto", fontSize: 11, color: TEXT.body, marginBottom: 3, whiteSpace: "nowrap" }}>
                  {short(n, metric)}
                </span>
              )}
              <div
                style={{
                  // 줄지 않게 — 값 글자에 밀려 눌리면 높은 막대들이 모두 같은 높이가 된다. 넘치는 글자는 위 여백에 선다.
                  flex: "0 0 auto",
                  width: "56%",
                  maxWidth: 24,
                  height: h,
                  borderRadius: "4px 4px 0 0",
                  background: on ? "#2f5cbb" : BLUE,
                  transition: `height var(--m-base) ${EASE_OUT}`,
                }}
              />
            </div>
            <div
              style={{
                fontSize: 11,
                color: future ? TEXT.off : TEXT.sub,
                textAlign: "center",
                marginTop: 5,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {b.label}
            </div>
            {on && (
              <div
                role="presentation"
                className="cf-fade"
                style={{
                  position: "absolute",
                  bottom: h + 44,
                  left: "50%",
                  transform: "translateX(-50%)",
                  zIndex: 5,
                  padding: "6px 9px",
                  borderRadius: 6,
                  background: "#fff",
                  border: "1px solid #d9d4ca",
                  boxShadow: "0 6px 18px rgba(35,33,30,.14)",
                  fontSize: 11.5,
                  lineHeight: 1.6,
                  whiteSpace: "nowrap",
                  pointerEvents: "none",
                }}
              >
                <div style={{ fontWeight: 600, color: TEXT.ink }}>
                  {b.count}건 · {b.minutes ? fmtMinutes(b.minutes) : "시간 기록 없음"}
                </div>
                <div style={{ color: TEXT.sub }}>{b.label}</div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** 가로 막대 — 바탕선(왼쪽)에서 자라고 끝만 둥글다. 값은 부르는 쪽이 끝에 적는다. */
export function Bar({ value, max, muted }: { value: number; max: number; muted?: boolean }) {
  return (
    <div
      aria-hidden
      style={{
        width: `${max ? (value / max) * 100 : 0}%`,
        minWidth: value ? 3 : 0,
        height: 10,
        borderRadius: "0 4px 4px 0",
        background: muted ? BAR_MUTED : BLUE,
        transition: `width var(--m-base) ${EASE_OUT}`,
      }}
    />
  );
}
