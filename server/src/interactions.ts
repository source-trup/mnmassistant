import { exactCoin, parseCoin } from '../../src/app/guild/shared/money.ts';
import type { BankAction, BankMove, Crafter, PlayerList, Sale } from '../../src/app/guild/shared/types.ts';
import { addLocation, bankMoves, bankOp, getBank } from './bank.ts';
import { knownRecipes, listCrafters } from './crafters.ts';
import type { Ctx } from './env.ts';
import { HttpError, badRequest, bodyText, errorJson, forbidden, json, keyOf, notFound } from './http.ts';
import { guildByDiscordId, rememberMember, type DiscordMember, type Guild, type Member } from './members.ts';
import { chooseLoot, listLoot, myChoices } from './loot.ts';
import { listPlayers } from './players.ts';
import { addRequest, cancelRequest } from './requests.ts';
import { addSale, editSale, listSales, removeSale, saleById, undoSale } from './sales.ts';
import { verifyDiscord } from './crypto.ts';
import { itemEmbed } from './bank-items.ts';
import { esc, itemChoices, nameFromChoice } from './item-cards.ts';
import { pickNames, suggestItems } from './item-names.ts';

/** Slash commands. Discord sends each one here, signed, with the person's current roles. */

const PING = 1;
const COMMAND = 2;
const COMPONENT = 3;
const AUTOCOMPLETE = 4;
/** An option that's a part of a command ("sold" in /sale sold), rather than a box. */
const PART = 1;

interface Option {
  name: string;
  type: number;
  value?: string | number;
  focused?: boolean;
  options?: Option[];
}

interface Interaction {
  id: string;
  type: number;
  guild_id?: string;
  member?: DiscordMember;
  data?: {
    name?: string;
    custom_id?: string;
    options?: Option[];
    resolved?: { members?: Record<string, DiscordMember>; users?: Record<string, { id: string; username: string; global_name?: string | null }> };
  };
}

interface Reply {
  content: string;
  /** A button under it. */
  button?: { label: string; id: string };
  /** The item it's about, whose card goes under the reply. */
  item?: string;
}

export async function interactions(ctx: Ctx, req: Request): Promise<Response> {
  const body = await bodyText(req);
  const ok = await verifyDiscord(
    ctx.env.DISCORD_PUBLIC_KEY,
    req.headers.get('x-signature-ed25519') ?? '',
    req.headers.get('x-signature-timestamp') ?? '',
    body,
  );
  if (!ok) return errorJson(401, 'bad-signature', 'Not signed by Discord.');

  const it = JSON.parse(body) as Interaction;
  if (it.type === PING) return json({ type: 1 });
  try {
    const { guild, me } = await who(ctx, it);
    if (it.type === AUTOCOMPLETE) return json({ type: 8, data: { choices: await suggest(ctx, me, it) } });
    if (it.type === COMMAND) {
      if (it.data?.name === 'loot' && parts(it).sub?.name === 'choose') return choices(ctx, me);
      return message(await command(ctx, guild, me, it), ctx, guild.id);
    }
    if (it.type === COMPONENT) {
      const pick = /^loot:([\w-]{1,64})$/.exec(it.data?.custom_id ?? '');
      if (pick) {
        const s = await chooseLoot(ctx, me, null, { itemId: pick[1] }, 'discord');
        const kept = s.list.find((i) => i.id === pick[1])?.item ?? '';
        const content = `✅ You chose **${esc(kept)}** from **${esc(s.name)}**. Anything else you were on top for goes to the next in line.`;
        return json({ type: 7, data: { content, embeds: [], components: [], allowed_mentions: { parse: [] } } });
      }
      const m = /^(undo|cancel):([\w-]{1,64})$/.exec(it.data?.custom_id ?? '');
      if (!m) throw badRequest("That button doesn't work any more.");
      const content = m[1] === 'undo' ? `↩️ Undone: ${saleLine(await undoSale(ctx, me, m[2], 'discord'))}` : await cancelled(ctx, me, m[2]);
      return json({ type: 7, data: { content, embeds: [], components: [], allowed_mentions: { parse: [] } } });
    }
    throw badRequest('Unknown request.');
  } catch (e) {
    if (it.type === AUTOCOMPLETE) return json({ type: 8, data: { choices: [] } });
    if (e instanceof HttpError) return message({ content: `⚠️ ${e.message}` });
    console.error('interaction', it.data?.name, e instanceof Error ? e.message : e);
    return message({ content: '⚠️ Something went wrong. Try again in a minute.' });
  }
}

async function who(ctx: Ctx, it: Interaction): Promise<{ guild: Guild; me: Member }> {
  const guild = it.guild_id ? await guildByDiscordId(ctx, it.guild_id) : null;
  if (!guild) throw forbidden("This server isn't set up.");
  const id = it.member?.user?.id;
  const me = id ? await rememberMember(ctx, guild, id, it.member!, '') : null;
  if (!me?.permissions.size) throw forbidden('Your rank has no access to this.');
  return { guild, me };
}

/** A reply only the person who asked can see. */
async function message(r: Reply, ctx?: Ctx, guildId = ''): Promise<Response> {
  const content = r.content.length > 1900 ? `${r.content.slice(0, 1900)}…` : r.content;
  const components = r.button ? [{ type: 1, components: [{ type: 2, style: 2, label: r.button.label, custom_id: r.button.id }] }] : [];
  let embeds: object[] = [];
  try {
    const card = ctx && r.item ? await itemEmbed(ctx, guildId, r.item) : null;
    if (card) embeds = [card];
  } catch (e) {
    // What was asked for is already done: say so, with or without the card.
    console.error('item card', e instanceof Error ? e.message : e);
  }
  return json({ type: 4, data: { content, flags: 64, components, embeds, allowed_mentions: { parse: [] } } });
}

/** Which part of the command it is, if it has parts, and the boxes. */
function parts(it: Interaction): { sub: Option | null; options: Option[] } {
  const all = it.data?.options ?? [];
  const sub = all[0]?.type === PART ? all[0] : null;
  return { sub, options: (sub ? sub.options : all) ?? [] };
}

async function command(ctx: Ctx, guild: Guild, me: Member, it: Interaction): Promise<Reply> {
  const { sub, options } = parts(it);
  const opts = new Map(options.map((o) => [o.name, o.value]));
  const str = (name: string): string | undefined => (opts.has(name) ? String(opts.get(name)) : undefined);
  // Editing a picked suggestion sends back its whole text, stats and all: only the name counts.
  const item = (): string | undefined => {
    const t = str('item');
    return t === undefined ? undefined : nameFromChoice(t);
  };
  const num = (name: string): number | undefined => (opts.has(name) ? Number(opts.get(name)) : undefined);
  const price = (): number | undefined => {
    const t = str('total');
    if (t === undefined) return undefined;
    const c = parseCoin(t);
    if (c === null) throw badRequest(`"${esc(t)}" isn't a price. Write it like 2g 35s.`);
    return c;
  };

  switch (sub ? `${it.data?.name} ${sub.name}` : it.data?.name) {
    case 'sale sold':
    case 'sale bought': {
      const s = await addSale(
        ctx,
        me,
        {
          requestId: it.id,
          kind: sub!.name,
          item: item(),
          quantity: num('quantity'),
          totalCopper: price(),
          otherParty: str('other'),
          character: str('character'),
          note: str('note'),
          memberId: await namedMember(ctx, guild, me, it, str('member')),
        },
        'discord',
      );
      return { content: `✅ ${saleLine(s)}`, button: { label: 'Undo', id: `undo:${s.id}` }, item: s.item };
    }
    case 'sale list': {
      const memberId = str('member') ? await namedMember(ctx, guild, me, it, str('member')) : undefined;
      const page = await listSales(ctx, me, { item: item(), memberId, limit: 10 });
      if (!page.sales.length) return { content: 'No sales found.' };
      const t = page.totals;
      return {
        item: onlyOne(item(), page.sales.map((s) => s.item)),
        content: [
          ...page.sales.map((s) => `${day(s.happenedAt)} ${saleLine(s)}`),
          `**All ${t.sold.count + t.bought.count}:** sold ${t.sold.count} for ${exactCoin(t.sold.copper)}, bought ${t.bought.count} for ${exactCoin(t.bought.copper)}`,
        ].join('\n'),
      };
    }
    case 'sale undo': {
      const id = str('sale') ?? (await latestOwn(ctx, me))?.id;
      if (!id) return { content: 'You have no sales to undo.' };
      return { content: `↩️ Undone: ${saleLine(await undoSale(ctx, me, id, 'discord'))}` };
    }
    case 'sale edit': {
      const old = await saleById(ctx, me, str('sale') ?? '');
      const change = { item: item(), quantity: num('quantity'), totalCopper: price(), otherParty: str('other'), character: str('character'), note: str('note') };
      const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
      if (!Object.keys(given).length) throw badRequest('Nothing to change: fill in at least one other box.');
      const s = await editSale(ctx, me, old.id, { version: old.version, ...given }, 'discord');
      return { content: `✏️ Was: ${saleLine(old)}\nNow: ${saleLine(s)}`, item: s.item };
    }
    case 'sale remove':
      return { content: `🗑️ Removed: ${saleLine(await removeSale(ctx, me, str('sale') ?? '', 'discord'))}` };

    case 'bank find': {
      const bank = await getBank(ctx, me);
      const q = item() ?? '';
      const where = new Map(bank.locations.map((l) => [l.id, l.name]));
      const found = bank.stock.filter((s) => keyOf(s.item).includes(keyOf(q)));
      if (!found.length) return { content: q ? `The bank has no ${esc(q)}.` : 'The bank is empty.', item: q || undefined };
      const more = found.length > 25 ? [`…and ${found.length - 25} more. Give an item name to narrow it down.`] : [];
      return { item: onlyOne(q, found.map((s) => s.item)), content: [...found.slice(0, 25).map((s) => `**${s.count}×** ${esc(s.item)} · ${esc(where.get(s.locationId) ?? '')}`), ...more].join('\n') };
    }
    case 'bank history': {
      const page = await bankMoves(ctx, me, { item: item(), limit: 12 });
      return { item: onlyOne(item(), page.moves.map((m) => m.item)), content: page.moves.map((m) => `${day(m.at)} ${moveLine(m)}`).join('\n') || 'Nothing yet.' };
    }
    case 'bank add':
    case 'bank remove':
    case 'bank move':
    case 'bank set': {
      const action = sub!.name as BankAction;
      const locationId = await locationNamed(ctx, me, str(action === 'move' ? 'from' : 'location'));
      const toLocationId = action === 'move' ? await locationNamed(ctx, me, str('to')) : undefined;
      const moves = await bankOp(ctx, me, { requestId: it.id, action, item: item(), count: num('count'), locationId, toLocationId, reason: str('reason') }, 'discord');
      return { content: `🏦 ${moves.map(moveLine).join('\n')}`, item: moves[0]?.item };
    }
    case 'bank newlocation': {
      const l = await addLocation(ctx, me, { name: str('name') }, 'discord');
      return { content: `🏦 Location ready: ${esc(l.name)}` };
    }

    case 'request': {
      const r = await addRequest(ctx, me, { requestId: it.id, item: item(), count: num('count') ?? 1, note: str('note') });
      return { content: `🙋 Asked for **${r.count}× ${esc(r.item)}**. You'll find the answer in the app, under Bank Requests.`, button: { label: 'Cancel request', id: `cancel:${r.id}` }, item: r.item };
    }
    case 'crafter':
      return crafterReply(ctx, me, nameFromChoice(str('what') ?? ''));
    case 'check':
      return { content: await checkReply(ctx, me, str('player') ?? '') };
    case 'loot open':
      return { content: await openLoot(ctx, me) };
  }
  throw badRequest('Unknown command.');
}

async function suggest(ctx: Ctx, me: Member, it: Interaction): Promise<{ name: string; value: string }[]> {
  const { sub, options } = parts(it);
  const focused = options.find((o) => o.focused);
  if (!focused) return [];
  const q = keyOf(String(focused.value ?? ''));
  const typed = nameFromChoice(String(focused.value ?? ''));
  const items = (list: string[]) => itemChoices(ctx, pickNames(list, typed));

  if (focused.name === 'sale') {
    // Undo offers your own; edit and remove offer everyone's, to those allowed.
    if (sub?.name !== 'undo' && !me.permissions.has('sales.edit')) return [];
    const page = await listSales(ctx, me, {});
    const mine = sub?.name === 'undo' ? page.sales.filter((s) => s.createdBy.id === me.id) : page.sales;
    return mine
      .map((s) => ({ name: `${day(s.happenedAt)} ${plainLine(s)}`.slice(0, 100), value: s.id }))
      .filter((c) => keyOf(c.name).includes(q))
      .slice(0, 25);
  }
  if (focused.name === 'item') {
    // Entering something: any item there is. Looking something up: what the guild has.
    if (['sale sold', 'sale bought', 'sale edit', 'bank add'].includes(`${it.data?.name} ${sub?.name}`)) {
      return itemChoices(ctx, await suggestItems(ctx, me.guildId, typed));
    }
    if (it.data?.name === 'request' || (it.data?.name === 'bank' && sub?.name !== 'history')) return items([...new Set((await getBank(ctx, me)).stock.map((s) => s.item))]);
    const rows = await ctx.db.prepare('SELECT name FROM items WHERE guild_id = ?1').bind(me.guildId).all<{ name: string }>();
    return items(rows.results.map((r) => r.name));
  }
  const plain = (names: string[]) => pickNames([...new Set(names)], typed).map((n) => ({ name: n, value: n }));
  if (['location', 'from', 'to'].includes(focused.name)) return plain((await getBank(ctx, me)).locations.map((l) => l.name));
  if (focused.name === 'player') return plain((await listPlayers(ctx, me)).map((p) => p.name));
  if (focused.name === 'what') {
    const all = await listCrafters(ctx, me);
    return plain([...all.flatMap((c) => c.skills.map((s) => s.skill)), ...all.flatMap((c) => c.items.map((i) => i.item))]);
  }
  return [];
}

/** The item a lookup was about, when one was asked for and only one was found. */
function onlyOne(asked: string | undefined, found: string[]): string | undefined {
  return asked && new Set(found.map(keyOf)).size === 1 ? found[0] : undefined;
}

async function locationNamed(ctx: Ctx, me: Member, name: string | undefined): Promise<string> {
  const { locations } = await getBank(ctx, me);
  const found = locations.find((l) => keyOf(l.name) === keyOf(name ?? ''));
  if (!found) throw notFound(`There's no bank location called "${esc(name ?? '')}". Pick one from the list, or add it with /bank newlocation.`);
  return found.id;
}

/** The guild member picked in a command. Discord sends their roles along. */
async function namedMember(ctx: Ctx, guild: Guild, me: Member, it: Interaction, discordId: string | undefined): Promise<string | undefined> {
  if (!discordId || discordId === me.discordId) return discordId ? me.id : undefined;
  const m = it.data?.resolved?.members?.[discordId];
  const user = it.data?.resolved?.users?.[discordId];
  const found = m ? await rememberMember(ctx, guild, discordId, { ...m, user: m.user ?? user }, user?.username ?? '') : null;
  if (!found) throw badRequest("That person isn't a guild member.");
  return found.id;
}

async function cancelled(ctx: Ctx, me: Member, id: string): Promise<string> {
  const r = await cancelRequest(ctx, me, id);
  return `↩️ Cancelled: ${r.count}× ${esc(r.item)}`;
}

const LINES = 15;

/** Who lists an item, or has a skill; or, for an item nobody lists, who has the skill that makes it. */
async function crafterReply(ctx: Ctx, me: Member, what: string): Promise<Reply> {
  const key = keyOf(what);
  if (!key) throw badRequest('Say what: an item, or a skill.');
  const all = await listCrafters(ctx, me);
  const name = (c: Crafter) => `**${esc(c.name)}**${c.member && keyOf(c.member.name) !== keyOf(c.name) ? ` (${esc(c.member.name)})` : ''}`;
  const cut = (lines: string[]) => (lines.length > LINES ? [...lines.slice(0, LINES), `…and ${lines.length - LINES} more, in the app.`] : lines);
  const skilled = (skill: string) =>
    all
      .flatMap((c) => c.skills.filter((s) => keyOf(s.skill) === keyOf(skill)).map((s) => ({ c, s })))
      .sort((a, b) => b.s.level - a.s.level)
      .map(({ c, s }) => `${name(c)} · ${esc(s.skill)} ${s.level}`);

  const makes = all.flatMap((c) => c.items.map((i) => ({ c, i })));
  const exact = makes.filter((m) => keyOf(m.i.item) === key);
  const bySkill = skilled(what);
  const known = exact.length || bySkill.length ? [] : await knownRecipes(ctx, me, what);
  // Part of a name will do, unless it's the whole of something.
  const found = exact.length || bySkill.length || known.length || key.length < 3 ? exact : makes.filter((m) => keyOf(m.i.item).includes(key));
  if (found.length) {
    const lines = found.map(({ c, i }) => {
      const level = c.skills.find((s) => keyOf(s.skill) === keyOf(i.skill))?.level;
      const recipe = i.recipe.map((r) => `${r.qty}× ${esc(r.text)}`).join(', ');
      return [`${name(c)} makes ${esc(i.item)}`, i.skill && `${esc(i.skill)}${level ? ` ${level}` : ''}`, recipe, esc(i.note)].filter(Boolean).join(' · ');
    });
    return { item: onlyOne(what, found.map((m) => m.i.item)), content: cut(lines).join('\n') };
  }
  if (bySkill.length) return { content: cut(bySkill).join('\n') };
  if (!known.length) return { content: `Nobody lists ${esc(what)}.` };
  const lines = known.flatMap((r) => {
    const who = skilled(r.skill);
    return [`It's made with ${esc(r.skill)}${r.trivial ? ` (trivial ${r.trivial})` : ''}. ${who.length ? 'Who has the skill:' : 'Nobody in the guild lists that skill.'}`, ...who];
  });
  return { item: what, content: [`Nobody lists ${esc(what)} itself.`, ...cut([...new Set(lines)])].join('\n') };
}

const LISTS: Record<PlayerList, { icon: string; name: string }> = {
  naughty: { icon: '😈', name: 'Naughty' },
  nice: { icon: '😇', name: 'Nice' },
  banned: { icon: '⛔', name: 'Banned / Do not recruit' },
};

async function checkReply(ctx: Ctx, me: Member, typed: string): Promise<string> {
  const p = (await listPlayers(ctx, me)).find((x) => keyOf(x.name) === keyOf(typed));
  if (!p) return `**${esc(typed.trim())}** isn't on any list.`;
  const { icon, name } = LISTS[p.list];
  return [
    `${icon} **${esc(p.name)}** is on the **${name}** list${p.reviewed ? '' : ' (not reviewed)'}: ${esc(p.reason)}`,
    p.banned ? `Banned by ${esc(p.banned.by)}, ${day(p.banned.at)}` : `Added by ${esc(p.addedBy.name)}, ${day(p.addedAt)}`,
    ...p.notes.slice(-5).map((n) => `> ${esc(n.by.name)}: ${esc(n.note)}`),
  ].join('\n');
}

/** What's open to roll for, with a link to each. */
async function openLoot(ctx: Ctx, me: Member): Promise<string> {
  const open = (await listLoot(ctx, me)).filter((s) => s.state === 'open');
  if (!open.length) return 'Nothing is being rolled for right now.';
  return open
    .slice(0, 15)
    .map((s) => {
      const when = s.endsAt ? `closes <t:${Math.floor(s.endsAt / 1000)}:R>` : 'open until it’s closed';
      const mine = s.mine.rolls ? ` · you rolled for ${s.mine.rolls}` : '';
      return `${s.kind === 'quick' ? '⚡' : '🎲'} [${esc(s.name)}](<${ctx.env.APP_URL}?panel=loot&loot=${encodeURIComponent(s.id)}>) · ${s.items === 1 ? '1 item' : `${s.items} items`} · ${when}${mine}`;
    })
    .join('\n');
}

/** A button for each item you came out on top for, to pick the one you want. Only you see it. */
async function choices(ctx: Ctx, me: Member): Promise<Response> {
  const all = await myChoices(ctx, me);
  if (!all.length) return message({ content: "You don't have anything to pick. (When you come out on top for more than one item where you can only win one, you'll pick here.)" });
  const buttons = all.flatMap((g) => g.items.map((i) => ({ type: 2, style: 1, label: (all.length > 1 ? `${i.item} (${g.set.name})` : i.item).slice(0, 80), custom_id: `loot:${i.id}` }))).slice(0, 25);
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push({ type: 1, components: buttons.slice(i, i + 5) });
  const content = all.map((g) => `You came out on top for ${g.items.map((i) => `**${esc(i.item)}**`).join(' and ')} in **${esc(g.set.name)}**, but you can only have one.`).join('\n');
  return json({ type: 4, data: { content: `${content}\nWhich do you want? The rest go to the next in line.`, flags: 64, components: rows, allowed_mentions: { parse: [] } } });
}

async function latestOwn(ctx: Ctx, me: Member): Promise<{ id: string } | null> {
  return ctx.db
    .prepare('SELECT id FROM sales WHERE guild_id = ?1 AND created_by = ?2 AND removed_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1')
    .bind(me.guildId, me.id)
    .first<{ id: string }>();
}

function saleLine(s: Sale): string {
  const extra = [s.character, s.otherParty && `${s.kind === 'sold' ? 'to' : 'from'} ${s.otherParty}`, s.note].filter(Boolean).map((t) => esc(t as string));
  return `**${esc(s.member.name)}** ${s.kind} ${s.quantity}× ${esc(s.item)} for **${exactCoin(s.totalCopper)}**${extra.length ? ` (${extra.join(' · ')})` : ''}`;
}

function plainLine(s: Sale): string {
  return `${s.member.name} ${s.kind} ${s.quantity}× ${s.item} for ${exactCoin(s.totalCopper)}`;
}

function moveLine(m: BankMove): string {
  const sign = m.delta > 0 ? '+' : '';
  return `**${sign}${m.delta}** ${esc(m.item)} · ${esc(m.location)} (${m.before} → ${m.after}) by ${esc(m.by)}${m.reason ? `: ${esc(m.reason)}` : ''}`;
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

