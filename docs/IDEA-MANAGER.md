# Personal Idea Manager — Development Plan

English | [简体中文](./IDEA-MANAGER.zh-CN.md)

Status · Local SQLite workspace and private cloud PWA with offline mobile capture and MCP access

[Run and connect clients](../idea-manager/README.md)

## Goal

Give one person a place to capture recent ideas, decide what to pursue, keep links worth finding again, and revisit old reading notes. A link or note can be saved immediately and associated with an idea later. The first release should make all four workflows usable with manual input.

## Screens and workflows

| Entry point | Current behavior |
| --- | --- |
| **Canvas** | Double-click an empty spot to capture an idea, memo, link, or reading excerpt. Pasting a URL or a short shared title with one URL fills the link fields. Tables, lists, and long notes containing a URL keep their original text. You can drag, find, or zoom cards and jump straight to the weekly focus. Associated cards are connected by lines. |
| **Library** | Find ideas, memos, links, and reading notes. Open details to edit, link, or archive a record. Use the archive view to restore records. Tool links and video clips are available through the type filter. |
| **Mobile PWA** | Capture a link, memo, idea or reading excerpt. View saved records, search by source or reflection, and create linked ideas offline. New mobile entries appear in **Recent captures** until placed on the desktop canvas. |
| **Review from Canvas** | See up to two older ideas and two reading notes. Place a candidate on the canvas, or open it to add a reflection or mark it reviewed. |

### Capture and review rules

- The app saves the submitted URL without fetching the page. It recognizes WeChat and X by hostname, including `twitter.com` links, and groups other HTTP(S) links as general web. The title and reason for saving are optional and editable.
- On save, mobile capture and the canvas offer the newest active matching link. Compare query parameters by name, ignoring `utm_*`, WeChat share parameters such as `scene` and `chksm`, and X share parameters `s`, `t` and `si`. Keep article IDs and other sites’ search parameters. Users can open the original, add a reflection or explicitly save a copy.
- **Create idea from this** adds an idea and a reference to the link, memo or reading note in one write. The source retains its text and dated reflections. Both records link back to each other. Reflections on saved links and memos are searchable and stay outside the review queue.
- A reading note can record a book title and the date the note was originally written. Capture time is separate, so adding old notes today does not change their original dates. A note with no known date is still eligible for review.
- Idea review sorts by the sum of implementation stage and days without progress. Stages score 0 (not started), 1 (started), 2 (usable result), or 3 (nearly finished). Time without progress scores 0 before 7 elapsed days, 1 at 7–13 days, 2 at 14–29 days, and 3 from day 30. Ideas without recorded progress count from capture. Review rows show the total and both reasons.
- Use **Made progress** in idea details to log a stage and an optional note. The app saves the time and note for the latest advancement. Opening or editing an idea, linking resources, and marking a review leave its progress time intact.
- Ideas are eligible for review seven days after they were last marked reviewed. Equal scores and reading notes use least recently reviewed first, then capture time and ID. Reading notes have no cooldown. Opening a record does not mark it reviewed. When a group has no eligible records, show an empty state for that group.

## Data model

| Record | Fields and invariants |
| --- | --- |
| Entry | Stable ID, type, capture time, updated time, and optional last-reviewed time. |
| Idea | Original text, status (defaults to **To clarify**), and optional reason to pursue it, open question, next step, and parking reason. Optional progress records the stage, time of the latest advance, and note. Only one idea may have **Try this week** status at a time. |
| Link | HTTP(S) URL, platform derived from its hostname, optional title, and optional reason for saving. |
| Memo | Text, optional title, and original writing time. |
| Reading note | Excerpt, optional book title, and optional original note date. |
| Reference | Idea ID and linked resource ID. Each pair is unique. A resource may be linked to multiple ideas. |
| Reflection | Stable ID, entry ID, text, and timestamp. Each reflection belongs to one idea, saved link, memo or reading note. |

Store associations by ID. Keep references, review dates, and reflections in backups so they survive a restore. Use synthetic data for examples and verification.

## Current implementation

- React and TypeScript clients share the same record and command models. Local mode uses SQLite. In cloud mode, the Vercel API saves records in Supabase. The mobile PWA stores the latest snapshot and pending writes in IndexedDB.
- Export a versioned JSON backup and restore it into an empty instance. Validate the full backup before writing, including record types, references, and the single-focus rule. A failed restore leaves the database unchanged. Backup files are user data and stay outside the repository.
- Save content first and display validation and storage errors in the current form so the submitted text can be corrected or retried. Accept only HTTP(S) URLs and render user-provided text as text.

## Initial browser release implementation order

1. Add local persistence and **Recent**. Verify that each type can be saved with its minimum input and reopened after a reload.
2. Add **Ideas** and **Library**. Verify status changes, single weekly focus, independent resources, and linking or unlinking.
3. Add **Review** and backup/restore. Run through the four workflows from capture to review with demo records before adding automation.

## Initial browser release acceptance checks

- Capture a one-line idea, reload, and find it in **Recent** and **To clarify**. Fill in the smallest next step and select it for this week. Change the selection and verify the old idea moves to the explicitly chosen status.
- Save a URL without a title or an idea, then find it by platform. Associate it with two ideas. Unlink one and verify the other association and library record remain.
- Enter an old book excerpt with no associated idea. Surface it in **Review**, append a dated reflection, and link it to an idea while retaining the original excerpt and book details. Verify that marking an item reviewed lets other candidates surface ahead of it.
- Record progress on an idea and verify that review explains its stage and inactivity scores. Edit the idea or mark it reviewed and confirm its progress time stays intact. Verify the seven-day cooldown and that older backups without progress still restore.
- Export a library containing a focus idea, references, and reflections. Restore it into an empty browser profile, verify the same state, and confirm that an invalid backup leaves the target unchanged.
- Exercise capture, linking, and review at desktop and mobile browser widths. Verify that the main actions are keyboard-accessible and that long URLs wrap or truncate without hiding controls.

## Follow-up releases

Use the initial workflow to decide which improvements matter in daily use. Candidates include bulk Markdown import for old notes, mobile share shortcuts, bidirectional editing across devices, automatic link titles and content snapshots, full-text search of archived articles, and assisted clarification.

## SQLite release scope

- Capture memos on the canvas with an optional title and their original writing time. Search covers title and body. Memos and reading excerpts open in Markdown reading mode. Open the editor to change the source text, or append a dated reflection to a memo. Memos can be linked to an existing idea or used to create a linked idea.
- Ideas can have an optional near-term or long-term horizon with its own filter. From an idea, users can search for and link another idea, with an optional reason. Each pair has one relationship visible from either idea. Creating a follow-up from an idea also creates the relationship.
- Group reading notes by book and capture the quote or viewpoint, its source such as the book and chapter, and the reader's own thoughts. Keep timestamped video clips under their source link, with commentary and selected transcript excerpts or screenshots.
- Each toolbox entry contains only a tool URL. AI clients can look up links and call tools they already have access to. Users can save selected excerpts, captions, or screenshots to the library and link them to ideas.

## Local data API and AI integration

Submit up to 50 organization commands under one revision. If any command fails, the whole batch rolls back.

Use one local SQLite library for the browser UI and external tools. A local application service owns the library and exposes a versioned JSON API. A local MCP endpoint calls the same operations so compatible AI clients can discover and use them. Store the database under the user's application-data directory. Migrate the existing IndexedDB library through its versioned JSON backup, preserving IDs, dates, references, and reflections. Validate the full backup, import it into an empty database in one transaction, and verify the result before switching the UI to the new library.

| Data | Operations exposed through the API |
| --- | --- |
| Ideas | List, search, read, create, edit, archive, and restore. Include the optional near-term or long-term horizon as a filter independent of status. Expose status, weekly focus, open questions, next steps, and progress. |
| Resources | List, search, read, create, and edit quick notes, links, and reading notes. The toolbox supports finding, saving, and removing tool URLs. List, read, add, edit, and remove video clips under a link, including timestamps, commentary, transcript excerpts, and screenshot access when that feature is available. |
| Relationships | List, add, edit, and remove idea-to-resource links and bidirectional idea-to-idea links. A pair of ideas has one relationship, with an optional reason. Expose each edge when reading either idea. |
| Review | Get review candidates and their ranking reasons, append dated reflections, and mark entries reviewed. |
| Library | Export a complete versioned backup and validate and restore a backup through explicit user-approved operations. |

Expose every library data operation supported by the UI. Use stable record IDs, typed inputs and results, bounded pagination, and revision checks on updates. A stale AI edit returns a conflict so the client can reread the record. The UI and AI apply the same validation and transactions, including the single weekly focus rule and relationship uniqueness.

Keep the service on the local computer. Enable AI access in settings, grant read and write access separately, and make access revocable. Ask for explicit confirmation for operations that replace or permanently remove data. Provide connection instructions for local AI clients and describe how data read by a client may be sent to its model provider. Use Ledger's local MCP connection flow as a reference for settings and key management. A cloud-only AI client requires a separate authenticated remote connection design.

Build and verify the migration and shared operations first, then expose them through MCP. The initial acceptance flow is to search for a long-term idea, read related notes and a timestamped video excerpt, and use the AI client to create and link a small follow-up. Verify that the browser shows the new records, a stale edit preserves newer work, revoking access blocks requests, and a full backup restores the relationships.

## Private PWA sync and acceptance

Queue each mobile write with its own UUID and timestamp. Upload sources before their reflections and linked ideas. Keep each write pending until the phone receives its matching receipt and sees the entry or reflection in a snapshot at or above the receipt revision. New writes during upload follow in order. Retries reuse the UUID and payload. Desktop and MCP edits use the observed revision.

1. After the first sync, go offline and save a link with a title. Save a second URL for the same article with different share parameters. Append a reflection to the original and create an idea from it. Reload and verify both directions of the reference.
2. Write a separate record on desktop. Reconnect the phone and simulate a lost receipt. Verify that the desktop record survives and there is one source, one reflection and one linked idea. Search by reflection and place both cards to see the connection.
3. Choose **Save another copy** and verify the second URL is preserved. Export and restore into an empty library. Confirm the references, timestamps and reflections survive.

## Local SQLite mobile quick-note sync

SQLite on the computer is the primary library. An authorized phone opens the separately configured HTTPS capture endpoint and **appends new quick notes one at a time**. Users edit synced notes on the computer.

1. On save, the phone assigns a stable ID, persists the text and original capture time, and shows **Pending sync**. It sends pending notes while the page is open and the computer is reachable. Pending notes remain on the phone when the computer is off or the connection fails.
2. The service inserts notes with new IDs. A retry with an existing ID receives an acknowledgement, so each ID creates one record. Keep the original capture time and record the receipt time separately.
3. The phone shows **Synced** after acknowledgement. Find the note in **Library** on the computer, link it to an idea, or edit it. Desktop and AI edits use the same revision checks.

For acceptance, seed the desktop library and capture one note on the phone while offline. Verify that it remains pending after closing and reopening the page. Reconnect, simulate a successful insert with a lost acknowledgement, and retry with the original ID. Verify that the desktop gains one record, its existing records and links are intact, and the phone reports success. Edit the note on the computer and verify that a late retry only returns an acknowledgement.
