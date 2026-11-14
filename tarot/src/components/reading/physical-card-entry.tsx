"use client";

import { useId, useState } from "react";
import { getCard, TAROT_DECK } from "@/data/deck";
import type { SpreadType } from "@/data/scenes";
import type { PhysicalCardInput } from "@/lib/physical-cards";
import { positionsFor } from "@/lib/spread-positions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

function CardChoices({
  used,
  selected,
  onPick,
}: {
  used: Set<string>;
  selected?: string;
  onPick: (cardId: string) => void;
}) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const cards = TAROT_DECK.filter(
    (card) =>
      !used.has(card.id) &&
      (card.nameZh.includes(needle) || card.nameEn.toLowerCase().includes(needle)),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pb-4">
      <Label htmlFor={searchId}>搜索牌名</Label>
      <Input
        id={searchId}
        type="search"
        className="h-11 text-base"
        placeholder="输入中文或英文牌名"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />
      <div className="min-h-0 space-y-1 overflow-y-auto overscroll-contain">
        {cards.map((card) => (
          <SheetClose key={card.id} asChild>
            <Button
              type="button"
              variant={selected === card.id ? "secondary" : "ghost"}
              className="min-h-11 w-full justify-between"
              onClick={() => onPick(card.id)}
            >
              <span>{card.nameZh}</span>
              <span className="text-xs text-muted-foreground">{card.nameEn}</span>
            </Button>
          </SheetClose>
        ))}
        {!cards.length && (
          <p role="status" className="py-3 text-sm text-muted-foreground">
            没有找到可选的牌，试试其他牌名。
          </p>
        )}
      </div>
    </div>
  );
}

export function PhysicalCardEntry({
  spread,
  cards,
  onChange,
}: {
  spread: SpreadType;
  cards: (PhysicalCardInput | null)[];
  onChange: (cards: (PhysicalCardInput | null)[]) => void;
}) {
  const positions = positionsFor(spread);
  const entryId = useId();
  const picked = positions.filter((_, index) => getCard(cards[index]?.cardId ?? ""));
  function update(index: number, card: PhysicalCardInput) {
    onChange(positions.map((_, i) => (i === index ? card : cards[i] ?? null)));
  }

  return (
    <fieldset className="space-y-3 rounded-xl border border-border/60 p-4">
      <legend className="px-1 text-sm font-medium">录入抽到的牌</legend>
      <p className="text-sm text-muted-foreground">
        按牌位填入抽到的牌。切换抽牌方式或牌阵会清空已录入的牌。
      </p>
      <p role="status" className="text-sm text-muted-foreground">
        已录入 {picked.length} / {positions.length} 张
      </p>
      <ol className="space-y-3">
        {positions.map(({ position, positionLabel }, index) => {
          const selection = cards[index];
          const name = getCard(selection?.cardId ?? "")?.nameZh;
          const orientationId = `${entryId}-${position}`;
          const used = new Set(
            cards.flatMap((card, i) => (card && i !== index ? [card.cardId] : [])),
          );
          return (
            <li key={position} className="space-y-1.5">
              <p className="text-sm font-medium">
                {index + 1}. {positionLabel}
              </p>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <Sheet>
                  <SheetTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 justify-start"
                      aria-label={`${positionLabel}牌面：${name ?? "选择牌面"}`}
                    >
                      {name ?? "选择牌面"}
                    </Button>
                  </SheetTrigger>
                  <SheetContent side="bottom" className="max-h-[75dvh]">
                    <SheetHeader className="pr-14">
                      <SheetTitle>为「{positionLabel}」选牌</SheetTitle>
                      <SheetDescription>其他牌位已选的牌会从列表中隐藏。</SheetDescription>
                    </SheetHeader>
                    <CardChoices
                      used={used}
                      selected={selection?.cardId}
                      onPick={(cardId) =>
                        update(index, {
                          cardId,
                          reversed: selection?.cardId === cardId && selection.reversed,
                        })
                      }
                    />
                  </SheetContent>
                </Sheet>
                <Label htmlFor={orientationId} className="sr-only">
                  {positionLabel}正逆位
                </Label>
                <select
                  id={orientationId}
                  disabled={!selection || !name}
                  value={selection?.reversed ? "reversed" : "upright"}
                  onChange={(event) => {
                    if (selection)
                      update(index, {
                        ...selection,
                        reversed: event.target.value === "reversed",
                      });
                  }}
                  className="h-11 rounded-lg border border-input bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                >
                  <option value="upright">正位</option>
                  <option value="reversed">逆位</option>
                </select>
              </div>
            </li>
          );
        })}
      </ol>
    </fieldset>
  );
}
