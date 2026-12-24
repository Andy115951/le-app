# Personal Idea Manager

English | [简体中文](./README.zh-CN.md)

Capture ideas, save links, collect reading notes, and review what to do next. Run locally with SQLite or deploy a private cloud library for desktop and mobile. See the [development plan](../docs/IDEA-MANAGER.md) for the workflows and acceptance criteria.

## Deploy a private PWA

1. In a dedicated Supabase project, apply the [database migration](./supabase/migrations/202612220001_idea_library.sql). The library, credentials, approvals, and upload receipts have row-level security and grant access only to the server role.
2. Create a Vercel project with `idea-manager` as its root and Node.js 22. The included `vercel.json` builds the PWA and routes its API. Set the five variables listed in [.env.example](./.env.example) in Vercel. `IDEA_ORIGIN` is the exact HTTPS address you will visit, without a trailing path. Generate two different random values for `IDEA_OWNER_PASSWORD` and `IDEA_SESSION_SECRET`, for example with `openssl rand -hex 32` twice. Keep the password in a password manager. Use the Supabase secret or legacy `service_role` key for `SUPABASE_SERVICE_ROLE_KEY`. Use a separate Supabase database for previews that need working APIs.
3. Open the deployed address and sign in. On iPhone use Safari’s **Add to Home Screen** and **Open as Web App**. On Android install the site from Chrome. Open the installed app, sign in, and wait for the first sync before going offline. Mobile capture, search, Markdown tables, and new reflections work on the stored copy. Pending writes are sent when the app is open and can reach the server. **Export device backup** includes records still waiting to sync. The desktop uses the canvas and its **Backup and restore** dialog.
4. On desktop, issue an AI token in **Connection settings**. Connect an MCP client that supports Streamable HTTP and an `Authorization: Bearer` header to `/mcp` on the deployed origin. Verify the connection with a synthetic note before enabling write access.

Mobile capture detects links and keeps the current draft on the device. Save a record to start the next one in automatic mode. New mobile records appear under **Recent captures** alongside the desktop canvas. Use canvas search to find active records by content or reflections. Select a result to locate its card or put it on the canvas.

### From a saved article to an idea

1. Paste a link with a short title. On mobile, expand **Title and notes** to preview the detected title or type a replacement.
2. If mobile capture or the canvas recognizes a saved link, choose **View original record**, add a reflection, or select **Save another copy**. The check ignores common sharing parameters and keeps the full URL you saved. Offline, it checks the local copy and pending records.
3. Open a link, memo or reading note and save a dated reflection. Choose **Create idea from this**, write the idea, then select **Create and link idea**. The new idea opens with a reference to the original. Follow that reference to read the source and its reflections again.

The phone can save the source, reflections and idea offline in sequence. After sync, search for words in a reflection on desktop to find the source. Place both cards on the canvas to see the connection.

### Sign in with a device PIN

Apply the [passkey migration](./supabase/migrations/202612220002_idea_passkeys.sql) before deploying passkey support. Sign in with the owner password once. On a phone open **Settings** at the top right, then **Passkeys**. On desktop open **Connection settings**, then **Passkeys**. Choose **Add passkey** and confirm with your device’s PIN, fingerprint, or face recognition as prompted. The next time you sign in, select **Sign in with a passkey**. Keep your owner password for recovery. The browser handles the PIN locally. To remove a credential, select **Remove** beside its device name.

### Import and share

Export the SQLite library from **Backup and restore**, then import the JSON from the same dialog in an empty cloud library. Stable record IDs, dates, reflections, groups, and relations carry over. The cloud version accepts text-only video clips. If a local backup contains embedded screenshots, retain the original and remove only the `screenshot` fields from a copy of its clip entries before importing. Cloud capacity also limits the complete export and its MCP response to fit Vercel's function payload limit.

On Android, share text or a URL from the system share sheet to the installed PWA, then confirm the draft. On iPhone, paste into the installed PWA, or create a Shortcut that accepts URLs and text from the share sheet. In **Connection settings**, generate a shortcut token. In Shortcuts, use **Get Contents of URL** to `POST` JSON to `/api/v1/shortcut` with `Authorization: Bearer <shortcut token>`. Send a `url` field for a URL or `text` for plain text. An optional `title` sets the card title. Check for a successful response before showing a saved notification. The shortcut requires connectivity. The API details and retry ID are in the [API guide](./server/API.md#private-cloud).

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

Give a memo a title if useful. Memos, reading excerpts and link notes show Markdown tables, lists, headings, quotes, and code when opened. Choose **Edit** to change the source text. Open **Follow-up reflections** on a link or memo to append dated observations.

Drag a card with the mouse or by its move handle. You can also activate the handle and click an empty spot, or use the arrow keys and press Enter. Open a record to place it on the canvas or hide its card. SQLite and backups preserve saved positions, and the browser remembers where you scrolled.

Drag empty space to pan with a mouse, or scroll to move around. Use the zoom buttons, or hold Ctrl or Command and scroll over the area you want to inspect. **Fit all cards** shows every card on the canvas. Use **Search all** to find saved records and jump to their cards. The browser also remembers the zoom level.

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
npm run build:cloud
npm run test:integration
```

Integration checks use synthetic records and ephemeral loopback listeners for the HTTP API, MCP, and mobile upload protocol.
