# Candle Taro product expansion plan

English | [简体中文](./PRODUCT-EXPANSION-PLAN.zh-CN.md)

Assessment date: 2026-11-05. Scope: feature expansion and mobile usability for the existing Candle Taro product. This is a proposal, with no feature implementation or deployment.

Build the experience after drawing first: a personal interpretation, a small intended action, and a later reflection. Then extend daily cards into a calendar and organize readings into ongoing topics. Preserve the candle atmosphere and manual drawing ritual while giving users something personal to accumulate.

## Existing foundation and opportunity

The code and public pages already provide questions, shuffling, cutting, continuous selection from 78 cards, revealing, interpretation, and follow-ups. Draft recovery, paginated searchable history, same-question groups, earlier-spread comparison, sharing, and revocable links also exist. Expansion should build on these capabilities.

Key distinctions:

- **Personal daily cards already exist:** they are stable for an account or guest identity and Shanghai calendar date. They do not create ordinary readings or consume that quota. The missing extension is saved daily entries, a calendar, and personal morning/evening reflections.
- **Lightweight question and theme continuity exists:** same-question history groups and related-theme interpretation hints are different from user-managed collections spanning differently worded questions.
- **Reading history follows the account; favorites and preferences remain primarily device-local.** New journals need an explicit sync boundary rather than implying that every setting already follows the account.
- **The new-reading form already has collapsed advanced settings and a sticky bottom action.** Improve explanations and touch targets rather than rebuilding these features.

The working audience is Chinese-speaking mobile users who enjoy ritual and light personal reflection. Priorities below reflect product fit and implementation dependencies. Daily usage, willingness to write, and physical-deck ownership still need validation. No private user content, usage analytics, or interview results were used to estimate benefits.

## Five recommended expansions

Impact means expected contribution to personal value and useful return visits. Effort includes frontend, backend, migrations, and necessary verification; it is not a delivery estimate.

| Rank | Feature and minimum scope | Rationale and fit | Expected impact / effort | Assumption and risk |
| --- | --- | --- | --- | --- |
| 1 | **Reading journal and reflection:** personal interpretation, an optional small action, and a chosen review date; add what changed later | Extends existing history with user-authored value; high fit | High / medium | Will users write even one sentence? Keep fields optional and validate with one text box first |
| 2 | **Daily calendar and morning/evening notes:** retain the existing personal daily card, add intention, reflection, and date browsing | Offers a lighter reason to return than repeatedly creating readings; high fit | Medium-high / medium | Is there a daily habit? Avoid streak pressure, default notifications, and penalties for missing days |
| 3 | **Question and spread assistant:** choose an intent, answer one or two optional prompts, and receive an existing-spread suggestion | Helps people who do not know what to ask or which spread to choose; high fit | Medium / small-medium | Does it help more than direct input? Preserve free text; begin with rules rather than another model wait |
| 4 | **Ongoing topic collections:** group differently worded readings and notes under a user-chosen topic and browse a timeline | Covers continuity beyond current same-question grouping; high fit, depends on journals | Medium-high / medium-large | Do users revisit the same topic? Automatic grouping may misread intent; start with manual organization |
| 5 | **Physical-deck entry:** select each position's card and orientation, confirm, then use interpretation and journals | Supports people who draw their own physical cards; medium fit | Unvalidated / medium | Deck ownership is unknown. Validate demand first; start with manual entry rather than image recognition |

### The first feature in practice

After reveal and interpretation, offer a collapsible “For your future self” area. Start with a personal sentence, then an optional small action and review date. The home page shows due entries. Returning users can see the original cards, interpretation, and their own words before adding what has changed.

The first release needs only an in-app review list. Store personal writing separately from AI interpretation. Do not frame reflection as a prediction-accuracy score. Saving or editing a note must neither redraw cards nor consume another reading or follow-up allowance.

### Boundaries for later features

A daily calendar should persist cards actually seen and recorded, rather than recomputing past cards from the current identity. Signing in changes the guest/account seed, so preserve an already-saved card for today and define merge behavior. Keep Shanghai dates initially; future time-zone changes must not rewrite past entries.

Question guidance should expose spread card counts, purposes, and recommendation reasons. Choice questions can capture A/B labels and the user's priorities, followed by confirmation of the final question. It should help articulate intent rather than decide for the user.

Topic collections should show records and notes first. A later AI recap should use records explicitly selected by the user, reveal its context scope, and run on request rather than ingesting all history by default.

Physical cards need a separate “I already drew physical cards” source. The existing digital fan samples faces randomly on the server when selected; supporting physical entry must not make that path accept arbitrary client-selected faces. Validate position count, duplicate cards, and orientation before confirmation, then keep results stable. State the quota policy before creating a reading with AI interpretation.

## UI and interaction improvements

Public pages were inspected at a 390 × 844 mobile viewport. No horizontal page overflow was observed. The table combines observed issues with design proposals; this is not a formal accessibility certification.

| Area | Observation | Proposal |
| --- | --- | --- |
| Navigation | The brand and five destinations crowd the header; the brand wraps onto two lines | As journals launch, prototype five bottom destinations: Today, Read, Journal, Cards, Me. Move login/settings under Me. Validate this information architecture before implementation |
| Home | The daily card follows a long scene list; its top was about 1,582px from the page top | Prioritize today's card, unfinished drawing, and due reflections. Compact scene entries. Emphasize question entry for newcomers and continuation for returning users |
| New reading | Some spread/speed controls measured about 28px tall; names alone do not explain differences | Aim for approximately 44px touch areas; add card count and purpose. Show quota loading explicitly and explain charging and resumability before creation |
| Interpretation | The ritual has a coherent atmosphere; long interpretations need clearer reading hierarchy | Keep brown and gold. Show one takeaway before full interpretation and follow-ups, with personal notes at a natural stopping point. Consider 15–16px body text and about 1.6 line height; measure contrast |
| History | Search, filters, and same-question groups already exist | Add unfinished-draw, due-reflection, and reviewed states. Preserve same-question grouping alongside user-managed topic collections |
| Card meanings | Artwork, keywords, and short upright/reversed meanings exist | Add contextual examples, personal meanings, and in-reading card help later. Learning mode can invite a user's interpretation before showing reference meanings |
| Settings | Some copy explains internal product and implementation conventions | Replace it with actionable account, sync, reminder, sharing, and export controls. Clearly label device-local favorites and preferences |

Bottom navigation must accommodate safe areas, keyboards, and drawing controls; it should not consume the main interaction area during immersive selection. Preserve the existing cut slider, keyboard controls, and reduced-motion support. Approximately 44px is a usability target, not a finding of WCAG AA failure. Text contrast still needs measurement.

## Delivery phases

**Phase one: a small journal and reflection loop.** Implement per-reading notes, optional actions and review dates, home continuation/review entries, and essential touch-target/status improvements. Use existing routes initially; validate bottom navigation separately rather than bundling a full redesign.

Acceptance should cover cross-device access for signed-in users, understandable guest persistence and sign-in merging, safe edits and failed-save retries, no repeated quota charges, private notes excluded from share previews by default, clear handling of notes when deleting a reading, and preservation of existing drawing recovery, history, and sharing.

New APIs and tables must preserve server ownership checks and database client isolation. Verify with synthetic data or zero-row permission checks rather than granting anonymous database clients access to private records. Start with online saves and explicit pending/failed states when offline; complete offline synchronization is separate scope.

**Phase two: daily calendar and topic organization.** Expand in order: daily morning/evening notes and calendar, rules-based question guidance using existing spreads, then manual topic collections. Add account sync for favorites and preferences. Confirm the receiving account before importing existing local favorites to avoid mixing data on shared devices.

**Phase three: expand entry points according to demand.** Add physical-deck entry if validated. If learning demand is stronger, prioritize “interpret first, then view meanings” and short exercises instead. Consider AI topic recaps only after users accumulate enough useful records.

## Deferred work and trade-offs

- Defer arbitrary custom-spread editing. Current database and drawing validation support a fixed list of spreads and counts. Saved templates using existing spreads can come first; a full editor needs its own data and validation design.
- Defer communities, reader marketplaces, multiple divination systems, and unrestricted AI memory. They introduce moderation, supply, or broader privacy concerns beyond the current personal-use direction.
- Treat additional card backs, sounds, and animation as incremental polish rather than substitutes for journals and daily continuity. Avoid streak pressure, luck rankings, or repeated drawing counts as primary incentives.
- Export, favorite sync, and clear save states are foundations. New entry points should not leave persistence boundaries confusing.

## Validation and success criteria

Begin with a few existing-user interviews and a clickable prototype. Test willingness to leave personal notes, desired review timing, physical-deck ownership, and daily-card versus occasional-reading usage. An initial five to eight task-based sessions can inform reprioritization.

For phase one, track the proportion of revealed readings with a user-authored note or completed reflection within seven days, using only cohorts with a full seven-day observation window. Also track note saves, reflection completion, unfinished-draw continuation, and seven-day return. These measure useful records, not prediction accuracy. Establish a baseline before setting growth targets.

Events need only feature names, states, sources, durations, and counts. Do not collect question, conversation, or note text. Saving, syncing, and sharing should provide explicit success, failure, and retry feedback.

## Candidate pool from three perspectives

These are candidates, not a commitment to build everything.

| Perspective | Five candidates |
| --- | --- |
| Product | Reading journal/reflection; daily morning/evening entries; question/choice guidance; ongoing topic collections; physical-deck entry |
| Design | Home continuation of unfinished flows; today/review-first hierarchy; interpretation highlights saved as notes; interpret-first learning; optional shorter ritual entry |
| Engineering | Account sync for favorites/preferences; personal-record export; existing-spread/question templates; user-scoped recaps; offline note drafts and sync states |

## Evidence and references

Primary code references: [daily-card generation](../../src/lib/daily-card.ts), [device-local favorites](../../src/lib/history-favorites.ts), [history list](../../src/components/history/history-list.tsx), [related-theme hints](../../src/lib/store/readings.ts), and [existing development/drawing contract](./DEVELOPMENT.md). Public home, new-reading, and card-detail pages were inspected without creating readings or accessing private history.

[Labyrinthos's official introduction](https://labyrinthos.co/pages/learn-tarot-for-beginners-with-our-online-tarot-classes) combines journals, recording physical readings, and card-meaning learning. This is a useful comparison, not evidence of demand among Candle Taro users.

The proposal applies brainstorm-ideas-existing, prioritize-features, and ui-ux-pro-max. Interaction references support dragging alternatives and readability checks. Bottom navigation and home hierarchy are design inferences from the current product, pending usability validation.
