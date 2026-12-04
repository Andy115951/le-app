# Nasdaq-100 extra-contribution evidence

English | [简体中文](./TOP-UP-EVIDENCE.zh-CN.md)

## Current decision

**Keep earliest eligible execution as the comparison benchmark for extra cash already committed to Nasdaq-100.** This is the strongest practical default supported by the current evidence, not a proof of market-timing optimality. It is not a rule to create new contributions, increase a budget, or place an order. Ordinary DCA is outside this comparison.

The [dashboard](../../index.html#ndxDrawdown) treats the first 10% closing drawdown as a reminder and 15% / 20% crossings as budget reviews, not as buy signals or prerequisites. Separate the remaining budget from channel availability: use a confirmed close, actual dealing status, cutoff, net headroom after ordinary DCA and submitted orders, and the minimum order. The panel records or previews only, and cannot know individual fund acceptance.

## What the historical evidence supports

Replay sample through November 25, 2026. Compare equal funded principal and common marks; relative changes below refer to the extra sleeve, not annualized or whole-portfolio returns.

| Question | Verified boundary |
| --- | --- |
| Did any shortlisted wait produce a material repeatable edge? | For the seven fixed challengers, the largest simultaneous upper endpoint for the mean edge was **+0.046%** in 36 NDX years and **+0.084%** in 15 Cathay NAV years. These are historical bands for this family, not guarantees. [Shortlist](./DEVELOPMENT.md#how-large-could-the-shortlisted-timing-edge-be) |
| Is an observed 0.023% gain enough to choose the 1% threshold? | Cathay's estimated historical resolution is about **0.051%** for one prespecified test, **0.077%** for a family screen under the planning assumptions. The same observed gain cannot serve as fresh validation. [Precision](./DEVELOPMENT.md#how-much-evidence-would-distinguish-a-small-edge) |
| Is the month-end 1% wait only failing because of assumed fees? | No. Replaying the shared Southern I quota with two shifted arrival months, even the on-time-only safeguard trails by up to **0.0181% / 0.0152%** at zero added cost for the two modeled lot sizes. This is a stress bound, not a probability. [Arrival and fee sensitivity](./DEVELOPMENT.md#recheck-two-sided-arrival-deviations-with-a-shared-southern-quota) |
| Could sparse waiting get there even with perfect choices? | No Cathay five-year window reached **0.50%** across three funding layouts when limited to ten short waits (**0/11**). Allowing every date and lifting the count limit reached it in **5/11**. These results bound the tested action set historically, not future market opportunities. [Opportunity](./DEVELOPMENT.md#how-much-could-a-few-perfect-waits-add-over-five-years) |
| Do three short waits survive a single lost dealing day? | In Southern I, the hindsight three-wait plan reached the illustrative **0.50%** edge across all schedules in **11/18** overlapping one-year windows without an outage and **0/18** when one lost day was possible. This is not the five-year adoption test. [Access stress ceiling](./DEVELOPMENT.md#bound-sparse-waits-when-subscription-access-can-fail) |
| What happens to the five-day half-lot models over 60 months with a daily cap? | In Cathay at the modeled CNY 200 cap, no executable half-lot candidate for the larger lot beats earliest on all schedules in any of 70 overlapping five-year windows, even without an outage. No half-lot hindsight plan reaches **0.50%** on all schedules if limited to ten waits, at either lot size. Only two windows do not overlap. [Five-year replay](./DEVELOPMENT.md#compare-the-same-five-day-rules-over-60-funding-months) |
| Does holding more than half make the timing decision work? | For the larger Cathay lot, holding the full lot opened historical opportunity: with three-day stress, a ten-wait hindsight plan reaches **0.50%** in **31/70** windows. The executable direct-volatility model wins on all schedules only **1/70** times, by just **+0.0002%** on its weakest schedule. [Reserve-size test](./DEVELOPMENT.md#separate-reserve-size-from-the-five-day-timing-signal) |
| Does learning directly from missed-capacity stress help? | The small-lot worst-case volatility model led across all three schedules in **38/70** five-year windows under one-day stress, but those windows used only **2–3** waits per schedule over the entire history. Reverting a single wait reduced the count to **0/70**; there was no joint Southern win. [Stress-trained labels](./DEVELOPMENT.md#train-the-payoff-model-on-shared-access-stress) |
| Did learning similar markets solve the timing decision? | The nearest-market total-return fit lost its recent edge under a strict year-omission check: all **28** proposed waits were canceled on 422 matched dates. A disabled challenger ties earliest; it does not beat it. [Stability](./DEVELOPMENT.md#keep-waits-only-when-every-training-year-omission-agrees) |
| Could earlier out-of-fit results tell when a forecast is worth acting on? | A conservative annual calibration approved **no waits** in Southern I at either size; the earlier Cathay smaller lot had approved waits but did not beat earliest on any schedule. More correct waits need not offset the cost of incorrect ones. [Calibration](./DEVELOPMENT.md#calibrate-wait-forecasts-on-outcomes-not-used-to-fit-them) |
| Does a mixture reduce missed opportunities reliably? | Under shared-cutoff and skipped-wait stress, a hindsight mixture reduces the largest gap to the best named rule from **0.5026%** to **0.2980%**, at the cost of up to **0.2183%** versus earliest. Earlier-only weights increase, rather than reduce, the gap in Southern I. [Opportunity cost](./DEVELOPMENT.md#reduce-missed-opportunity-without-hiding-losses-versus-earliest) |
| What if we combine onshore and Tokyo opens, the FX fixing, and advancing/declining issue counts? | The common 2026 archive covers just **21** distinct funding dates. Exhaustive hindsight lifts the weakest of the three schedules by at most **0.0454%**. Requiring resilience to cancelling any one wait, even when the mapping is reoptimized for that stress, reduces the ceiling to **0%**. This covers only the tested states and one-day action, not future returns. [Common coverage](./DEVELOPMENT.md#how-much-can-all-the-recent-archive-signals-jointly-explain) |

The NDX and fund valuations, monthly funding offsets, and repeated runs share the same underlying market or dates. No one of these counts independently confirms another. Positive results limited to a recent block, one funding layout, or a single wait are diagnostics, not promotion evidence.

### Annual short waits: explanations already tested

| Explanation | Finding |
| --- | --- |
| Only the cutoff probability or funding day was wrong | In the Southern 2026 settled segment, none of the four simulated amounts has a rule that beats earliest and first-eligible blind anywhere from 0% to 100% simulated first-cutoff misses. There is no joint winner across the first, middle and end-of-month funding phases either. [Cutoff stress](./DEVELOPMENT.md#stress-annual-selectors-against-the-cutoff-assumption) · [Funding phases](./DEVELOPMENT.md#move-the-funding-day-without-changing-the-year) |
| A larger reserve or two smaller waits would solve it | A 75% reserve raised one historical hindsight ceiling, but its own blind rule rose by the same amount. Splitting the same annual wait budget into two smaller price-triggered waits did not win across all phases in any of the 60 replay cells. Neither result rules out a different action menu. [Reserve sizing](./DEVELOPMENT.md#change-the-delayed-share-without-changing-the-cash-flow) · [Two waits](./DEVELOPMENT.md#spend-the-same-annual-delay-budget-in-two-smaller-waits) |
| Changing amounts only on existing purchase dates would create a material edge | Southern 2026 at simulated CNY 800 has at most **0.0008%** hindsight gain without an added date. An added date opens more headroom, but hindsight does not identify that date in advance. [Purchase dates](./DEVELOPMENT.md#price-the-headroom-of-one-more-purchase-date-across-phases) |

## What would change the decision

As checked November 30, 2026, the verified market archive extends through the November 27 close. The primary screen has **7 cohorts and 11 candidates**, each cohort with **zero funded forward months**, and remains at `keep_benchmark`. They share one market and the same December 1 start; the earliest Southern I fund collection date is December 1, subject to confirmation, with the November 30 US close as prior evidence.

1. Collect actual prospective sources and preserve the index evidence available before the fund receipt. A later download or a NAV mark on a closed date cannot repair a missing cutoff-time observation.
2. Keep the pinned comparison, equal principal, realistic access, settlement mark, and candidate-specific controls unchanged. The existing primary screen uses a mature **60-month** window and an extra-sleeve advantage of **0.50%**. With every month included, **November 2031** is the earliest nominal final funding month, before the common settlement mark and other checks. It is not an evaluation deadline, and smaller interim windows do not nominate.
3. A qualifying result only starts independent review. Check a nonoverlapping window after settlement; multiple funds valuing the same market window are not independent replication. Do not deploy from either a historical result or a single nomination.

Run these read-only checks from `stock-dashboard/`:

```sh
npm run study:top-up-forward-readiness
npm run study:top-up-forward-window
npm run study:qdii-forward-collection
npm run study:top-up-five-day-collection
npm run study:top-up-forward-readiness -- --capture-lineage
```

See the [evidence workflow](./DEVELOPMENT.md#check-daily-forward-evidence-without-writing) for source handling. Keep original inputs, private account information and local receipts out of Git.

The `primaryScreen` in `study:top-up-forward-window` distinguishes before-start, collecting, evidence checks pending, mature but not qualifying, and pending independent review. The five-day model's short forward comparison does not nominate in the primary screen. The historically selected 1% threshold has a [separate read-only forward check](./DEVELOPMENT.md#separate-forward-check-for-the-historically-selected-1-threshold), not an additional nomination in the existing gate. Run `npm run study:qdii-southern-shallow-one-forward` to inspect its own fixed-wait and rotation comparisons.

`nominationSourceAudit` audits the sources behind any fund nomination within that nomination's registered sample and settlement mark. A reconciled Nasdaq EOD witness is separate from an original pre-receipt FRED capture and does not satisfy a FRED-only cohort. Sources verified in the original window still do not count as independent validation; an NDX-only nomination does not inherit any fund receipt verification.

`fundContinuity` reports a missing fund availability receipt after the cutoff separately from an earlier unpublished NAV. A published NAV can be verified later; it cannot replace an opening or closure receipt that needed to exist by the cutoff. A broken source archive instead calls for checking the original artifacts, without assuming the receipt was never recorded. The report lists the affected fund cohorts but does not backdate, skip the gap or move the registered start. Index-only cohorts remain separate, and already settled windows are not labeled blocked by a later gap.

Run `npm run study:qdii-southern-shallow-alert-forward` for the separate [7.5% first-alert observation](./DEVELOPMENT.md#transfer-the-fixed-75-to-10-candidate-to-rmb-fund-nav). It tests cash already available at the first alert, not cash held back each month. The small-lot historical lead did not hold across eras, lot sizes and cutoff stresses; it has no scored prospective windows at registration. A round that crossed before registration cannot start a new sample merely by crossing the same level again. This check neither enters the primary screen nor changes the live reminder or review levels.

In the four historical blocks common to Southern I, Cathay and Guangfa, the apparent headroom from choosing a ratio after the fact comes entirely from one block. Reverting it to earliest removes the edge. Keep the forward observation rather than retuning this candidate on the same episodes.
