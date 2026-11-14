use super::{
  ensure_column, get_app_meta, init_db_internal, local_day_bounds_utc, open_db, set_app_meta,
  tracking_gap_seconds, ActivityEntry, SharedState,
};
use chrono::{Local, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::State;

const MAX_BATCH: usize = 100;

pub(super) const PROJECTION: &str = "
  id, app_name, window_title, bundle_id, activity_type, entity_name, detail,
  workspace, file_name, domain, project, tag, source, started_at, ended_at,
  duration_seconds + live_tail as effective_duration, note";
pub(super) const LIVE_TAIL: &str = "case when ended_at is null then
  min(:gap, max(0, cast(strftime('%s','now') as integer)
    - cast(strftime('%s', coalesce(last_seen_at, started_at)) as integer)))
  else 0 end";

pub(super) fn decode(row: &Row<'_>) -> rusqlite::Result<ActivityEntry> {
  Ok(ActivityEntry {
    id: row.get(0)?,
    app_name: row.get(1)?,
    window_title: row.get(2)?,
    bundle_id: row.get(3)?,
    activity_type: row.get(4)?,
    entity_name: row.get(5)?,
    detail: row.get(6)?,
    workspace: row.get(7)?,
    file_name: row.get(8)?,
    domain: row.get(9)?,
    project: row.get(10)?,
    tag: row.get(11)?,
    source: row.get(12)?,
    started_at: row.get(13)?,
    ended_at: row.get(14)?,
    duration_seconds: row.get(15)?,
    note: row.get(16)?,
  })
}

pub(super) fn migrate(conn: &mut Connection) -> Result<(), String> {
  const KEY: &str = "timeline_overrides_v1";
  if get_app_meta(conn, KEY)?.as_deref() == Some("1") {
    return Ok(());
  }
  let tx = conn.transaction().map_err(db_error)?;
  ensure_column(
    &tx,
    "activity_entries",
    "manual_project",
    "alter table activity_entries add column manual_project text",
  )?;
  ensure_column(
    &tx,
    "activity_entries",
    "manual_tag",
    "alter table activity_entries add column manual_tag text",
  )?;
  ensure_column(
    &tx,
    "activity_entries",
    "note",
    "alter table activity_entries add column note text",
  )?;
  ensure_column(
    &tx,
    "activity_entries",
    "edit_revision",
    "alter table activity_entries add column edit_revision integer not null default 0",
  )?;
  // NULL follows automatic classification; an empty override explicitly clears it.
  tx.execute_batch("create view if not exists activity_effective as
    select id, app_name, window_title, bundle_id, activity_type, entity_name, detail,
      workspace, file_name, domain, started_at, ended_at, duration_seconds, last_seen_at, note,
      case when manual_project is null then project else nullif(manual_project, '') end as project,
      case when manual_tag is null then tag else nullif(manual_tag, '') end as tag,
      case when manual_project is not null or manual_tag is not null then 'manual' else source end as source
    from activity_entries;").map_err(db_error)?;
  set_app_meta(&tx, KEY, "1")?;
  tx.commit().map_err(db_error)
}

#[derive(Serialize)]
pub(super) struct TimelinePage {
  rows: Vec<ActivityEntry>,
  total: i64,
  page: i64,
  earliest_day: Option<String>,
}

pub(super) fn load_day(
  conn: &mut Connection,
  day_key: &str,
  query: &str,
  page: i64,
  page_size: i64,
  gap: i64,
) -> Result<TimelinePage, String> {
  let (start, end) = local_day_bounds_utc(day_key)?;
  let size = page_size.clamp(1, 100);
  let query = query.trim();
  if query.chars().count() > 200 {
    return Err("Search is limited to 200 characters.".into());
  }
  let base = format!("with dated as (
    select *, {LIVE_TAIL} as live_tail, cast(strftime('%s', started_at) as integer) as start_sec
    from activity_effective
  ), matches as (
    select * from dated where start_sec < :end and duration_seconds + live_tail > 0
      and start_sec + duration_seconds + live_tail > :start
      and (:query = '' or instr(lower(
        app_name || ' ' || window_title || ' ' || coalesce(activity_type,'') || ' ' ||
        coalesce(entity_name,'') || ' ' || coalesce(detail,'') || ' ' ||
        coalesce(workspace,'') || ' ' || coalesce(file_name,'') || ' ' || coalesce(domain,'') || ' ' ||
        coalesce(project,'') || ' ' || coalesce(tag,'') || ' ' || source || ' ' || coalesce(note,'')
      ), lower(:query)) > 0)
  )");
  let tx = conn.transaction().map_err(db_error)?;
  let filter: &[(&str, &dyn rusqlite::ToSql)] = &[
    (":gap", &gap),
    (":start", &start),
    (":end", &end),
    (":query", &query),
  ];
  let total: i64 = tx
    .query_row(
      &format!("{base} select count(*) from matches"),
      filter,
      |r| r.get(0),
    )
    .map_err(db_error)?;
  let page = page.clamp(1, ((total + size - 1) / size).max(1));
  let offset = (page - 1) * size;
  let mut bindings = filter.to_vec();
  bindings.extend([
    (":size", &size as &dyn rusqlite::ToSql),
    (":offset", &offset),
  ]);
  let rows = {
    let mut stmt = tx.prepare(&format!(
      "{base} select {PROJECTION} from matches order by start_sec desc, id desc limit :size offset :offset"
    )).map_err(db_error)?;
    let result = stmt
      .query_map(bindings.as_slice(), decode)
      .map_err(db_error)?;
    result
      .collect::<rusqlite::Result<Vec<_>>>()
      .map_err(db_error)?
  };
  let earliest: Option<i64> = tx
    .query_row(
      "select min(cast(strftime('%s', started_at) as integer)) from activity_entries",
      [],
      |r| r.get(0),
    )
    .map_err(db_error)?;
  let earliest_day = earliest
    .and_then(|sec| chrono::DateTime::from_timestamp(sec, 0))
    .map(|date| date.with_timezone(&Local).format("%Y-%m-%d").to_string());
  tx.commit().map_err(db_error)?;
  Ok(TimelinePage {
    rows,
    total,
    page,
    earliest_day,
  })
}

#[derive(Deserialize)]
pub(super) struct Edit {
  project: Option<String>,
  tag: Option<String>,
  note: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct BeforeEdit {
  id: i64,
  project: Option<String>,
  tag: Option<String>,
  note: Option<String>,
  revision: i64,
}

fn db_error(error: rusqlite::Error) -> String {
  format!("Timeline database operation failed: {error}")
}

fn normalize(value: Option<String>, max: usize) -> Result<Option<String>, String> {
  let value = value.map(|value| value.trim().to_owned());
  if value
    .as_ref()
    .is_some_and(|value| value.chars().count() > max)
  {
    return Err(format!(
      "A timeline field exceeds its {max}-character limit."
    ));
  }
  Ok(value)
}

pub(super) fn edit(
  conn: &mut Connection,
  ids: Vec<i64>,
  edit: Edit,
) -> Result<Vec<BeforeEdit>, String> {
  if ids.is_empty() || ids.len() > MAX_BATCH {
    return Err("Select between 1 and 100 finished activities.".into());
  }
  let project = normalize(edit.project, 120)?;
  let tag = normalize(edit.tag, 120)?;
  let note = normalize(edit.note, 1000)?;
  if project.is_none() && tag.is_none() && note.is_none() {
    return Err("Choose at least one field to update.".into());
  }
  let tx = conn
    .transaction_with_behavior(TransactionBehavior::Immediate)
    .map_err(db_error)?;
  let mut snapshots = Vec::with_capacity(ids.len());
  for id in ids {
    if snapshots.iter().any(|entry: &BeforeEdit| entry.id == id) {
      return Err("An activity was selected twice.".into());
    }
    let previous = tx
      .query_row(
        "select manual_project, manual_tag, note, edit_revision from activity_entries
       where id = ?1 and ended_at is not null",
        [id],
        |row| {
          Ok(BeforeEdit {
            id,
            project: row.get(0)?,
            tag: row.get(1)?,
            note: row.get(2)?,
            revision: row.get(3)?,
          })
        },
      )
      .optional()
      .map_err(db_error)?
      .ok_or("An activity is still running or no longer available.")?;
    tx.execute(
      "update activity_entries set manual_project = coalesce(?1, manual_project),
       manual_tag = coalesce(?2, manual_tag),
       note = case when ?3 is null then note else nullif(?3, '') end,
       edit_revision = edit_revision + 1 where id = ?4",
      params![project, tag, note, id],
    )
    .map_err(db_error)?;
    snapshots.push(previous);
  }
  tx.commit().map_err(db_error)?;
  Ok(snapshots)
}

pub(super) fn undo(conn: &mut Connection, snapshots: Vec<BeforeEdit>) -> Result<(), String> {
  if snapshots.is_empty() || snapshots.len() > MAX_BATCH {
    return Err("No valid timeline edit to undo.".into());
  }
  let tx = conn
    .transaction_with_behavior(TransactionBehavior::Immediate)
    .map_err(db_error)?;
  for row in snapshots {
    let expected = row
      .revision
      .checked_add(1)
      .ok_or("Invalid edit revision.")?;
    let project = normalize(row.project, 120)?;
    let tag = normalize(row.tag, 120)?;
    let note = normalize(row.note, 1000)?;
    let updated = tx.execute(
      "update activity_entries set manual_project = ?1, manual_tag = ?2, note = ?3,
       edit_revision = edit_revision + 1 where id = ?4 and edit_revision = ?5 and ended_at is not null",
      params![project, tag, note, row.id, expected],
    ).map_err(db_error)?;
    if updated != 1 {
      return Err("An activity has changed or was archived; no edits were undone.".into());
    }
  }
  tx.commit().map_err(db_error)
}

#[tauri::command]
pub(super) fn timeline_page(
  day: String,
  query: String,
  page: i64,
  page_size: i64,
  state: State<'_, SharedState>,
) -> Result<TimelinePage, String> {
  if NaiveDate::parse_from_str(&day, "%Y-%m-%d").map_err(|_| "Invalid date.")?
    > Local::now().date_naive()
  {
    return Err("Choose today or an earlier date.".into());
  }
  init_db_internal()?;
  let gap = tracking_gap_seconds(
    state
      .lock()
      .map_err(|_| "Runtime state unavailable.")?
      .interval_ms,
  );
  load_day(&mut open_db()?, &day, &query, page, page_size, gap)
}

#[tauri::command]
pub(super) fn edit_timeline(ids: Vec<i64>, patch: Edit) -> Result<Vec<BeforeEdit>, String> {
  init_db_internal()?;
  edit(&mut open_db()?, ids, patch)
}

#[tauri::command]
pub(super) fn undo_timeline(snapshots: Vec<BeforeEdit>) -> Result<(), String> {
  init_db_internal()?;
  undo(&mut open_db()?, snapshots)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::tests::{database, insert_entry};

  fn patch(project: Option<&str>, tag: Option<&str>, note: Option<&str>) -> Edit {
    Edit {
      project: project.map(str::to_owned),
      tag: tag.map(str::to_owned),
      note: note.map(str::to_owned),
    }
  }

  #[test]
  fn date_page_searches_all_retained_rows_and_includes_midnight_overlap() {
    let mut conn = database();
    let day = Local::now()
      .date_naive()
      .pred_opt()
      .unwrap()
      .format("%Y-%m-%d")
      .to_string();
    let (start, end) = local_day_bounds_utc(&day).unwrap();
    let tx = conn.transaction().unwrap();
    let overlap = insert_entry(&tx, start - 10, 20, false);
    insert_entry(&tx, start - 20, 20, false);
    insert_entry(&tx, end, 20, false);
    for index in 0..1005 {
      insert_entry(&tx, start + index, 5, false);
    }
    tx.commit().unwrap();

    let first = load_day(&mut conn, &day, "notes", 1, 100, 15).unwrap();
    let last = load_day(&mut conn, &day, "notes", 99, 100, 15).unwrap();
    assert_eq!(first.total, 1006);
    assert_eq!(first.rows.len(), 100);
    assert_eq!(last.page, 11);
    assert_eq!(last.rows.len(), 6);
    assert_eq!(last.rows.last().unwrap().id, overlap);
    assert_eq!(load_day(&mut conn, &day, "%", 1, 100, 15).unwrap().total, 0);
  }

  #[test]
  fn rules_preserve_overrides_and_undo_reveals_the_latest_automatic_values() {
    let mut conn = database();
    let now = chrono::Utc::now().timestamp();
    let id = insert_entry(&conn, now - 60, 20, false);
    conn
      .execute(
        "update activity_entries set project = 'Old automatic', tag = 'Old tag' where id = ?1",
        [id],
      )
      .unwrap();
    let before = edit(
      &mut conn,
      vec![id],
      patch(Some(""), Some("Example tag"), Some("Synthetic note")),
    )
    .unwrap();
    conn
      .execute(
        "insert into rules (name, app_pattern, project, tag, created_at)
      values ('Example rule', 'TextEdit', 'New automatic', 'New tag', '2026-01-01T00:00:00Z')",
        [],
      )
      .unwrap();
    crate::reapply_rules_internal(&conn).unwrap();
    migrate(&mut conn).unwrap();

    let rows = crate::load_entries_overlapping_range(&conn, now - 120, now, 15).unwrap();
    assert_eq!(rows[0].project, None);
    assert_eq!(rows[0].tag.as_deref(), Some("Example tag"));
    assert_eq!(rows[0].note.as_deref(), Some("Synthetic note"));
    assert_eq!(rows[0].source, "manual");
    assert_eq!(rows[0].duration_seconds, 20);

    undo(&mut conn, before).unwrap();
    let rows = crate::load_entries_overlapping_range(&conn, now - 120, now, 15).unwrap();
    assert_eq!(rows[0].project.as_deref(), Some("New automatic"));
    assert_eq!(rows[0].tag.as_deref(), Some("New tag"));
    assert_eq!(rows[0].note, None);
  }

  #[test]
  fn batches_and_conflicting_undo_do_not_partially_write() {
    let mut conn = database();
    let now = chrono::Utc::now().timestamp();
    let first = insert_entry(&conn, now - 100, 10, false);
    let second = insert_entry(&conn, now - 90, 10, false);
    let running = insert_entry(&conn, now - 10, 5, true);
    assert!(edit(
      &mut conn,
      vec![first, running],
      patch(Some("Rejected"), None, None)
    )
    .is_err());
    let project = |conn: &Connection, id: i64| -> Option<String> {
      conn
        .query_row(
          "select project from activity_effective where id = ?1",
          [id],
          |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(project(&conn, first), None);
    let before = edit(
      &mut conn,
      vec![first, second],
      patch(Some("First batch"), None, None),
    )
    .unwrap();
    edit(
      &mut conn,
      vec![second],
      patch(Some("Second batch"), None, None),
    )
    .unwrap();
    assert!(undo(&mut conn, before).is_err());
    assert_eq!(project(&conn, first).as_deref(), Some("First batch"));
    assert_eq!(project(&conn, second).as_deref(), Some("Second batch"));
  }

  #[test]
  fn retention_archives_effective_classification_without_notes() {
    let mut conn = database();
    let now = chrono::Utc::now();
    let id = insert_entry(&conn, now.timestamp() - 60, 20, false);
    edit(
      &mut conn,
      vec![id],
      patch(Some("Example project"), None, Some("Synthetic note")),
    )
    .unwrap();
    crate::run_retention_maintenance_at(&mut conn, now + chrono::Duration::days(31)).unwrap();
    let entry: (String, String, i64) = conn
      .query_row(
        "select project, source, total_duration_seconds from activity_archive_daily",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
      )
      .unwrap();
    assert_eq!(entry, ("Example project".into(), "manual".into(), 20));
    assert_eq!(
      conn
        .query_row(
          "select count(*) from activity_entries where id = ?1",
          [id],
          |row| row.get::<_, i64>(0)
        )
        .unwrap(),
      0
    );
  }
}
