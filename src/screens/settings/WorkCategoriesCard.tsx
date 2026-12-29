import { useEffect, useState } from "react";
import CategoryPicker from "../../components/CategoryPicker";
import { label as cfLabel } from "../../lib/category";
import { TEXT, TOAST } from "../../lib/design";
import { Box, Collapse, Input, Notice } from "../../lib/ui";
import {
  PRICES,
  PRICE_LABEL,
  categoryGroups,
  moveCategory,
  newCategory,
  type WorkCategory,
} from "../../lib/worklog";
import { pressKeys } from "../../modals/Modal";
import { useStore } from "../../store/useStore";
import { useWorklog } from "../../store/worklogStore";
import { Btn, Chip, Field, cardStyle, headStyle, hintStyle, inputMono } from "./shared";

const text = { ...inputMono, fontFamily: "inherit", fontSize: 12.5, width: "100%", boxSizing: "border-box" } as const;
const focus = { border: "1px solid #3a6fd8", boxShadow: "0 0 0 2px #e6eefc" } as const;

/**
 * 업무량 카테고리 — 오늘의 한일 줄에 고르는 목록을 손으로 관리한다(추가 · 고치기 · 지우기 · 순서).
 *
 * 이름을 고쳐도 `id` 는 그대로라 지난 기록이 새 이름으로 따라온다. 지우면 그 카테고리를 고른 기록은 남아 있고
 * 고를 때의 이름으로 보인다. 지우기는 확인을 묻지 않고 6초 동안 되돌릴 수 있다(기록 지우기와 같은 규칙).
 */
export default function WorkCategoriesCard() {
  const { categories, loaded, error } = useWorklog();
  /** 고치는 카테고리 id. 새로 만드는 중이면 `""`. */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<WorkCategory | null>(null);
  useEffect(() => {
    void useWorklog.getState().load();
  }, []);

  const open = (c: WorkCategory | null) => {
    // 새 카테고리는 마지막 것과 같은 묶음 · 대가 구분에서 시작한다 — 여럿을 잇달아 적을 때 되풀이해 치지 않게.
    const last = categories[categories.length - 1];
    setDraft(c ?? newCategory({ group: last?.group ?? "", price: last?.price ?? "O" }));
    setEditing(c?.id ?? "");
  };
  const close = () => setEditing(null);

  const save = async (next: WorkCategory) => {
    const ok = await useWorklog
      .getState()
      .update((list) => (list.some((c) => c.id === next.id) ? list.map((c) => (c.id === next.id ? next : c)) : [...list, next]));
    if (ok) close();
  };

  const remove = async (c: WorkCategory) => {
    const at = categories.findIndex((x) => x.id === c.id);
    if (editing === c.id) close();
    if (!(await useWorklog.getState().update((list) => list.filter((x) => x.id !== c.id)))) return;
    useStore.getState().toast("카테고리를 지웠습니다", `${c.name} — 지난 기록에는 이름이 남습니다`, TOAST.muted, {
      action: {
        label: "되돌리기",
        run: () =>
          void useWorklog
            .getState()
            .update((list) => (list.some((x) => x.id === c.id) ? list : [...list.slice(0, at), c, ...list.slice(at)])),
      },
    });
  };

  const groups = categoryGroups(categories);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={cardStyle}>
        <div style={{ ...headStyle, display: "flex", alignItems: "center" }}>
          <span>업무량 카테고리</span>
          <span style={{ flex: 1 }} />
          <span style={{ fontWeight: 400, letterSpacing: 0 }}>{categories.length}개</span>
        </div>
        <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={hintStyle}>
            오늘의 한일에 적는 카테고리입니다. 업무 보드에서 등록할 때나 오늘의 한일에서 수행시간과 함께 고릅니다. 기록은 이
            PC 에만 저장합니다. 업무 리포트에서 AI 를 부를 때만 FabriX 로 나갑니다.
          </div>
          {error && <Notice tone="error">카테고리를 읽지 못했습니다 — {error}</Notice>}

          {groups.map((g) => (
            <div key={g.label}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: TEXT.body, padding: "2px 0 4px" }}>{g.label}</div>
              <div style={{ border: "1px solid #eae6de", borderRadius: 6, overflow: "hidden", scrollbarGutter: "auto" }}>
                {g.items.map((c, i) => (
                  <div key={c.id} style={{ borderTop: i ? "1px solid #f4f1ec" : "none" }}>
                    <Row
                      c={c}
                      open={editing === c.id}
                      up={i > 0}
                      down={i < g.items.length - 1}
                      // 화면의 이웃과 자리를 바꾼다 — 목록에서는 사이에 다른 묶음이 끼어 있을 수 있다.
                      onMove={(by) => void useWorklog.getState().update((list) => swap(list, c.id, g.items[i + by]?.id))}
                      onEdit={() => (editing === c.id ? close() : open(c))}
                      onRemove={() => void remove(c)}
                    />
                    <Collapse open={editing === c.id}>
                      {draft && <Editor key={c.id} initial={draft} onSave={save} onCancel={close} />}
                    </Collapse>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {loaded && !categories.length && editing !== "" && (
            <div style={{ ...hintStyle, padding: "6px 0" }}>아직 카테고리가 없습니다. 자주 하는 일의 종류를 하나씩 적어 보세요.</div>
          )}

          {editing === "" && draft ? (
            <div className="cf-enter" style={{ border: "1px solid #cddcf8", borderRadius: 6, overflow: "hidden", scrollbarGutter: "auto" }}>
              <Editor key={draft.id} initial={draft} isNew onSave={save} onCancel={close} />
            </div>
          ) : (
            <div style={{ display: "flex" }}>
              <Btn label="＋ 카테고리 추가" onClick={() => open(null)} disabled={!loaded} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function swap(list: WorkCategory[], id: string, other: string | undefined): WorkCategory[] {
  if (!other) return list;
  const by = list.findIndex((c) => c.id === other) > list.findIndex((c) => c.id === id) ? 1 : -1;
  let out = list;
  // 이웃을 지나칠 때까지 한 칸씩 — 사이에 낀 다른 묶음의 순서는 그대로 남는다.
  while (out.findIndex((c) => c.id === id) !== list.findIndex((c) => c.id === other)) {
    const next = moveCategory(out, id, by);
    if (next === out) return out;
    out = next;
  }
  return out;
}

function Row({
  c,
  open,
  up,
  down,
  onMove,
  onEdit,
  onRemove,
}: {
  c: WorkCategory;
  open: boolean;
  up: boolean;
  down: boolean;
  onMove: (by: -1 | 1) => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <div
      className="cf-reveal-host"
      style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32, padding: "0 6px 0 10px", background: open ? "#f7f5f1" : "#fff" }}
    >
      <Box
        role="button"
        tabIndex={0}
        aria-expanded={open}
        className="cf-focus"
        onClick={onEdit}
        onKeyDown={pressKeys(onEdit)}
        style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "baseline", gap: 8, cursor: "pointer", padding: "5px 0" }}
      >
        <span style={{ fontSize: 12.5, color: TEXT.ink, whiteSpace: "nowrap" }}>{c.name}</span>
        <span style={{ fontSize: 11, color: TEXT.hint, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {[c.hint, c.mapFrom.length ? `기본: ${c.mapFrom.map(cfLabel).join(", ")}` : ""].filter(Boolean).join(" · ")}
        </span>
      </Box>
      <Mini label="▲" title={`${c.name} 위로`} off={!up} onClick={() => onMove(-1)} />
      <Mini label="▼" title={`${c.name} 아래로`} off={!down} onClick={() => onMove(1)} />
      <Mini label="고치기" title={`${c.name} 고치기`} onClick={onEdit} />
      <Mini label="지우기" title={`${c.name} 지우기`} onClick={onRemove} />
    </div>
  );
}

function Mini({ label, title, off, onClick }: { label: string; title: string; off?: boolean; onClick: () => void }) {
  return (
    <Box
      role="button"
      tabIndex={off ? -1 : 0}
      aria-label={title}
      aria-disabled={off || undefined}
      title={title}
      className="cf-focus"
      onClick={() => !off && onClick()}
      onKeyDown={pressKeys(() => !off && onClick())}
      style={{
        height: 22,
        padding: "0 5px",
        display: "flex",
        alignItems: "center",
        borderRadius: 3,
        fontSize: label.length === 1 ? 9 : 11.5,
        color: off ? "#d5d0c6" : "#6a665e",
        cursor: off ? "default" : "pointer",
        whiteSpace: "nowrap",
      }}
      hover={off ? undefined : { background: "#ece8e0", color: "#23211e" }}
    >
      {label}
    </Box>
  );
}

/** 카테고리 한 개의 칸들. [저장] 을 눌러야 적힌다 — 이름이 빈 카테고리는 저장하지 않는다. */
function Editor({
  initial,
  isNew,
  onSave,
  onCancel,
}: {
  initial: WorkCategory;
  isNew?: boolean;
  onSave: (next: WorkCategory) => Promise<void>;
  onCancel: () => void;
}) {
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const set = (patch: Partial<WorkCategory>) => setD((cur) => ({ ...cur, ...patch }));
  const groups = [...new Set(useWorklog((s) => s.categories).map((c) => c.group).filter(Boolean))];
  const ok = !!d.name.trim();
  const save = async () => {
    if (!ok || busy) return;
    setBusy(true);
    await onSave({ ...d, name: d.name.trim(), group: d.group.trim(), hint: d.hint.trim() });
    setBusy(false);
  };
  const enter = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div style={{ padding: 12, background: "#f7f5f1", display: "flex", flexDirection: "column", gap: 11 }}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)", gap: 12 }}>
        <Field label="이름">
          <Input autoFocus={isNew} value={d.name} onChange={(e) => set({ name: e.target.value })} onKeyDown={enter} placeholder="데이터 추출 요청" style={text} focusStyle={focus} />
        </Field>
        <Field label="묶음 (선택)">
          <Input
            list="work-cat-groups"
            value={d.group}
            onChange={(e) => set({ group: e.target.value })}
            onKeyDown={enter}
            placeholder="운영업무"
            style={text}
            focusStyle={focus}
          />
          <datalist id="work-cat-groups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </Field>
      </div>
      <Field label="대가 구분">
        <div style={{ display: "flex", gap: 6 }}>
          {PRICES.map((p) => (
            <Chip key={p} on={d.price === p} label={PRICE_LABEL[p]} onClick={() => set({ price: p })} />
          ))}
        </div>
      </Field>
      <Field label="설명 (선택)">
        <Input value={d.hint} onChange={(e) => set({ hint: e.target.value })} onKeyDown={enter} placeholder="예: 사내 시스템 배포 · 서버 기동 · 장애 조치" style={text} focusStyle={focus} />
      </Field>
      <Field label="기본으로 고를 업무 (선택)" note="여기 적은 업무 카테고리(하위 포함)의 업무를 등록하면 이 카테고리를 먼저 골라 둡니다.">
        <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
          {d.mapFrom.map((m) => (
            <Box
              key={m}
              role="button"
              tabIndex={0}
              className="cf-focus"
              title="빼기"
              onClick={() => set({ mapFrom: d.mapFrom.filter((x) => x !== m) })}
              onKeyDown={pressKeys(() => set({ mapFrom: d.mapFrom.filter((x) => x !== m) }))}
              style={{ background: "#fff", border: "1px solid #ddd8cf", borderRadius: 4, padding: "0 7px", lineHeight: "22px", fontSize: 11.5, cursor: "pointer" }}
              hover={{ background: "#ece8e0" }}
            >
              {cfLabel(m)} ✕
            </Box>
          ))}
          {adding === null && <Btn label="＋ 업무 카테고리" onClick={() => setAdding("")} />}
        </div>
        {adding !== null && (
          <div style={{ marginTop: 6 }}>
            <CategoryPicker
              value={adding}
              autoFocus
              allowNone={false}
              onChange={setAdding}
              onCommit={(v) => {
                setAdding(null);
                if (v && !d.mapFrom.includes(v)) set({ mapFrom: [...d.mapFrom, v] });
              }}
              onCancel={() => setAdding(null)}
            />
          </div>
        )}
      </Field>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
        <Btn label="취소" onClick={onCancel} />
        <Btn label={isNew ? "추가" : "저장"} primary onClick={() => void save()} disabled={!ok} busy={busy} busyLabel="저장 중" />
      </div>
    </div>
  );
}
