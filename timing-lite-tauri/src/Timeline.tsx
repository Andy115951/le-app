import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ActivityEntry } from "./activity";
import { Icon } from "./Icon";

type Translate = (key: string) => string;
type Page = { rows: ActivityEntry[]; total: number; page: number; earliest_day: string | null };
type Snapshot = { id: number; project: string | null; tag: string | null; note: string | null; revision: number };
type Field = "project" | "tag" | "note";
type Props = {
  active: boolean;
  today: string;
  locale: "zh" | "en";
  detailed: boolean;
  t: Translate;
  contextPrimary: (row: ActivityEntry) => string;
  contextMeta: (row: ActivityEntry, t: Translate) => string[];
  activityType: (type: string | null, t: Translate) => string;
  formatDate: (value: string) => string;
  formatDuration: (seconds: number) => string;
};

const fields: Field[] = ["project", "tag", "note"];
const emptyDraft = { project: "", tag: "", note: "" };

export function Timeline({ active, today, locale, detailed, t, contextPrimary, contextMeta, activityType, formatDate, formatDuration }: Props) {
  const copy = locale === "zh" ? {
    date: "日期", select: "选择", finished: "只能修改已结束的活动", note: "备注",
    selection: (n: number) => `已选 ${n} 条`, selectPage: "选择本页已结束活动", selectRow: (name: string) => `选择活动：${name}`,
    edit: "修正所选", undo: "撤销上次修改", apply: "保存修正", cancel: "取消",
    hint: "只更新勾选的字段。留空会清除该字段；多条记录会写入相同的值。",
    update: (name: string) => `修改${name}`, saved: "已保存修正。", undone: "已撤销修改。", manual: "手工分类",
    unavailable: "该日期早于目前可查看的活动明细。", dayHint: "跨天活动会出现在相交的日期中，列表展示原始片段时长。",
    retry: "重试", loadError: "暂时无法加载活动。", editError: "未能保存修正，请刷新后重试。", undoError: "未能撤销，记录可能已变更或归档。"
  } : {
    date: "Date", select: "Select", finished: "Only finished activities can be edited", note: "Note",
    selection: (n: number) => `${n} selected`, selectPage: "Select finished activities on this page", selectRow: (name: string) => `Select activity: ${name}`,
    edit: "Edit selection", undo: "Undo last edit", apply: "Save changes", cancel: "Cancel",
    hint: "Only checked fields change. Leave a field blank to clear it. Selected activities receive the same values.",
    update: (name: string) => `Update ${name}`, saved: "Changes saved.", undone: "Changes undone.", manual: "Manual classification",
    unavailable: "This date precedes the activity details currently available.", dayHint: "Activities spanning midnight appear on each overlapping date. Durations are for the full activity.",
    retry: "Retry", loadError: "Could not load activities.", editError: "Could not save changes. Refresh and try again.", undoError: "Could not undo. An activity may have changed or been archived."
  };
  const [day, setDay] = useState(today);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [result, setResult] = useState<{ key: string; data: Page }>();
  const [selected, setSelected] = useState<number[]>([]);
  const [editing, setEditing] = useState(false);
  const [enabledFields, setEnabledFields] = useState<Field[]>([]);
  const [draft, setDraft] = useState(emptyDraft);
  const [undo, setUndo] = useState<Snapshot[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<"saved" | "undone" | "editError" | "undoError">();
  const [loadFailure, setLoadFailure] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const selectPage = useRef<HTMLInputElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const statusMessage = useRef<HTMLParagraphElement>(null);
  const key = JSON.stringify([day, search, page, pageSize]);
  const data = result?.key === key ? result.data : undefined;
  const rows = data?.rows ?? [];
  const finished = rows.filter((row) => row.ended_at !== null);
  const available = new Set(finished.map((row) => row.id));
  const selectedIds = selected.filter((id) => available.has(id));
  const allSelected = finished.length > 0 && selectedIds.length === finished.length;
  const partlySelected = selectedIds.length > 0 && !allSelected;

  useEffect(() => {
    if (selectPage.current) selectPage.current.indeterminate = partlySelected;
  }, [partlySelected]);

  useEffect(() => {
    if (editing) firstField.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (active && (feedback === "saved" || feedback === "undone")) statusMessage.current?.focus();
  }, [active, feedback]);

  useEffect(() => {
    if (!active || busy || editing || selected.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        if (document.hidden) return;
        const next = await invoke<Page>("timeline_page", { day, query: search, page, pageSize });
        if (!cancelled) {
          setResult({ key, data: next });
          setLoadFailure(undefined);
          if (next.page !== page) {
            setPage(next.page);
            setSelected([]);
          }
        }
      } catch {
        if (!cancelled) setLoadFailure(key);
      } finally {
        if (!cancelled) timer = setTimeout(load, 5000);
      }
    }
    timer = setTimeout(load, 180);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active, busy, editing, day, search, page, pageSize, key, refresh, selected.length]);

  function resetSelection() {
    setSelected([]);
    setEditing(false);
    setFeedback(undefined);
  }

  function startEdit() {
    const row = selectedIds.length === 1 ? rows.find((item) => item.id === selectedIds[0]) : undefined;
    setDraft({ project: row?.project ?? "", tag: row?.tag ?? "", note: row?.note ?? "" });
    setEnabledFields([]);
    setEditing(true);
    setFeedback(undefined);
  }

  async function save() {
    if (busy || !enabledFields.length || !selectedIds.length) return;
    setBusy(true);
    try {
      const snapshots = await invoke<Snapshot[]>("edit_timeline", {
        ids: selectedIds, patch: Object.fromEntries(enabledFields.map((field) => [field, draft[field]]))
      });
      setUndo(snapshots);
      resetSelection();
      setResult(undefined);
      setFeedback("saved");
      setRefresh((value) => value + 1);
    } catch {
      setFeedback("editError");
    } finally {
      setBusy(false);
    }
  }

  async function undoEdit() {
    if (busy || !undo.length) return;
    setBusy(true);
    try {
      await invoke("undo_timeline", { snapshots: undo });
      setUndo([]);
      resetSelection();
      setResult(undefined);
      setFeedback("undone");
      setRefresh((value) => value + 1);
    } catch {
      setFeedback("undoError");
    } finally {
      setBusy(false);
    }
  }

  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const locked = editing || busy;
  const unavailable = Boolean(data?.earliest_day && day < data.earliest_day);

  return (
    <section className="panel timeline-workspace" aria-label={t("timeline")}>
      <div className="timeline-filters">
        <label>{copy.date}<input type="date" value={day} max={today} disabled={locked} onChange={(event) => {
          if (!event.target.value || event.target.value > today) return;
          setDay(event.target.value); setPage(1); resetSelection();
        }} /></label>
        <label>{t("listSearch")}<input type="search" value={search} maxLength={200} disabled={locked}
          onChange={(event) => { setSearch(event.target.value); setPage(1); resetSelection(); }} /></label>
      </div>

      <div className="timeline-actions">
        <span>{selectedIds.length ? copy.selection(selectedIds.length) : copy.finished}</span>
        <button type="button" className="btn btn-primary" ref={editButton} disabled={!selectedIds.length || locked} onClick={startEdit}>{copy.edit}</button>
        <button type="button" className="btn" disabled={!undo.length || locked} onClick={() => void undoEdit()}>{copy.undo}</button>
      </div>

      {editing && <form className="timeline-edit" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <p>{copy.hint}</p>
        <div className="timeline-edit-fields">
          {fields.map((field) => {
            const name = field === "note" ? copy.note : t(field);
            const enabled = enabledFields.includes(field);
            const control = { value: draft[field], disabled: !enabled || busy, maxLength: field === "note" ? 1000 : 120,
              "aria-label": name, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                setDraft({ ...draft, [field]: event.target.value }) };
            return <div key={field}>
              <label><input type="checkbox" ref={field === "project" ? firstField : undefined} checked={enabled} disabled={busy} onChange={(event) => {
                setEnabledFields(event.target.checked ? [...enabledFields, field] : enabledFields.filter((value) => value !== field));
              }} />{copy.update(name)}</label>
              {field === "note" ? <textarea {...control} rows={2} /> : <input {...control} />}
            </div>;
          })}
        </div>
        <div className="timeline-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || !enabledFields.length}>{copy.apply}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => { setEditing(false); requestAnimationFrame(() => editButton.current?.focus()); }}>{copy.cancel}</button>
        </div>
      </form>}

      {feedback && <p className="timeline-message" ref={statusMessage} tabIndex={-1} role={feedback.endsWith("Error") ? "alert" : "status"}>{copy[feedback]}</p>}
      {loadFailure === key && <p className="timeline-message" role="alert">{copy.loadError}{" "}
        <button className="btn" disabled={locked} onClick={() => setRefresh((value) => value + 1)}>{copy.retry}</button></p>}
      {!data && loadFailure !== key && <p className="timeline-message" role="status">{t("loadingActivity")}</p>}
      {data && <>
        <div className="table-scroll timeline-table"><table>
          <thead><tr>
            <th scope="col"><input type="checkbox" ref={selectPage} checked={allSelected} disabled={!finished.length || locked}
              aria-label={copy.selectPage} onChange={(event) => setSelected(event.target.checked ? finished.map((row) => row.id) : [])} /></th>
            <th scope="col">{t("activityType")}</th>
            <th scope="col">{t("context")}</th>
            <th scope="col">{t("app")}</th>
            <th scope="col">{t("project")} / {t("tag")}</th>
            {detailed && <th scope="col">{t("source")}</th>}
            <th scope="col">{t("start")}</th>
            {detailed && <th scope="col">{t("end")}</th>}
            <th scope="col">{t("duration")}</th>
          </tr></thead>
          <tbody>
            {rows.map((row) => {
              const title = contextPrimary(row) || t("noContext");
              return <tr key={row.id}>
                <td><input type="checkbox" checked={selectedIds.includes(row.id)} disabled={!row.ended_at || locked}
                  aria-label={copy.selectRow(title)} onChange={(event) => setSelected(event.target.checked
                    ? [...selectedIds, row.id] : selectedIds.filter((id) => id !== row.id))} /></td>
                <td><span className="activity-pill">{activityType(row.activity_type, t)}</span></td>
                <td className="context-cell">
                  <div className="context-primary">{title}</div>
                  {row.note && <p className="timeline-note">{row.note}</p>}
                  {detailed && <div className="context-meta">{contextMeta(row, t).map((value) => <span key={value}>{value}</span>)}</div>}
                </td>
                <td className="app-meta"><strong>{row.app_name}</strong>{detailed && row.bundle_id && <small>{row.bundle_id}</small>}</td>
                <td>{row.project || "—"} / {row.tag || "—"}</td>
                {detailed && <td>{row.source === "manual" ? copy.manual : row.source || t("defaultSource")}</td>}
                <td className="time-cell">{formatDate(row.started_at)}</td>
                {detailed && <td className="time-cell">{row.ended_at ? formatDate(row.ended_at) : t("running")}</td>}
                <td>{formatDuration(row.duration_seconds)}</td>
              </tr>;
            })}
            {!rows.length && <tr><td colSpan={detailed ? 9 : 7}>
              <div className="empty-state"><Icon name="list" /><strong>{unavailable ? copy.unavailable : t(search ? "noSearchResults" : "noData")}</strong></div>
            </td></tr>}
          </tbody>
        </table></div>
        <div className="pagination">
          <div className="page-meta"><span>{t("total")} {data.total} {t("records")}</span><small>{copy.dayHint}</small></div>
          <div className="page-controls">
            <label>{t("pageSize")} <select value={pageSize} disabled={locked} onChange={(event) => {
              setPageSize(Number(event.target.value)); setPage(1); resetSelection();
            }}>{[10, 20, 50, 100].map((size) => <option key={size}>{size}</option>)}</select></label>
            <button className="btn" disabled={page <= 1 || locked} onClick={() => { setPage(page - 1); resetSelection(); }}>{t("prev")}</button>
            <span>{t("page")} {data.page} / {pages}</span>
            <button className="btn" disabled={page >= pages || locked} onClick={() => { setPage(page + 1); resetSelection(); }}>{t("next")}</button>
          </div>
        </div>
      </>}
    </section>
  );
}
