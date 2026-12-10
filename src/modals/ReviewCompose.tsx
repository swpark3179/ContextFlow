/**
 * 요청 분석 창의 입력 — 글 칸(그림 붙여넣기)과 **첨부 경로** 목록.
 *
 * 첨부는 끌어 놓기(창이 열려 있으면 어디에 놓든 — `App.tsx` → `useReview.addPaths`) · [파일 추가] · [폴더 추가] 로 올린다.
 * 경로 하나가 줄 하나다 — 메일(.eml) · 파일 · 폴더. 같은 경로는 한 번만. 올릴 때 한 번 펼쳐(`reviewScan`) 줄에 요약을 보이고,
 * 메일은 그 자리에서 풀어(`reviewParseEml`) 본문 그림을 골라 둘 수 있다. 분석할 때는 폴더를 다시 펼친다(`collectMaterials`).
 */
import { useRef, useState } from "react";
import * as api from "../lib/api";
import { AI, DANGER, TEXT } from "../lib/design";
import { clipboardImage } from "../lib/images";
import { IMAGES_TOTAL_MAX, READ_MAX, attachmentOf, autoPick, type Attachment } from "../lib/review/collect";
import { IMAGE_MAX } from "../lib/wiki/review";
import { Box, TextArea } from "../lib/ui";
import { useStore } from "../store/useStore";
import { GhostButton, inputFocus, inputStyle, labelStyle } from "./Modal";

export const human = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const KIND_LABEL: Record<api.ReviewFileKind, string> = { text: "텍스트", eml: "메일", office: "Office", image: "그림", other: "그 밖" };
const sameKey = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** 첨부 목록의 손잡이 — 창(`ReviewModal`)이 들고 입력 · 분석이 함께 쓴다. */
export function useAttachments(o: { onDir: (dir: string) => void; onError: (msg: string) => void }) {
  const [list, setList] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(0);
  const listRef = useRef<Attachment[]>([]);
  listRef.current = list;

  const add = async (paths: string[]) => {
    const seen = new Set(listRef.current.map((a) => sameKey(a.path)));
    const fresh = [...new Set(paths.map((p) => p.replace(/\\/g, "/").replace(/\/+$/, "")))].filter((p) => p && !seen.has(sameKey(p)));
    if (!fresh.length) return;
    setBusy((n) => n + 1);
    try {
      const roots = await api.reviewScan(fresh).catch((e) => {
        o.onError(`첨부를 펼치지 못했습니다 — ${api.errMessage(e)}`);
        return [] as api.ReviewScanRoot[];
      });
      const made: Attachment[] = [];
      for (const path of fresh) {
        const root = roots.find((r) => sameKey(r.path) === sameKey(path));
        const a = attachmentOf(path, !!root?.isDir);
        if (!root || root.missing) {
          made.push({ ...a, error: "경로를 찾지 못했습니다" });
          continue;
        }
        if (a.kind === "eml") {
          try {
            const mail = await api.reviewParseEml(path);
            o.onDir(mail.dir);
            made.push({ ...a, scan: root, mail, picked: autoPick(mail.images) });
          } catch (e) {
            made.push({ ...a, scan: root, error: `메일로 읽히지 않습니다 — ${api.errMessage(e)}` });
          }
          continue;
        }
        made.push({ ...a, scan: root });
      }
      setList((cur) => {
        const have = new Set(cur.map((x) => sameKey(x.path)));
        return [...cur, ...made.filter((m) => !have.has(sameKey(m.path)))];
      });
    } finally {
      setBusy((n) => n - 1);
    }
  };

  const remove = (path: string) => setList((cur) => cur.filter((a) => a.path !== path));
  const togglePick = (path: string, img: string) =>
    setList((cur) =>
      cur.map((a) => {
        if (a.path !== path || !a.mail) return a;
        const on = new Set(a.picked ?? []);
        if (on.has(img)) on.delete(img);
        else if (on.size < IMAGE_MAX) on.add(img);
        return { ...a, picked: a.mail.images.filter((i) => on.has(i.path)).map((i) => i.path) };
      }),
    );
  return { list, busy: busy > 0, add, remove, togglePick };
}
export type Attachments = ReturnType<typeof useAttachments>;

/** 첨부 줄의 요약 한 줄. */
export function attachmentSummary(a: Attachment): string {
  if (a.error) return a.error;
  if (a.kind === "eml" && a.mail) {
    const m = a.mail;
    return [
      "메일",
      m.from && `보낸 사람 ${m.from}`,
      m.date,
      m.images.length ? `그림 ${a.picked?.length ?? 0}/${m.images.length}장 분석` : "",
      m.attachments.length ? `메일 첨부 ${m.attachments.length}(이름만)` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const files = a.scan?.files ?? [];
  if (a.kind === "file") {
    const f = files[0];
    if (!f) return "파일";
    return `${KIND_LABEL[f.kind]} · ${human(f.size)}${f.kind === "other" ? " — 읽지 못하는 형식이면 사유를 붙여 건너뜁니다" : ""}`;
  }
  if (!files.length) return "폴더 · 읽을 파일이 없습니다";
  const by = new Map<api.ReviewFileKind, number>();
  for (const f of files) by.set(f.kind, (by.get(f.kind) ?? 0) + 1);
  const parts = (["text", "eml", "office", "image", "other"] as const).filter((k) => by.get(k)).map((k) => `${KIND_LABEL[k]} ${by.get(k)}`);
  const over = files.length > READ_MAX ? ` · 앞 ${READ_MAX}개만 읽습니다` : a.scan?.truncated ? " · 목록이 잘렸습니다" : "";
  return `폴더 · 파일 ${files.length}개 — ${parts.join(" · ")}${over}`;
}

/** 줄 머리의 작은 도형 — 애니메이션(`FlowAnim`)과 같은 모양. */
export function KindIcon({ kind, color = TEXT.sub }: { kind: "text" | "eml" | "folder" | "file" | "image"; color?: string }) {
  const p = { fill: "none", stroke: color, strokeWidth: 1.4, strokeLinejoin: "round" as const };
  return (
    <svg width={16} height={16} viewBox="-9 -9 18 18" aria-hidden style={{ flex: "0 0 auto" }}>
      {kind === "text" && <circle r={7} {...p} />}
      {kind === "eml" && (
        <>
          <rect x={-8} y={-5.5} width={16} height={11} rx={1.5} {...p} />
          <path d="M-7.5 -4.8 0 1 7.5 -4.8" {...p} />
        </>
      )}
      {kind === "folder" && <path d="M-8 -6h5.5l2 2h8.5v10h-16z" {...p} />}
      {kind === "image" && (
        <>
          <rect x={-8} y={-6} width={16} height={12} rx={1.5} {...p} />
          <path d="M-7.5 5 -2.5 -0.5 1 2.8 3.4 0.8 7.5 5" {...p} />
        </>
      )}
      {kind === "file" && (
        <>
          <path d="M-6 -8h8l4 4v12h-12z" {...p} />
          <path d="M2 -8v4h4" {...p} />
        </>
      )}
    </svg>
  );
}

const iconKind = (a: Attachment) => (a.kind === "file" && a.scan?.files[0]?.kind === "image" ? "image" : a.kind);

export default function ReviewCompose(props: {
  text: string;
  setText: (t: string) => void;
  pasted: api.ReviewImageFile[];
  pastePicked: Set<string>;
  onPasteImage: (img: { bytes: Uint8Array; ext: string; mime: string }) => void;
  togglePaste: (path: string) => void;
  att: Attachments;
  imageSrc: (path: string) => string;
  onError: (msg: string) => void;
}) {
  const dragOver = useStore((s) => s.dragOver);
  const [open, setOpen] = useState<string | null>(null);
  const { att } = props;

  const onPaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const img = clipboardImage(e.clipboardData);
    if (!img) return;
    e.preventDefault();
    props.onPasteImage({ bytes: new Uint8Array(await img.file.arrayBuffer()), ext: img.ext, mime: img.file.type });
  };

  const pick = async (directory: boolean) => {
    const { open: dialog } = await import("@tauri-apps/plugin-dialog");
    const got = await dialog({ multiple: true, directory, title: directory ? "분석할 폴더" : "분석할 파일 · 메일" });
    const list = Array.isArray(got) ? got : typeof got === "string" ? [got] : [];
    if (list.length) void att.add(list);
  };

  const imagesChosen = props.pastePicked.size + att.list.reduce((n, a) => n + (a.picked?.length ?? 0), 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div>
        <div style={labelStyle}>요청 내용 {att.list.length ? <span style={{ fontWeight: 400 }}>— 첨부가 있으면 비워도 됩니다</span> : null}</div>
        <TextArea
          value={props.text}
          onChange={(e) => props.setText(e.target.value)}
          onPaste={(e) => void onPaste(e)}
          placeholder="받은 요청을 붙여넣거나 적으세요. 스크린샷도 붙여넣을 수 있습니다(Ctrl+V)."
          style={{ ...inputStyle, height: 150, padding: "8px 9px", lineHeight: 1.6, resize: "vertical" }}
          focusStyle={inputFocus}
        />
        {props.pasted.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
            {props.pasted.map((img) => (
              <Thumb
                key={img.path}
                img={img}
                on={props.pastePicked.has(img.path)}
                src={props.imageSrc(img.path)}
                onClick={() => props.togglePaste(img.path)}
              />
            ))}
          </div>
        )}
      </div>

      {/* ── 첨부 ─────────────────────────────────────────────── */}
      <div>
        <div style={{ ...labelStyle, display: "flex", gap: 8, alignItems: "center" }}>
          <span>첨부</span>
          <span style={{ fontWeight: 400 }}>
            {att.list.length ? `${att.list.length}개 · 위에서부터 차례로 분석합니다` : "메일 · 파일 · 폴더를 여러 개 올릴 수 있습니다"}
          </span>
        </div>
        <div
          style={{
            border: `1px dashed ${dragOver ? "#3a6fd8" : "#ddd8cf"}`,
            background: dragOver ? "#eef3fd" : "#fcfbf9",
            borderRadius: 7,
            padding: att.list.length ? 6 : "14px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 4,
            transition: "background .15s, border-color .15s",
          }}
        >
          {att.list.map((a, i) => {
            const expanded = open === a.path && !!a.mail;
            return (
              <div key={a.path} style={{ background: "#fff", border: "1px solid #ece8e0", borderRadius: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 8px" }}>
                  <span style={{ fontSize: 10.5, color: TEXT.hint, fontFamily: "'Roboto Mono',monospace", width: 14, textAlign: "right" }}>{i + 1}</span>
                  <KindIcon kind={iconKind(a)} color={a.error ? DANGER.solid : a.kind === "eml" ? AI.fg : TEXT.sub} />
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
                    <div style={{ fontSize: 12.5, color: TEXT.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={a.path}>
                      {a.kind === "eml" && a.mail?.subject ? a.mail.subject : a.name}
                      {a.kind === "folder" ? "/" : ""}
                    </div>
                    <div
                      style={{ fontSize: 11, color: a.error ? DANGER.fg : TEXT.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                      title={`${attachmentSummary(a)}\n${a.path}`}
                    >
                      {attachmentSummary(a)}
                    </div>
                  </div>
                  {a.mail && (
                    <Box
                      role="button"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : a.path)}
                      style={{ fontSize: 11, color: "#2f5cbb", cursor: "pointer", padding: "2px 4px" }}
                    >
                      {expanded ? "접기" : a.mail.images.length ? "본문 · 그림" : "본문"}
                    </Box>
                  )}
                  <Box
                    role="button"
                    title="첨부에서 뺀다(파일은 그대로)"
                    onClick={() => att.remove(a.path)}
                    style={{ fontSize: 14, lineHeight: 1, color: TEXT.sub, cursor: "pointer", padding: "2px 5px", borderRadius: 4 }}
                    hover={{ background: "#f4f1ec", color: DANGER.fg }}
                  >
                    ×
                  </Box>
                </div>
                {expanded && a.mail && (
                  <div style={{ padding: "0 10px 10px 38px", display: "flex", flexDirection: "column", gap: 8 }}>
                    <div
                      style={{
                        fontSize: 12,
                        lineHeight: 1.6,
                        color: TEXT.body,
                        whiteSpace: "pre-wrap",
                        maxHeight: 160,
                        overflow: "auto",
                        background: "#faf9f6",
                        borderRadius: 5,
                        padding: "7px 9px",
                      }}
                    >
                      {a.mail.text || "(본문 없음)"}
                    </div>
                    {a.mail.images.length > 0 && (
                      <>
                        <div style={{ fontSize: 11, color: TEXT.sub }}>
                          그림 — 체크한 것만 분석합니다 · {a.picked?.length ?? 0}/{a.mail.images.length} · 메일당 최대 {IMAGE_MAX}장
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          {a.mail.images.map((img) => {
                            const on = !!a.picked?.includes(img.path);
                            const full = !on && (a.picked?.length ?? 0) >= IMAGE_MAX;
                            return (
                              <Thumb
                                key={img.path}
                                img={img}
                                on={on}
                                off={full}
                                src={props.imageSrc(img.path)}
                                onClick={() => !full && att.togglePick(a.path, img.path)}
                              />
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: att.list.length ? "flex-start" : "center", padding: att.list.length ? "4px 2px 2px" : 0 }}>
            <span style={{ fontSize: 11.5, color: dragOver ? "#2f5cbb" : TEXT.hint }}>
              {att.busy ? "첨부 읽는 중…" : dragOver ? "놓으면 첨부로 올립니다" : "여기(창 어디든)에 끌어 놓거나"}
            </span>
            <GhostButton onClick={() => void pick(false)}>파일 추가</GhostButton>
            <GhostButton onClick={() => void pick(true)}>폴더 추가</GhostButton>
          </div>
        </div>
        <div style={{ fontSize: 11, color: TEXT.hint, marginTop: 6, lineHeight: 1.55 }}>
          읽는 형식: 텍스트 · 메일(.eml) · Word · Excel · PowerPoint · 한글(.hwpx) · 그림(이미지 분석). PDF · 구형 바이너리 · DRM 으로 암호화된
          파일은 사유를 붙여 건너뜁니다. 그림은 한 번에 {IMAGES_TOTAL_MAX}장까지{imagesChosen ? ` — 지금 고른 그림 ${imagesChosen}장` : ""}.
        </div>
      </div>
    </div>
  );
}

function Thumb({ img, on, off, src, onClick }: { img: api.ReviewImageFile; on: boolean; off?: boolean; src: string; onClick: () => void }) {
  return (
    <Box
      role="checkbox"
      aria-checked={on}
      title={`${img.name} · ${human(img.size)}${img.inline ? " · 본문" : " · 첨부"}`}
      onClick={onClick}
      style={{
        width: 104,
        borderRadius: 6,
        border: `2px solid ${on ? "#3a6fd8" : "#ece8e0"}`,
        overflow: "hidden",
        cursor: off ? "not-allowed" : "pointer",
        opacity: off ? 0.5 : 1,
        background: "#f6f4f0",
      }}
    >
      <img src={src} alt="" style={{ display: "block", width: "100%", height: 66, objectFit: "cover" }} />
      <div style={{ fontSize: 10.5, padding: "3px 5px", color: on ? "#2f5cbb" : TEXT.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {on ? "✓ " : ""}
        {img.name}
      </div>
    </Box>
  );
}
