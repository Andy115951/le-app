# Personal Idea Manager — Development Plan

English | [简体中文](./IDEA-MANAGER.zh-CN.md)

Status · Browser release and next release plan

## Goal

Give one person a place to capture recent ideas, decide what to pursue, keep links worth finding again, and revisit old reading notes. A link or note can be saved immediately and associated with an idea later. The first release should make all four workflows usable with manual input.

## Screens and workflows

| Screen | Current browser behavior |
| --- | --- |
| **Recent** | Open here by default. Quickly save an idea, link, or reading note. The feed lists all three types by newest capture time. Ideas need only one line, links need only a URL, and notes need only an excerpt. Other fields can be filled in later. |
| **Ideas** | See ideas grouped by **To clarify**, **Try this week**, and **Parked**. Open an idea to edit why it matters, what is still unclear, the smallest next step, and an optional reason for parking it. The weekly focus is a manual choice of zero or one idea. Choosing another asks where to move the current focus before applying both changes together. |
| **Library** | Find saved links and reading notes, including those with no associated ideas. Filter by type and source, and search titles, URLs, the reason a link was saved, book titles, and excerpts. Open a record to link it to one or more ideas. Removing an association keeps both records. |
| **Review** | On demand, show up to two ideas from **To clarify** or **Parked** and up to two saved reading notes. Reading notes can appear on their own. Open a record, link it to an idea, append a dated reflection, or mark it reviewed. Appending a reflection keeps the original idea or excerpt intact. |

### Capture and review rules

- Pasting a link must save it immediately without fetching the page. The app recognizes WeChat and X by hostname, including `twitter.com` links, and groups other HTTP(S) links as general web. Preserve the submitted URL. Title and reason for saving are optional and editable.
- A reading note can record a book title and the date the note was originally written. Capture time is separate, so adding old notes today does not change their original dates. A note with no known date is still eligible for review.
- Idea review sorts by the sum of implementation stage and days without progress. Stages score 0 (not started), 1 (started), 2 (usable result), or 3 (nearly finished). Time without progress scores 0 before 7 elapsed days, 1 at 7–13 days, 2 at 14–29 days, and 3 from day 30. Ideas without recorded progress count from capture. Review rows show the total and both reasons.
- Use **Made progress** in idea details to log a stage and an optional note. The app saves the time and note for the latest advancement. Opening or editing an idea, linking resources, and marking a review leave its progress time intact.
- Ideas are eligible for review seven days after they were last marked reviewed. Equal scores and reading notes use least recently reviewed first, then capture time and ID. Reading notes have no cooldown. Opening a record does not mark it reviewed. When a group has no eligible records, show an empty state for that group.

## Data model

| Record | Fields and invariants |
| --- | --- |
| Entry | Stable ID, type, capture time, updated time, and optional last-reviewed time. The type selects one of the three payloads below. |
| Idea | Original text, status (defaults to **To clarify**), and optional reason to pursue it, open question, next step, and parking reason. Optional progress records the stage, time of the latest advance, and note. Only one idea may have **Try this week** status at a time. |
| Link | HTTP(S) URL, platform derived from its hostname, optional title, and optional reason for saving. |
| Reading note | Excerpt, optional book title, and optional original note date. |
| Reference | Idea ID and linked resource ID. Each pair is unique. A link or reading note may reference multiple ideas. |
| Reflection | Stable ID, entry ID, text, and timestamp. Review adds a separate reflection entry for an idea or reading note. |

Store associations by ID. Keep references, review dates, and reflections in backups so they survive a restore. Use synthetic data for examples and verification.

## Current implementation

- The browser release uses React, TypeScript, and IndexedDB. Records belong to the current browser profile and origin. The next release uses SQLite on the computer as the primary library.
- Export a versioned JSON backup and restore it into an empty instance. Validate the full backup before writing, including record types, references, and the single-focus rule. A failed restore leaves the database unchanged. Backup files are user data and stay outside the repository.
- Save content first and display validation and storage errors in the current form so the submitted text can be corrected or retried. Accept only HTTP(S) URLs and render user-provided text as text.

## Browser release implementation order

1. Add local persistence and **Recent**. Verify that each type can be saved with its minimum input and reopened after a reload.
2. Add **Ideas** and **Library**. Verify status changes, single weekly focus, independent resources, and linking or unlinking.
3. Add **Review** and backup/restore. Run through the four workflows from capture to review with demo records before adding automation.

## Browser release acceptance checks

- Capture a one-line idea, reload, and find it in **Recent** and **To clarify**. Fill in the smallest next step and select it for this week. Change the selection and verify the old idea moves to the explicitly chosen status.
- Save a URL without a title or an idea, then find it by platform. Associate it with two ideas. Unlink one and verify the other association and library record remain.
- Enter an old book excerpt with no associated idea. Surface it in **Review**, append a dated reflection, and link it to an idea while retaining the original excerpt and book details. Verify that marking an item reviewed lets other candidates surface ahead of it.
- Record progress on an idea and verify that review explains its stage and inactivity scores. Edit the idea or mark it reviewed and confirm its progress time stays intact. Verify the seven-day cooldown and that older backups without progress still restore.
- Export a library containing a focus idea, references, and reflections. Restore it into an empty browser profile, verify the same state, and confirm that an invalid backup leaves the target unchanged.
- Exercise capture, linking, and review at desktop and mobile browser widths. Verify that the main actions are keyboard-accessible and that long URLs wrap or truncate without hiding controls.

## Follow-up releases

Use the initial workflow to decide which improvements matter in daily use. Candidates include bulk Markdown import for old notes, mobile share shortcuts, bidirectional editing across devices, automatic link titles and content snapshots, full-text search of archived articles, and assisted clarification.

## Next release scope

- Add quick notes to **Recent**. Text is sufficient to save a note with its original capture time. Users can search notes, link them to existing ideas, or create an idea from a note and link them in the same operation.
- Ideas can have an optional near-term or long-term horizon with its own filter. From an idea, users can search for and link another idea, with an optional reason. Each pair has one relationship visible from either idea. Creating a follow-up from an idea also creates the relationship.
- Group reading notes by book and capture the quote or viewpoint, its source such as the book and chapter, and the reader's own thoughts. Keep timestamped video clips under their source link, with commentary and selected transcript excerpts or screenshots.
- Each toolbox entry contains only a tool URL. AI clients can look up links and call tools they already have access to. Users can save selected excerpts, captions, or screenshots to the library and link them to ideas.

## Local data API and AI integration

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

## Mobile quick-note sync

The next release uses SQLite on the computer as the primary library. An authorized phone connects to the desktop capture endpoint and **appends new quick notes one at a time**. Users edit synced notes on the computer.

1. On save, the phone assigns a stable ID, persists the text and original capture time, and shows **Pending sync**. It sends pending notes while the page is open and the computer is reachable. Pending notes remain on the phone when the computer is off or the connection fails.
2. The service inserts notes with new IDs. A retry with an existing ID receives an acknowledgement, so each ID creates one record. Keep the original capture time and record the receipt time separately.
3. The phone shows **Synced** after acknowledgement. Refresh **Recent** on the computer to see the note, link it to an idea, or edit it. Desktop and AI edits use the same revision checks.

For acceptance, seed the desktop library and capture one note on the phone while offline. Verify that it remains pending after closing and reopening the page. Reconnect, simulate a successful insert with a lost acknowledgement, and retry with the original ID. Verify that the desktop gains one record, its existing records and links are intact, and the phone reports success. Edit the note on the computer and verify that a late retry only returns an acknowledgement.
