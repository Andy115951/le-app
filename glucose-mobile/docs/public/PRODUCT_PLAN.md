# Sugar Notes product improvement proposal

English | [简体中文](./PRODUCT_PLAN.zh-CN.md)

Date: 2026-11-05. Status: proposal, not an implementation commitment.

Develop Sugar Notes around choosing a practical meal, preparing it, recording what was actually eaten, and reviewing those records. Prioritize everyday meal decisions alongside glucose journaling. Keep one-meal recommendations as the default; planning several meals remains optional.

## Current product and evidence

The primary development surface is `glucose-mobile`, sharing Expo routes and domain rules across Android and Web. `glucose-app` remains a separate Next.js client using compatible Supabase data.

This review covers source code and a fresh Expo Web export, with synthetic demo data observed at 390 × 844 on Today, Suggestions, and History. It does not establish physical-device accessibility, production reliability, or demand from customer research. Priorities below are product hypotheses rather than measured impact scores.

| Capability | Current behavior | Opportunity |
| --- | --- | --- |
| Journaling | Glucose and meal CRUD, backdating, units, explicit meal links, unsaved-change prompts | Reduce repeated entry and make interrupted work recoverable |
| Meal suggestions | 18 curated templates, hard dietary filters, preference ordering, daily rotation, ingredient substitutions | Add history-aware variety, practical preparation, and feedback |
| Reuse | Food favorites, saved food-and-portion combinations, recent meals | Preserve an entire customized recipe with its preparation context |
| Review | Same-meal linked readings, date/context filtering, measured-point chart | Summarize real eating patterns and make comparable records easier to find |
| Household | Several member profiles within an account | Support practical cooking without assuming cross-account sharing exists |
| Reliability | Cloud records require connectivity; health records and drafts remain in memory | Show save status clearly and design controlled draft recovery |
| Portability | CSV generation exists in core/provider; the legacy Web client exposes export | Add an accessible export/share flow in Expo; avoid rebuilding the serializer |

The recommendation function currently receives templates, profile, date, and meal type, but no actual meal history. `MealTemplate` has no structured preparation steps. Substitution metadata carries ingredient preparation hints, which are useful foundations but are not complete recipes.

## Opportunity and idea inventory

Working audience: people choosing and logging their own meals, including people recording for family members. Validate whether daily cooking or retrospective review is the more frequent reason to return.

Desired outcomes: less effort to choose a feasible meal, faster repeat entry, trustworthy saved records, and useful review of actual meals. A proposed sequence is: choose → prepare → confirm eaten → record → review → reuse.

The following perspectives are complementary lenses, not separate research studies.

| Perspective | Idea | User problem addressed |
| --- | --- | --- |
| Product | History-aware recommendation variety | Familiar recipes appear without regard to what was recently eaten |
| Product | A personal recipe collection | Useful customized meals are difficult to rediscover |
| Product | Optional short meal plan and shopping list | Choosing meals still leaves preparation and purchasing work |
| Product | Weekly meal and recording review | A long record list is difficult to turn into an overview |
| Product | Common eating-out combinations | Home-cooking templates do not cover every daily meal |
| Design | Short preparation steps and a cooking view | An ingredient list alone does not explain how to make dinner |
| Design | One-tap reasons for skipping a suggestion | Repeated swapping does not explain what was unsuitable |
| Design | Clear action hierarchy and compact filters | Controls and explanatory text push useful content below the fold |
| Design | Optional meal photo and context tags | Detailed text entry can be inconvenient and omit useful context |
| Design | Larger-text mode and clearer chart interaction | Small controls and labels can make review difficult |
| Engineering | Suggestions based on selected available ingredients | Users need to work with food already at home |
| Engineering | Canonical ingredient identities and preparation states | History matching and shopping aggregation cannot rely on display names |
| Engineering | Recoverable drafts and an eventual offline outbox | Connectivity and process interruption can interrupt recording |
| Engineering | User-configured reminders with platform adapters | People may want help remembering their own recording routine |
| Engineering | Private report/export flow using the existing CSV core | Records need to be portable and selectively shareable |

## Five priorities

Effort is relative to this codebase: medium means several components plus domain rules; large includes new persistent entities or substantial platform behavior. Ranking weighs expected usefulness, confidence, reuse of existing code, and uncertainty. No numeric RICE score is justified without usage data.

| Rank | Initiative | Expected value | Effort | Main uncertainty |
| --- | --- | --- | --- | --- |
| 1 | More practical recommendations | Improve the existing daily decision flow | Medium | Whether variety or preparation difficulty is the main obstacle |
| 2 | Personal recipe collection | Turn successful choices into reusable meals | Medium | Whether existing food combinations already satisfy most repeat use |
| 3 | Cook from available ingredients | Make suggestions feasible in the current situation | Medium | Whether ingredient selection saves more effort than it adds |
| 4 | Optional short plan and shopping list | Connect meal choice with preparation | Large | Whether people plan ahead enough to maintain it |
| 5 | Meal history insights and weekly review | Make existing records useful over time | Medium to large | Whether enough comparable, explicitly linked data will exist |

### 1 More practical recommendations

First scope: deprioritize meals actually eaten in the previous three local calendar days, add three to five reviewed preparation steps, and support explicit feedback such as “not today,” “missing ingredients,” or “dislike this.” Stage durable feedback after history and steps rather than making it a prerequisite.

Hard dietary restrictions always apply. Recent history and feedback change ordering among eligible meals; a small eligible pool remains visible with an explanation. Viewing or swapping a suggestion does not count as eating it. Feedback can be cleared and remains separate from allergies and avoidances.

Identify the actual main ingredients of a recorded variant, not just its original template ID. Use known identity mappings with a confidence threshold; unknown free-text meals must not silently become exact matches. Ingredient changes must update steps, known allergens, and cooking-time estimates together. Recipe expansion should target coverage gaps after the first iteration rather than add many near-duplicates.

Hypothesis: users can choose and prepare a meal with fewer swaps and less uncertainty. Validate with short cooking tasks; inspect skip reasons and the suggestion-to-actual-record flow, accounting for people who decide to cook without logging.

### 2 Personal recipe collection

First scope: save a named customized version, including substituted foods, example amounts, preparation steps, and source/version metadata; reopen it and create a new meal draft. Start from existing saved combinations instead of building a parallel unrelated favorites system.

Keep a recipe independent from each actual meal record. Editing today's portion does not alter the saved recipe. Recheck current member restrictions when reopening an older recipe. Existing records and legacy clients must remain readable if recipe metadata is added.

Hypothesis: people repeatedly eat a limited set of personal meals and value the complete customized version. Validate whether they reuse it on another day and whether it adds value beyond existing combinations.

### 3 Cook from available ingredients

First scope: select a few ingredients available for this meal, then rank eligible recipes by coverage and show what is missing. Offer explicit same-category substitutions where already supported. Do not require maintaining quantities, expiry dates, or a full refrigerator inventory.

Show partial matches honestly. Never fill a missing ingredient with an unchecked alternative. Keep raw, cooked, and dry forms distinguishable. A “shopping list” action can initially produce a single-recipe checklist before multi-day planning exists.

Hypothesis: “I have tofu and spinach” is a more useful starting point than a random eligible recipe. Validate selection effort and whether users act on the resulting meals; compare it with ordinary recommendation selection.

### 4 Optional short plan and shopping list

First scope: explicitly add the current meal to a selected future meal slot, optionally collect meals for one to three days, and generate a shopping checklist. Keep the current single-meal workflow intact. Planning a meal must never create an eaten-meal record.

Combine only compatible ingredient identities, units, and preparation states; do not add raw and cooked grams or convert millilitres to grams without verified factors. Allow “already have this” and manual checklist edits. Persist plan and recipe snapshots so later template changes do not silently rewrite an existing plan. Keep the initial scope per member; household portion allocation and cross-account collaboration need separate designs.

Hypothesis: people want modest planning support without committing to a rigid weekly menu. Validate with a three-day planning and shopping task before expanding to seven days or inventory management.

### 5 Meal history insights and weekly review

First scope: show actual recorded days, meal types and known food-category coverage, frequently repeated meals, and explicitly linked measurements with their real timing. Include missing-data labels. A meal detail can offer “find similar meals” using transparent matching criteria.

Separate exact saved-recipe matches from loosely similar ingredient combinations. Display sample counts, actual portions, context, and measurement intervals. Never rank foods as medically safe from a few readings, infer causation, predict an individual's glucose response, or turn sparse spot readings into continuous-glucose metrics. A weekly report should summarize recorded behavior rather than assign a health grade.

Hypothesis: people find a weekly overview useful and can explain its limits. Validate whether they can answer “what did I actually eat?” and locate comparable records without mistaking observations for medical recommendations.

## UI and UX changes

Preserve the calm green palette and existing five-tab structure. Add recipe collections and planning within Suggestions and related details instead of adding bottom tabs.

| Surface | Observed issue or code-level risk | Proposed change |
| --- | --- | --- |
| Today | Recent reading is prominent, but it does not show its context/time in the summary card | Include context and measurement time; add a compact meal suggestion entry after the two recording actions |
| Suggestions | At 390 × 844 the four-ingredient example fills the first viewport and the main record action is below it | Use a short summary, clear ingredient roles, and a persistent context-aware primary action; put cooking in a separate detail/view |
| Suggestions | Repeated “change ingredient” buttons have the same visual weight as other actions | Establish one primary action and quieter row actions; retain full accessible names |
| History | Expanded date and context filters fill almost the entire first viewport | Keep 7/30-day presets visible, move custom dates/context into a filter panel, and place chart/review summaries earlier |
| Food lookup | Category and GI controls precede results; presentation is GI-led | Keep search prominent, collapse additional filters, and present portion, preparation, and data availability alongside GI |
| Member profile | A raw timezone identifier is a routine form field | Default sensibly, show a readable timezone selection under advanced settings, and keep member identity visible during saves |
| Charts | Source uses 5-unit-radius point targets and 10-unit SVG labels | Offer a larger selection mechanism and equivalent readable record details; measure real touch behavior before declaring a conformance failure |
| Shared UI | Body text is 15, secondary text 13, some buttons/chips have 44–46 minimum height | Evaluate 16–17 body text, fewer tiny annotations, and Android touch areas of at least 48 × 48 dp without forcing one platform's units on Web |
| Save flow | A navigation guard protects leaving forms, but drafts remain in memory | Distinguish unsaved, saving, saved, and failed states; add opt-in draft recovery with clear member ownership |

For Android touch targets, use the [Android accessibility guidance](https://developer.android.com/guide/topics/ui/accessibility/apps#touch-targets). Web has different minimum-size rules and exceptions in [WCAG 2.2 target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html). Validate text enlargement up to 200% on Web without loss of content or function, following [W3C resize-text guidance](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html).

Acceptance should include 320/360/390/412-width Web layouts, text enlargement, long names, short viewports, empty results, save failures, and keyboard navigation. Android needs separate physical-device checks for font scaling, TalkBack, soft keyboard, back navigation, touch targets, and notifications when introduced.

## Delivery sequence and maintenance

| Stage | Deliverable | Exit condition |
| --- | --- | --- |
| A | Recent-meal variety, preparation steps, compact suggestion/history structure | Restrictions survive every swap; steps match ingredients; key actions are reachable on narrow and enlarged-text layouts |
| B | Personal recipes, available-ingredient matching, single-meal missing-item checklist | Customized recipes reopen correctly, old records stay intact, and ingredient identities are consistent |
| C | Optional short plan and aggregated shopping list | Planned/eaten states remain distinct; units and preparation states merge correctly; changes survive reload |
| D | Weekly review, similar-meal lookup, Expo export UI | Counts are traceable to actual records; sparse data is labelled; exports respect current member/date scope |

Address save-state clarity during Stage A. Design recoverable private drafts before treating the Android app as a dependable daily journal; implement full offline writes separately, with duplicate prevention, conflict handling, account/member isolation, and logout cleanup. Do not silently persist health drafts in general-purpose unprotected storage.

Keep recommendation, recipe resolution, ingredient matching, and shopping aggregation as pure shared domain rules in the Expo project. Adapt storage, photos, sharing, and notifications per platform. New Supabase entities require account/member access policies, compatibility with the legacy client, and synthetic permission checks. If both frontends continue evolving, extract genuinely shared domain modules incrementally; a full legacy UI rewrite is not a prerequisite.

Use a common ingredient identity with explicit preparation state, recipe snapshots, separate planned-meal entities, and explicit actual-record links. This supports variety, substitutions, shopping, and history without guessing from names. Persist only the state a feature needs; profile-level restrictions remain authoritative.

## Later opportunities and tradeoffs

- Meal photos: useful for recall; begin with manual attachments, private storage/access, deletion behavior, and a text fallback. Automatic food/portion recognition needs a separate accuracy and privacy evaluation.
- Eating-out templates: begin with a small curated selection and editable actual portions; avoid invented restaurant nutrition values.
- Optional context tags: activity, sleep, eating out, or a user note can help explain records without claiming causal effects.
- User-configured reminders: ask for the person's chosen times/intervals; notification permissions and delivery behavior differ between Android and Web. Do not prescribe a medical schedule.
- Family sharing: current member switching is not cross-account collaboration. Invitations, visibility, revocation, and change ownership must be designed before sharing health records.
- Target editing and export are useful capability gaps in Expo and can be small follow-ups. Retain user-supplied targets rather than inventing defaults.
- Defer device/CGM integrations, automated clinical advice, social feeds, points/streak pressure, and full pantry stock accounting. Their cost or uncertainty is high relative to the present meal-decision opportunity.

As a limited market reference, Roche lists meal photos, reports, smart search, and time-based overviews for [mySugr](https://www.roche-diabetes-care-solutions.com/ids/mysugr-app/benefits/). This supports considering recall and review workflows, but does not demonstrate demand for these features in Sugar Notes or establish a clinical benefit.

## Validation and decision rules

Start with short scenario sessions: choose dinner with restricted ingredients, substitute one food and follow the steps, reuse yesterday's custom recipe, and distinguish a future plan from an eaten meal. Observe task completion and confusion before adding more functionality.

Track recommendation choice effort, confirmed recording completion, recipe reuse, save/retry failures, and return use after an actual meal. Define denominators and establish a baseline before setting targets. Where event counts are necessary, use minimal aggregate events without meal text, readings, profile names, photos, or allergy details. Do not introduce external analytics or send health content as part of implementing this proposal.

Proceed from ingredient selection to planning only if people actually use suggestions or recipes to prepare meals. If users mainly need fast recording, prioritize recipe reuse and draft recovery before shopping/planning. If the candidate pool is too small after restrictions, improve reviewed recipe coverage before making ranking more complex.
