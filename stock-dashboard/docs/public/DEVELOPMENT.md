# Nasdaq Dashboard developer guide

English | [简体中文](./DEVELOPMENT.zh-CN.md)

Run commands from `stock-dashboard/` unless stated otherwise. This is not an npm workspace: root dependencies provide the Vercel CLI, while the project defines its own test and maintenance commands.

## Environment and runtime

Use Node.js 22. Run `npm ci` at the repository root to install the Vercel CLI, then enter the project and run:

```sh
node ../node_modules/vercel/dist/index.js dev
```

Node.js tests and most maintenance scripts do not require a frontend build. When changing static modules, check that the PWA shell cache includes any new local modules.

## Workspace navigation and loading

The client groups existing panels into four URL-addressable workspaces:
`#today`, `#calendar`, `#portfolio`, and `#research`. Their section registry
lives in `lib/workspace-navigation.mjs`. Keep each panel in exactly one
workspace so the compact navigation, local page map, and mobile tab order stay
consistent.

The default `Today` workspace loads quotes plus daily context. Calendar and
research APIs are deferred until their workspace opens. Do not restore a
single startup `Promise.all` for every research endpoint: it makes the daily
view wait for advanced, optional material. Existing section hashes such as
`#marketCalendar` remain supported and open the appropriate workspace before
scrolling to that panel.

When adding a local client module, add it to `pwa-app-shell.mjs` and update the
service-worker cache version. The PWA cache-policy test enforces this contract.

## QQQ drawdown and VXN study

Run the local, read-only historical study with Node.js 22:

```sh
npm run study:drawdown-vxn -- /path/to/local-study-input.json
npm run --silent study:drawdown-vxn -- /path/to/config.json /path/to/qqq-export /path/to/vxn.csv
```

Set `evaluationStart` and `evaluationEnd` (inclusive US market dates, `YYYY-MM-DD`), `drawdownPercent` (positive magnitude) and `vxnHighPercentile` (default 90). For direct JSON input also include `sessions` in chronological order. Each row is `{ date, adjustedClose, vxn? }`; `vxn` is `{ value, observedOn, availableOn }`. Provide a complete QQQ trading calendar and at least 505 sessions before evaluation so both the drawdown and lagged VXN rank have time to warm up. Use one split- and distribution-adjusted QQQ closing series throughout. The script validates rows, not an authoritative calendar. Do not fill missing values. Keep nonsynthetic input and output outside the repository.

For direct input, use the latest eligible observation actually known by the end of the US signal date and omit VXN if availability cannot be established. The optional local importer accepts a QQQ daily Yahoo Finance chart JSON or `Date,Adj Close` CSV, and a [FRED VXNCLS](https://fred.stlouisfed.org/series/VXNCLS) CSV. It joins on observed session date then uses a declared **publication proxy**, not historical release timestamps: `vxnLagSessions: 1` (default) uses the previous session, while `0` is a same-day sensitivity check. `vxnNonSessionDates` may list externally confirmed non-session dates to exclude; unmatched dates otherwise fail validation, and no observation is shifted to a different date. Verify usage rights before importing; the tool does not download data or write to the database.

- Mark only the first crossing at or below the 252-session drawdown boundary. Rearm when the close rises above that boundary. A drawdown already in progress at warmup does not retrigger until then. Several crossings can still belong to one broader market decline.
- Rank the VXN available on that crossing date using the share of known observations strictly below it in the preceding 504 sessions as measured from the observation date. Require at least 454 observations, count each observation date once, and exclude the ranked observation itself. Split the same drawdown cohort into high, not high, and missing/insufficient groups. A fixed-point comparison is disabled by default; provide a positive `vxnThreshold` only to opt in. It does not change the percentile groups. Missing data never moves a signal to a later date.
- Start at the next session's adjusted close and measure outcomes over 22, 126 and 252 additional sessions. Report positive frequency, median and lower-tail returns, and the lower tail of the worst closing return from entry. Compare high versus not high, with the covered drawdown cohort as a baseline. The shared non-overlap check selects windows chronologically **before** splitting by VXN. Unmatured outcomes are excluded; non-overlap is not proof of independence.
- Freeze the parameters before examining a later evaluation period. The initial historical holdout used 2015-01-01 through 2025-12-31, drawdown 10%, percentile 90, with lag 1 primary and lag 0 as a sensitivity. VXN 30 was an exploratory comparison, not a default. The study is retrospective, not a prospective live test. Sparse or regime-concentrated outcomes are inconclusive. This is not an execution simulation or a forecast; costs, taxes and FX are excluded.

## Nasdaq futures before a fund cutoff

`npm run study:nq-cutoff -- /path/to/local-input.json` runs a separate, local QQQ direction study. NQ is a market context feature, not a fund NAV or order recommendation. Freeze `cutoffBeijing` (`HH:mm`, for example `14:55`, not a fund cutoff claim), `evaluationStart`, and `evaluationEnd` before inspecting historical outcomes. Use only dates on which the fund accepts the intended order and has a mapped US session if evaluating a particular fund; this tool does not encode fund calendars or order terms.

Supply `rows` in ascending US market `date` (`YYYY-MM-DD`), one row per eligible session. Each row has `qqq: { previousCloseAt, openAt, closeAt, previousClose, open, close }` and optionally `nq: { reference, snapshot }`. All `At` fields use UTC ISO timestamps ending in `Z`; use actual session times, including shortened sessions. Use consistent QQQ price adjustments across the open and both closes. Both quotes carry `{ contract, price, observedAt, availableAt }`: use the same dated E-mini contract in both (e.g. `NQZ25`), with the reference at or just before the prior US close and the snapshot at or just before the Beijing cutoff. Select the contract and quotes without future information. The script rejects mismatched contracts, quotes unavailable by the cutoff and quotes more than 15 minutes older than their reference time. Do not infer `availableAt` from a delayed feed's observation timestamp.

Compare the sign of NQ's change with the QQQ opening gap, close versus prior close, and close versus open. Each score uses the same non-flat sample for the NQ signal and the always-up baseline, with exclusions and sample sizes reported. Keep data outside the repo. Historical intraday inputs and availability must be validated before reporting real-world accuracy: daily futures bars cannot reconstruct this study. For a real fund, pricing day, NAV, holidays, currency and tracking difference must be handled separately.

## Data and configuration

Personal watchlists, preferences, and logs are stored in the browser by default. The app accepts the Supabase URL and public key for sync and also persists the login session in the browser. Server secrets are used only by APIs and maintenance tasks.

Copy `.env.example` to `.env.local` and configure the features you need:

| Variable | Purpose |
| --- | --- |
| `SUPABASE_URL` | Server-side Supabase URL |
| `SUPABASE_SECRET_KEY` | Server-only database Secret Key |
| `CRON_SECRET` | Authentication for scheduled collection and protected maintenance APIs |
| `SEC_USER_AGENT` | Optional SEC collector identification; use your own app name and contact email |
| `FRED_API_KEY` | Optional macroeconomic data collection key |
| `DEEPSEEK_API_KEY`, `DEEPSEEK_API_URL`, `DEEPSEEK_MODEL` | Optional model-service configuration |

Use a separate random value for `CRON_SECRET`. Supply variables through your local environment or Vercel Development settings. Keep real values out of terminal output, screenshots, and source code.

### Optional model features

The switches in `.env.example` control separate capabilities:

- `DEEPSEEK_RESEARCH_ENABLED` and `DEEPSEEK_RESEARCH_DATA_APPROVED`: research narrative requests and permission to send research packets.
- `DEEPSEEK_MAX_DAILY_REQUESTS`: the daily request limit for research narratives.
- `DEEPSEEK_GATEWAY_COMPATIBILITY_ENABLED`: a gateway compatibility check using a fixed probe.
- `DEEPSEEK_BEGINNER_READING_ENABLED`: explanations triggered manually from the page; these do not use the research narrative daily allowance above.

Explicitly verify the model URL, model name, and enabled features for an independent deployment. Leave these switches off by default, and validate basic quotes separately from model services.

## Initialize the database

The complete schema lives in [supabase/migrations/](../../supabase/migrations/), covering personal state, public prices, collection runs, events, and research archives.

For a fresh installation, review and apply migrations in filename timestamp order to your own empty Supabase project. For an existing database, check its migration history and apply only missing files. Do not use another environment's table data, accounts, or collection logs as initialization seeds.

- Personal state tables isolate users through `auth.uid()`.
- Server-side price, collection, and research tables use the grants defined in the migrations.
- Cloud sync uses Supabase Auth email login; allow your application's redirect URL in your own Auth settings.

Observations, decision logs, and other fields are introduced by later migrations. Creating only the initial state table does not cover every feature.

## Tests and maintenance commands

```sh
npm test
```

The following commands are optional maintenance workflows. Check the target environment and input scope before running them:

| Command | Purpose |
| --- | --- |
| `npm run backfill:qqq`, `npm run backfill:ndx` | Fetch and backfill historical prices |
| `npm run fred:macro`, `npm run sec:filings` | Collect macroeconomic data and public filings |
| `npm run research:rebuild-derived` | Preview derived-data rebuilding; writes require explicit arguments |
| `npm run ndx:discover`, `npm run ndx:source-check` | Discover constituent candidates and check sources |
| `npm run ndx:review` | Review constituent changes |
| `npm run ndx:import`, `npm run earnings:import` | Import reviewed data |

These commands are not required to start the app. Backfills, collection, and imports may contact external sources or write to the database. Read the corresponding `scripts/` implementation and arguments first; do not run every npm script in a batch.

Retain original sources and review status for constituent and earnings candidates. Keep missing values missing, and do not treat unconfirmed events as reported facts.

## Deployment

Set Root Directory to `stock-dashboard` in your own Vercel project. Retain the function and Cron configuration in the project's `vercel.json`.

The current Cron expression is `0 22 * * 1-5`, scheduled in UTC. Account for trading days and daylight-saving changes when adapting it to a market-close workflow. Read-only coverage and collection-run queries are available for checking results.

Run local tests before deployment, then validate public prices, personal sync, and protected collection APIs separately. Deploying code does not backfill history or import candidates.

## Vercel environment variables

1. Open the Vercel project for this app, set Root Directory to `stock-dashboard`, and open **Settings → Environment Variables**. Add only the variables needed for the features you enable.
2. Basic public quotes, the missing-quote fallback, and public news do not require a personal API key. Browser cloud sync uses your own Supabase URL and public anon key entered in the app; do not paste a database administration key into that form.
3. For database-backed history, calendar, and research, apply the migrations above and configure `SUPABASE_URL` and `SUPABASE_SECRET_KEY` on the server. Add a separate random `CRON_SECRET` for scheduled collection and protected maintenance APIs. `FRED_API_KEY` and `SEC_USER_AGENT` are needed only for their respective optional collectors.
4. For the page's optional model explanation, configure the values below. Replace the key and model placeholders, and use your provider's HTTPS chat-completions endpoint if different. This feature also needs the configured database for its audit records:

```dotenv
DEEPSEEK_API_KEY=replace-with-your-model-key
DEEPSEEK_API_URL=https://api.deepseek.com/chat/completions
DEEPSEEK_MODEL=your-supported-model
DEEPSEEK_BEGINNER_READING_ENABLED=true
```

5. Keep the separate research and gateway-check switches off unless you intend to enable those features; the explanation switch does not enable them. See the feature-switch section above for the research request limit and data-transfer gates.
6. Select **Production**, **Preview**, and **Development** according to the intended deployment. Use separate test resources where possible; Production-only variables are not available in Preview. Save and deploy or redeploy so the new values take effect.

Local configuration belongs in the ignored `.env.local` or your shell/Vercel Development environment. The template lists the variable names; retain an existing local file rather than overwriting it. Copying the repository does not copy Vercel project variables or project bindings into a new deployment project.

Model keys, `SUPABASE_SECRET_KEY`, and `CRON_SECRET` must remain server-only. Do not use `NEXT_PUBLIC_`, `EXPO_PUBLIC_`, or `VITE_` prefixes for them. In the dashboard, enter values separately from names rather than pasting a whole `NAME=value` line. A public site configured with your model key uses your model allowance when the enabled explanation is requested.

Vercel reference: [Environment variables](https://vercel.com/docs/environment-variables).

## Contributing

- Add tests that distinguish the old and new behavior, and specify market dates and time zones.
- Retain news, filing, and constituent sources. Do not use collection time as publication time.
- Keep real positions, emails, personal logs, and keys out of tests, screenshots, and exports.
- Update the PWA shell cache and related tests when adding client modules.

## Quote availability

The browser requests public Eastmoney quotes and trends without a personal key. Missing US quotes fall back to `/api/global-stock/quote`, a read-only server handler fetching public Yahoo chart data. Both paths have request timeouts; the fallback validates the symbol and only returns quote fields. Keep this handler when deploying the static page on Vercel. Static-only previews cannot run the fallback.

The page marks unresolved symbols as partial results and never substitutes a zero price. PWA releases that change client modules must update the shell manifest and cache version.
