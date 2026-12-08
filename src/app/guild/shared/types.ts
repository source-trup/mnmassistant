/** What the guild server (server/) sends and accepts. Shared by the app and the server, so they can't drift apart. */

export const PERMISSIONS = [
  'sales.view',
  'sales.add',
  /** Change anyone's, remove, restore, enter for others. */
  'sales.edit',
  'bank.view',
  'bank.edit',
  /** See, share and work shared timers. */
  'timers.use',
  /** Stop sharing anyone's. */
  'timers.manage',
  'crafters.view',
  /** Your own characters. */
  'crafters.edit',
  /** Anyone's. */
  'crafters.manage',
  'requests.add',
  /** See everyone's, approve and decline. */
  'requests.manage',
  /** Read and write the guild's notes. */
  'notes.edit',
  /** Remove anyone's notes. */
  'notes.manage',
  /** Read and write the leaders' notes. */
  'notes.leaders',
  /** See how long things have been in the bank. */
  'bank.times',
  /** See the guild's naughty, nice and banned lists, and add to the first two. */
  'players.add',
  /** Approve entries, change or remove anyone's, and keep the banned list. */
  'players.manage',
  /** See the loot rolls, and roll. */
  'loot.roll',
  /** Run giveaways: start, close, cancel, hand out, and pick for someone who hasn't. */
  'loot.manage',
  /** Start a quick roll-off of one item (and close or cancel your own). */
  'loot.quick',
  /** Make sign-in links for members who can't sign in with Discord, and switch them off. */
  'links.manage',
  /** Read applications to join, and accept or decline them. */
  'applications.review',
  /** Keep a wishlist of gear on the guild's site, and comment and react on everyone's. */
  'wishlist.use',
  /** Remove anyone's wishlist items and comments. */
  'wishlist.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type SaleKind = 'sold' | 'bought';
export type BankAction = 'add' | 'remove' | 'move' | 'set';
export type Source = 'web' | 'discord';

/** Longest text accepted in each field, and the biggest counts. */
export const LIMITS = { item: 80, location: 60, person: 60, note: 300, quantity: 1_000_000, noteTitle: 80, noteBody: 20_000, timerMs: 7 * 24 * 3_600_000, skills: 20, craftItems: 80, recipe: 12 } as const;

export interface Me {
  /** Your Discord account's name. */
  name: string;
  /** memberName is your name in that guild's Discord server, which is what entries show. */
  guilds: { id: string; name: string; memberId: string; memberName?: string; permissions: Permission[] }[];
  /** Signed in with a sign-in link rather than Discord. Missing from an older server. */
  viaLink?: boolean;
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
  /** For those who may see how long things have been there: the longest in the bank first. */
  lots?: BankLot[];
}

/** Some of an item that came in together. */
export interface BankLot {
  count: number;
  /** When it came into the bank. */
  since: number;
  /** When it came to where it is now. */
  here: number;
}

/** What's known about an item: JSON text (ItemFacts and OwnFacts, see item-facts.ts), empty when there's nothing. */
export interface LookupItem {
  item: string;
  known: string;
  own: string;
  /** Of the guild's own details; 0 when there are none. */
  version: number;
}

export interface BankItem extends LookupItem {
  editedBy: string | null;
  editedAt: number | null;
}

export interface Bank {
  locations: BankLocation[];
  stock: BankStock[];
  /** Details of everything in stock. Missing from an older server. */
  items?: BankItem[];
  /** The latest entry in the history. */
  last?: { item: string; delta: number; by: string; at: number } | null;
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

// ---------- checking in ----------

export type GuildArea = 'sales' | 'bank' | 'crafters' | 'requests' | 'notes' | 'players' | 'loot' | 'links' | 'applications' | 'wishlists';

/** The answer to "anything new?", asked every little while. */
export interface Pulse {
  /** The server's clock, so shared countdowns agree whatever each computer's says. */
  now: number;
  memberName: string;
  permissions: Permission[];
  /** Goes up whenever that part of the guild's data changes. */
  revs: Partial<Record<GuildArea, number>>;
  timers: SharedTimer[];
  /** Open bank requests: everyone's for those who decide them, otherwise your own. */
  openRequests: number;
  /** Naughty and nice entries waiting for review (for those who review them). Missing from an older server. */
  unreviewed?: number;
  /** Loot rolls open now, and how many of yours wait for you to pick which item you want. Missing from an older server. */
  loot?: { open: number; choose: number };
  /** Applications to join that are new or accepted and waiting for an invite (for those who review them). Missing from an older server. */
  applications?: number;
}

/** Something someone else in the guild did. */
export interface ActivityItem {
  id: string;
  /** The panel it's about. */
  area: 'bank' | 'notes' | 'players' | 'wishlists';
  at: number;
  by: string;
  /** Follows the name: "added 10× Silk to the bank". */
  text: string;
}

export interface Activity {
  /** Newest first. */
  items: ActivityItem[];
  /** What you've looked at already: later ones are new to you. */
  seenAt: number;
  /** The server's clock, to say what you've seen now. */
  now: number;
}

// ---------- shared timers ----------

export type SharedTimerKind = 'timer' | 'camp';

/** Where a countdown is, in the server's time. */
export interface TimerState {
  name: string;
  durationMs: number;
  endsAt: number | null;
  pausedMs: number | null;
  repeat: boolean;
  warnMs: number | null;
  ph: number;
  named: number;
  phSince: number;
}

export interface SharedTimer extends TimerState {
  id: string;
  kind: SharedTimerKind;
  owner: { id: string; name: string };
  /** Anyone may work it; otherwise only its owner. */
  open: boolean;
  version: number;
  updatedAt: number;
  updatedBy: string;
  /** Kills others pressed, newest last (for its owner's kill log). Only sent to the owner. */
  kills?: { id: number; type: 'ph' | 'named'; at: number }[];
}

export type TimerOp =
  | { op: 'start' | 'pause' | 'resume' | 'reset' }
  /** Nudge the time left. */
  | { op: 'adjust'; ms: number }
  /** Set the time left. */
  | { op: 'left'; ms: number }
  | { op: 'ph' | 'named'; requestId: string };

// ---------- crafters ----------

export interface CraftSkill {
  skill: string;
  level: number;
}

export interface CraftItem {
  item: string;
  featured: boolean;
  note: string;
  skill: string;
  trivial: number | null;
  recipe: { text: string; qty: number }[];
}

export interface Crafter {
  id: string;
  /** Whose character it is; null for someone an officer entered who isn't signed up. */
  member: { id: string; name: string } | null;
  name: string;
  note: string;
  skills: CraftSkill[];
  items: CraftItem[];
  version: number;
  updatedAt: number;
}

/** What the item databases know about making an item. */
export interface KnownRecipe {
  skill: string;
  trivial: number | null;
  station: string;
  makes: number;
  items: { name: string; qty: number; alternative?: boolean }[];
}

// ---------- bank requests ----------

export type RequestStatus = 'open' | 'approved' | 'declined' | 'cancelled';

export interface BankRequest {
  id: string;
  item: string;
  count: number;
  note: string;
  member: { id: string; name: string };
  status: RequestStatus;
  reply: string;
  createdAt: number;
  decidedAt: number | null;
  decidedBy: string;
}

// ---------- naughty and nice ----------

/** Banned: do not recruit. Everyone sees it; only those who manage the lists change anything on it. */
export type PlayerList = 'naughty' | 'nice' | 'banned';

export interface GuildPlayer {
  id: string;
  name: string;
  list: PlayerList;
  reason: string;
  addedBy: { id: string; name: string };
  addedAt: number;
  updatedAt: number;
  /** Who approved it as it now stands; null while it hasn't been reviewed. */
  reviewed: { by: string; at: number } | null;
  /** Who put them on the banned list. Missing from an older server. */
  banned?: { by: string; at: number } | null;
  version: number;
  notes: { id: string; by: { id: string; name: string }; note: string; at: number }[];
}

export interface PlayerChange {
  action: string;
  at: number;
  by: string;
  before: { name: string; list: PlayerList; reason: string } | null;
  after: { name: string; list: PlayerList; reason: string } | null;
}

// ---------- notes ----------

export type NoteScope = 'all' | 'leaders';

export interface GuildNoteInfo {
  id: string;
  scope: NoteScope;
  title: string;
  version: number;
  createdBy: { id: string; name: string };
  updatedAt: number;
  updatedBy: string;
}

export interface GuildNote extends GuildNoteInfo {
  body: string;
}

export interface GuildNoteVersion {
  version: number;
  title: string;
  body: string;
  by: string;
  at: number;
}

// ---------- loot rolls ----------

/** A giveaway of several items, or a quick roll-off of one. */
export type LootKind = 'set' | 'quick';
export type LootState = 'open' | 'closed' | 'cancelled';
/**
 * Why a roll no longer counts: withdrew (while it was open: can be taken back until it closes), gave-up (afterwards),
 * chose (picked another item it won), chosen (a leader picked another item for them).
 */
export type LootOut = 'withdrew' | 'gave-up' | 'chose' | 'chosen';

/** Most a giveaway holds, and how many of one item. */
export const LOOT_LIMITS = { items: 50, count: 100, name: 80, classes: 20, maxMs: 30 * 24 * 3_600_000 } as const;

export interface LootSetInfo {
  id: string;
  kind: LootKind;
  name: string;
  state: LootState;
  /** Nobody wins more than one of its items. */
  oneEach: boolean;
  /** When rolls close; null: when someone closes it. */
  endsAt: number | null;
  createdAt: number;
  createdBy: { id: string; name: string };
  closedAt: number | null;
  /** How many entries (an entry may be several of one item), and rolls, in all. */
  items: number;
  rolls: number;
  /** Yours: rolls made, items won, and whether you need to pick which item you want. */
  mine: { rolls: number; won: number; choose: boolean };
  /** You may close, cancel and hand out this one. */
  canManage: boolean;
}

export interface LootRoll {
  id: string;
  member: { id: string; name: string };
  roll: number;
  at: number;
  /** Rolled again to break a tie, once it closed: compared in turn. */
  rerolls: number[];
  /** No longer counts. */
  out: { how: LootOut; at: number } | null;
  /** The winner has it. */
  handed: { at: number; by: string } | null;
}

export interface LootItem {
  id: string;
  item: string;
  /** How many there are: as many people win one each. */
  count: number;
  /** In the bank, here. */
  location: { id: string; name: string } | null;
  /** The classes it's meant for; empty: anyone. */
  classes: string[];
  note: string;
  /** Best first (ties broken once it has closed), then those that no longer count. */
  rolls: LootRoll[];
  /** Members who won it; and those on top who must first pick which of their items they want. */
  winners: string[];
  waiting: string[];
}

export interface LootSet extends LootSetInfo {
  announce: boolean;
  closedBy: string | null;
  list: LootItem[];
}

export interface NewLootItem {
  item: string;
  count?: number;
  /** Where it is in the bank, if it's from there. */
  locationId?: string | null;
  classes?: string[];
  note?: string;
}

export interface NewLootSet {
  requestId: string;
  kind: LootKind;
  /** Left out for a quick roll-off: it's named after its item. */
  name?: string;
  endsAt: number | null;
  oneEach?: boolean;
  /** Say in Discord that it has started. */
  announce?: boolean;
  items: NewLootItem[];
}

/** Something that happened, for the record. */
export interface LootLogEntry {
  id: number;
  at: number;
  /** Who did it; empty for the server (a time running out). */
  by: string;
  /** Whom it was done for, when someone else. */
  for: string;
  item: string;
  action: string;
  detail: Record<string, unknown>;
  source: string;
}

// ---------- sign-in links ----------

/** discord: someone's own Discord account, whose rank follows it. typed: a name and rank given by hand. */
export type SignInLinkKind = 'discord' | 'typed';

export interface SignInRank {
  /** The Discord role it is. */
  id: string;
  name: string;
}

export interface SignInLink {
  id: string;
  memberId: string;
  name: string;
  kind: SignInLinkKind;
  /** The rank given by hand (typed only). */
  rank: SignInRank | null;
  /** Whether it works. One switched off works again only as a new link. */
  on: boolean;
  madeBy: string;
  madeAt: number;
  changedAt: number;
  /** When someone last signed in with it. */
  usedAt: number | null;
  /** How many browsers are signed in with it now. */
  signedIn: number;
}

export interface SignInLinks {
  links: SignInLink[];
  /** The ranks a link may be given by hand: never one that can do what only the leaders can. */
  ranks: SignInRank[];
}

/** Someone in the guild's Discord server, found by name. */
export interface DiscordPerson {
  discordId: string;
  /** Their name in the server. */
  name: string;
  /** Their Discord username, when it's known and isn't the same. */
  username: string | null;
  /** Whether they have a sign-in link already (making another replaces it). */
  hasLink: boolean;
}

/** A link just made: its key is shown this once, and never kept. */
export interface MadeSignInLink {
  link: SignInLink;
  key: string;
}

// ---------- applications to join ----------

/** The game's classes (the same as classes/class-data.ts, which a test checks). */
export const GAME_CLASSES = ['Archer', 'Bard', 'Beastmaster', 'Cleric', 'Druid', 'Elementalist', 'Enchanter', 'Fighter', 'Inquisitor', 'Monk', 'Necromancer', 'Paladin', 'Ranger', 'Rogue', 'Shadow Knight', 'Shaman', 'Spellblade', 'Wizard'] as const;

/** When someone usually plays, in the order they're offered. */
export const PLAY_TIMES = {
  'weekday-mornings': 'Weekday mornings',
  'weekday-daytime': 'Weekday daytime',
  'weekday-nights': 'Weekday late nights',
  'weekend-daytime': 'Weekend daytime',
  'weekend-evenings': 'Weekend evenings',
  varies: 'It varies a lot',
} as const;
export type PlayTime = keyof typeof PLAY_TIMES;

export const EXPERIENCE = { beginner: 'Beginner', intermediate: 'Intermediate', expert: 'Expert' } as const;
export type Experience = keyof typeof EXPERIENCE;

export const APPLY_LIMITS = { name: 40, level: 100, age: 120, why: 3000, comments: 3000, discord: 40 } as const;

/** A guild that can be applied to: answered to anyone. */
export interface PublicGuild {
  id: string;
  name: string;
}

/** What the form sends. `website` is left empty: only bots fill it in. */
export interface NewApplication {
  requestId: string;
  character: string;
  className: string;
  level: number;
  age: number | null;
  times: PlayTime[];
  experience: Experience;
  why: string;
  comments: string;
  discord: string;
  website?: string;
}

/**
 * new: not looked at yet. invite: accepted, and still to be invited in the game. joined: accepted, and in the guild.
 * declined: turned down, or accepted but never joined.
 */
export type ApplicationStatus = 'new' | 'invite' | 'joined' | 'declined';

/** What was done to an application, and by whom. */
export interface ApplicationStep {
  action: 'accepted' | 'joined' | 'declined' | 'cancelled' | 'reopened';
  by: string;
  at: number;
}

export interface Application extends Omit<NewApplication, 'requestId' | 'website'> {
  id: string;
  status: ApplicationStatus;
  at: number;
  history: ApplicationStep[];
}

// ---------- wishlists ----------

/** Longest text in each field, and the most of each. */
export const WISH_LIMITS = { item: 80, where: 120, character: 40, note: 300, comment: 1000, perMember: 100, comments: 200 } as const;

/** The reactions anyone can put on a wish or a comment: plain emoji, then the guild's own emotes where it has them. */
export const WISH_EMOTES = ['up', 'down', 'plus', 'heart', 'laugh', 'eyes', 'hype', 'gg', 'money', 'cry'] as const;
export type WishEmote = (typeof WISH_EMOTES)[number];

/** One kind of reaction, and who put it there (in the order they did). */
export interface WishReaction {
  emote: WishEmote;
  by: { id: string; name: string }[];
}

export interface WishComment {
  id: string;
  by: { id: string; name: string };
  text: string;
  at: number;
  reactions: WishReaction[];
}

/** Something a member is after. */
export interface Wish {
  id: string;
  member: { id: string; name: string };
  item: string;
  /** Where it drops (or comes from), in their words. */
  where: string;
  /** Which of their characters it's for; empty for their main. */
  character: string;
  note: string;
  /** When they got it; null while they're still after it. */
  got: number | null;
  at: number;
  reactions: WishReaction[];
  comments: WishComment[];
}

export interface NewWish {
  requestId: string;
  item: string;
  where?: string;
  character?: string;
  note?: string;
}

export type WishEdit = Partial<Omit<NewWish, 'requestId'>> & { got?: boolean };
