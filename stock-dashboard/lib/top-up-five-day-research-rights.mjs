import study from "./drawdown-vxn-study.js";

const SERIES = ["NASDAQ100", "VXNCLS", "VIXCLS"];
const ROW_KEYS = ["series", "route", "termsAndOwnerPermissionConfirmed", "permitsLocalRetention",
  "permitsSoftwareResearchAndValidation", "effectiveOn", "expiresOn"];

export function assessFiveDayResearchRights(confirmation, onDate) {
  if (!study.isDate(onDate)) throw new Error("Use a valid date to check local research permissions");
  const result = (status, series) => ({ scope: "operator_confirmation_only_not_legal_verification", status, series, authorizesChange: false });
  const failAll = (status) => result(status, Object.fromEntries(SERIES.map((series) => [series, status])));
  if (!confirmation) return failAll("research_rights_not_confirmed");
  if (confirmation.version !== 1 || !Array.isArray(confirmation.permissions) ||
      Object.keys(confirmation).some((key) => !["version", "permissions"].includes(key)) ||
      confirmation.permissions.length > SERIES.length ||
      confirmation.permissions.some((item) => !item || !SERIES.includes(item.series) ||
        Object.keys(item).some((key) => !ROW_KEYS.includes(key))) ||
      new Set(confirmation.permissions.map(({ series }) => series)).size !== confirmation.permissions.length) {
    return failAll("invalid_research_rights_confirmation");
  }
  const permissions = new Map(confirmation.permissions.map((row) => [row.series, row]));
  const series = Object.fromEntries(SERIES.map((key) => {
    const row = permissions.get(key);
    if (!row) return [key, "not_confirmed"];
    if (row.route !== "fred") return [key, "source_route_does_not_match_frozen_trial"];
    if (!study.isDate(row.effectiveOn) || (row.expiresOn !== null && !study.isDate(row.expiresOn)) ||
        (row.expiresOn !== null && row.expiresOn < row.effectiveOn)) return [key, "invalid_permission_dates"];
    if (row.effectiveOn > onDate || (row.expiresOn !== null && row.expiresOn < onDate)) return [key, "outside_permission_dates"];
    return [key, row.termsAndOwnerPermissionConfirmed === true && row.permitsLocalRetention === true &&
      row.permitsSoftwareResearchAndValidation === true ? "confirmed_by_operator" : "reuse_scope_not_confirmed"];
  }));
  return result(Object.values(series).every((status) => status === "confirmed_by_operator") ?
    "research_rights_confirmed_by_operator" : "research_rights_not_confirmed", series);
}
