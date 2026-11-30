import { LIMITS, type GuildNote, type GuildNoteInfo, type GuildNoteVersion, type NoteScope } from '../../src/app/guild/shared/types.ts';
import type { Ctx } from './env.ts';
import { badRequest, conflict, forbidden, notFound, oneOf, requestId, text, whole } from './http.ts';
import { need, type Member } from './members.ts';

/** Notes the guild keeps together, and the leaders' own. To anyone else, a leaders' note simply isn't there. */

interface Row {
  id: string;
  scope: NoteScope;
  title: string;
  body: string;
  version: number;
  created_by: string;
  created_name: string;
  updated_at: number;
  updated_name: string;
}

const COLUMNS = 'n.id, n.scope, n.title, n.version, n.created_by, c.name AS created_name, n.updated_at, u.name AS updated_name';
const FROM = 'FROM notes n JOIN members c ON c.id = n.created_by JOIN members u ON u.id = n.updated_by';

function toInfo(r: Row): GuildNoteInfo {
  return { id: r.id, scope: r.scope, title: r.title, version: r.version, createdBy: { id: r.created_by, name: r.created_name }, updatedAt: r.updated_at, updatedBy: r.updated_name };
}

function scopeAllowed(me: Member, scope: NoteScope): boolean {
  return me.permissions.has(scope === 'leaders' ? 'notes.leaders' : 'notes.edit');
}

export async function listNotes(ctx: Ctx, me: Member): Promise<GuildNoteInfo[]> {
  need(me, 'notes.edit');
  const rows = await ctx.db
    .prepare(`SELECT ${COLUMNS} ${FROM} WHERE n.guild_id = ?1 AND n.removed_at IS NULL AND (n.scope = 'all' OR ?2 = 1) ORDER BY n.title COLLATE NOCASE LIMIT 300`)
    .bind(me.guildId, me.permissions.has('notes.leaders') ? 1 : 0)
    .all<Row>();
  return rows.results.map(toInfo);
}

export async function noteById(ctx: Ctx, me: Member, id: string): Promise<GuildNote> {
  need(me, 'notes.edit');
  const row = await ctx.db.prepare(`SELECT ${COLUMNS}, n.body ${FROM} WHERE n.guild_id = ?1 AND n.id = ?2 AND n.removed_at IS NULL`).bind(me.guildId, id).first<Row>();
  if (!row || !scopeAllowed(me, row.scope)) throw notFound('That note is no longer there.');
  return { ...toInfo(row), body: row.body };
}

export async function addNote(ctx: Ctx, me: Member, v: Record<string, unknown>): Promise<GuildNote> {
  const rid = requestId(v['requestId']);
  const scope = oneOf(v['scope'], 'Who for', ['all', 'leaders'] as const);
  if (!scopeAllowed(me, scope)) throw forbidden();
  const f = fields(v);
  const id = crypto.randomUUID();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO notes (id, guild_id, scope, title, body, created_by, updated_at, updated_by, request_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?6, ?8) ON CONFLICT (guild_id, request_id) DO NOTHING`,
      )
      .bind(id, me.guildId, scope, f.title, f.body, me.id, ctx.now, rid),
    keep(ctx, id),
  ]);
  const row = await ctx.db.prepare('SELECT id, created_by FROM notes WHERE guild_id = ?1 AND request_id = ?2').bind(me.guildId, rid).first<{ id: string; created_by: string }>();
  if (!row || row.created_by !== me.id) throw conflict('That request was already used.');
  return noteById(ctx, me, row.id);
}

export async function editNote(ctx: Ctx, me: Member, id: string, v: Record<string, unknown>): Promise<GuildNote> {
  const old = await noteById(ctx, me, id);
  const version = whole(v['version'], 'version', 1, Number.MAX_SAFE_INTEGER);
  const f = fields({ title: old.title, body: old.body, ...v });
  if (f.title === old.title && f.body === old.body && version === old.version) return old;
  const [done] = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE notes SET title = ?4, body = ?5, version = version + 1, updated_at = ?6, updated_by = ?7
         WHERE guild_id = ?1 AND id = ?2 AND version = ?3 AND removed_at IS NULL`,
      )
      .bind(me.guildId, id, version, f.title, f.body, ctx.now, me.id),
    keep(ctx, id),
  ]);
  if (!done.meta.changes) throw conflict(`${(await noteById(ctx, me, id)).updatedBy} changed this note while you were writing.`);
  return noteById(ctx, me, id);
}

/** Its author, or an officer. It's hidden, not erased. */
export async function removeNote(ctx: Ctx, me: Member, id: string): Promise<void> {
  const n = await noteById(ctx, me, id);
  if (n.createdBy.id !== me.id && !me.permissions.has('notes.manage')) throw forbidden('Only its author or an officer can remove a note.');
  await ctx.db.batch([
    ctx.db.prepare('UPDATE notes SET removed_at = ?3 WHERE guild_id = ?1 AND id = ?2 AND removed_at IS NULL').bind(me.guildId, id, ctx.now),
    ctx.db
      .prepare(`INSERT INTO audit_log (guild_id, subject, subject_id, action, before, after, member_id, source, at) VALUES (?1, 'note', ?2, 'remove', ?3, NULL, ?4, 'web', ?5)`)
      .bind(me.guildId, id, JSON.stringify({ scope: n.scope, title: n.title }), me.id, ctx.now),
  ]);
}

export async function noteHistory(ctx: Ctx, me: Member, id: string): Promise<GuildNoteVersion[]> {
  await noteById(ctx, me, id);
  const rows = await ctx.db
    .prepare('SELECT v.version, v.title, v.body, m.name AS "by", v.at FROM note_versions v JOIN members m ON m.id = v.member_id WHERE v.note_id = ?1 ORDER BY v.version DESC LIMIT 30')
    .bind(id)
    .all<GuildNoteVersion>();
  return rows.results;
}

/** Keeps a copy of the note as it now is (nothing to do when the change in the same batch was refused). */
function keep(ctx: Ctx, id: string): D1PreparedStatement {
  return ctx.db
    .prepare('INSERT INTO note_versions (note_id, version, title, body, member_id, at) SELECT id, version, title, body, updated_by, updated_at FROM notes WHERE id = ?1 ON CONFLICT DO NOTHING')
    .bind(id);
}

function fields(v: Record<string, unknown>): { title: string; body: string } {
  const body = v['body'] ?? '';
  if (typeof body !== 'string') throw badRequest('The note should be text.');
  // Line breaks and tabs stay; other control characters go.
  const clean = body.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trimEnd();
  if (clean.length > LIMITS.noteBody) throw badRequest(`The note is too long (at most ${LIMITS.noteBody.toLocaleString('en-US')} characters).`);
  return { title: text(v['title'], 'Title', LIMITS.noteTitle, true), body: clean };
}
