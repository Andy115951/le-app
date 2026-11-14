# Validation record

English | [简体中文](./VALIDATION.zh-CN.md)

## Export the original photo from the viewer

Isolated Chrome opened the photo viewer from the current entry and a historical version. It downloaded the PNG and compared the downloaded bytes with the original synthetic file. An Android 14 emulator opened the system share panel for the saved image and returned to the viewer after cancellation. All 89 tests and TypeScript checking passed. The Android arm64 APK and Windows x64 package were rebuilt. Saving through a recipient app on a physical phone remains unverified.

## Filter diaries with photos

Isolated Chrome verified that the photo filter matches the current version by default and finds older versions when version search is enabled. It also covered the suggestion to relax the photo filter, a combined month and keyword search, the inherited filter in version history, saved-filter reload, and small-screen and landscape layouts. An Android 14 emulator opened a saved photo from the filtered list. All 89 tests and TypeScript checking passed. Android arm64 and Windows x64 packages built.

## Attach and view a diary photo

Isolated Chrome verified picking a synthetic PNG, saving, reloading, viewing in portrait and landscape, removing the photo, and restoring the historical version with its original image. A downloaded `.diary` matched the original image bytes. Android 14 verified the system file picker, saving a photo-only entry, and displaying it after a restart. The working-draft test covers reopening a photo-only draft and matching the correct saved version. All 88 tests, TypeScript checking, and Android arm64 and Windows x64 packaging checks passed. Windows execution and physical Android checks remain pending.

## Exchange photos over encrypted LAN sync

Loopback tests sent different photos from each device. They verified that an uploaded photo cannot be read until its revision commits, a rejected revision keeps its photo out of SQLite, and a retry after a dropped response downloads missing bytes without uploading the committed photo again. An unchanged diary sent only the revision manifest. The Android 14 emulator received an encrypted PNG into a blank diary and reopened the saved revision after restart. All 87 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. Physical Wi-Fi and Windows remain to be verified.

## Restore historical photos from a backup

Desktop SQLite and loopback HTTP tests verified deduplication, rejection of missing or altered bytes, lock checks, and export of the selected loaded versions. Photos referenced only by historical revisions were included. Isolated Chrome restored a backup into a blank diary and downloaded a fresh file with matching image bytes. An Android 14 emulator restored a synthetic backup through the system file picker and reopened the diary after restart. All 86 tests and TypeScript checking passed. The Android arm64 APK and Windows x64 package built. Photo selection, viewing, and LAN synchronization are pending.

## Save a diary revision and its photo together

Desktop SQLite tests used a synthetic PNG to verify that saving a new revision and its photo is transactional. An injected revision write failure rolled back both writes. Retries added neither duplicate revisions nor duplicate photo bytes. The original image remained available to older versions after editing and removal. Receiving a revision with only a reference failed without changing the destination diary. Tests also verified that different photos change the sync digest and that conflicting contents under the same revision ID are rejected. All 84 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. Selection, viewing, and transfer are pending.

## Store photo bytes separately from diary revisions

Desktop SQLite tests saved a synthetic PNG, deduplicated the same photo across two database connections, and read it after reopening the database. The tests also checked the size limits, unexpected attachment references, and detection of changed bytes. All 83 project tests and TypeScript checking passed. The Android arm64 APK built, and the compiled Windows package backend ran on macOS. These checks cover the storage layer. Photo selection, diary references, backup restore, and sync are still pending.

## Choose days for the Android reminder

On an Android 14 emulator, switching from weekdays to weekends replaced the pending alarm with the next eligible local date. Changing the time zone from Shanghai to Tokyo while the app was in the background rescheduled the alarm for 21:00 in the new zone. Native unit tests covered weekday and weekend boundaries, the spring clock change, the default for existing reminders, and skipping a day already delivered. All three native tests, 80 project tests, TypeScript checking, and the Android arm64 build and signature check passed.

## Receive an Android writing reminder

The Android 14 emulator with the arm64 APK verified that denying permission leaves the reminder off. After permission was granted, saving and changing the time scheduled an alarm. Android delivered the generic notification with the app in the background and scheduled the next day. Tapping the notification brought the app forward. Disabling the reminder cancelled the pending alarm. Automated tests covered invalid times and fullwidth input. All 80 tests, TypeScript checking and package checks passed. The Windows package backend was exercised on macOS.

## Browse a year in review

Isolated Chrome verified annual totals, year switching, jumping to a month with the keyboard, and opening the whole year in the diary list. The annual total counted conflicting versions across months once and matched the filtered list. Checks covered 320 CSS pixels, dark landscape layout, and unchanged SQLite history. The Android 14 emulator verified the annual total and both navigation paths with the arm64 APK. All 79 tests, TypeScript checking, APK signature verification, and the Windows x64 archive check passed. The Windows package backend was checked on macOS.

## Browse monthly topics and moods

Isolated Chrome verified that monthly tag and mood counts match the diary lists they open. Conflicting versions with the same value count once, while Trash, superseded versions, and dates outside the month are excluded. Tests exercised keyboard activation and focus, long tags and pagination at 320 CSS pixels, dark landscape layout, month changes, and unchanged SQLite history. The Android 14 emulator verified both filtered destinations using the arm64 APK. All 79 tests and TypeScript checking passed. APK and Windows x64 archive checks passed, and the Windows package backend was checked on macOS.

## Keep diary filters when opening matching versions

Isolated Chrome at 320 CSS pixels verified that favorite and whole-month filters carry into the version list. Clearing the keywords or inherited filters affects only that list. In the desktop split view, reopening the same result applies the updated filters. The Android 14 emulator verified opening an old favorite version, clearing the inherited filter, and returning to the original diary search. Tests covered agreement between diary and version results under combined filters. All 79 tests and TypeScript checking passed. The Android arm64 APK and Windows x64 ZIP were rebuilt, with signature and archive checks and a Windows package backend check on macOS.

## Search past versions from the diary list

Isolated Chrome at 320 CSS pixels verified the search scope, one card per diary with 23 matching versions, date and modification ordering, exact version reading, and sequential navigation. The version list reused the keywords. Favorite filtering, Markdown export preview, saved search scope, and separate Trash search also passed. SQLite revisions stayed the same throughout the search. The Android 14 emulator verified that the arm64 release APK can find and open an old version for reading and switch to the current version. All 79 tests and TypeScript checking passed. APK signature and Windows x64 archive checks passed. The packaged Windows backend was checked on macOS.

## Search old text and tags in a diary's version history

Isolated Chrome at 320 CSS pixels found an older revision beyond the initial list of a 25-revision synthetic diary. Search combined a full-width phrase with a diary date, tag, and mood. Returning to the list retained the query. Clearing a search with no matches returned focus to the field. Restoring the selected result added one revision with the original content. Historical export, restore retry, and reading in Trash passed regression checks. All 78 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. The interaction was verified in Chrome.

## Read a matching conflicting version directly from search

Isolated Chrome at 320 CSS pixels used synthetic conflicting versions with different dates to verify that result cards, month grouping, and modification order use the matching versions. Opening a result showed its selected text, with controls to compare conflicts, return to that version, and move between results. After clearing search, opening a conflict from the regular list still went directly to comparison. SQLite revisions were unchanged. Body and field search, mixed-width search, and Trash search passed regression checks. All 78 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. The interaction was verified in Chrome.

## Search across full-width and half-width characters

Isolated Chrome at 375 CSS pixels verified a full-width quoted phrase and date combined with a half-width keyword across the body, date, and a full-width tag. Reading highlights preserved the original characters and line break, and Trash found a mixed-width phrase. Tests covered special punctuation, original text offsets, and phrases staying together within one field. All 78 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. Search interaction was verified in Chrome.

## Browse diaries from the same sync in sequence

Isolated Chrome used 21 synthetic diaries to verify navigation in sync detail order, disabled controls at either end, focus moving to the remaining navigation control, and return to a Trash entry beyond the first 20 visible rows. The open details kept the original group when a later batch arrived. All 77 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. The interaction was verified in Chrome.

## Restore keyboard focus after reading a synced diary

In isolated Chrome at 375 CSS pixels, Enter opened a synced diary and moved focus to the return button. Enter on that button restored focus to the original card and brought it into the visible area. Returning from a diary in Trash also focused its original card. The regression check covered a no-change sync, dark landscape layout and page reload. All 77 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. Keyboard behavior was verified in Chrome.

## Open affected diaries from sync details

Sync receipts record the IDs of entries with received revisions, including entries moved to Trash. Tests verified that multiple revisions of the same entry produce one item and that a no-change retry keeps the previous received IDs. Isolated Chrome at 375 CSS pixels verified opening a diary with the keyboard, returning to sync details, and reading the last content of a diary moved to Trash. The list remained available after a no-change sync and page reload. The close action was checked in dark landscape layout. All 77 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. This interaction was exercised in Chrome.

## Keep the last received versions visible after a sync with no changes

The computer stores the latest successful sync and the last sync that added revisions in the same SQLite transaction as the diary writes. A schema upgrade keeps an existing receipt that reports new versions. Tests covered a lost response followed by retry, a repeat with no changes, and reopening the database after upgrade. In isolated Chrome at 375 CSS pixels and in landscape with dark appearance, the latest sync showed no new versions while the earlier version count remained visible. Manual refresh, another incoming diary, and page reload showed the expected receipts. All 77 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Retry a lost sync reply on Android with the same pairing

On a fresh Android 14 emulator, the release APK imported synthetic history, saved a phone-only diary and started an encrypted two-way delta sync with a local desktop service. The service committed the upload and then dropped its response. Android's HTTP stack replayed the same encrypted request. The service rejected the replay and the app kept the pairing available for retry. Retrying with a new request ID downloaded the desktop-only diary without uploading the phone-only diary again. A further sync transferred no revisions, and all three diaries remained visible after restarting the Android app. All 77 automated tests and TypeScript checking passed. The Android arm64 APK and Windows x64 package were rebuilt. The emulator used loopback through ADB reverse and pasted pairing details. Physical Wi-Fi and camera scanning were outside this run.

## Validate and store incoming sync revisions incrementally

With 8,000 loaded synthetic revisions (about 10.7 MB) and one incoming revision, median merge preparation on macOS fell from 50.404 ms to 0.341 ms. This measures validation and construction of the write plan with a warm snapshot, without SQLite or network time. Tests covered out-of-order parents, missing and device-only parents, cycles, duplicate IDs, content collisions, exact UTF-8 capacity, and retry. The mobile session submits only received revisions to its SQLite store; a session test verified that a concurrent local save is retained. Chrome verified a synced diary appeared in the desktop list. All 77 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. Native Android sync was not exercised in this run.

## Reuse per-revision content digests during incremental sync

New pairing codes advertise a digest format that hashes each immutable revision once and checks the ordered digests for the shared history. With 8,000 synthetic revisions (about 10.7 MB) and one addition, median time to compute both manifests on macOS fell from 93.076 ms to 2.913 ms after the per-revision digests were cached. The first digest of a fresh history rose from 47.455 ms to 55.016 ms. These timings measure digest computation and exclude storage and network transfer. Automated tests verified both incremental formats, lost responses, and detection of different content under the same ID. Isolated Chrome generated a new pairing code and displayed a diary synced with that code over loopback. All 75 tests, TypeScript checking, the Android arm64 build and the Windows package backend check on macOS passed. This run did not test Android runtime or physical Wi-Fi.

## Reuse the loaded history during repeated LAN sync

In a macOS microbenchmark with 8,000 synthetic revisions (about 10.7 MB), median desktop manifest and receipt handling for identical histories fell from 101.062 ms to 2.708 ms with the snapshot and content digest already cached. This measures the storage layer with an in-memory SQLite database. Tests verified an empty reply reuses the client revision list, a second SQLite connection invalidates the cached history, and conflicting content under the same ID still rejects the sync and preserves the previous receipt. Lost-response retry and automatic desktop refresh in isolated Chrome passed. All 74 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. Native Android sync and physical Wi-Fi were not exercised in this run.

## Resume Markdown imports and tag renames after unlocking

Markdown import and tag rename verify the current app lock inside the SQLite write transaction. HTTP tests verified that changing the lock rejects both operations before adding any revisions, and that confirming with the current lock still applies the selected changes once. In isolated Chrome at 375 CSS pixels and in landscape, the Markdown preview kept the selected sections through unlock. Tag rename kept the typed name and required a fresh preview, which counted a diary that had arrived during the lock change. Draft saving and Markdown capacity checks also passed. All 74 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Keep drafts when a lock changes before saving

The desktop revision endpoint checks the authorized lock inside the same transaction that writes the revision. HTTP tests covered rejected saves after lock changes, rejection of missing or malformed lock fields, and a save after the lock was disabled. In isolated Chrome, the status poll was held at the old state to exercise automatic saving of a new diary and explicit saving of an edited diary. Both saves were rejected before writing, both drafts returned after unlocking, and each retry saved exactly one version. Lock changes with an invalid draft and retry after a lost save response also passed. All 74 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Recover from an unavailable diary during export

Isolated Chrome tested a missing local vault response at 375 CSS pixels and in a landscape viewport. The fallback download used the `-loaded.diary` suffix and contained the loaded revision IDs. After the store became available, retrying exported a backup containing the newly synced revision. An unavailable store showed an inline error on the full Markdown confirmation, and a changed lock returned to the unlock screen before another download. Filtered and single-version Markdown downloads and backup status across tabs also passed. All 74 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Reuse loaded history when opening or unlocking a diary

Isolated Chrome opened a synthetic diary larger than 500 KB with one full history request on startup. An unlock attempt with unchanged history and lock received the four-byte JSON reply `null`. While the diary was locked, a new entry and changed password produced a reply under 512 bytes. The old password was rejected, and the new password opened the diary with the added entry. Chrome checks also covered unfinished drafts and backup previews across lock changes. All 74 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed. Runtime checks for this change were run in Chrome.

## Send only new versions during desktop refresh

The desktop service verifies the browser's revision IDs against the corresponding SQLite history before sending additions. It sends the full snapshot if it cannot verify the history. In a loopback HTTP test with over 500 KB of synthetic history, one new version produced a reply under 512 bytes. The tests covered a second SQLite writer, equal counts with different IDs, the exact UTF-8 size, and a lock change during refresh. Isolated Chrome kept the open version visible during automatic refresh, opened the new version on request, and returned to the unlock screen when the lock changed. All 73 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Reuse measured capacity after a compact desktop save reply

In a macOS Node microbenchmark with 8,000 synthetic revisions and about 10.4 MB of JSON, median time to apply a compact reply and update the size went from 13.215 ms to 0.210 ms. This measures reply application and size calculation only. Tests compared exact UTF-8 byte counts for first and later revisions, repeat replies, and lock setting changes. Isolated Chrome verified saving, retrying a restore, and Markdown capacity checks. All 71 tests, TypeScript checking, and the Windows package backend check on macOS passed.

## Insert a single saved revision and reuse history fingerprints

In a macOS Node microbenchmark with 15,000 sorted synthetic revisions, median insertion time per save went from 0.394 ms to 0.278 ms. This measures array insertion only. The history fingerprint stayed compatible with the SHA-256 of sorted IDs, including out-of-order input and app-lock changes. Tests covered insert positions, duplicate IDs, and equal counts with different history. Isolated Chrome verified draft saving and restoration retry with a concurrent version. All 70 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Check saved drafts and merge parents without repeated full scans

In a macOS Node microbenchmark with 15,000 synthetic revisions, median lookup time for 200 drafts went from 17.942 ms to 1.311 ms, including index construction. Median time to apply a revision with 64 parents went from 11.499 ms to 4.323 ms on a snapshot without an index. These are core timings. Tests covered retries and rejection of a parent from another entry with and without an index. Isolated Chrome verified draft recovery and conflict editing. All 69 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Index revision lookups in the reader and draft editor

In a macOS Node microbenchmark with 15,000 synthetic revisions and 1,000 pairs of entry and revision lookups, median lookup time was 214.004 ms with linear scans and 0.403 ms with a warmed index. Median first index construction was 1.786 ms. These figures measure lookup code only. Tests verified lookups on older and newer snapshots. Isolated Chrome verified historical export, draft recovery, and conflict editing. All 68 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Reuse the desktop snapshot after opening

On macOS, 12 paired runs with a 6,000-revision synthetic in-memory SQLite diary compared storage calls before and after the change. Median first save after loading went from 32.70 ms to 8.01 ms. The next unchanged load went from 24.10 ms to 0.01 ms. Tests covered initial opening, cache reuse, external SQLite commits, local app-lock changes, and revision retry. All 67 tests, TypeScript checking, and the Windows package backend check on macOS passed. Windows runtime performance was not measured.

## Find untagged entries

In isolated Chrome at 320 pixels, Untagged combined with a text query, offered to relax the tag condition when there were no results, and could be saved and reapplied after a reload. Selecting a named tag replaced the untagged condition. A search test verified that deleted branches were excluded and only untagged current versions matched. SQLite history stayed unchanged. All 66 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Show tag usage in the diary list

Isolated Chrome at 320 pixels showed whole-diary counts while a text query was active. Sorting by usage moved the most frequent tag first, label search ignored case, and applying a tag kept the query. The existing rename preview still counted all matching entries. A core test verified deduplication across conflicting versions and exclusion of Trash and superseded tags. All 65 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Remember sort order in saved filters

In isolated Chrome at 375 pixels, a sort-only preset restored the recently modified order and a keyword preset restored diary-date order. Reloading retained both presets, and the reader followed the applied order. SQLite history stayed unchanged. A storage test covered older filters without a sort order, and tag rename preserved the saved order. All 64 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Keep leading and trailing blank lines in Markdown

A synthetic entry downloaded from isolated Chrome retained its leading and trailing blank lines, whitespace-only lines, and divider when parsed by the importer. The regression test covered a multi-entry export and LF and CRLF files. Historical and conflict export, Markdown preview, all 63 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Check selected Markdown sections against local capacity

In isolated Chrome with room for one revision, two selected sections disabled confirmation and showed the remaining slot. An existing section did not count toward capacity. The file-order action retained the first new section, and SQLite changed only after confirmation. Reopening the file showed zero slots and the imported section as existing. A unit test checked UTF-8 bytes and skipping a section that was too large while keeping a later one that fit. Full-text and duplicate matching regressions, all 62 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Show capacity limits in a backup import preview

In isolated Chrome, a concurrent save filled a synthetic diary's last revision slot after a compatible preview. Confirming showed the revision limit and local usage in a refreshed preview. Reopening the same file gave the same result without a confirmation action. SQLite kept the local revision and imported none, and the local diary stayed readable. Import preview, lock changes, and the existing sync capacity tests passed, along with all 61 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS.

## Browse a review month by day

In isolated Chrome at 320 pixels, the expanded calendar showed counts for the selected month and disabled empty days. Choosing a recorded date opened its diary list, and returning kept the calendar open. Switching to an earlier month updated the daily counts immediately. The core test covered multiple entries on one day and duplicate conflict versions of the same entry. SQLite history stayed unchanged. Date filtering and backdating regressions, all 61 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Show which fields matched a search

In isolated Chrome at 320 pixels, a date, tag, and mood search opened an entry with the matching fields and no body counter. A mixed body and tag search showed both fields and the body excerpt. Trash matched the last saved mood and supported the same combination with text and tags. SQLite history stayed unchanged. Phrase search and hit navigation regressions, all 61 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Jump to a match in a long entry

In isolated Chrome at 320 pixels, a synthetic entry with 51 hits supported numbered jumps using the button or Enter. Numbers outside the valid range were disabled. The excerpt highlighted only the active hit, even for adjacent repeated words. At the last hit, Next was disabled, and opening another entry reset the controls. Quoted search regression, all 61 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Search for a quoted phrase

In isolated Chrome at 375 pixels, an unquoted search matched words in different orders and fields. Quoting the phrase narrowed the results to consecutive words in one field and highlighted the original text across a line break. Trash supported the same syntax. The regression test also covered punctuation, both quote styles, empty phrases, and unfinished quotes. All 61 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Export a single diary revision

In isolated Chrome at 375 pixels, canceling the export produced no file. A downloaded Markdown file parsed as one diary with the original date, full text including an internal date heading, tags, mood, and favorite status. Exporting a historical preview and a selected conflict branch saved only the chosen text. SQLite history stayed unchanged. Trash restore regression, all 60 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Open a review month in the diary list

In isolated Chrome at 320 pixels, View in diary list opened the selected month as the only filter even when the diary tab had an earlier search and was in Trash. Keyboard focus moved to the diary heading. Searching within the month and opening the new-entry date picker both worked. Returning to Review kept the selected month. Empty months did not offer the action, and SQLite history stayed unchanged. Review reading regression, all 60 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Pick a date for a new entry from a filtered list

In isolated Chrome at 320 pixels, New entry opened the calendar for a month or date range and showed the active scope. Canceling kept the original list filter. Picking a day with no entries opened a blank editor with that date, and typing created one revision on the selected day. A single-day filter still opened the editor directly, a cross-month range allowed selecting an earlier month, and the editor date remained editable. Calendar filtering, TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Update backup status across browser tabs

In two isolated Chrome tabs sharing one browser profile, enabling or disabling the reminder in one tab updated the other without a reload. Checking an incomplete file kept the reminder visible. Checking a complete file cleared it in both. An unrelated diary's receipt had no effect, and a malformed receipt reverted that diary to unverified. The export handoff time updated separately. Single-tab reminder checks, all 60 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Show the optional backup reminder in Quick write

In isolated Chrome at 375 pixels, the reminder was off by default. When enabled, its action scrolled to the backup section and focused the heading. Starting an export or checking an incomplete backup left the reminder visible. A file covering all local history cleared it across reloads. A revision saved by another client brought it back, and turning the setting off persisted after reload. Backup checks did not write diary history to SQLite. TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Keep the diary list and Trash positions

In isolated Chrome at 375 pixels, switching between the diary list and Trash restored each search query and scroll position with 46 synthetic entries. Clearing the Trash search returned it to the top, and the diary list still returned to its earlier position. Switching did not change SQLite history. Reading, canceling a restore, and restoring from Trash also passed, along with TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS.

## Retry a restoration after a lost response

In isolated Chrome, the local service saved a restoration before the browser lost the response. The confirmation showed an inline retry. The retry sent the same revision ID, content, and parents, and SQLite contained only one restored revision. A concurrent version was preserved and reported as pending. Normal restore and cancellation, TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Read an entry in Trash before restoring it

In isolated Chrome at 320 pixels, opening a search result in Trash showed its last saved date, full text, mood, favorite status, and deletion time. Reading and canceling left SQLite untouched. Confirming added one revision with the saved content and used the deletion as its parent. The restored entry left Trash. TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Read adjacent entries in Review

In isolated Chrome at 375 pixels, Previous and Next stayed within the selected month or the On this day results and stopped at the ends. Returning to the month restored the scroll position. Editing hid the controls until returning to reading. Random memory still used its own next-draw action, and the diary timeline still followed its search results. SQLite history stayed unchanged. TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## See daily counts and narrow a month to one day

In isolated Chrome at 320 pixels, daily counts followed a keyword filter. Reopening an applied month kept it highlighted and let one tap narrow the results to a day. A prior matching month, a manually selected cross-month range, and the writing date picker also worked. At 200 pixels the numeric labels gave way to dots while accessible labels kept the exact counts. SQLite history stayed unchanged. TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Switch between unsaved drafts

In isolated Chrome at 375 pixels, opening another writing draft or a saved entry's edit draft parked the current Quick write text. Both drafts reopened with the same text after reload. A simulated failure while opening the destination kept the current text in its editor and restored its browser ownership. SQLite history stayed unchanged until an explicit save added one revision. Draft recovery after unlocking, TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Read full shared text on Android

An isolated Android 14 emulator received a synthetic text share longer than 1,000 characters. The preview exposed the complete text, scrolled while keeping the save button in place, and saved a draft that reopened with the exact text after a restart. A share exceeding 50,000 characters showed an explicitly partial preview and disabled saving. TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Read full entries in Markdown import preview

In isolated Chrome at 320 pixels, new and existing sections could expand from three lines to selectable full text, including long unbroken text without horizontal overflow. Clicking or pressing Space on the preview action kept the import selection. Space on a checkbox changed only its selection. Canceling wrote nothing to SQLite, and reopening reset the preview. Confirming imported the selected section with its full text and mood. TypeScript checking, all 60 tests, the Android arm64 build, and the Windows package backend check on macOS passed.

## Match Markdown entries using their organization fields

In isolated Chrome, a synthetic file with three entries sharing a date and body offered to import the two entries with a different mood or favorite status. After import, reopening the file matched all three. The storage regression also covered tag changes, normalization of tag order and capitalization, and matching a version in Trash. All 60 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Reconfirm a backup after unlocking

In isolated Chrome, enabling the app lock while an import preview was open interrupted confirmation. The database kept its existing revisions. Unlocking restored the preview for a fresh confirmation. Selecting a backup from a locked diary also showed the merged preview after unlock. Restoring a backup into an empty diary still worked, and the HTTP integration test covered a passcode change without a history change. All 59 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Compare diary versions in a backup preview

Isolated Chrome at 375 px showed local and backup labels, changed text, date, tags, and favorite status for a synthetic backup. Comparison left SQLite untouched. A concurrent edit refreshed the local side and required a second confirmation before storing both branches. The merge editor regression, all 59 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Review affected entries before importing a backup

At 375 px in isolated Chrome, a synthetic backup showed which entries would be added, updated, or moved to Trash. The list put the entry moving to Trash first and could show more than ten entries. Cancelling preserved the local history. A concurrent edit refreshed the preview and showed the conflict before a second confirmation. Reopening the imported file reported that there were no new revisions. All 59 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Change the app lock with an unfinished draft

In isolated Chrome, a synthetic Quick Write draft with an invalid date stayed available while enabling the app lock, changing its passcode, and disabling it. Changing the passcode required the current one. The old passcode was rejected after locking, and the new one reopened the draft. Reloading recovered the draft with its original date, and correcting the date saved one new revision. All 59 tests, TypeScript checking, the Android arm64 build, and the Windows package backend check on macOS passed.

## Append text from another diary version

At 375 px in isolated Chrome, the merge editor appended text from an original version and from a version received through encrypted sync. An oversized append retained the draft and displayed the limit. A deletion version offered no append action. Reloading recovered the combined text, and saving resolved only the selected versions, leaving the incoming versions pending.

## Adjust which original versions to merge

Isolated Chrome at 375 px excluded an original version, received a new version through encrypted sync, and included it without changing the editor text. Reloading recovered the draft with the same number of selected versions and the replacement parent. Saving referenced exactly the two selected parents and left the excluded version as an unresolved conflict. The unchanged starting version could not be saved on its own. Pairwise comparison and sync during editing checks passed. All 59 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Select any two conflict versions for comparison

In isolated Chrome at 375 px, a synthetic conflict with three live versions and a deletion opened the two newest live versions by default. The picker changed either side, excluded the deletion, and prevented duplicate selections. An encrypted sync added another version and renumbered the cards while keeping the selected bodies. Comparison left SQLite history unchanged and the existing merge action still opened the selected body. Historical comparison, sync during editing, and deletion retry checks passed. All 58 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## View text differences between diary versions

Isolated Chrome at 375 px showed the changed and inserted lines in two synthetic conflict versions, including the line numbers. Shared lines stayed outside the difference view. Selecting a version for the merge preserved its full text and both parent revisions. The historical comparison showed the same differences without writing a revision. Tests covered separated changes, deleted lines, line endings, and a bounded comparison of long bodies. All 58 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Sort the diary by last modification

At 320 px in isolated Chrome, an older synthetic entry with a newer saved revision moved above entries with later diary dates. When searching, the latest matching live version determined the entry's position. Previous and next followed the visible order and returning to the list kept the query. Calendar filtering, reading search, and Trash search checks passed. SQLite history stayed unchanged. All 56 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Edit an existing saved filter

In isolated Chrome at 320 px, a synthetic saved filter could be renamed, previewed with replacement conditions, cancelled, and updated. After reload, applying it used the saved replacement. In two tabs, an older edit and an older deletion confirmation both preserved the newer saved filter. SQLite retained all 200 synthetic diary revisions. Saved filter creation and tag rename checks passed. All 56 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Keep saved filters usable after tag renames

In two isolated Chrome tabs, merging a synthetic tag into an existing tag updated the saved filter in both tabs. Applying it kept its keyword and favorite condition. SQLite retained the original revision and saved the merged tag once. When a rename skipped conflicting entries, its preview and result explained that saved filters would keep the old tag, and the old filter still found the conflicts. Saved-filter and search recovery checks passed. All 55 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Recover from a search with no results

In isolated Chrome at 320 px, a synthetic search with no results showed the expected counts for relaxing the date or favorite filter. Choosing either action kept the keywords and the remaining filters. When several filters prevented a match, keyword-only search recovered the matching entries. SQLite history stayed unchanged. Calendar, saved filter, multi-term search, and reading checks passed. All 54 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Follow active search and filters in the diary calendar

At 320 px in isolated Chrome, keyword, tag, and favorite filters narrowed the calendar markers and month counts. Three matching versions of one synthetic entry counted once per date and month. The month chooser could jump outside the active date range, and a query with no matches showed an explanation. SQLite history stayed unchanged. Month pagination, saved filters, monthly review, and multi-term search checks passed. All 53 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Transfer saved history while a draft needs correction

In isolated Chrome, an invalid-date Quick write draft stayed in the editor while generating a pairing code, receiving an encrypted sync, opening the incoming version, and importing a synthetic backup. The SQLite history retained every transferred revision, and the unfinished text stayed in the editor. The concurrent editing and backup export regressions passed. All 53 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

An Android emulator synchronized with the desktop fixture while an invalid-date draft was open. The received revision appeared in the diary, the desktop history excluded the unfinished text, and the local draft could be resumed after restarting the app.

## Export saved versions and drafts after a refresh fails

Isolated Chrome opened a synthetic diary at the 20,000-revision limit. After a simulated service interruption, the downloaded `-loaded.diary` parsed successfully and contained all loaded revision IDs. Both the editor and the saved draft list downloaded the pending text. The draft remained resumable and SQLite retained all original revisions. The settings view could dismiss the fallback, and normal backup succeeded after reconnecting. Backup inspection and multi-tab draft checks passed. All 53 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Protect drafts across browser tabs

Two isolated Chrome tabs showed draft changes from the other tab. Resuming or discarding an active draft displayed an editing notice, and simultaneous resume attempts opened only one editor. A discard confirmation opened before another tab changed the draft preserved the updated text. Closing the editing tab let the other tab resume and save one revision. The detail editor also transferred a parked edit between tabs and saved it on its original parent. The app-lock, draft recovery, and inline validation checks passed. All 53 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. Tab coordination uses the browser's [Web Locks API](https://www.w3.org/TR/web-locks/).

## Show validation errors beside diary fields

In isolated Chrome at 320 px, both editors associated their validation errors with the affected fields. The date picker corrected an invalid manual date, and whitespace in Quick write left the saved entry readable. After correcting the date and body in the detail editor, saving created one revision based on the saved entry. Draft recovery and deletion retry checks passed. All 52 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. The editor interaction was verified in Chrome.

## Browse after autosave fails

At 375 px in isolated Chrome, a synthetic entry with an invalid date stayed in Quick write while the diary was open. Starting a new entry kept the unfinished draft across reload. After correcting the date, saving created one revision. A simulated storage failure left the text in the editor, and **Keep as draft** succeeded after storage recovered. All 52 automated tests, type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed.

## Desktop diary icon

The web export includes the diary favicon at 16, 32, and 48 pixels. The packaged backend served the icon linked by the page, and the Windows ZIP included the matching `Diary-Inbox.ico` for shortcuts. The Android APK's manifest and adaptive icon resources include foreground, background, and monochrome layers. All 52 automated tests and the Windows backend check on macOS passed. Windows Explorer shortcut rendering remains unverified.

## Jump directly to a review month

In 320 px Chrome with 200 synthetic entries across 13 months, the month picker opened February 2024 directly, showed its entry count and selected state, and preserved the month after cancelling or returning from an entry. Returning to an empty current month showed the empty state. The diary date filter regression, all 52 automated tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Browse matching passages in the reading view

At 320 px in isolated Chrome, opening a synthetic search result showed two matches separated by 100 lines. The previous and next controls displayed each matching passage, and returning to the list kept the query. Reading during a sync and Trash recovery regressions passed. All 52 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Search with multiple terms

In narrow Chrome, synthetic diary and Trash searches matched terms across dates, text, and tags in any order. Results required every term to match, and no-result feedback suggested using fewer terms. The saved-filter regression and all 51 automated tests passed, including literal punctuation, mixed whitespace, and highlights. Type checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Keep the open diary version during sync

In a 375 px Chrome viewport, encrypted loopback updates preserved the synthetic text already open for reading. The reader could switch explicitly to the latest version or open the conflict comparison. Editing, favoriting, and deletion were unavailable on the superseded version. When both branches were deleted, the reading pane showed Trash status and removed the conflict comparison. All 50 tests, TypeScript checking, web export, Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Retry after a lost deletion response

An isolated 375 px Chrome session dropped the response after SQLite committed a synthetic deletion. Retrying the same confirmation in Quick write or entry details left exactly one deletion revision. A concurrent encrypted sync between attempts preserved its edit as a separate version. The Trash restore regression, all 50 tests, TypeScript checking, web export, Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Find recently deleted entries in Trash

A 375 px Chrome session verified that an older synthetic diary deleted more recently appeared first. Trash search matched its last saved text, date, and tag. Returning from a result kept the query, and leaving Trash kept the diary list's favorites filter. Searches and cancelling a restore preserved all six SQLite revisions. All 50 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Restore latest content from Trash

At 375 px in Chrome, opening a synthetic deleted entry offered direct recovery of the latest saved text. Cancelling kept the SQLite history unchanged. An encrypted update arrived during confirmation and remained a separate conflict after restoring. The new revision retained the selected date, text, tags, mood, and favorite status. All 50 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Refresh Quick write after synchronization

In a 375 px Chrome viewport with synthetic data, an encrypted loopback update refreshed the saved Quick write text and date and closed an open delete confirmation. Continuing to type created a revision based on the refreshed version. When edits overlapped, both versions remained and the editor linked directly to their comparison. A subsequent remote deletion cleared the clean editor and retained the entry in Trash. All 50 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend check on macOS passed. The interaction was verified in Chrome.

## Repeat Android sync with a temporary pairing

An isolated Android 14 emulator pasted a valid code during a synthetic diary edit, then synced again without pasting. After the test computer revoked the code, the next attempt asked for a new pairing and removed the repeat action. The unsaved editor text remained local. Chrome verified that the desktop pairing includes its five-minute deadline and that closing it hides the code. All 50 tests, TypeScript checking, web export, the arm64 release build, and the Windows backend check on macOS passed. The Android flow used loopback and pasted pairing.

## Sync from the Android editor

On an isolated Android 14 emulator, a synthetic merge edit remained open after cancelling sync and after an invalid pairing attempt. Pasting valid pairing information fetched an additional encrypted revision from the computer. The editor retained its unsaved text, and the computer received none of it during sync. The user could include the incoming revision and explicitly save the merge. The Chrome merge regression, all 50 tests, TypeScript checking, web export, the arm64 release build, and the Windows backend check on macOS passed. This scenario used pasted pairing over emulator loopback.

## Review versions received during editing

In a 375 px Chrome viewport, encrypted loopback sync delivered a third synthetic version during a merge. Reading it, including it, undoing that choice, and restoring the draft preserved the editor text and explicit selection. A deletion received afterward remained a separate conflict when it was left out. SQLite retained all six revisions, and the saved merge referenced the three selected parents. All 50 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend smoke test on macOS passed. The interaction was verified in Chrome.

## Saved diary filters

An isolated Chrome session at 320 px saved a combination of month, tag, search term, and favorites from 200 synthetic entries. Reloading preserved the named filter. Applying it restored all four conditions. A duplicate name was rejected, and cancelling deletion kept the filter. Confirming deletion kept the current search and diary history. All 50 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend smoke test on macOS passed. The interaction was verified in Chrome.

## Find a month with entries

An isolated Chrome session at 320 px used 200 synthetic entries across 13 months. Expanding older months reached February 2024, including February 29. Selecting the month kept the favorites filter, reopening showed the selected state, and clearing the date restored all 200 entries. Returning to the calendar and cancelling preserved the filters. All 50 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend smoke test on macOS passed. This UI was verified in Chrome.

## Missing versions in backup checks

At 320 px in an isolated Chrome session, a synthetic backup check reported twelve missing revisions across twelve entries. The collapsed result expanded in batches and identified a missing deletion. SQLite was unchanged by the check. A new local entry marked the previous result as stale. On an isolated Android 14 emulator, the system file picker triggered the app lock, and the result and missing entry details were available after unlocking. All 50 tests, TypeScript checking, web export, the Android arm64 build, and the Windows backend smoke test on macOS passed. Physical Android and native Windows execution remain unverified for this change.

## Desktop app lock across windows

Two isolated Chrome tabs used the same synthetic diary. Enabling or changing its password in one tab prompted the other to unlock when it regained focus. The previous password was rejected after the change, saved entries were retained, and a draft with an invalid date returned to the editor after unlocking. HTTP checks covered lock status changes with the same revision count. All 50 tests, TypeScript checking, web export, and the Windows backend smoke test on macOS passed. Native Windows execution was not tested.

## Android recent apps and background lock

On an isolated Android 14 emulator, the recent apps card hid a synthetic diary when opened directly from the foreground or after returning home. The home path was checked with the app lock on and off. A foreground screenshot still showed the diary. With a password set, returning from the background required unlocking, and the saved entry was still present after relaunch. All 50 tests, TypeScript checking, and the arm64 release build passed. Other Android versions and device launchers remain unverified.

## Android camera permission and pairing fallback

On an isolated Android 14 emulator, denying camera permission twice exposed the system settings action. With permission still denied, pasting a valid pairing code reached the receive preview for a synthetic diary. Granting access in Android settings made the scanner available on return. All 50 tests, TypeScript checking, Android bundle export, and the arm64 release build passed. Physical QR scanning remains unverified.

## Desktop LAN mode status

An isolated Chrome session showed startup instructions and disabled pairing in local-only mode. The diary could still be refreshed. In LAN mode, the page generated a QR code and cleared it when another client replaced or closed it. HTTP tests verified that local-only mode denies pairing and sync while keeping local diary access available. All 50 tests, TypeScript checking, web export, and the compiled Windows backend smoke test on macOS passed. Native Windows execution and phone Wi-Fi sync were not tested.

## Pairing state across desktop windows

An isolated Chrome window hid its QR code and copy field when another local client replaced or closed the pairing. It offered to generate a new code. The HTTP test confirmed that closing a stale pairing leaves the replacement usable and that the local status response carries only the pairing identifier. All 49 tests, type checking, web export, and the Windows backend check on macOS passed. This was a desktop change and was not exercised on Windows itself.

## Pairing expiry on the computer

Isolated Chrome advanced the page clock past the five-minute deadline and triggered a visibility change. The QR code and copy field disappeared, and the page offered to regenerate the code. Regeneration revoked the first code and produced a working replacement. Closing pairing revoked the replacement and removed its controls. All 49 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Windows-native execution was not exercised.

## Recovering from expired pairing

The Android 14 emulator used a replaced pairing code against a synthetic desktop fixture. The app cleared the code and offered to scan a new one. Pasting the replacement code completed sync. An unreachable address preserved the entered code and offered a retry. HTTP tests distinguish rejected pairing and an unverifiable response from other failures. All 49 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. The camera and physical Wi-Fi were not exercised.

## Sync errors for conflicting revision IDs

HTTP tests verified that both incremental and full-history sync report a revision ID collision when the same ID has different content. Both histories and the prior sync receipt remain intact. A response that cannot be authenticated or decoded shows a retry message in place of the parser error. All 49 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native Android and Windows were not exercised for this change.

## Incremental sync when the phone has nothing to upload

The HTTP integration test recorded one encrypted request when the computer already had all phone revisions. It verified both an unchanged diary and a retry that still needed to download the computer's edit. The unchanged sync recorded a receipt with zero changes. A shared revision with different text was rejected, leaving the diary and previous receipt intact. All 48 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. This change was not exercised on native Android or Windows.

## Bidirectional incremental sync

An Android 14 emulator synced a synthetic diary with five local revisions. The encrypted manifest carried revision IDs. The second request uploaded two revisions missing from the computer, and its response carried the one revision missing from Android. The new entry appeared in the Android list. HTTP tests cover concurrent edits, retry after a lost response, conflicting shared content, and the full-response path. All 48 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Physical Wi-Fi and Windows-native execution were not checked.

## One-request sync for an existing diary

An Android 14 emulator synced synthetic diaries against a loopback desktop fixture. The fixture recorded one encrypted request, and the computer-only entry appeared in the Android diary list. The HTTP tests verify a missing-revision response whose parent is already on the phone, an empty response for unchanged history, the full response for clients that omit the new option, and preservation of both edits after a dropped response and retry. All 48 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Physical Wi-Fi and Windows-native execution were not checked for this change.

## Markdown preview with many existing sections

At 320 pixels in Chrome, a synthetic file with 14 existing sections and one new section immediately showed the new section and retained its original section number. Showing existing sections and loading more preserved the selection. After confirmation in landscape, reopening the file reported all 15 sections as existing, with their previews available on demand. All 48 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native Android and Windows were not checked for this change.

## Markdown round-trip for tags, favorites, and mood

Chrome imported a synthetic Diary Inbox Markdown export containing tags, a favorite, a mood, and a date-like heading in the body. The preview showed the metadata, SQLite retained the original body and all three fields, and reopening the same file marked it as existing. The unit test covers CRLF, invalid metadata, a literal metadata comment, and legacy text labels. All 48 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native Android, Windows, and eDiary execution were not checked.

## Markdown bodies with date headings and code fences

The export and import regression test covers a date-like body heading, an unclosed code fence, literal wrapper text, regular closed code blocks, and CRLF input. A Chrome download of a filtered conflict version parsed back as one section, retaining its text and the visible metadata line. All 47 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native Android, Windows, and eDiary execution were not checked for this change.

## Retrying a partial Markdown import

The HTTP test imported the later of two identical sections, retried it, then imported the earlier section from the same preview. The retry added no revision and the earlier section remained available. Isolated Chrome discarded a successful response after SQLite committed, then retried, reopened the file, and filled the one remaining occurrence. Reopening again showed both sections as present. All 46 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. This change was not exercised on native Android or Windows.

## Markdown preview and selection after unlock

The Android 14 emulator selected a synthetic Markdown file through the system picker, unlocked to open its preview, deselected one of two sections, and sent the app to the background. The lock screen hid the file contents. Unlocking preserved the selection, and confirmation imported only the selected section. Chrome verified bulk and individual selection, the visible confirmation button in landscape, cancellation, and repeated-file detection. All 46 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Physical Android and Windows-native execution were not checked.

## Backup confirmation dialog

Chrome verified that the confirm button is visible at 640 by 320 pixels, Escape cancels without writing, and a sync during confirmation keeps the updated preview in the dialog. The Android 14 emulator verified that unlocking after the system picker opens the preview with the confirm button visible, Android Back cancels, and reconfirming a repeated import adds no entries. All 46 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Physical Android and Windows-native execution were not checked.

## Android system file picker and backup restore

The Android 14 emulator used Downloads to restore a synthetic diary on a blank install, then import one more entry into the same diary. A malformed file showed an error and left both entries in place. With the app lock enabled, returning from the file picker displayed the lock screen, and unlocking made the pending preview available again. Reimporting the same backup kept two entries. After restarting and unlocking, the restored entry still showed its original revision in Version history. A physical Android device was not used for these checks.

## Backup import during a sync

At 320 pixels in isolated Chrome, a synthetic phone revision arrived after clicking Confirm import and before the request reached SQLite. The refreshed preview required another confirmation. The first request added nothing, and reconfirming kept both the synced revision and the backup revision. Blank-device restore also passed. The HTTP test covers local authorization, malformed confirmation, replay, and preservation of the device app lock. All 46 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. The Android file picker was not exercised for this change.

## Capacity calculation during consecutive saves

The native save path and capacity display reuse the byte count of the same snapshot. An in-memory Node.js benchmark using 6,000 synthetic revisions and an 11.1 MiB vault compared 15 consecutive commits with and without full serialization for each save and capacity update. The median for the measured JavaScript work was about 25 ms with full serialization and 0.5 ms with the cached size. Tests verified exact UTF-8 sizes after saving, retrying, and changing the app lock, plus rejection past 16 MiB. All 45 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. The benchmark did not measure end-to-end Android save latency.

## Android refresh and single-entry saves

The Android 14 emulator verified autosave, switching between the diary list and Review, continuing the same entry, and preserving the updated text as one entry after restarting the app. Android uses the shared conditional SQLite query to reuse the session snapshot when the vault ID, revision count, and app lock match. Single-entry saves check the condition inside the write transaction. All 44 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Android save latency was not measured.

## Desktop saves with a large diary

On macOS, 12 in-memory saves against a synthetic 6,000-revision, 11.1 MiB vault measured about 69 ms median in the desktop storage layer before caching and about 1 ms after caching. The first save after starting with an empty cache took about 80 ms in the updated build. The tests verify invalidation after another SQLite connection writes or changes the app lock, exact UTF-8 capacity, and idempotent retries. Isolated Chrome verified concurrent phone edits and retrying a lost save response. All 44 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native runtime performance was not measured.

## Desktop refresh with unchanged history

An isolated Chrome session verified that switching tabs and selecting Refresh diaries skip the history payload when the local vault is unchanged. A write from another client and a phone sync each loaded the new history, including while a draft was open. The HTTP tests also verify that the conditional endpoint requires local authorization and returns the updated vault when only the app lock changes. All 42 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed.

## Desktop refresh after sync and local writes

An isolated Chrome session with synthetic diaries recorded the desktop requests. Idle polling and a repeated phone sync requested only the status. A write from a second client and an encrypted sync that added a revision each triggered one full load. The synced revision appeared during editing and the unsaved draft stayed in the editor. The HTTP tests cover local authorization, revision counts after rejected and repeated sync, and the receipt after SQLite migration. All 42 tests, type checking, web export, and the Windows backend check on macOS passed. Windows-native execution was not exercised for this change.

## Sequential reading from the diary list

Chrome with synthetic entries verified that Previous and Next follow the favorite-filtered list, stop at both ends, and leave SQLite unchanged. At 320 pixels, returning to the list restored its original scroll offset and focused card. The check also covered keyboard activation and the active card in the desktop split view, landscape layout, and the navigation controls during editing and deletion confirmation. All 42 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native UI remains unverified for this change.

## Browsing by tag from a diary

Chrome with synthetic entries verified that selecting a tag in the reading view opens the matching list and replaces the previous favorite filter. The check covered Space key activation and focus transfer at 320 pixels, the desktop split view, and navigation from Review in landscape. The tag action was disabled during deletion confirmation. SQLite remained unchanged. All 42 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native UI remains unverified for this change.

## Choosing existing tags in the editor

Chrome with synthetic entries verified case-insensitive search, adding and removing existing tags alongside typed tags, and excluding tags found only in Trash. At 320 pixels, an edit kept its tags when saved as a local draft and resumed. In landscape, reaching eight tags disabled adding another while allowing removal, and quick write saved the selected tags. All 42 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native UI remains unverified for this change.

## Whole-month date filtering

Chrome with synthetic entries verified the whole-month action at 320 pixels, keyboard activation with Space, and jumping to a month with no entries in landscape. The filter combines with favorites, and clearing the date keeps the favorite filter. Custom ranges, cancellation, and single-day date prefill were also checked. Filtering left SQLite unchanged. The calendar test covers leap years and both ends of the supported year range. All 42 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native UI remains unverified for this change.

## Tag rename and merge

Chrome with synthetic entries verified merging an existing tag and updating the active filter at 375 pixels and in landscape. A newer phone revision arrived after confirmation while the browser request was held. SQLite kept the synced version without applying the old preview. The next confirmation applied the refreshed preview and kept the phone text and original history. The HTTP test also covers a newly synced matching entry, local authorization, and replaying a completed request. The core test covers case-only renames, invalid names, and excluding conflicting and trashed entries. All 41 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native UI remains unverified for this change.

## Repeated Markdown imports

At 320 pixels in Chrome, selecting an imported synthetic file again showed all its sections as already present and disabled confirmation. The HTTP integration test submitted the same date and body combinations concurrently with different revision IDs. SQLite retained the expected number of entries and rejected an unauthorized submission. All 39 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Native runtime verification for this change remains pending.

## Markdown import

At 320 pixels in isolated Chrome, a synthetic Markdown file showed two entries for the same date, including a fenced code block with a date-like heading. Previewing, canceling, and selecting an invalid date left SQLite unchanged. Confirmation added two independent entries and preserved every original revision. All 38 tests, type checking, web export, the arm64 APK build, and the compiled Windows backend check on macOS passed. Native Android file selection and Windows execution remain to be tested.

## History comparison and restore

Chrome with synthetic diaries verified side-by-side history comparison at 1280 pixels and stacked cards at 320 pixels. Canceling a restore left SQLite unchanged. An authenticated loopback sync replaced the current version during confirmation. Restoring the reviewed version preserved the incoming version as a separate head and kept the previous history. All 36 tests, type checking, web export, the arm64 APK build, and the compiled Windows backend check on macOS passed. Native presentation remains to be checked.

## Filtered Markdown export

An isolated Chrome session verified the confirmation counts, cancellation, and downloaded Markdown with synthetic entries. A conflicting version was visible in the search card and excluded from the file because its text did not match. The exported version kept its date, tags, favorite status, and mood. Changing filters dismissed the previous confirmation. The 320-pixel view had no horizontal overflow, and empty results showed no export action in landscape. All 36 tests, type checking, web export, the arm64 APK build, and the Windows backend check on macOS passed. Android sharing and Windows-native execution were not exercised for this change.

## Incoming Android text shares

An isolated Android 14 emulator received synthetic text and a URL through Android share intents. Checks covered cold launch, a running app, hiding the preview while locked, ignoring a share, keeping existing editor text, recovering a confirmed draft after restart, and saving it as a diary entry. Type checking, all 36 tests, web export, and the arm64 APK build passed. The share sheet on a physical device has not been checked.

## First use on a blank device

Chrome at 320 pixels verified that the welcome screen shows the available actions before password entry, canceling creation or a confirmed import leaves the database empty, and a synthetic backup can be opened without setting a password. An isolated Android emulator verified creation, skipping the lock, returning from the scanner and pairing screens, clearing a partially entered password when going back, and receiving a synthetic diary through a pasted pairing code. Type checking, all 36 tests, web export, the arm64 APK build, and the compiled Windows backend check on macOS passed. Physical Android and Windows-native first use were not tested.

## Verified backup status

At 320 pixels in Chrome, exporting a synthetic diary left backup coverage unconfirmed until the file was selected for inspection. The confirmation survived reload. An incoming sync made it stale, and inspecting the earlier backup left the reminder visible. Inspecting a fresh export cleared the reminder. The earlier export still restored into a blank SQLite diary. Type checking, all 36 tests, web export, the arm64 APK build, and the compiled Windows backend check on macOS passed.

## Backup history comparison

At 320 pixels in Chrome, synthetic backups showed complete local coverage, missing local versions, versions found only in the file, and an error when a matching revision ID had different content. Inspection left the local SQLite diary unchanged. The exported backup still restored into a blank diary. Type checking, all 36 tests, the web export, the arm64 APK build, and the compiled Windows backend check on macOS passed. Native file selection and Windows execution remain unverified for this change.

## Desktop save responses

With 15,000 synthetic revisions in a local macOS SQLite benchmark, a save returned 910 bytes when the browser and store had the same history. Previously it returned 13,757,988 bytes. Median loopback HTTP save and response parsing time decreased from 156.5 ms to 119.8 ms over seven measured runs. Tests verified a full response when the histories differed, including equal revision counts with different IDs, and confirmed that a compact response reflects removal of the app lock. An isolated Chrome check verified compact responses and full catch-up on retry after a lost response, with both concurrent versions preserved. Type checking, all 35 tests, the web export, the arm64 APK build, and the compiled Windows backend check on macOS passed.

## Single-revision saves

Type checking, all 35 tests, the web export, the arm64 APK build, and the Windows package's compiled backend check on macOS passed. The desktop browser sent a 338-byte request for one synthetic edit. A concurrent phone revision remained available after the browser lost the save response and retried. Tests covered local API authorization, invalid dates and parents, revision collisions, capacity limits, and retrying without extra revisions. In the same 15,000-revision macOS SQLite benchmark, median session save time fell from 348 ms to 99 ms. The store still reads the full history for validation and returns the saved snapshot. Android runtime and Windows-native timings were not measured.

## Large revision history

Type checking, all 34 tests, the web export, and the arm64 release APK build passed. In a local macOS Node benchmark with an in-memory SQLite diary of 15,000 synthetic revisions (13.75 MB), median opening time decreased from 472 ms to 222 ms over seven measured runs. Merging two copies of that history took 103 ms before the changes and 62 ms after. Listing an artificial conflict with 15,000 heads took 133 ms before and less than 1 ms after. The open test also checks incorrect credentials and confirms that importing a new revision still writes it. These measurements cover the storage and session path on the build machine. Android large-history timings remain unmeasured.

## Save retry after a lost response

Type checking, all 33 tests, the web export, and the arm64 release APK build passed. An encrypted loopback sync delivered a synthetic phone edit while the desktop editor contained unsaved text. The editor kept its text and showed that another version had arrived. The browser then discarded the response after SQLite committed the desktop edit. Selecting **Save changes** again reused that revision and left both edits available for comparison. The database gained no additional revision on retry.

## Date range filter

Type checking, all 32 tests, the web export, and the arm64 release APK build passed. Chrome with synthetic entries verified reverse selection across months at 320 pixels, inclusion of both endpoints, a combined favorite filter, cancellation, and clearing the date while retaining favorites. Single-day filtering still pre-filled the date of a new entry in a landscape viewport. The stored entries were unchanged. Android-native calendar rendering remains to be checked on the phone.

## Android sync timeout and retry

Type checking, all 31 tests, the web export, and the arm64 release APK build passed. The deadline test removes access to `AbortSignal.timeout()` and aborts a stalled response body. An isolated Android 14 emulator received a synthetic diary from a loopback fixture. After the emulator added an entry, the fixture committed the upload and dropped its response midstream. Android offered a retry, the retry succeeded, and the desktop still held the same two revisions. A loopback integration test also verified the two stores converge after the lost response. Physical Wi-Fi and firewall behavior remain to be verified.

## Backup inspection and restore

Type checking, all 29 tests, the web export, and the Android arm64 release build passed. At 320 pixels in Chrome, a synthetic diary was exported, downloaded, selected again for inspection, and restored into a blank SQLite diary. The exported and restored revision histories matched the source. A different diary's backup showed its own date and counts, and a malformed file produced an error. Inspection and canceling the import preview left the local diary unchanged. Android file selection and sharing remain to be verified on a physical device.

## Search result excerpts

Type checking, all 28 tests, the web export, and the Android arm64 release build passed. Using a synthetic diary, Chrome verified that a case-insensitive match containing punctuation appears in the card excerpt even when the original match is far into the entry. A 320-pixel viewport also verified highlighted date, tag, and mood matches and clearing the search. The highlight appeared in dark mode at 1280 pixels. Native launcher and search rendering on the phone remain to be checked after installation.

## Conflict comparison and concurrent confirmation

On 2026-11-12, type checking, all 26 tests, the web export and the arm64 Android build passed. A synthetic browser diary verified the conflict queue, a two-column comparison at 1280 pixels, stacked controls at phone width, and the chosen version's date and mood in the saved merge. During a pending deletion confirmation, a third version arrived over the authenticated loopback sync. The confirmation created a deletion revision with the two reviewed parents and retained the third version as a live head. Both original histories remained available.

## Diary capacity and draft recovery

On 2026-11-12, type checking, all 25 tests, the web export and the arm64 Android build passed. The desktop browser reported 20,000 out of 20,000 revisions on a synthetic full diary. A rejected save left the draft available when changing tabs and after reload. Both export actions reached their handoff notices. The browser test did not verify a file at the destination. Tests check UTF-8 byte limits and confirm that an over-limit paired merge leaves the saved versions and sync receipt unchanged.

## SQLite revision storage and migration

On 2026-11-12, type checking, all 23 tests, the web export and the arm64 Android build passed. Desktop SQLite migrated 1000 synthetic revisions with the app lock, Trash, metadata and sync receipt intact. A forced failure in the final insert batch preserved the legacy row and rolled back every new row. After a retry, saving an edit and changing the lock passed with triggers rejecting updates and deletes of existing revision rows. In one macOS run on a 2.25 MB synthetic vault, a single edit produced 2,282,512 bytes of WAL with the previous whole-vault write and 41,232 bytes with revision writes. The packaged Windows backend also migrated a synthetic vault on host Node. An isolated Android 14 test build migrated four seeded revisions through Expo SQLite and preserved their exact content, metadata and local app-lock settings. Full-history reads, physical Android and native Windows remain separate checks.

## Desktop split view and shortcuts

On 2026-11-12, type checking, all 21 tests, the web export and the arm64 Android build passed. With 90 synthetic entries, a 1280-pixel browser viewport verified independent scrolling, an unchanged list offset after opening and closing a diary, and a selected-card indicator. A pending edit survived attempts to open another entry, start a new entry, enter Trash, and resize to a 740-pixel single column. The browser also verified Ctrl+S from the editor, Ctrl+F search and Ctrl+Alt+N. The split layout showed no horizontal overflow at its 1160-pixel breakpoint. The Windows backend was checked on macOS.

## Dark appearance and diary text sizes

On 2026-11-12, type checking, all 21 tests, the web export and the arm64 Android build passed. Synthetic browser checks verified the three diary text sizes, the dark calendar, reopening with saved appearance settings, and switching back to the light theme. Large text showed no horizontal overflow at 320 pixels or in a 740 × 375 landscape viewport. Palette tests cover text contrast of at least 4.5:1 for the sampled pairs and input boundaries of at least 3:1. Native Android system bars and system text scaling remain to be tested on a physical device.

## Custom writing templates

On 2026-11-12, type checking, all 19 tests, the web export and the arm64 Android build passed. A synthetic browser diary verified template creation and editing, multiline insertion, returning to an untouched template after reload, preserving its draft when starting another entry, saving after a body edit or explicit save, and removing an unused template from the editor. Editing or deleting a template left saved diary text intact. A 320-pixel viewport showed the template editor without horizontal overflow.

## Optional entry mood

On 2026-11-12, type checking, all 17 tests, the web export and the arm64 Android build passed. Synthetic browser checks covered adding a mood while writing, combining mood with tag and favorite filters, recovering a mood-only edit after reload, clearing a saved mood, and restoring the original mood from version history. A 320-pixel viewport showed all five mood options without horizontal overflow. Tests cover backups, encrypted loopback sync, revision identity, and draft recovery with and without a mood.

## Optional diary memories

On 2026-11-12, type checking, all 16 tests, the web export and the arm64 Android build passed. A synthetic browser diary verified that On this day starts collapsed, shows only matching live entries, and remains expanded after returning from a random memory. Switching to another random entry showed a different date. Turning off the device preference hid both memory controls after reload while keeping monthly review available. A diary with only today's entry kept monthly review available with no memory controls. Tests cover exact leap-day matching and exclusion of deleted and future entries.

## Adaptive date picker and month jump

On 2026-11-12, type checking, all 15 tests, the web export, and the arm64 Android build passed. Browser checks at 320 and 375 pixels and in a 740 × 375 landscape viewport verified that opening the picker preserves the editor position, February 29 is selectable after a year and month jump, the keyboard focus returns on Escape, and the first autosave leaves the picker open. Date filtering preserved the saved date, and canceling an edit discarded the pending date change. Android dialog and keyboard behavior remain to be checked on a physical device.

## Long diary list and search

On 2026-11-12, a 375-pixel browser viewport opened a synthetic diary of 220 entries, including two in Trash. An initial sample showed 14 mounted cards out of 218 active entries. Scrolling reached the last entry. Opening a visible entry and returning preserved the exact scroll offset, and keyboard focus returned to the opened card. Switching tabs also preserved the offset. Ctrl+F focused the search field, search matched an unmounted entry, and clearing the keyword retained the favorite filter. Date filtering, combined-filter empty results and access to Trash passed. These checks measured browser rendering with an in-memory test database.

## Mobile navigation, writing prompts and monthly review

On 2026-11-12, type checking, all 15 tests, the web export and the arm64 Android release build passed. A browser using synthetic diaries verified full-card click and keyboard activation, read-only dates until entering edit mode, canceling date edits, prompt selection with empty editor text, first-entry autosave, and returning to the same review month. At widths of 320 and 375 pixels and in a 740 × 375 landscape viewport, the bottom navigation remained available. The packaged Windows backend passed on macOS. Android keyboard and system text scaling still need physical-device testing.

## Backup preview and sync results

On 2026-11-12, type checking, all 14 tests, the web export, and the arm64 Android release build passed. In the desktop browser, synthetic backups showed additions, edits and trash changes before import. Canceling preserved the original two revisions, importing the same file again showed no new versions, and a blank diary could restore the backup. A paired encrypted loopback sync updated the visible page and displayed a concurrent-update notice while retaining unsaved editor text. The Windows x64 package passed its compiled-backend check on macOS. Physical phone sync and native Windows launch remain to be verified.

## Tags, favorites and month groups

On 2026-11-12, type checking, all 13 tests, the web export and the arm64 Android build passed. A phone-width browser with synthetic data verified month groups, adding and deduplicating tags, favoriting, combining four filters, recovering a tag-only draft, and restoring previous metadata. The loopback pairing test transferred tags and favorite state in both directions. Older backups without these fields still loaded.

## Drafts and Trash

On 2026-11-12, type checking, all 12 tests, the web export and the arm64 Android build passed. A synthetic browser diary locked after an invalid date prevented saving. Reopening recovered both a quick-writing draft and an explicit edit without committing the edit. Canceling an edit removed its draft. Deletion and restoration through Trash added one revision each and preserved the original and edited versions.

## Diary browsing and editing

On 2026-11-12, type checking, all 10 tests, the web export and the arm64 Android build passed. A browser with synthetic entries verified date and text filters, exact scroll position after returning, date prefill for new entries, and recovery from a save failure after correcting an invalid date. Restoring an older date and text added one revision and preserved the previous versions. These interface checks ran in the browser, including a phone-width viewport.

## Optional app lock and Android recovery

On 2026-11-09, type checking, all 10 tests, the web export and the arm64 Android release build passed. An isolated Android 14 emulator retained the old password across an APK upgrade. Canceling the system prompt left the journal locked. After a successful reset, restarting rejected the old password and accepted the new one. Two independently collected sync snapshots matched exactly, including the journal ID, both synthetic revisions and their parent links. Disabling recovery blocked system reset. Disabling the app lock persisted across a restart and preserved the diary. A fresh install could skip the lock and enable it later. Recovery stayed unavailable without a secure screen lock. The new recovery flow still needs testing on a physical phone.

## Initial release

2026-11-03, Node.js 22.23.4. Only synthetic data was used.

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm test` | 9 passed |
| `npm run build:web` | Passed |
| Date selection | Synthetic browser check at 360 px: calendar selection of February 29, manual date edits, and saved date in history passed; unit tests cover leap years and year boundaries |
| Standalone Android release APK | Built locally with test signing |
| Windows x64 portable ZIP | Built with official Node.js 22.23.4; runtime SHA-256 and PE x64 header verified; ZIP integrity and compiled-backend HTML/assets, API authorization, and synthetic SQLite writes passed on macOS |
| Physical Android app-lock flow | One-character lock, save, SQLite reload, lock/unlock, wrong-password rejection, plaintext backup, and independent device locks checked in an isolated validation package |
| Physical-device app-lock timing | Creation 116 ms; unlock 54 ms in the isolated synthetic test |
| Local API and LAN transport | Loopback HTTP tests check unauthenticated access denial, Host/Origin restrictions, encrypted pairing, replay rejection, and exclusion of device lock settings from sync |
| Public content | Source, documentation, synthetic fixtures, and output-ignore rules reviewed; databases, APKs, keys, screenshots, and diagnostic logs remain untracked |

Diaries are plaintext at rest and in backups. The password is a device-local app lock, not an encryption password. Tests cover locking, independent device passwords, conflict resolution, and deletion history. LAN transport remains encrypted.

HTTP tests require temporary loopback-listener permission. Android builds require normal SDK, Gradle cache, and temporary-file access. Native test data is isolated from the installed diary application. No real diary database or password was inspected, exported, or reset.

## Still to verify

- Native Windows 10/11 launch, default-browser opening, console shutdown, Unicode installation paths, and Windows Firewall behavior. This build host is macOS; the packaged Windows executable has not been run here.
- Flight-mode use, background locking, camera-permission denial, file-picker and sharing behavior across devices.
- Phone-to-computer Wi-Fi synchronization with firewall restrictions and interrupted connections; protocol tests currently use loopback HTTP.
- Production APK signing and distribution; the locally installed package uses test signing.
- Markdown date recognition in the target eDiary version.
- Large mobile histories, history compaction, and secure erasure. No independent security audit has been performed.
