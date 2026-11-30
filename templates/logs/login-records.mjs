// Example source schema: logins(id INTEGER PRIMARY KEY, account_id TEXT, received_at TEXT, result TEXT, source_ip TEXT).
// Give the assistant only the result of this function, with the account derived from its grant.
export function visibleLogins(db, account) {
  return db.prepare('SELECT received_at, result FROM logins WHERE account_id=? ORDER BY id DESC LIMIT 100').all(account)
    .map(({ received_at, result }) => ({
      receivedAt: typeof received_at === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(received_at) &&
        Number.isFinite(Date.parse(received_at)) ? new Date(received_at).toISOString() : null,
      result: ['ok','failed','blocked'].includes(result) ? result : 'unknown'
    }));
}

// Only a host administrator should call this. The preview intentionally contains no IP values.
export function redactConfirmed(db, account, ids, { apply = false } = {}) {
  if (!account || !Array.isArray(ids) || !ids.length || ids.length > 100 ||
      !ids.every(id => Number.isSafeInteger(id) && id > 0) || new Set(ids).size !== ids.length) {
    throw new TypeError('Supply a verified account and its confirmed event IDs.');
  }
  const find = db.prepare('SELECT id,received_at,result FROM logins WHERE account_id=? AND id=?');
  const clear = db.prepare('UPDATE logins SET source_ip=NULL WHERE account_id=? AND id=?');
  db.exec('BEGIN IMMEDIATE');
  try {
    const rows = ids.map(id => find.get(account,id));
    if (rows.some(row => !row)) throw new Error('A confirmed event did not match the account.');
    if (apply) for (const id of ids) clear.run(account,id);
    db.exec('COMMIT');
    return rows;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
