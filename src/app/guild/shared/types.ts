/** What the guild server (server/) sends and accepts. Shared by the app and the server, so they can't drift apart. */

export type Permission = 'sales.view' | 'sales.add' | 'sales.edit' | 'bank.view' | 'bank.edit';
export const PERMISSIONS: readonly Permission[] = ['sales.view', 'sales.add', 'sales.edit', 'bank.view', 'bank.edit'];

export type SaleKind = 'sold' | 'bought';
export type BankAction = 'add' | 'remove' | 'move' | 'set';
export type Source = 'web' | 'discord';

/** Longest text accepted in each field, and the biggest counts. */
export const LIMITS = { item: 80, location: 60, person: 60, note: 300, quantity: 1_000_000 } as const;

export interface Me {
  /** Your Discord account's name. */
  name: string;
  /** memberName is your name in that guild's Discord server, which is what entries show. */
  guilds: { id: string; name: string; memberId: string; memberName?: string; permissions: Permission[] }[];
}

export interface Sale {
  id: string;
  kind: SaleKind;
  item: string;
  quantity: number;
  totalCopper: number;
  member: { id: string; name: string };
  character: string;
  otherParty: string;
  note: string;
  happenedAt: number;
  createdAt: number;
  createdBy: { id: string; name: string };
  source: Source;
  version: number;
  removed: { at: number; by: string; how: 'undo' | 'remove' } | null;
}

export interface SalesPage {
  sales: Sale[];
  /** Pass as `cursor` for the next page; null on the last. */
  next: string | null;
  /** Over everything that matches the filters, not just this page. */
  totals: { sold: { count: number; copper: number }; bought: { count: number; copper: number } };
}

export interface NewSale {
  /** Made up by the sender: sending the same one again doesn't enter the sale twice. */
  requestId: string;
  kind: SaleKind;
  item: string;
  quantity: number;
  totalCopper: number;
  /** Left out: you. Someone else needs sales.edit. */
  memberId?: string;
  character?: string;
  otherParty?: string;
  note?: string;
  happenedAt?: number;
}

/** A change to a sale. `version` is the one being looked at: refused if someone changed it since. */
export type SaleEdit = { version: number } & Partial<Omit<NewSale, 'requestId'>>;

export interface SaleChange {
  action: string;
  at: number;
  by: string;
  source: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface BankLocation {
  id: string;
  name: string;
}

export interface BankStock {
  item: string;
  locationId: string;
  count: number;
}

export interface Bank {
  locations: BankLocation[];
  stock: BankStock[];
}

export interface BankOp {
  requestId: string;
  action: BankAction;
  item: string;
  locationId: string;
  /** How many to add, remove or move; for "set", the new count. */
  count: number;
  /** Where to, for "move". */
  toLocationId?: string;
  /** For "set": the count being looked at. Refused if it has changed since. */
  expected?: number;
  reason?: string;
}

export interface BankMove {
  id: number;
  opId: string;
  action: BankAction;
  item: string;
  location: string;
  delta: number;
  before: number;
  after: number;
  reason: string;
  by: string;
  source: Source;
  at: number;
}

export interface BankMovesPage {
  moves: BankMove[];
  next: number | null;
}

export interface ApiError {
  error: string;
  message: string;
}
