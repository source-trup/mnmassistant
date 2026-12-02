/** The slash commands, as Discord wants them. Registered by scripts/register-commands.ts. */

import { LIMITS } from '../../src/app/guild/shared/types.ts';

const SUB = 1;
const STRING = 3;
const INTEGER = 4;
const USER = 6;

const item = (required = true) => ({ type: STRING, name: 'item', description: 'Item name', required, autocomplete: true, max_length: LIMITS.item });
const quantity = (required = true) => ({ type: INTEGER, name: 'quantity', description: 'How many', required, min_value: 1, max_value: LIMITS.quantity });
const total = (required = true) => ({ type: STRING, name: 'total', description: 'Total price for all of them, such as 2g 35s', required, max_length: 40 });
const note = { type: STRING, name: 'note', description: 'Anything worth remembering', max_length: LIMITS.note };
const character = { type: STRING, name: 'character', description: 'Which character it was', max_length: LIMITS.person };
const other = (who: string) => ({ type: STRING, name: 'other', description: `Who ${who}`, max_length: LIMITS.person });
const member = { type: USER, name: 'member', description: "Someone else's (Captains and Council)" };
const sale = (description: string, required = true) => ({ type: STRING, name: 'sale', description, required, autocomplete: true, max_length: 100 });
const location = (name: string, description: string, required = true) => ({ type: STRING, name, description, required, autocomplete: true, max_length: LIMITS.person });
const count = (description: string, min = 1) => ({ type: INTEGER, name: 'count', description, required: true, min_value: min, max_value: LIMITS.quantity });
const player = { type: STRING, name: 'player', description: 'Their name', required: true, autocomplete: true, max_length: LIMITS.person };
const reason = { type: STRING, name: 'reason', description: 'Why, or who for', max_length: LIMITS.note };

const sub = (name: string, description: string, options: unknown[] = []) => ({ type: SUB, name, description, options });

/** Only in the server it's installed in (not in direct messages). */
const inServer = { type: 1, contexts: [0], integration_types: [0] };

export const COMMANDS = [
  {
    ...inServer,
    name: 'sale',
    description: 'Guild members’ sales and purchases',
    options: [
      sub('sold', 'Enter something you sold', [item(), quantity(), total(), other('bought it'), character, note, member]),
      sub('bought', 'Enter something you bought', [item(), quantity(), total(), other('sold it'), character, note, member]),
      sub('list', 'Recent sales and totals', [item(false), { ...member, description: 'Only this member’s' }]),
      sub('undo', 'Take back a sale you entered (your latest, unless you pick one)', [sale('Which one', false)]),
      sub('edit', 'Correct a sale (Captains and Council)', [sale('Which one'), item(false), quantity(false), total(false), other('the other person was'), character, note]),
      sub('remove', 'Remove a sale (Captains and Council)', [sale('Which one')]),
    ],
  },
  {
    ...inServer,
    name: 'bank',
    description: 'The guild bank',
    options: [
      sub('find', 'What the bank has, and where', [item(false)]),
      sub('history', 'What went in and out', [item(false)]),
      sub('add', 'Put items in (Captains and Council)', [item(), count('How many to add'), location('location', 'Where'), reason]),
      sub('remove', 'Take items out (Captains and Council)', [item(), count('How many to take out'), location('location', 'From where'), reason]),
      sub('move', 'Move items between locations (Captains and Council)', [item(), count('How many to move'), location('from', 'From'), location('to', 'To'), reason]),
      sub('set', 'Correct a count (Captains and Council)', [item(), count('How many there really are', 0), location('location', 'Where'), reason]),
      sub('newlocation', 'Add a location (Captains and Council)', [{ type: STRING, name: 'name', description: 'Its name', required: true, max_length: LIMITS.person }]),
    ],
  },
  {
    ...inServer,
    name: 'request',
    description: 'Ask for something from the guild bank',
    options: [item(), { ...count('How many (1 unless you say)'), required: false }, { ...note, description: 'Why, or who for' }],
  },
  {
    ...inServer,
    name: 'crafter',
    description: 'Who in the guild can make something',
    options: [{ type: STRING, name: 'what', description: 'An item, or a skill such as Smithing', required: true, autocomplete: true, max_length: LIMITS.item }],
  },
  {
    ...inServer,
    name: 'check',
    description: 'Is a player on the guild’s Naughty, Nice or Banned list?',
    options: [player],
  },
  {
    ...inServer,
    name: 'loot',
    description: 'The guild’s loot rolls',
    options: [sub('open', 'What’s being rolled for right now'), sub('choose', 'Won more than one item where you can only have one? Pick which')],
  },
];
