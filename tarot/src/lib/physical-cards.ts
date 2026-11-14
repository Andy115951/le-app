import { getCard } from "@/data/deck";
import type { SpreadType } from "@/data/scenes";
import { positionsFor } from "@/lib/spread-positions";

export type PhysicalCardInput = {
  cardId: string;
  reversed: boolean;
};

export function parsePhysicalCards(input: unknown, spread: SpreadType) {
  if (!Array.isArray(input) || input.length !== positionsFor(spread).length)
    return null;

  const cards: PhysicalCardInput[] = [];
  const used = new Set<string>();
  for (const value of input) {
    if (!value || typeof value !== "object") return null;
    const { cardId, reversed } = value as Record<string, unknown>;
    if (
      typeof cardId !== "string" ||
      !getCard(cardId) ||
      typeof reversed !== "boolean" ||
      used.has(cardId)
    )
      return null;
    cards.push({ cardId, reversed });
    used.add(cardId);
  }
  return cards;
}
