# Diary Inbox · 留一句

English | [简体中文](./README.zh-CN.md)

[Product plan and development progress](./docs/PRODUCT-PLAN.md)

An offline diary for Android and a computer's local browser. Each device keeps its own SQLite copy and exchanges entries manually, without cloud accounts or hosted databases.

## Start

Use Node.js 22.13 or newer. Install this app's dependencies independently of the repository root:

```sh
npm ci
npm run build:web
npm run desktop
```

Open `http://127.0.0.1:47831`. The browser is the interface to a local Node.js process; SQLite stores the diary in the operating system's local application-data directory under `diary-inbox`. Override it with `DIARY_DATA_DIR`, outside tracked repository content.

For Android development, install Java and the Android SDK, connect a device or start an emulator, then run `npm run android`. `npm start` runs Metro for the installed development client. Build a standalone APK from the generated Android project when installing without Metro. Native projects, APKs, and signing files stay untracked.

For a Windows 10/11 x64 portable ZIP, run `npm run build:windows`. The package under `artifacts/windows/` includes the verified official Node.js runtime and only the compiled application, public browser assets, and required libraries. Extract it and double-click `Start-Diary.cmd` or `Start-Phone-Sync.cmd`; Node.js installation is unnecessary. See [Windows instructions](./desktop/WINDOWS.md). The build script needs `zip` and `unzip` on macOS/Linux, or PowerShell on Windows, and runs a synthetic smoke test of the packaged backend on its host OS. Windows-native execution still requires testing on Windows.

## App lock and storage

Diary content, dates, and version history are stored as **plaintext** in SQLite and `.diary` backups. The app lock only controls access through the interface; it does not protect files against someone who can read local storage. Any non-empty password is accepted, including one character. Opening compares a single salted SHA-256 verifier, without repeated key derivation. The actual password is not stored.

You can skip setting a password when starting or importing a diary. Use **My → App lock** to enable the lock or to change or turn it off with the current password. Existing passwords continue to work after upgrading. With the app lock enabled, Android locks when backgrounded and the computer locks after five minutes without pointer or keyboard activity.

When another computer window enables the lock or changes its password, the current window asks you to unlock again. Text that was still being written or edited can be saved after unlocking.

On Android 13 and later, the recent apps screen hides diary previews whether the app lock is on or off. You can still take a screenshot while the diary is open.

On Android 11 or later with a secure screen lock, you can separately enable **Allow reset with phone screen lock** after verifying your app password and the device credential. This option starts off. After enrollment, use **Forgot password?** and complete Android's PIN, pattern or password prompt to set a new app password. The journal and revision history are preserved. If recovery is unavailable, restore a backup on a blank device. Lock and recovery settings stay on each device and are excluded from backups and LAN sync.

## Connect devices

On a blank device, choose **Create diary** or **Import diary backup** on the welcome screen. Android also offers **Receive diary from computer**. After confirming a backup or received diary, you can set a local app password or open it without one.

1. Create the diary on **one device**. Export a `.diary` backup and import it on the other blank device. Independently created diaries cannot be merged.
2. For phone sync, close any running desktop service and start `npm run desktop:lan` or **Start-Phone-Sync.cmd** in the portable Windows package. Open and unlock the desktop diary, then generate a five-minute pairing code under **My → LAN sync**. That section shows whether LAN mode is active.
3. Connect both devices to the same Wi-Fi. Scan the code on Android to receive or synchronize the diary. Select the computer address on the phone's subnet and allow port 47831 on a trusted private network.
4. While the unlocked computer page is visible, it picks up changes from phone sync or another desktop window and shows the latest phone sync summary. Use **Refresh diaries** to check immediately. To send later computer edits to the phone, start another sync on Android.

When the latest phone sync brings no new versions, the computer also shows the last sync that brought new versions, if available.

After a sync brings new versions, open **View sync details** to see the affected diaries, including diaries moved to Trash. Open a diary and use **Previous** or **Next** to read entries from the same sync in list order. Returning to sync details brings you back to the last entry you read. A later sync without new versions still leaves the last received details available. Earlier summaries without entry IDs remain readable as counts.

After a successful Android sync with a current pairing code, **Sync again with the last computer** reuses the pairing until its deadline. Android keeps this shortcut in memory while the diary is open. Generate a new code if the old one expires or the computer closes pairing.

An unfinished draft can stay open while saved versions sync or a backup is restored. If Quick write cannot save the draft, it remains available on the current device for you to finish.

The default service listens only on loopback. LAN mode exposes only the paired sync endpoint; UI, SQLite APIs, session initialization, and pairing controls require local access with Host and Origin checks. Pairing keys expire after five minutes and can be closed manually. LAN requests and responses remain AES-GCM encrypted with separate directions, request binding, and replay checks, even though diary files are plaintext. Do not publicly deploy or port-forward this local service. Protect the QR code as a temporary key.

## Daily use and backups

In the editor, choose **Add photo** to attach one JPEG or PNG up to 5 MiB. A photo can be a diary entry by itself. Use **View photo** in the saved entry or in its version history. Replacing or removing a photo from an entry keeps it in earlier versions. `.diary` backups include those photos, and photo sync requires current builds on both devices.

In the photo viewer, choose **Download original** on desktop or **Share original** on Android. The exported file keeps the original image bytes. Android opens the system share panel, where you can choose a destination.

Use **Only with photos** in the diary list to find entries with photos. Combine it with dates, keywords, or other filters and save the combination as a saved filter. Turn on **Include version history** during a keyword search to find photos attached to older versions.

On Android, open **Me → Writing reminder**, choose every day, Monday through Friday, or Saturday and Sunday, then enter a time such as `21:00` and enable reminders. The schedule follows the phone's local time zone. Android 13 and later may ask for notification permission. You can change the schedule or turn it off from the same card. Android may deliver it later than the chosen time. The notification contains a generic writing prompt. Reminder settings stay on the phone.

On Android, share text or a link from another app to **留一句**. Open or unlock the diary, scroll through the full text, then choose **Save as new draft**. Find it under **Quick write → Unsaved drafts**. Shares longer than 50,000 characters show a partial preview and must be shortened in the source app before sharing again.

In **Quick write**, you can browse the diary after an autosave fails. Use **Keep as draft** to clear the editor and resume the text later from **Unsaved drafts**. Opening another draft also keeps the pending Quick write text in that list. When editing a saved entry, **Keep as draft** returns you to the saved version. Resume that draft from the entry or from **Quick write → Unsaved drafts**.

The editor marks an invalid date or blank body beside the field. Clearing the body leaves the saved entry intact. Use **Delete** to move it to Trash.

In the desktop browser, another tab in the same profile can resume a draft after you use **Keep as draft** or close its editor tab. The open editor has exclusive access in browsers that support Web Locks. Confirming a discard checks that the preview still matches the current draft.

Use **Export draft text** under **Unsaved drafts** to save a plaintext copy without opening the editor. If reading the latest saved diary fails during backup, you can retry or export the versions already loaded in the app. The resulting `-loaded.diary` file may omit recent saves from another window or device.

- Select anywhere on a saved entry card to open it. Select **Edit** to change the date or text, then select **Save changes** to create a new revision. **Cancel editing** returns to the saved entry.
- When reading from the diary list, use **Previous entry** and **Next entry** to browse the current results in list order. Returning to the list keeps its filters and scroll position.
- When a sync updates an entry you are reading, use **View latest version** or **Compare current versions** to switch from the version you opened. Editing, favoriting, and deleting are available on the current version. If the entry moves to Trash, the reading view shows its Trash status.
- Select a tag on a diary's reading page to open the diary list with that tag as the only filter.
- The diary list groups entries by month. Combine date, text, tag, mood and favorite filters. Choose one day, select **Date range** and choose both endpoints, or select **Filter whole month** for the month shown in the calendar. **New entry** pre-fills a single filtered day or opens a date picker with the filtered period highlighted.
- Select **Sort by last modified** to find recently edited entries regardless of their diary date. The list shows the modification time, keeps your filters, and uses the same order for **Previous entry** and **Next entry**.
- Daily counts and **Months with entries** follow the active search and other non-date filters. The calendar uses dots when the grid is too narrow for counts. You can jump directly to a matching month outside the current date range, then reopen the calendar and pick a day with one tap.
- If a search or filter combination has no results, the diary suggests removing one condition and shows how many entries it would find. If several conditions need to be removed, **Search by keywords only** is available when those keywords have matches.
- Open **Saved filters** to name and save the current conditions and sort order. You can also save **Recently modified** by itself. Older saved filters retain the current sort order when applied. Saved filters belong to the current diary on this device or browser profile.
- Edit a saved filter to rename it or replace its conditions and sort order with the diary list's current settings. The editor previews the saved settings before you save.
- Renaming or merging a tag updates the corresponding tag in this device's saved filters. If conflicting entries are skipped and still use the old tag, those filters keep the old tag so you can find them.
- The diary list and Trash render cards near the visible area. Search covers the entire diary. Select **Clear search** to keep the other filters, or select the diary tab again to return to the top. On the desktop diary list, Ctrl+F or Command+F focuses the search field.
- Separate search terms with spaces. All terms must match the same diary version, and they can match different fields. Put a phrase in straight, curly, or full-width double quotes to match its words in order within one field, including across a line break. Search also matches across full-width and half-width Latin letters, digits, and corresponding punctuation. In Trash, the search uses the latest saved text, date, tags, and mood.
- Search results show the matching versions and use their diary dates or modification times for sorting. Open a result to see matching fields and body text highlighted in context. Use **Compare conflicting versions** to see the other versions, then return to the selected one. Use **Previous match** and **Next match** to browse excerpts above the full entry. For more than five matches, use **Jump to match** to enter its number.
- Search starts with current versions. After entering a keyword, turn on **Include version history** to search past versions of entries in the diary. Each entry shows one match based on the chosen sort order. Open **Version history** from a result to use the same keywords and any date, tag, mood, or favorite filters in that entry. These filters use the values recorded in each version. You can clear keywords or remove the imported filters within the version list. The diary list keeps its original settings. Saved filters can keep the search scope. The Trash has its own search.
- With an active filter, use **Export filtered results** to save matching versions as Markdown. The confirmation shows the number of entries and versions. A conflicting version is included only if it matches the filters.
- In a reading view, historical preview, or conflict card, use **Export this version** to save that version's date, text, tags, mood, and favorite status in a Markdown file.
- Markdown export wraps bodies with date headings, unclosed code fences, or leading and trailing blank lines so Diary Inbox can read them back with their formatting. Imported line endings are normalized to LF.
- Markdown import preview shows new sections by default. Use **Show existing sections** to inspect duplicates. **View full text** expands a section without changing which sections are selected for import.
- If the selection exceeds local capacity, deselect sections or use **Select sections that fit in file order** to keep the selected sections that fit. The diary changes only after confirmation.
- Under **My → Markdown import and export**, select a UTF-8 file with one `# YYYY-MM-DD` heading per diary section. The preview checks the date, body, tags, favorite status, and mood against existing entries, including history and Trash. Tag order and capitalization do not affect matching. Select the new sections to import. Unlocking resumes the same selection if the app locks. Repeated sections can be added up to the number in the file. Use a `.diary` backup to restore the complete version history.
- At desktop widths of 1160 pixels or more, the diary list and its reader or editor sit side by side with independent scrolling. Narrow windows use a single column. Ctrl+Alt+N or Command+Option+N starts an entry, and Ctrl+S or Command+S saves the open editor.
- Open **Review** for a month of entries and the number of days with entries. It starts with the current month if it has entries, or the latest month with entries. Use **Choose month** to jump directly to a recorded month. The list shows each month's entry count. Entries in Trash are excluded.
- In **Review**, **Random memory** opens a saved diary from before today, and **On this day** reveals entries with the same month and day in previous years. Use **My → Review** to hide both controls on this device. Monthly review remains available.
- Use **Previous** and **Next** to read through the selected month or the **On this day** results. Returning to Review keeps the month and list position.
- From a recorded month in Review, choose **View in diary list** to apply that month as the only filter. You can then search within it or start an entry on a day in that month.
- Choose **View by day** for the daily counts in that month. Select a recorded day to open its diary list. Multiple versions of the same entry on a day count as one entry.
- Open **Topics and moods** in the monthly review to see how many entries use each tag or mood. Select one to open the diary list filtered to that month and value. Each entry counts once per tag or mood, including when matching versions conflict. The counts use current versions dated within the month.
- Open **Year in review** to see the year's totals and the months with entries. Select a month to return to its monthly review, or open the entire year in the diary list. The annual total counts each diary once even if conflicting versions appear in different months.
- In **My → Appearance**, choose a light or dark palette and one of three diary text sizes. The size applies to writing, reading, and entry previews. These preferences are stored on this device or in the current browser profile.
- Add optional tags while writing or editing. Type tags or use **Choose existing tags** to search for and toggle tags already used in the diary. You can set or clear a mood from the editor and use **Favorite** in a diary's details to mark it. Tags, mood and favorites travel with diary versions in backups and sync. Update both devices before editing entries with these fields on both.
- **Filter by tag** shows how many current entries use each tag across the diary. Sort by name or usage and select a tag to combine it with your other filters. Conflicting versions count once per entry and Trash is excluded.
- Choose **Untagged** under **Filter by tag** to find current versions without tags. Combine it with other conditions or keep it as a saved filter.
- Select a tag in the diary list and open **Rename tag** to preview a rename across the diary. Renaming to an existing tag combines them on each entry. Confirming creates new versions for entries without conflicts and keeps their history. If the diary locks while you are renaming a tag, unlock to recover the name you entered and preview the affected entries again.
- Open **Version history** in a diary's details to search all its versions by text, diary date, tag, or mood. Open a result to see the matches and compare an older revision with the current one. Confirming a restore saves the older date, text, tags, mood and favorite status as a new revision.
- Use **View text differences** to compare two conflict versions with text or an older version with the current one. The conflict view starts with the two most recently saved versions with text. When more are available, choose any two. Changed lines appear with line numbers, and each version card still shows the full body.
- In the merge editor, use **Adjust merge scope** to leave some original versions for later. The starting version stays selected, and saving a draft preserves the selection.
- Choose **Append body** on an original or incoming version to add its text to the end of the draft. Use the merge controls to choose which versions the save resolves.
- In the writing and editing forms, type a date as `YYYY-MM-DD` or open the calendar. Select the month heading to enter a four-digit year and jump to a month. The calendar also supports browsing one month at a time and jumping to today.
- In a blank new entry, **Writing prompts** offers optional questions above the editor. Only the text you enter is saved as the diary. The quick-writing tab saves after a 900 ms pause. While writing or editing, pending changes are kept as local drafts on Android or in the current browser profile. Reopen them from **Unsaved drafts** after restarting. Drafts stay on that device or profile and are excluded from backups and sync.
- In **My → Writing templates**, create, edit or delete reusable outlines. **Use template** copies one into a blank editor. The copied text stays in a local draft until you change the body or select **Save to this device**. Template definitions stay on this device or browser profile. Saved entries retain their own text.
- Open a deleted entry in **Trash** to read its last saved text and see when it was deleted. Choose **Restore latest content** to review and confirm restoration, or use **Version history** to select another revision. Deletion and restoration are recorded as new revisions.
- Trash lists the most recently deleted entries first. Search the latest saved text, diary date, tags, or mood from the Trash search field.
- The diary list and Trash each keep their search and scroll position while the diary is open. Clearing a search takes that list back to the top.
- Multiple entries can share a date. Edits keep immutable revisions. Sync merges histories by identifier and retains concurrent edits for manual resolution. With the current Android and desktop builds, an open diary first checks which versions are shared and then exchanges the missing revisions over the encrypted connection. A blank device receives the complete history. Deletion uses a retained tombstone and can conflict with an offline edit.
- Use **View pending conflicts** or the diary list's conflict filter to compare the current versions. Choose a version as the starting point and save a merge, or explicitly confirm keeping a deletion. A version received during confirmation remains available to review.
- On Android, select **Sync with computer** in the entry editor to scan or paste pairing information while keeping your edit open. On either platform, expand **View new versions** to read incoming versions and choose whether to include them in the merge. Saving uses the contents of the editor and keeps the original versions in history. Versions left out remain available for review.
- Use **My → Diary backup → Check backup** to read a `.diary` file without importing it. The check shows its date range and history counts. For a backup of the same diary, it also shows whether all saved local versions are included and whether the file has additional versions. Use **Choose backup and preview** to see what a merge would change before confirming. The backup section shows the last completed import and when you last opened the export flow.
- In a backup preview, open **Entry details** and select **View text differences** on a changed diary to compare the local and backup versions. The comparison also shows dates, tags, mood, and favorite status.
- If a backup merge would exceed the size or revision limit, the preview shows the limit and current usage for the unlocked diary. Close it to continue reading or export the local backup.
- Expand the missing version details to see which entries have changes or deletions that the backup does not include. If Android locks the diary while the file picker is open, unlock to view the check result or the import preview.
- When a checked file covers all saved local versions, the backup section remembers when that coverage was confirmed. It prompts you to check again after the saved history changes. Opening the export or share flow does not confirm coverage.
- Under **My → Diary backup**, optionally enable the reminder on the Quick write screen. It appears after you save entries if their history is missing from the last verified backup or you have yet to verify one. The preference applies to this diary on this device or browser.
- Open tabs in the same browser profile update the reminder setting, backup verification status, and last export handoff without reloading.
- Keep independent backup copies because deletions also sync. `.diary` files include plaintext history and referenced photos. App-lock settings stay on the device. Markdown exports contain text for manual eDiary import. Verify dates in the target eDiary version. EDF remains unsupported.
- The limits are 20,000 revisions and 16 MiB of serialized diary data per device. **My → Diary backup** shows both. A warning appears at 85% of either limit. History and Trash count toward both limits. If a save would exceed a limit, you can export the saved diary and the current draft as separate plaintext files.

The core uses Noble Ciphers and Noble Hashes for app-lock verification and paired transport. Android uses Expo SQLite; the computer uses Node.js SQLite. Only synthetic data belongs in tests. Never commit local diaries, exports, backups, screenshots, databases, native output, or signing material.

On first opening an existing single-row SQLite vault, the app migrates its history and local lock into separate tables in one transaction. Subsequent saves insert new revision rows. The app still reads the full history for validation, backup and synchronization. To return to an earlier app build, export a `.diary` backup from the upgraded app and import it into an empty installation of that build.

## Checks

```sh
npm run typecheck
npm test
npm run build:web
npm run build:android
```

Tests cover app-lock checks, one-character passwords, independent device locks, credential exclusion from exports and sync, plaintext persistence, version conflicts, SQLite, and local API authorization. Native bundling does not replace APK or physical-device testing. See [validation](./VALIDATION.md).
