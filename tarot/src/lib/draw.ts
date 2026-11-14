import { randomBytes, randomInt } from "crypto";
import { TAROT_DECK } from "@/data/deck";
import type { SpreadType } from "@/data/scenes";
import type { DrawnCard, SpreadResult } from "@/lib/types";
import { positionsFor } from "@/lib/spread-positions";

export { positionsFor };

function secureShuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function coinFlip(): boolean {
  return randomBytes(1)[0]! % 2 === 1;
}

/** Transient pool sampled at click time; never persisted as a deck layout. */
export function createDrawCandidates() {
  return secureShuffle(TAROT_DECK).map((card) => ({
    cardId: card.id,
    reversed: coinFlip(),
  }));
}

export function drawSpread(spread: SpreadType): SpreadResult {
  const positions = positionsFor(spread);
  const shuffled = secureShuffle(TAROT_DECK);
  const cards: DrawnCard[] = positions.map((p, i) => ({
    position: p.position,
    positionLabel: p.positionLabel,
    cardId: shuffled[i]!.id,
    reversed: coinFlip(),
  }));
  return { spread, cards };
}

/** Draw one symbolic card, preferring cards not already in the main spread. */
export function drawSingleCard(excludeCardIds: string[] = []): DrawnCard {
  const exclude = new Set(excludeCardIds);
  const available = TAROT_DECK.filter((c) => !exclude.has(c.id));
  const pool = available.length > 0 ? available : [...TAROT_DECK];
  const shuffled = secureShuffle(pool);
  const picked = shuffled[0]!;
  return {
    position: "symbol",
    positionLabel: "象征",
    cardId: picked.id,
    reversed: coinFlip(),
  };
}

/** Draw n distinct symbolic cards, excluding given ids (and within the draw). */
export function drawSingleCards(
  n: number,
  excludeCardIds: string[] = [],
): DrawnCard[] {
  const exclude = new Set(excludeCardIds);
  const available = TAROT_DECK.filter((c) => !exclude.has(c.id));
  const pool = available.length >= n ? available : [...TAROT_DECK];
  const shuffled = secureShuffle(pool);
  const labels = ["象征一", "象征二", "象征三"] as const;
  const out: DrawnCard[] = [];
  const used = new Set<string>();
  for (let i = 0; i < n; i++) {
    let picked = shuffled.find((c) => !used.has(c.id));
    if (!picked) {
      // Exhausted pool — reshuffle full deck minus used
      const fallback = secureShuffle(TAROT_DECK.filter((c) => !used.has(c.id)));
      picked = fallback[0] ?? shuffled[i % shuffled.length]!;
    }
    used.add(picked.id);
    out.push({
      position: "symbol",
      positionLabel: labels[i] ?? `象征${i + 1}`,
      cardId: picked.id,
      reversed: coinFlip(),
    });
  }
  return out;
}
