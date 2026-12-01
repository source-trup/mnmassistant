import type { Ctx } from './env.ts';

/**
 * The daily copy of everything the guild has entered, kept in Cloudflare KV: apart from the database, so losing one isn't
 * losing both. KV drops old copies by itself. scripts/backups.ts lists, downloads and restores them.
 *
 * One line of JSON per row: first {backup, at}, then {table, columns} before each table's rows ([…]).
 * The database writes the rows' JSON, so a big guild doesn't use up the Worker's time.
 */

/** Sign-ins (nobody needs them back, and they shouldn't lie around), and item data scripts/update-items.ts rebuilds. */
export const NOT_KEPT = ['sessions', 'login_codes', 'known_items', 'known_item_words'];

const DAY_S = 86_400;
const DAILY_S = 35 * DAY_S;
const MONTHLY_S = 400 * DAY_S;
const PAGE = 1000;

export async function backUp(ctx: Ctx, page = PAGE): Promise<{ key: string; rows: number; bytes: number }> {
  const kv = ctx.env.BACKUPS;
  if (!kv) throw new Error('no BACKUPS storage');
  const { text, rows } = await collect(ctx, page);
  const day = new Date(ctx.now).toISOString().slice(0, 10);
  const metadata = { rows, bytes: text.length };
  const key = `daily/${day}`;
  await kv.put(key, text, { expirationTtl: DAILY_S, metadata });
  // The month's first copy is kept for a year or so.
  const monthly = `monthly/${day.slice(0, 7)}`;
  if (!(await kv.list({ prefix: monthly, limit: 1 })).keys.length) await kv.put(monthly, text, { expirationTtl: MONTHLY_S, metadata });
  return { key, rows, bytes: text.length };
}

async function collect(ctx: Ctx, first: number): Promise<{ text: string; rows: number }> {
  const columns = new Map<string, string[]>();
  // guild_revs last: putting the other tables' rows back counts as changes to them.
  const found = await ctx.db
    .prepare(
      `SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p
       WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite~_%' ESCAPE '~' AND m.name NOT LIKE '~_cf~_%' ESCAPE '~' AND m.name <> 'd1_migrations' ORDER BY m.name = 'guild_revs', m.rowid, p.cid`,
    )
    .all<{ t: string; c: string }>();
  for (const { t, c } of found.results) if (!NOT_KEPT.includes(t)) columns.set(t, [...(columns.get(t) ?? []), c]);
  if (!columns.size) throw new Error('no tables found');
  // Long notes can make a page too big for the database to hand over: then smaller ones.
  for (let page = first; ; page = Math.floor(page / 5)) {
    try {
      return await pages(ctx, columns, page);
    } catch (e) {
      if (page < 10 || !/too big|TOOBIG/i.test(String((e as Error)?.message))) throw e;
    }
  }
}

async function pages(ctx: Ctx, columns: ReadonlyMap<string, string[]>, page: number): Promise<{ text: string; rows: number }> {
  const tables = [...columns.keys()];
  const last = await ctx.db.batch(tables.map((t) => ctx.db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS n FROM "${t}"`)));
  const parts: { table: string; stmt: D1PreparedStatement }[] = [];
  tables.forEach((table, i) => {
    const row = `json_array(${columns.get(table)!.map((c) => `"${c}"`).join(', ')})`;
    const top = (last[i].results[0] as { n: number }).n;
    for (let from = 0, more = true; more; from += page) {
      more = from + page < top;
      // The last page has no upper end, for what was added since the lines above.
      const to = more ? from + page : Number.MAX_SAFE_INTEGER;
      parts.push({
        table,
        stmt: ctx.db
          .prepare(`SELECT COUNT(*) AS n, group_concat(j, char(10)) AS lines FROM (SELECT ${row} AS j FROM "${table}" WHERE rowid > ?1 AND rowid <= ?2 ORDER BY rowid)`)
          .bind(from, to),
      });
    }
  });
  // All in one batch, so it's everything as it was at one moment.
  const got = await ctx.db.batch(parts.map((p) => p.stmt));
  const out = [JSON.stringify({ backup: 1, at: new Date(ctx.now).toISOString() })];
  let rows = 0;
  let table = '';
  parts.forEach((p, i) => {
    if (p.table !== table) out.push(JSON.stringify({ table: p.table, columns: columns.get(p.table) }));
    table = p.table;
    const r = got[i].results[0] as { n: number; lines: string | null };
    rows += r.n;
    if (r.lines) out.push(r.lines);
  });
  return { text: `${out.join('\n')}\n`, rows };
}

/** SQL that puts a copy into an empty database with the same migrations. */
export function restoreSql(text: string): string {
  const lines = text.split('\n').filter(Boolean);
  const head = JSON.parse(lines[0] ?? '{}') as { backup?: number };
  if (head.backup !== 1) throw new Error("That isn't one of these backups.");
  const q = (v: unknown) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  // Rows may refer to ones further down.
  const sql = ['PRAGMA defer_foreign_keys = ON;'];
  let into = '';
  let width = 0;
  for (const line of lines.slice(1)) {
    const v = JSON.parse(line) as unknown[] | { table: string; columns: string[] };
    if (!Array.isArray(v)) {
      into = `INSERT OR REPLACE INTO "${v.table}" (${v.columns.map((c) => `"${c}"`).join(', ')})`;
      width = v.columns.length;
      continue;
    }
    if (!into || v.length !== width) throw new Error('The backup is damaged.');
    sql.push(`${into} VALUES (${v.map(q).join(', ')});`);
  }
  return `${sql.join('\n')}\n`;
}
