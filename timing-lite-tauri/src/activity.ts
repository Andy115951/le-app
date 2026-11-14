export type ActivityEntry = {
  id: number;
  app_name: string;
  window_title: string;
  bundle_id: string | null;
  activity_type: string | null;
  entity_name: string | null;
  detail: string | null;
  workspace: string | null;
  file_name: string | null;
  domain: string | null;
  project: string | null;
  tag: string | null;
  source: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number;
  note: string | null;
};
