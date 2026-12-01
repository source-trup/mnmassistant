-- How long things have been in the bank is for the leaders to see: whoever has the leaders' notes. The times themselves need
-- nothing new: they're in the history (src/bank-times.ts).
INSERT OR IGNORE INTO guild_permissions (guild_id, role_id, permission)
SELECT guild_id, role_id, 'bank.times' FROM guild_permissions WHERE permission = 'notes.leaders';
