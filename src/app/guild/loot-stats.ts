import type { LootItem, LootRoll, LootSet } from './shared/types';

/** What's worth telling about a loot roll once it's over: who won what, and the fun bits. */
export interface LootStats {
  people: number;
  rolls: number;
  /** Most rolled-for first. */
  popular: { item: string; rolls: number }[];
  /** Each winner, with what they won and their roll for it. */
  winners: { id: string; name: string; won: { item: string; roll: number; tie: boolean }[] }[];
  best: { name: string; item: string; roll: number } | null;
  worst: { name: string; item: string; roll: number } | null;
  hundreds: number;
  ones: number;
  /** Lost by a single point (or only on a tie-break). */
  close: { name: string; item: string; roll: number; winner: string; winnerRoll: number; tie: boolean }[];
  /** The best average, over two rolls or more. */
  lucky: { name: string; average: number; rolls: number } | null;
  /** Rolled for the most, won nothing. */
  unlucky: { name: string; rolls: number } | null;
  /** Rolls withdrawn or given up. */
  passed: number;
  ties: number;
}

const counting = (i: LootItem) => i.rolls.filter((r) => !r.out || r.out.how === 'chose' || r.out.how === 'chosen');

export function lootStats(set: LootSet): LootStats {
  const all = set.list.flatMap((i) => i.rolls.map((r) => ({ r, i })));
  // Those still picking count as on top, for who missed out.
  const won = new Set(set.list.flatMap((i) => [...i.winners, ...i.waiting].map((m) => `${i.id} ${m}`)));
  const winnerIds = new Set(set.list.flatMap((i) => [...i.winners, ...i.waiting]));
  const people = new Map<string, { name: string; rolls: LootRoll[] }>();
  for (const { r } of all) {
    const p = people.get(r.member.id) ?? { name: r.member.name, rolls: [] };
    p.rolls.push(r);
    people.set(r.member.id, p);
  }

  const byRoll = [...all].sort((a, b) => b.r.roll - a.r.roll || a.r.at - b.r.at);
  const winners = new Map<string, LootStats['winners'][number]>();
  const close: LootStats['close'] = [];
  for (const i of set.list) {
    for (const m of i.winners) {
      const r = i.rolls.find((x) => x.member.id === m);
      if (!r) continue;
      const w = winners.get(m) ?? { id: m, name: r.member.name, won: [] };
      w.won.push({ item: i.item, roll: r.roll, tie: r.rerolls.length > 0 });
      winners.set(m, w);
    }
    // The first one left out, against the last one in.
    const line = i.rolls.filter((r) => !r.out);
    const last = [...line].reverse().find((r) => won.has(`${i.id} ${r.member.id}`));
    const next = last ? line[line.indexOf(last) + 1] : undefined;
    if (last && next && last.roll - next.roll <= 1) {
      close.push({ name: next.member.name, item: i.item, roll: next.roll, winner: last.member.name, winnerRoll: last.roll, tie: last.roll === next.roll });
    }
  }

  const average = (rolls: LootRoll[]) => rolls.reduce((n, r) => n + r.roll, 0) / rolls.length;
  const lucky = [...people.values()].filter((p) => p.rolls.length >= 2).sort((a, b) => average(b.rolls) - average(a.rolls))[0];
  const unlucky = [...people].filter(([id]) => !winnerIds.has(id)).sort((a, b) => b[1].rolls.length - a[1].rolls.length)[0];
  const tied = new Set(all.filter(({ r }) => r.rerolls.length).map(({ r, i }) => `${i.id} ${r.roll}`));

  return {
    people: people.size,
    rolls: all.length,
    popular: set.list
      .map((i) => ({ item: i.item, rolls: counting(i).length }))
      .filter((p) => p.rolls)
      .sort((a, b) => b.rolls - a.rolls),
    winners: [...winners.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    best: byRoll[0] ? { name: byRoll[0].r.member.name, item: byRoll[0].i.item, roll: byRoll[0].r.roll } : null,
    worst: byRoll.at(-1) && byRoll.length > 1 ? { name: byRoll.at(-1)!.r.member.name, item: byRoll.at(-1)!.i.item, roll: byRoll.at(-1)!.r.roll } : null,
    hundreds: all.filter(({ r }) => r.roll === 100).length,
    ones: all.filter(({ r }) => r.roll === 1).length,
    close,
    lucky: lucky ? { name: lucky.name, average: Math.round(average(lucky.rolls)), rolls: lucky.rolls.length } : null,
    unlucky: unlucky && unlucky[1].rolls.length >= 2 ? { name: unlucky[1].name, rolls: unlucky[1].rolls.length } : null,
    passed: all.filter(({ r }) => r.out && (r.out.how === 'withdrew' || r.out.how === 'gave-up')).length,
    ties: tied.size,
  };
}
