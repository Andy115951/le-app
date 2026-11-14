# Diary Inbox product and UX improvement proposal

English | [简体中文](./PRODUCT-PLAN.zh-CN.md)

The original proposal is dated 2026-11-05. The table below tracks implementation and validation. Later features have their own acceptance criteria.

The recommended direction is a personal, offline journal that makes short entries easy to capture, organize and revisit across Android and a local desktop interface. Keep plaintext storage, a simple device app lock and no required cloud account. The next release should improve finding and organizing entries, followed by reflection and photos.

## Development progress and next steps

Updated on 2026-11-14. Implemented features refer to the current working tree. The table records validation environments and remaining checks. [Full validation record](../VALIDATION.md)

| Area | Current progress | Remaining validation or development |
| --- | --- | --- |
| Writing and drafts | Separate reading and editing, date picker and manual entry, autosave, draft recovery, and templates are implemented. Android text and link sharing was verified in the emulator | Retest keyboard behavior, large system text, and sharing from another app on a physical phone |
| Retrieval and organization | Date, tag, mood, favorite, and saved filters are implemented, along with optional diary-wide version search. Chrome and the Android 14 emulator covered the main flows | Test retrieval and scrolling with a large history on the target devices |
| Review and reminders | Monthly and annual review, topics and moods, anniversaries, and optional Android writing reminders are implemented. Native tests cover weekdays, weekends, and the spring clock change. The emulator verified rescheduling after a time-zone change | Verify delivery with battery saver and system notification settings on a physical phone |
| App lock and reset | The app lock is optional. Android device-credential recovery can be enabled separately. Emulator tests compared diary revisions before and after resetting the app password | Verify credential reset, cancellation, and unlocking after restart on a physical phone |
| Backup and sync | Backup coverage checks, restore previews, recovery from Trash, Markdown import and export, encrypted bidirectional delta sync, and sync receipts are implemented. Chrome and emulator loopback checks passed | Verify camera pairing, interrupted Wi-Fi retry, and conflicts on a physical phone and Windows. Check Markdown dates in the target eDiary version |
| Windows and Android packages | An Android arm64 APK and Windows x64 ZIP have been built. The packaged Windows backend was tested on macOS | Verify startup, Chinese-character paths, exit, and firewall behavior on Windows 10/11. Arrange production Android signing and distribution |
| Photo entries | Android and desktop support one JPEG or PNG, photo-only entries, a filter for entries with photos, replacement and removal, and viewing or restoring historical photos. Originals can be downloaded on desktop or shared through Android from current or historical versions. `.diary` backups and encrypted LAN sync include historical photos | Verify photo selection, export, and recovery on a physical phone and Windows, then assess multiple photos, thumbnails, and captions |

Use the same synthetic diary for the next release checks on Windows and a physical Android phone, with at least one photo entry.

1. Extract the Windows package into a path containing Chinese characters. Run the local launcher, verify that the default browser opens, add an entry, then close and reopen the launcher to confirm the entry persists.
2. Start phone sync and pair over Wi-Fi using the camera. Create one entry on each device, interrupt a sync, reconnect, and retry. Check that both entries appear once on each device.
3. Edit the same entry offline on both devices and sync. Compare both versions, merge them, and verify the merged text and both versions in history after another sync.
4. Export a `.diary` backup and restore it in a blank test installation. Check the entries, tags, Trash, and version history. Download a restored historical photo on Windows and share it on Android, then compare the saved files with the original. Record each result with the OS version and build tested.

## Basis and goals

The assessment uses the current application source, storage and synchronization code, validation record and an existing synthetic 360-pixel browser screenshot. It is not a new full-device UI audit. No personal diary database was inspected. Feature priorities are qualitative product judgments, not measured customer demand.

The four product skills supplied opportunity analysis, PM/designer/engineer ideation, framework selection and backlog prioritization. UI UX Pro Max supplied interaction and React Native guidance. Its initial generated design system mixed a marketing storytelling layout with Latin handwriting fonts; those suggestions were rejected for this Chinese writing application. A journal-specific product lookup had no match. The broader Productivity Tool match supports restrained flat design and clear hierarchy; its marketing sections are not adopted.

Desired outcomes:

- Capture a short entry immediately after unlocking, without mandatory metadata.
- Find a known entry through its approximate date, words or topic.
- Revisit earlier writing without needing a full year of history.
- Distinguish local save, cross-device sync and independent backup.

There are no reach or satisfaction measurements to support RICE or a numerical Opportunity Score. Use impact, effort, confidence, risk and strategic fit to order work. Validate assumptions before expanding scope. Future interviews can score importance and satisfaction using Opportunity Score = importance × (1 − satisfaction).

## Product and gaps at the start of the proposal

| Area | Present capability | Opportunity |
| --- | --- | --- |
| Writing | Text, date picker/manual date, multiple entries per day, 900 ms autosave, word count | Durable draft recovery, optional prompts, photos and clear save feedback |
| Browsing | Date-sorted cards and literal date/body substring search | Calendar browsing, month navigation, filters, match highlighting and no-results actions |
| Organization | One vault; entries have date, text, update time and deletion flag | Tags, favorites, optional mood and later named notebooks |
| Reflection | Reopen entries; conflict heads can be selected for resolution | Monthly review, random memories and On This Day |
| Continuity | SQLite, retained revisions, tombstones, manual backup and LAN exchange | Visible history/restore, backup recovery guidance and fewer sync steps |
| Interface | Cream/green style, desktop sidebar, top tabs on phones | More editor space, stronger contrast, mobile bottom navigation and adaptive calendar |

Relevant source: [App](../App.tsx), [core](../src/core.ts), [native storage](../src/platform.native.ts), [desktop storage](../desktop/storage.ts), [date field](../src/DateField.tsx), [validation](../VALIDATION.md).

Five opportunity themes are capture friction, retrieval and organization, reflection, continuity, and reading comfort. Retrieval and continuity have the strongest current code evidence. Demand for photos, mood and multiple notebooks remains a hypothesis.

## Fifteen ideas from three perspectives

These perspectives are analytical lenses, not separate user studies.

| Perspective | Idea | Problem addressed |
| --- | --- | --- |
| Product | Calendar and timeline with date ranges | Approximate dates are hard to browse |
| Product | Tags and favorites | Related or important entries are hard to retrieve |
| Product | Optional writing templates | A blank page can make starting difficult |
| Product | Monthly review and memories | Writing currently offers few reasons to revisit |
| Product | Photo diary | Some moments are easier to capture visually |
| Designer | Compact editor with keyboard-aware controls | Header and decorative text compete with writing space |
| Designer | List/calendar switch with day counts | Users cannot see where entries exist |
| Designer | Local-save, sync and backup status in their own contexts | One generic success message cannot explain data state |
| Designer | Quiet theme, text-size controls and dark mode | Low contrast and fixed presentation limit reading comfort |
| Designer | Guided first use and contextual empty states | Setup and failed searches offer too little direction |
| Engineer | Durable drafts, history viewer and restore | Retained revisions are not a usable recovery flow |
| Engineer | Indexed entry storage and virtualized lists | Whole-vault processing and rendering will limit growth |
| Engineer | Desktop change notification and sync result summaries | Users must manually refresh and interpret exchanges |
| Engineer | Android share input, then widget or quick action | Capturing an external thought takes too many steps |
| Engineer | Attachment store with resumable/deduplicated transfer | Media cannot scale inside a single JSON vault |

## Top five functional expansions

Order reflects recommended product investment; reliability work below is a release prerequisite. Effort is relative, including cross-platform integration and verification, not a delivery estimate.

| Rank | Feature and minimum scope | Impact | Effort | Confidence and main risk |
| --- | --- | --- | --- | --- |
| 1 | Timeline/calendar retrieval: month groups, days with entry counts, date range, keyword search, no-results state | High | Medium | High confidence in the existing navigation gap; large lists need virtualization |
| 2 | Tags and favorites: optional tags, favorite toggle, combined filters | High | Medium | Medium confidence; metadata must round-trip through backups, sync and conflicts |
| 3 | Templates: a few editable prompts, custom templates and optional entry mood | Medium | Low–medium | Medium confidence; prompts may feel restrictive, so free text remains the default |
| 4 | Review: this month, earlier months, random memory and On This Day when available | Medium–high | Medium | Medium confidence; new journals have little history and resurfacing must be optional |
| 5 | Photos: import from gallery, thumbnails, captions, full-size viewing and backup/sync inclusion | High potential | High | Medium–low confidence; requires attachment storage and transfer work first |

### First three opportunities and inexpensive validation

1. **Find earlier writing.** Combine month grouping, calendar navigation and search in one diary destination. A smaller alternative is month jump plus date-range filtering before a full calendar. The main assumption is that approximate dates are common retrieval clues. With 200 fictional entries, ask testers to find a known entry by approximate month and a phrase; a proposed acceptance target is completion within 15 seconds without instructions. Include a no-match case and return-to-result behavior.
2. **Organize recurring topics.** Make tags optional and favorites one tap; allow a tag and date range to be combined. A smaller alternative is favorites plus a few suggested tags before tag management. The main assumption is that topics recur enough to justify classification. Offer the controls during a short voluntary trial; use tester feedback or explicitly shared aggregate counts, not collection of private journal content. If tags are rarely used, keep them unobtrusive and postpone management screens.
3. **Make starting easier.** Offer three editable starters: one sentence today, three small things, and an evening reflection. Selecting a template inserts ordinary editable text without overwriting an existing draft. A smaller alternative is one optional prompt beneath an empty editor. The main assumption is blank-page friction; compare blank and prompted entry prototypes and ask whether a tester can begin within 30 seconds. Mood is optional, entry-scoped and removable; it produces no health assessment.

For review, first test a fictional journal with two months of content: the page should have something useful before year one, and users must be able to hide resurfacing. For photos, first prototype one compressed image through the entire attach → restart → export/import → interrupted sync → retry flow before increasing attachment limits.

## Reliability work alongside expansion

- Persist a recoverable working draft separately from published revisions. Do not create a full immutable revision for every short autosave pause. Preserve content up to the last acknowledged draft checkpoint; never promise recovery of input not yet persisted.
- Expose version history and a trash view. Restoring creates a new revision. Preserve tombstones and conflict handling so old devices cannot silently resurrect a deletion. A “30-day trash” promise requires an actual retention policy; it is not proposed as an existing behavior.
- Separate “saved on this device,” “last exchanged with desktop” and “backup file handed to the system.” A share-sheet return is not proof of a completed external backup. Add restore verification and independent backup reminders before unattended external backups.
- Make first setup distinguish creating a new journal from connecting an existing one. Detect unrelated vaults and provide a clear explanation. A deliberate cross-vault copy/import operation, if later added, must allocate fresh IDs and preview duplicates.
- Add a “Require a password on entry” toggle under Me → App lock. Set a password when enabling it and verify the current password when disabling or changing it. With the lock disabled, open the journal directly, including after restart or resume. Preserve the enabled setting on devices with a password when they upgrade. The setting applies to the current device only. Backups and sync exclude it.
- Finish real Windows, Wi-Fi interruption, Android background, camera denial and file-sharing acceptance checks before broader distribution. The existing validation document contains the remaining baseline gaps.

### Android app password reset

Add a separate “Allow reset with phone screen lock” toggle under Me → App lock. Leave it off by default. When the app lock is on, the user can choose whether to enable recovery. Turning off the app lock revokes recovery authorization. The user can choose again when enabling the app lock.

Add “Forgot password?” to the unlock screen. When recovery is enabled and the binding is valid, Android verifies the device's lock screen PIN, pattern or password and returns the authentication result to the app. After successful verification, let the user set and confirm a new app password. Replace the local verifier in a transaction and preserve the journal, entries and revision history. Authorization applies to a single reset and expires after cancellation, timeout or exit from the flow. With recovery disabled, “Forgot password?” shows backup recovery guidance and system verification cannot authorize a reset. [Android authentication documentation](https://developer.android.com/identity/sign-in/biometric-auth)

Start with Android 11 and above. To enable recovery, verify the current app password and authenticate through the system on a phone with a secure lock screen. Use Android Keystore to bind recovery to the device credential. After upgrading, existing users can opt in after their first successful unlock. If removing or forcibly resetting the screen lock invalidates the binding, unlock the app before setting it up again. [Android Keystore documentation](https://developer.android.com/reference/android/security/keystore/KeyGenParameterSpec.Builder#setUserAuthenticationRequired(boolean))

On physical devices, use synthetic data to verify all three settings states, the forgot-password entry with recovery disabled, successful, canceled and failed authentication, missing and removed screen locks, restart behavior, and opening the journal with the new password while preserving entries and revision history.

## UI and UX proposal

### Navigation and layouts

Phone navigation becomes four destinations: **Record / Diary / Review / Me**. Record opens an existing draft or a ready editor, not a dashboard that adds a step before writing. Diary contains timeline, calendar and search. Review contains memories and optional summaries. Me contains backup, devices, lock, appearance and trash. Device synchronization remains reachable in two taps from the main view.

Keep a compact header. Move explanatory English slogans and long prose away from the editor's primary area. Keep one main new-entry action; auto-save remains primary persistence, with an explicit save/retry action when useful. Place delete and other infrequent actions in an overflow menu with accessible button alternatives.

On desktop, the same destinations appear in a sidebar. Wide windows show the diary list beside the reader or editor, and narrow windows use a single pane. Search, new and save have keyboard shortcuts. Opening and closing a diary keeps the list in place.

### Concrete changes supported by the current UI

| Finding | Proposed change |
| --- | --- |
| Date selection was pushing the editor down | Writing, editing and filtering now open an adaptive calendar. Keep manual YYYY-MM-DD entry and test month/year jumps on Android with large system text |
| Secondary text is small and faint | Use stronger semantic text colors; 16–18 for writing, 14–16 for ordinary support copy, and limited small metadata |
| Save, new and delete are adjacent actions | Establish one primary writing action and separate destructive operations |
| Search has no specific no-match state | Show active filters, clear/reset actions and a way to create an entry for a selected date |
| Saving and synchronization errors appear in a shared area | Keep date validation at the field and operation errors beside the affected action, retaining user input |
| History and Trash now virtualize cards with FlatList | Measure larger libraries and use the results to guide incremental queries |
| Date controls use 44-unit minimum heights; day width shrinks with the container | Target 48 dp Android touch areas with an adaptive picker; verify small screens and large text without overlapping targets |
| Reading comfort in different lighting and at larger text sizes | The app now has light and dark palettes and three diary text sizes. Verify system bars and system text scaling on a physical device |

Calculated from source color values: muted text #8b8f81 on paper #fffef9 is **3.28:1**, save status #8a9b78 on paper is **2.95:1**, and footer #999b8c on background #f7f7f0 is **2.63:1**. These normal-sized informational texts fall below the 4.5:1 target. Main ink #264e40 on paper is 9.26:1 and can remain. These are color calculations, not a new rendered-device conformance audit. See [W3C contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html).

Use system Chinese fonts and the existing cream/green identity, with restrained vector icons and consistent 4/8-unit spacing. Avoid remote font dependencies and decorative motion in a writing flow. Verify keyboard visibility on Android, screen-reader labels, focus order, reduced motion, landscape, large text and no horizontal overflow. The React Native [FlatList documentation](https://reactnative.dev/docs/flatlist) supports list rendering guidance.

### Detailed interactions

- Calendar dots/counts show entry presence, not a streak penalty. Selecting a day shows that day's entries and a separate add action.
- Each timeline card shows date, stable creation time if available, a short excerpt and optional tags/photo. Selecting it opens the full entry; returning preserves filters and position.
- Distinguish pending, saving, saved and failed states. A failed save offers retry while retaining the draft. Screen readers receive a contextual status without repetitive announcements on every keystroke.
- First use offers Create / Connect existing / Import and lets users skip app lock setup. When the app lock is enabled, the unlock screen emphasizes the password field. Place sync and storage explanations in secondary help. Support paste and password managers.
- Sync reports counts of additions, updates and conflicts, last successful exchange and a specific retry action. Desktop reflects incoming data automatically without replacing an active unsaved draft. Conflicts have a comparison view and explicit resolution choices.
- Reminders, mood, photos and memories are optional. Notifications contain no diary excerpts. Progress statistics use neutral language and do not penalize missed days.

## Further backlog and explicit deferrals

| Feature | Proposed stage | Decision |
| --- | --- | --- |
| Named notebooks such as daily, work or travel | After tags are validated | Add notebooks inside one vault; do not create independent vaults as categories. Start with a default notebook, rename/archive and entry moves, without nested folders or separate passwords |
| Android quick actions | After everyday writing is stable | Local reminders and text/link capture with draft preview are implemented. Validate demand before adding a widget |
| Formatting and portable exports | After retrieval | Add minimal lists/headings and reliable Markdown import preview; later PDF/HTML export. Verify eDiary with an actual target version |
| Local recurring backup | After recovery verification | Define destination permissions, retention and failure reporting. A backup in the same app directory cannot protect against uninstall or device loss |
| Voice recording/transcription | After photo attachment foundations | Recording, offline transcription capability and file transfer are separate pieces of work |
| Cloud synchronization | Later decision | Requires account/provider, deletion/conflict, recovery and operating-cost decisions; keep LAN/manual paths |
| AI summaries or conversations | Exploratory | First use deterministic monthly views. Any external model needs explicit entry selection and disclosure of what leaves the device; do not automatically upload a whole journal |
| Social feed, leaderboard or mandatory streak | Defer | Weak fit with quiet personal journaling |
| Native desktop shell | After Windows workflow validation | Adds a familiar app window, tray and lifecycle management; assess separately from feature expansion |

## Technical sequencing

The app now stores local vault metadata and individual revisions in SQLite tables. Saves insert new revisions, and changing the app lock updates the vault metadata. Reads and synchronization still assemble the full history, and limits remain 16 MB and 20,000 revisions. Keep attachments in separate files as planned.

1. Introduce versioned optional metadata for tags, favorite and mood, with defined empty defaults. Keep user-selected diary date separate from stable creation/update timestamps. Preserve metadata through backup, export, conflict resolution and synchronization. Prefer on-demand indexes for a small prototype; benchmark before a larger storage rewrite.
2. The SQLite migration and indexes now support transactional writes by revision. Capacity and draft recovery are visible in the app. Verify the migration on physical Android and Windows and measure full-history reads before implementing indexed queries. Keep the existing backup format available for recovery.
3. Store media as managed files with IDs, hashes and thumbnails; reference them from entries. Design consistent backup manifests, missing-file handling, reference retention across history and incremental authenticated transfer. Keep the current encrypted LAN transport and device-local app lock semantics.
4. Replace desktop manual refresh with change notification or bounded polling while preserving active edits. Trusted-device pairing and incremental sync are separate from merely remembering an address: expiry, revocation, retry and idempotency need explicit handling.

## Suggested release slices and acceptance

| Slice | Included scope | Exit evidence |
| --- | --- | --- |
| A: everyday writing and retrieval | Compact mobile navigation, readable colors, optional app lock, Android password reset through system verification, draft/save feedback, grouped timeline, calendar/date filters, tags/favorites, backup visibility and restore path | Verify lock enable/disable, incorrect passwords, Android password reset, restart behavior, fictional known-entry retrieval, no-match recovery, save failures, metadata export/import and two-device conflicts. Complete real Windows and LAN baseline checks |
| B: writing and reflection | Small template set, custom template editing, optional mood, monthly/random/anniversary review, text-size/dark theme, automatic desktop refresh | Drafts never overwritten by templates or sync; useful empty/short-history review; opt-out and keyboard/large-text checks |
| C: media and faster capture | Separate attachment storage, photos, thumbnails, complete backup/restore and interrupted transfer recovery. Text and link sharing was implemented earlier | One and multiple-image round trips, missing file and denied permission handling, restart/retry, offline use and capacity tests on target devices |

These slices define feature scope and acceptance criteria. Current A and B progress is in the table above. Photos use separate attachment storage.

Use only synthetic datasets for development: a short-history journal, 200 entries for navigation and 1,000 entries with many revisions for capacity investigation. Proposed usability targets are entry start within 10 seconds after unlocking and known-entry retrieval within 15 seconds. They are acceptance goals, not existing measured results. Do not add production analytics by default or collect private journal text.

## External reference points

[Diarium's guide](https://diariumapp.com/help/en) documents calendar/timeline/search, tags and attachment workflows. [Day One's template guide](https://dayoneapp.com/guides/tips-and-tutorials/templates/) documents editable recurring prompts, and its [On This Day page](https://dayoneapp.com/features/on-this-day/) illustrates anniversary-based reflection. These sources establish useful existing patterns; they do not prove demand in Diary Inbox or establish differentiation. The proposed distinction is the combination of low-friction short writing, offline ownership, straightforward desktop exchange and useful reflection.
