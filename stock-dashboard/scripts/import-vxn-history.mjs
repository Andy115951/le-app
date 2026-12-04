import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import supabase from "../lib/supabase-server.js";
import { parseAuthorizedVxnCsv, validateVxnSourceName } from "../lib/vxn-trend.mjs";

export async function importVxnHistory(args, dependencies = {}) {
  const { values } = parseArgs({
    args,
    options: {
      file: { type: "string" },
      "user-id": { type: "string" },
      source: { type: "string" },
      authorized: { type: "boolean" },
      apply: { type: "boolean" }
    }
  });
  if (!values.authorized) {
    throw new Error("Confirm the provider permits cloud storage and authenticated display with --authorized. Do not use a FRED export.");
  }
  const userId = values["user-id"];
  if (!values.file || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(userId ?? "")) {
    throw new Error("--file and --user-id (the intended account's UUID) are required.");
  }
  const source = validateVxnSourceName(values.source);
  const input = await stat(values.file).catch(() => null);
  if (!input?.isFile() || input.size > 512 * 1024) throw new Error("--file must be a CSV of at most 512 KB.");
  const csv = await readFile(values.file, "utf8").catch(() => { throw new Error("Could not read the input CSV."); });
  const observations = parseAuthorizedVxnCsv(csv);
  const summary = { rows: observations.length, latestDate: observations.at(-1).date, applied: false };
  if (!values.apply) return summary;

  const config = (dependencies.getConfig ?? supabase.getSupabaseConfig)();
  const series = ["date,close", ...observations.map(({ date, value }) =>
    date + "," + value.toFixed(8).replace(/0+$/, "").replace(/\.$/, "")
  )].join("\n");
  try {
    await (dependencies.request ?? supabase.requestSupabase)(config, "/rest/v1/stock_vxn_history?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: {
        user_id: userId,
        source_name: source,
        series_csv: series,
        updated_at: new Date().toISOString()
      }
    });
  } catch {
    throw new Error("Supabase write failed. Check the migration, server credentials and target account.");
  }
  return { ...summary, applied: true };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  importVxnHistory(process.argv.slice(2)).then((result) => {
    console.log(JSON.stringify(result));
  }).catch((error) => {
    console.error(error.code?.startsWith("ERR_PARSE_ARGS") ? "Invalid VXN import arguments." : error.message);
    process.exitCode = 1;
  });
}
