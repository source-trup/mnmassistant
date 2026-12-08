/**
 * How a guild's panels and menu look. The look applies only to them: the rest of the app keeps the theme you picked.
 *
 * To add a guild's own: put its pictures in public/guild/<name>/ and add an entry to STYLES under its id on the guild
 * server. Everything but the colors is optional, and a guild without an entry simply uses your theme.
 */

/** What a picture is for. A guild without one for a panel uses its crest. */
export type GuildArt = 'crest' | 'sales' | 'bank' | 'timers' | 'crafting' | 'requests' | 'notes' | 'players' | 'loot' | 'links' | 'applications' | 'apply' | 'wishlists';

/** The base colors (the same ones a theme sets); every other color is worked out from these in styles.scss. */
export interface GuildColors {
  bg: string;
  surface: string;
  text: string;
  /** Titles. */
  bone: string;
  muted: string;
  /** Buttons, links and whatever is switched on. */
  accent: string;
  /** The panel's edge. */
  edge: string;
  /** Prices and counts. */
  gold: string;
}

export interface GuildPicture {
  /** Shown at rest, and always for people who prefer less motion. */
  still: string;
  /** Shown while you're using the panel. */
  moving?: string;
}

export interface GuildStyle {
  colors: GuildColors;
  /** What the guild calls the rank its leaders' notes are for. */
  leaders?: string;
  /** Who approves naughty and nice entries, as it reads in a sentence. */
  reviewers?: string;
  art?: Partial<Record<GuildArt, GuildPicture>> & { crest: GuildPicture };
  /** The browser tab's icon on the guild's site: a small square PNG (64px is plenty). */
  icon?: string;
  /** Little reactions for the loot rolls. Each one missing is an emoji instead (REACTION_EMOJI). */
  reactions?: Partial<Record<GuildReaction, GuildPicture>>;
}

/**
 * What a reaction is for. hype: a great roll. oops: a terrible one. party: it's over. close: lost by 1. sad: rolled
 * plenty, won nothing. lucky: the best rolls on average. gg: a winner. pass: gave it up. wanted: the most rolled-for.
 */
export type GuildReaction = 'hype' | 'oops' | 'party' | 'close' | 'sad' | 'lucky' | 'gg' | 'pass' | 'wanted';

export const REACTION_EMOJI: Record<GuildReaction, string> = { hype: '🔥', oops: '😂', party: '🎉', close: '😤', sad: '😢', lucky: '😏', gg: '🤝', pass: '🫡', wanted: '💰' };

/** The guild's Discord emote as it is (its full size), and its first frame. */
const picture = (path: string): GuildPicture => ({ still: `guild/${path}-still.webp`, moving: `guild/${path}.gif` });

/** Darkness: blackened steel, with the crimson of the knight's blade and the cyan of his eyes. */
const DARKNESS: GuildStyle = {
  colors: {
    bg: '#06070a',
    surface: '#13151c',
    text: '#dbe1e9',
    bone: '#f2f6fa',
    muted: '#8f99a8',
    accent: '#3fd8e4',
    edge: '#e0364a',
    gold: '#e9c063',
  },
  leaders: 'Council',
  reviewers: 'a Captain or Council member',
  icon: 'guild/darkness/knight-icon.png',
  art: {
    crest: picture('darkness/knight'),
    sales: picture('darkness/mug'),
    bank: picture('darkness/gold'),
    crafting: picture('darkness/craft'),
    requests: picture('darkness/wave'),
    notes: picture('darkness/phone'),
    players: picture('darkness/request'),
    loot: picture('darkness/monkas'),
    links: picture('darkness/sign_hi'),
    applications: picture('darkness/raid'),
    apply: picture('darkness/love'),
    wishlists: picture('darkness/react/money'),
  },
  reactions: {
    hype: picture('darkness/react/hype'),
    oops: picture('darkness/react/kekw'),
    party: picture('darkness/react/party'),
    close: picture('darkness/react/sign_rage'),
    sad: picture('darkness/react/cry'),
    lucky: picture('darkness/react/smug'),
    gg: picture('darkness/react/sign_gg'),
    pass: picture('darkness/react/copium'),
    wanted: picture('darkness/react/money'),
  },
};

const STYLES: Record<string, GuildStyle> = {
  darkness: DARKNESS,
  // The made-up guild for trying things locally.
  demo: DARKNESS,
};

export function guildStyleOf(guildId: string): GuildStyle | null {
  return Object.hasOwn(STYLES, guildId) ? STYLES[guildId] : null;
}

export function guildPicture(style: GuildStyle | null, art: GuildArt): GuildPicture | null {
  return style?.art?.[art] ?? style?.art?.crest ?? null;
}

/** The colors as the CSS variables a theme uses. */
export function guildVars(style: GuildStyle | null): Record<string, string> | null {
  if (!style) return null;
  const c = style.colors;
  return {
    '--bg': c.bg,
    '--bg-center': c.surface,
    '--surface': c.surface,
    '--text': c.text,
    '--bone': c.bone,
    '--muted': c.muted,
    '--spirit': c.accent,
    '--accent-2': c.edge,
    '--named': c.gold,
  };
}
