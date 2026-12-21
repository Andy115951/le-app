# Personal Idea Manager

English | [简体中文](./README.zh-CN.md)

Capture ideas, save links, collect reading notes, and review what to do next. The desktop application stores the library in local SQLite. See the [development plan](../docs/IDEA-MANAGER.md) for the workflows and acceptance criteria.

## Run locally

Use Node.js 22.13 or newer. Run these commands in this directory.

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5177/>. To run the production bundle, stop the development server and run `npm run build` followed by `npm start`. Use a separate `IDEA_DATA_DIR` when working with demo data. The default database lives in the operating system's application data directory under `Shinian` or `shinian`. The desktop service listens on loopback.

## Move earlier browser records to SQLite

Open the same browser profile and address used for the IndexedDB version. When the SQLite library is empty, the app offers to import the old records. Select **Import into local SQLite**. The app validates the backup and verifies the restored data inside a transaction before showing the migrated records.

You can also export the old browser records under **Backup and restore**, then check and approve the backup in an empty SQLite library. Backups include stable IDs, the original dates, links, progress, reflections, and any video screenshots. Keep backup files outside the repository.

## Use the canvas

Double-click an empty spot or use **Capture** to save an idea, memo, link, or reading excerpt. Pasting an HTTP(S) URL or a short shared title with one URL fills the link fields. Tables, lists, and multi-paragraph notes with a URL stay in the draft body. Use **Review** to bring older ideas and excerpts back to the canvas. Archive a mistaken entry from its details, and restore it from **Library**.

Give a memo a title if useful. Memos and reading excerpts show Markdown tables, lists, headings, quotes, and code when opened. Choose **Edit** to change the source text. Append dated observations under a memo’s **Follow-up reflections**.

Drag a card with the mouse or by its move handle. You can also activate the handle and click an empty spot, or use the arrow keys and press Enter. Open a record to place it on the canvas or hide its card. SQLite and backups preserve saved positions, and the browser remembers where you scrolled.

Drag empty space to pan with a mouse, or scroll to move around. Use the zoom buttons, or hold Ctrl or Command and scroll over the area you want to inspect. **Fit all cards** shows every card on the canvas. Use **Find card** to jump to a specific card. The browser also remembers the zoom level.

Select **Group**, then drag out a frame from empty space or select two corners. Name the frame and drag its title to move the cards inside. Select the title to rename or remove the frame, or choose where to move it. Drag a card’s link handle to another card, or select the handle and then the destination card. Select the button on a line to edit its reason or unlink the cards.

## Connect a local AI client

1. In **Connection settings**, choose **Allow read** or **Allow write** and save. The app displays the token when it issues or rotates it.
2. Configure a Streamable HTTP MCP connection to `http://127.0.0.1:5177/mcp` with the header `Authorization: Bearer <local token>`. Store the token in your client's local settings. To revoke permissions, clear the corresponding switch and save.
3. Use `ideas_list` to search, `ideas_read` to open related records, and `ideas_write` with the returned revision to make changes. When a write reports a conflict, read the current version before deciding what to change. You can list tool URLs and use them with external tools you already authorized in your AI client.
4. Use `ideas_canvas` to read card IDs, positions, and connections. With write permission, `ideas_write` can place a new idea, move or hide an existing card, and update its content or associations.

The client may send returned records to its model provider. See [Local API](./server/API.md) for request formats and backup approval.

## Connect a phone

Configure a reachable local hostname, a certificate for it that the phone trusts, and the matching private key. Keep certificates and keys outside the repository. Start the desktop service with these environment variables.

| Variable | Purpose |
| --- | --- |
| `IDEA_MOBILE_HOST` | Hostname and optional HTTPS port the phone uses, such as `ideas.example.test:5443`. |
| `IDEA_MOBILE_CERT` | Path to the PEM certificate or certificate chain. |
| `IDEA_MOBILE_KEY` | Path to the matching PEM private key. |

In **Connection settings**, create a phone authorization link and open it on the phone while connected to the computer. Wait for the page to load before going offline. Pending memos survive closing the page. The phone sends them when it can reach the computer again. Edit synced memos in the desktop library. Use **Revoke phone permission** to close that authorization.

## Checks

```sh
npm test
npm run build
npm run test:integration
```

Integration checks use synthetic records and ephemeral loopback listeners for the HTTP API, MCP, and mobile upload protocol.
