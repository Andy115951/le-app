# Personal Idea Manager API

English | [简体中文](./API.zh-CN.md)

The desktop serves the browser and local clients on `http://127.0.0.1:5177`. JSON HTTP clients use `/api/v1`. AI clients can also use Streamable HTTP at `/mcp`. The desktop web app uses `X-Idea-Local: 1` on the loopback address. External AI clients use a bearer token with the permissions set in **Connection settings**.

| Method and path | Permission | Result |
| --- | --- | --- |
| `GET /entries` | Read | Paginated records. Supported filters include `type`, `query`, `horizon`, `status`, `archived`, and `linkId`. Use `offset` and `limit` (1–100). |
| `GET /entries/{id}` | Read | One record with associations, reflections and a preview of its video clips. Query clips by link ID for the full paginated list. Read individual clip records for screenshots. |
| `GET /canvas` | Read | Canvas card IDs, types, titles, positions, placement flags and connections. Link cards include `url` and `reason`. Ideas include `status`. Use `offset` and `limit` (1–100), or call `ideas_canvas` in MCP. |
| `GET /review` | Read | Idea and reading-note candidates with review weights for ideas. |
| `POST /commands` | Write | Apply a validated command with the observed `revision`. Returns the new revision and created ID if applicable. |
| `GET /backup` | Read | Full backup in `text` and the current revision. |
| `POST /backup/check` | Write | Validated counts for a backup in `text`. |
| `POST /backup/restore` | Write and approval | Restore `text` into an empty library with `revision` and an `approval` for the exact backup. |

Command shapes are defined in [operations.ts](../src/operations.ts) and exposed to MCP clients in the `ideas_write` tool schema. A stale `revision` returns HTTP 409 or a 409 tool error. Refresh the current records before resubmitting.

Send `{ "op": "reflection", "id": "<entry-id>", "text": "Sketch the trail" }` to append a dated reflection to a link, memo, reading note or idea. Search includes reflections. Read the source with `ideas_read` to retrieve its reflections and references. Only ideas and reading notes accept the `review` command.

Send `{ "op": "capture", "parentId": "<source-id>", "input": { "type": "idea", "content": "Draw a map" } }` to create and link an idea atomically. A link, memo or reading note creates a reference. A parent idea creates an idea-to-idea relationship. The optional `relationReason` describes the connection. An invalid source fails the write.

Use `{ "op": "batch", "commands": [...] }` with one observed revision to submit 1–50 commands in order. The app commits the whole batch with one revision increment. Any failure rolls back all items. Nested batches and `removeResource` are rejected. The returned `ids` array matches the command order and includes `null` when a command returned no record ID.

Use `archiveResource` with `id` and `archive` for a memo, link, or reading note. Active lists, canvas and review exclude archived records. Use `archived: "archived"` or `archived: "all"` with the list API, and pass `archive: false` to restore the record and its prior canvas placement.

Memo titles are optional in `capture.input.title` and `editResource.patch.title`. When editing, omitting `title` keeps the existing value and an empty string clears it. Search covers the title and original body. Read the record by ID to get the original Markdown and dated reflections. Use `reflection` with the memo ID to append a new observation.

Canvas positions use integer coordinates `{x, y}` from 0 through 12,000. Supply `position` with `capture` to place a new card in the same write. Send `setCanvas` with `id` and `position` to place or move any record, or use `position: null` to hide its card. A canvas page returns connections whose `from` card is on that page. Both endpoints appear on the canvas. Read each card by ID for full content and associations. A card with `placed: false` has an automatic position.

Each canvas page includes `groups`. A group contains `id`, `title`, `x`, `y`, `width`, `height`, and the `cardIds` centered inside it. Send `saveCanvasGroup` with `title` and `bounds: {x, y, width, height}` to create a frame. Include an existing `id` to update the frame. Send `moveCanvasGroup` with `id` and the target `position` to move the frame and its cards together. Send `removeCanvasGroup` with `id` to remove the frame and keep the cards in place.

Send `canvasRelation` with card IDs `from` and `to`, `linked`, and an optional `reason`. Links involving an idea use the existing idea associations. Links between resources are available in `resourceRelations` when reading a record. Set `linked: false` to unlink the cards.

Backup restore approval is issued by the desktop interface after confirmation. Desktop calls `POST /backup/approve` with `text`, `revision` and `confirm: true`, then uses the returned one-time approval. The desktop may also approve a particular tool or clip removal at `POST /removal/approve` with `id`, `revision` and `confirm: true`. Both approvals expire in five minutes. The desktop app prompts before performing a removal. An AI client additionally needs the approval for a `removeResource` command.

Mobile capture uses a separate opt-in HTTPS listener. Send `POST /mobile/api/v1/notes` with its phone token and JSON containing a stable UUID `id`, `text`, and `writtenAt` in ISO UTC format. A successful response contains `id` and `receivedAt`. Retrying the same ID returns that receipt.

## Private cloud

The deployed PWA uses the same API and `/mcp` tool schemas. Browser calls identify the owner with the signed `HttpOnly`, `Secure`, `SameSite=Strict` session cookie and `X-Idea-Local: 1`. The header alone grants no access. AI uses a separately managed bearer token. Approval tokens expire in five minutes and are consumed in the database transaction that commits the approved command.

- `POST /api/v1/mobile` accepts an owner session and one [mobile operation](../src/operations.ts). A capture sends `op: "capture"`, a stable UUID `id`, ISO UTC `createdAt`, and `input` with `type` (`memo`, `idea`, `link`, or `note`), `content`, and optional fields. A new idea may include a top-level `parentId`. A reflection sends `op: "reflection"`, its own UUID `id`, `createdAt`, target `entryId`, and `text`. Upload the source first when creating linked records offline.
- `POST /api/v1/shortcut` accepts a shortcut token and a JSON object with `url` or `text`, plus optional `title` and UUID `id`. Include the same `id` and content when resending one share. If the caller omits `id`, the server allocates a new one for each request. The token can create records through this route and cannot read the library or call MCP.
- Both routes return the original `{id, revision}` receipt on a retry of the same record. A reused UUID with different content returns 409. These routes merge append-only requests against the latest revision. Editing existing records and layout still requires the observed revision. Cloud writes and restores reject embedded screenshots.
- Duplicate link prompts run in the mobile and canvas save forms. API, MCP and Shortcut captures preserve the supplied URL and permit multiple records with the same URL.
