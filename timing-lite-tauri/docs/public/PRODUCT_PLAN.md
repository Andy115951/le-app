# Timing Lite Product Expansion Plan

English | [简体中文](./PRODUCT_PLAN.zh-CN.md)

Draft proposal, 2026-11-05. Baseline: the current 0.2.0 source. The intended direction is a useful personal macOS application that can also become a publicly distributed independent product. This proposal does not authorize implementation or publication.

Build a complete workflow around **automatic capture, correction, project organization, and review**. Keep the local-first model and existing visual identity. Prioritize useful actions over additional dashboards, mandatory accounts, or a general task manager.

## Current product and gaps

| Area | Current implementation | Opportunity |
| --- | --- | --- |
| Capture | Background collection, pause/resume, lock handling, sleep-gap protection, menu-bar access | Detect ordinary idle periods and distinguish recording, idle, paused, and permission failures |
| Timeline | Search and client-side pagination over the latest 1,000 entries | Query all retained details by date; correct classifications, add offline time, and inspect a selected interval |
| Manual capture | Captures the current frontmost window immediately | A separate manual entry flow is needed for meetings and other offline activities |
| Projects | Optional text on activity and rule records; rankings fall back to app names | Stable project identities, rename/archive operations, and project-specific history |
| Rules | Add, enable/disable, delete; app/title substring matching; priority ordering | Edit and preview rules, explain conflicts, and create rules from selected activities |
| Historical review | Dashboard loads seven days of raw details; daily summaries query raw details for up to 30 days | Connect archives to long-range reports and expose actual history coverage |
| Storage | 30-day raw details, 365-day archives, 50 MiB soft main-database budget | Show what was retained, summarized, or removed; provide controlled backup and restore |
| Interface | Six views, consistent themes, Chinese/English, keyboard focus and empty states | Reduce overlapping analytical views and connect summaries to records and actions |

The archive table currently participates in maintenance, not review queries. A one-year retention policy does not currently provide a one-year reporting experience. Archive dates also use the UTC start date, while daily review uses local-day overlap; long-range reporting needs an explicit date/time-zone policy rather than simply adding the two totals.

Rule changes currently reclassify all retained raw entries. Manual edits must introduce explicit override precedence before this behavior is extended. The sidebar currently derives its recording label from the enabled flag, which is insufficient to communicate a failed capture. Capture settings are initialized in memory at startup rather than fully restored as user preferences.

Evidence: [application and UI](../../src/App.tsx), [capture, classification, archive and query implementation](../../src-tauri/src/main.rs), [storage policy](../../src-tauri/src/storage.rs), and [development notes](./DEVELOPMENT.md). Findings describe source behavior, not a usability study or measurements of personal activity.

## Five recommended features

The ranking weighs usefulness in daily personal use, contribution to a coherent public product, dependencies, effort, and uncertainty. There is no measured reach or adoption baseline, so a numerical RICE score would imply unsupported precision. Effort is relative: M is a bounded interface/API change; L includes a data-model or native lifecycle change.

| Rank | Feature | Initial scope | Why prioritize it | Effort and assumption |
| --- | --- | --- | --- | --- |
| 1 | Editable timeline | Date navigation, app/project filters, interval selection, batch classification, notes, offline entries, undo | Turns captured data into something the user can correct and trust | L; validate that corrections and offline entries are recurring needs |
| 2 | Project workspace | Project creation, stable identity, colors, rename/archive, linked activities and rules | Organizes work across apps instead of treating app names as projects | M–L; validate that users want project views in addition to app usage |
| 3 | Idle detection and return review | Configurable inactivity threshold, separate idle state, optional return prompt and reassignment | Addresses a source of inaccurate totals without demanding constant timers | L; validate behavior during reading, video, and calls before defaulting to automatic exclusion |
| 4 | Classification assistant | Create a rule from an activity, edit existing rules, preview matches/conflicts, unclassified inbox | Reduces repeated classification and the difficulty of writing patterns | M; validate that users can create an accurate rule from an example |
| 5 | Weekly and monthly review | Period comparisons, project/app breakdown, short notes, CSV and Markdown summaries | Gives accumulating history a repeatable use and an output users can keep | M–L; validate repeat use and complete archive/date semantics first |

### 1 Editable timeline

Use a daily chronological view with an optional visual time strip. Selecting a record or range opens a detail drawer with project, tag, note, source, and time boundaries. Batch actions should work without dragging; keyboard and explicit start/end fields provide equivalent paths.

Initial delivery: batch classification, notes, manual offline entries, and undo. Add split/merge and boundary adjustment after overlap rules are stable. Server-side date filtering and pagination replace the recent-1,000 browsing limit; an exhausted retention period must appear as unavailable history, not zero activity.

Store user corrections separately from automatic classification or with explicit provenance. A manual interval takes precedence over overlapping automatic activity in the effective report; it does not add the same minutes twice. Reapplying rules preserves manual choices unless the user explicitly resets them. Editing a running segment must coordinate with the collector.

Acceptance: a fictional 14:00–14:30 meeting can be entered, assigned, changed, and undone; totals stay consistent across the timeline, overview, and report, including when automatic records overlap it.

### 2 Project workspace

A project has a stable identity, name, color, and archived state. Its page shows time this week, recent activity, relevant rules, and a link to a filtered timeline. A single project list is enough initially; avoid deeply nested client/task structures.

Introduce the minimal project identity/migration as part of the correction data model; release the complete workspace separately. Existing project labels can be mapped to identities without rewriting the meaning of historical time. Renaming a project must preserve its totals. Distinguish unassigned time from app usage rather than silently presenting an app as a user-created project.

An optional weekly time target can follow once project reports are used regularly. Label it as a time target, not a productivity or performance score.

Acceptance: renaming or archiving a fictional project preserves old and current totals; its activities, rules, and retained summaries remain connected.

### 3 Idle detection and return review

Offer a configurable inactivity threshold, initially testing a five-minute default. Track input inactivity as a signal, not proof that no work occurred. The feature does not need to record keystroke contents.

On return, optionally offer: exclude the interval, record an offline activity, or retain it. Reading, playback, presentations, and calls need a simple “keep tracking” option; reliable app-specific exceptions can follow validated native integration. Do not claim universal meeting or private-window detection.

Start an idle interval at the estimated beginning of inactivity, not at the later threshold-crossing tick. Resume once, with no duplicate segment or duration inflation. Lock/sleep handling and explicit pause remain distinct states. Return prompts must be dismissible, optional, and consolidated.

Acceptance: synthetic leave/return, reading, lock/unlock, pause/resume, and restart scenarios have consistent totals and reversible classifications.

### 4 Classification assistant

Add “Create rule from this activity” beside a timeline record. Prefill the observed app and candidate title pattern; explain which conditions are combined. Begin with existing substring logic plus explicit app identity where available, rather than a large regex editor or opaque AI categorizer.

Preview matching retained records, estimated affected duration, and competing rules before saving. Let users choose future-only application or a specific historical range. Preserve manual overrides. A preview based on raw details must clearly state its coverage; an archive cannot reproduce a discarded window-title match.

An unclassified inbox groups similar retained activities so users can resolve several at once. Suggestions require confirmation. “More rules” is not a success metric; reduced classification effort is.

Acceptance: a user can start from a synthetic activity, inspect affected examples, create/edit a rule, and see the expected classification without silently changing unrelated or manually edited time.

### 5 Weekly and monthly review

Start with factual weekly summaries: total tracked time, project distribution, changes against the previous comparable period, unassigned time, and user-written notes. Add monthly views after raw/archive integration is correct. A partial current week should be compared with matching elapsed days, or explicitly labeled as a full-week comparison.

Use retained detail for recent intervals and retained aggregates for older intervals, with no double-counted boundaries. Show “details available,” “summary only,” and “history removed.” Older archives grouped only by UTC start date cannot reconstruct exact local-day or within-day activity; label that limitation and migrate future aggregates accordingly.

Default exports contain summaries. Including window titles or other detailed context requires an explicit field selection. CSV supports further analysis; Markdown supports personal weekly notes. PDF and model-generated narratives are later additions.

Acceptance: exported totals match the selected view; retention gaps are visible; summaries never invent tasks, accomplishments, productivity, or information no longer present in retained data.

## UI and UX improvements

| Priority | Source-based finding | Proposed change |
| --- | --- | --- |
| P0 | Enabled does not necessarily mean a capture succeeded | Use recording/paused/idle/permission-needed states and show last successful capture with a repair action |
| P0 | Raw and archived history have different availability | Show available dates and detail level wherever a period is selected |
| P1 | Overview, dashboard, and charts overlap | Use five primary destinations: Overview, Timeline, Projects, Review, Settings; put rules in classification settings with contextual shortcuts |
| P1 | Chart and ranking results are mostly display-only | Clicking a project, app, day, or bucket opens a filtered timeline; preserve filters when returning |
| P1 | Several meaningful labels and values use 8–11 px text | Establish desktop type tokens; target 13–14 px body/data text and at least 12 px meaningful secondary labels, with readable density options |
| P1 | Three parallel donut charts repeat similar information | Default to a ranked bar view for category comparison and a stacked trend for history; retain composition charts as an alternate view |
| P1 | Raw HH:MM:SS and technical metrics dominate summaries | Prefer “2h 35m”/localized hours and minutes in summaries; reserve seconds for details; emphasize tracked, project, unassigned, and pending-review time |
| P1 | Action errors share state with polling warnings | Separate transient operation feedback from collector health; keep field errors visible and offer undo after changes |
| P2 | Menu-bar controls are generic and English-only | Show localized current status, recent project actions, and actual pause/resume wording; persist capture preferences and make login startup opt-in |

Preserve both themes, the sidebar, and direct functional titles. Avoid another visual redesign, slogans, a default “focus score,” color-only status, or hover-only access to actionable information. Apply desktop density guidance rather than copying mobile typography and touch-target rules unchanged. The UI skill’s verified chart guidance supports bar charts for ranking; bulk actions and a consistent type scale are applicable. The filtered-timeline proposal is a product workflow decision, not a claimed direct match from the local UX search.

## Release sequence

These are proposed scope gates, not delivery-date commitments.

| Milestone | Deliverable | Release gate |
| --- | --- | --- |
| 0.3 usable correction | Minimal project identities, date-filtered timeline, batch classification, notes, manual entry/undo; then idle return review | No double counting, manual choices survive rule changes/restarts, collector state is accurate |
| 0.4 organized work | Full project workspace, rule editing/preview, unclassified inbox, basic recent-week review | Project totals and classifications remain consistent; preview impact is understandable |
| 0.5 review and public beta | Archive-backed monthly review, export, onboarding, privacy controls, backup/restore, supported macOS release process | New users can install, authorize, track, review, export, upgrade, and recover data without terminal use |

Privacy exclusion and backups are dependencies, not optional polish to postpone until release day. Build them during earlier milestones; the public beta requires them to be verified. Before enabling edits on existing databases, use a consistent local backup and a tested recovery path. Do not connect production activity to demonstration fixtures.

The first implementation package should be **date-filtered timeline + batch project/tag correction + notes + undo**. Complete interval/overlap semantics before adding offline entries and idle return review. This produces a useful new interaction early without attempting all five features at once.

## Public release foundations

- First-run permission explanation, a capture test, a clear degraded state, and accessible recovery instructions.
- Exclude selected apps and title patterns before persistence; distinguish exclusion from hiding a record in the UI. Offer a manual privacy pause. Treat site/private-window matching as limited by verified capture capabilities.
- A real settings page for startup, pause/interval persistence, privacy, storage, export, and backup. Show actual history coverage and storage pressure; 365 days remains a retention target subject to the existing budget.
- Consistent SQLite snapshot/restore with validation and recovery testing. Keep backup rotation bounded and explain whether backups live outside the 50 MiB main-database budget.
- Backend aggregation and paged details for larger histories. Preserve complete totals rather than silently truncating rows to meet a response budget. Reduce archive grouping cardinality where detailed entity-level groups are not useful to long-range review.
- Split the monolithic UI/runtime along capture, classification, projects, history, and reporting boundaries as these features land. Avoid a standalone rewrite before delivering user value.
- Verify signed/notarized public download artifacts, clean-machine permissions, supported OS versions, upgrades/rollback, and dependency/resource notices. Do not introduce mandatory accounts, telemetry uploads, or a cloud service for this roadmap.

## Additional feature candidates

The exploration covers three viewpoints. The five priorities above are selected from this candidate set, not fifteen simultaneous commitments.

| Viewpoint | Candidate | Disposition |
| --- | --- | --- |
| Product | Project workspace | Top five |
| Product | Weekly/monthly review and export | Top five |
| Product | Weekly project time targets | Follow project adoption |
| Product | Project-linked focus sessions | Later experiment; no duplicate tracked time |
| Product | First-run setup for independent distribution | Public-release foundation |
| Design | Editable timeline and detail drawer | Top five |
| Design | Unclassified inbox | Included in classification assistant |
| Design | Create a rule from an activity | Top five |
| Design | Menu-bar quick actions | Small supporting improvement |
| Design | Keyboard command palette and saved filters | After core workflows stabilize |
| Engineering | Idle detection and return review | Top five |
| Engineering | Capture-time privacy exclusions | Public-release foundation |
| Engineering | Archive-backed aggregation | Reporting dependency |
| Engineering | Bounded local backup/restore | Editing and public-release dependency |
| Engineering | Optional read-only calendar suggestions | Later; confirm meeting demand and permission expectations |

Defer team monitoring, invoicing, cross-platform capture, mandatory cloud sync, screenshot/OCR recording, app blocking, and automatic upload of activity to AI services. An optional AI review experiment can follow reliable summaries: users choose the provider and data fields, inspect the outgoing content, and can use the product fully without it. Do not infer that more tracked hours means better work.

## Validation

Use synthetic scenarios first: overlapping offline entries, cross-midnight work, DST/time-zone changes, idle while reading, revoked permission, rule conflicts, manual overrides, retention pressure, backup restore, and report export. Validate keyboard-only operation and both themes at the supported desktop sizes.

Then invite a small opt-in trial of individual Mac users. Establish baselines before numerical improvement claims. Evaluate whether people can correct a record, create a rule from an example, understand a project total, and return to a weekly review. Record correction effort, unclassified share, data-coverage gaps, and capture failures locally; export diagnostics only under user control, without activity content by default.

## Product references

- [Timing time entries](https://timingapp.com/help/time-entries): interval editing, offline entries, and return-from-idle entry flows.
- [Timing reports](https://timingapp.com/help/reports): selectable report detail and reusable output formats.
- [Timing exclusions](https://timingapp.com/help/exclusions): capture exclusions as an explicit privacy control.
- [RescueTime focus sessions](https://help.rescuetime.com/article/297-how-to-start-a-focus-session): focused sessions layered over automatic tracking, useful as a later experiment.

These official product descriptions inform interaction options; they do not demonstrate demand, adoption, or willingness to pay for Timing Lite.
