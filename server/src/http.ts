import type { ApiError } from '../../src/app/guild/shared/types.ts';

/** An error the caller should see, with a message fit to show a person. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (message: string) => new HttpError(400, 'bad-request', message);
export const forbidden = (message = "Your Discord rank doesn't allow that.") => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found.') => new HttpError(404, 'not-found', message);
export const conflict = (message: string) => new HttpError(409, 'conflict', message);

const MAX_BODY = 64 * 1024;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

export function errorJson(status: number, error: string, message: string): Response {
  return json({ error, message } satisfies ApiError, status);
}

/** The request's body as text, refused when it's too big to be one of ours. */
export async function bodyText(req: Request): Promise<string> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) throw new HttpError(413, 'too-big', 'That request is too big.');
  const body = await req.text();
  if (body.length > MAX_BODY) throw new HttpError(413, 'too-big', 'That request is too big.');
  return body;
}

export async function bodyJson(req: Request): Promise<Record<string, unknown>> {
  let v: unknown;
  try {
    v = JSON.parse(await bodyText(req));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw badRequest('Expected JSON.');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('Expected a JSON object.');
  return v as Record<string, unknown>;
}

/** Trimmed text with control characters removed and runs of spaces collapsed. */
export function text(v: unknown, field: string, max: number, required = false): string {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw badRequest(`${field} should be text.`);
  const s = v.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (required && !s) throw badRequest(`${field} is missing.`);
  if (s.length > max) throw badRequest(`${field} is too long (at most ${max} characters).`);
  return s;
}

/** Something written at length: line breaks and tabs stay, other control characters go. */
export function writing(v: unknown, field: string, max: number, required = false): string {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw badRequest(`${field} should be text.`);
  const s = v.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '').trim();
  if (required && !s) throw badRequest(`${field} is missing.`);
  if (s.length > max) throw badRequest(`${field} is too long (at most ${max.toLocaleString('en-US')} characters).`);
  return s;
}

export function whole(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
    throw badRequest(`${field} should be a whole number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.`);
  }
  return v;
}

export function oneOf<T extends string>(v: unknown, field: string, options: readonly T[]): T {
  if (!options.includes(v as T)) throw badRequest(`${field} should be one of: ${options.join(', ')}.`);
  return v as T;
}

export function requestId(v: unknown): string {
  if (typeof v !== 'string' || !/^[\w-]{8,64}$/.test(v)) throw badRequest('requestId is missing or not valid.');
  return v;
}

/** An item or location name as compared: lower case, single spaces, plain apostrophes. */
export function keyOf(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
}

/** A LIKE pattern for "contains this text". Use with ESCAPE '\'. */
export function contains(name: string): string {
  return `%${keyOf(name).slice(0, 80).replace(/[\\%_]/g, '\\$&')}%`;
}
