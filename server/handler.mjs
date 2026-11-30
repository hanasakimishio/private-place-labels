import { createHash, randomBytes } from 'node:crypto';
import { isReportLabel } from '../src/match.mjs';

const TICKET_LIFETIME = 2 * 60_000;
const LABEL_LIFETIME = 6 * 60 * 60_000;
const digest = value => createHash('sha256').update(value).digest('hex');
const reply = (status, data) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
});

async function emptyBody(request) {
  if (!request.body) return true;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value.length) { await reader.cancel(); return false; }
    }
  } finally { reader.releaseLock(); }
}

async function smallJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 512) { await reader.cancel(); return null; }
      parts.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch { return null; } finally { reader.releaseLock(); }
}

// db is a node:sqlite DatabaseSync. authenticate must return the verified account that owns the
// state plus access ('owner' or 'reader') and credential ('cookie' or 'token'), or null.
export function createPlaceHandler({ db, authenticate, origin, path = '/place-labels', now = Date.now }) {
  if (typeof authenticate !== 'function' || new URL(origin).origin !== origin ||
      !/^\/[A-Za-z0-9/_-]+$/.test(path) || path.includes('//') || path.endsWith('/')) {
    throw new TypeError('Supply the canonical origin, mount path and authentication callback.');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS place_labels (
    account_id TEXT PRIMARY KEY NOT NULL, label TEXT, received_ms INTEGER,
    ticket_hash TEXT, ticket_ms INTEGER
  )`);
  const issue = db.prepare(`INSERT INTO place_labels(account_id,ticket_hash,ticket_ms) VALUES(?,?,?)
    ON CONFLICT(account_id) DO UPDATE SET ticket_hash=excluded.ticket_hash,ticket_ms=excluded.ticket_ms`);
  const commit = db.prepare(`UPDATE place_labels SET label=?,received_ms=?,ticket_hash=NULL,ticket_ms=NULL
    WHERE account_id=? AND ticket_hash=? AND ticket_ms BETWEEN ? AND ?`);
  const remove = db.prepare('DELETE FROM place_labels WHERE account_id=?');
  const read = db.prepare('SELECT label,received_ms FROM place_labels WHERE account_id=?');

  return async function handle(request) {
    const url = new URL(request.url);
    const ticketPath = path + '/ticket';
    if (url.pathname !== path && url.pathname !== ticketPath) return reply(404, { error: 'not_found' });
    if (url.search) return reply(400, { error: 'unexpected_query' });
    const identity = await authenticate(request);
    if (!identity || typeof identity.accountId !== 'string' || !identity.accountId ||
        !['owner','reader'].includes(identity.access) || !['cookie','token'].includes(identity.credential)) {
      return reply(401, { error: 'unauthorized' });
    }
    const account = identity.accountId;
    // An old tab must never reapply its consent or withdrawal after a switch to a different login.
    if (identity.credential === 'cookie' && (typeof identity.browserScope !== 'string' ||
        !/^[A-Za-z0-9_-]{8,128}$/.test(identity.browserScope) ||
        request.headers.get('x-place-scope') !== identity.browserScope)) return reply(403, { error: 'wrong_account' });
    const method = request.method;
    const clock = now();
    if (method === 'GET' && url.pathname === path) {
      const row = read.get(account);
      if (row?.label == null) return reply(200, { status: 'empty', label: null });
      const updatedAt = new Date(row.received_ms).toISOString();
      if (clock - row.received_ms >= LABEL_LIFETIME) return reply(200, { status: 'stale', label: null, updatedAt });
      return reply(200, { status: 'shared', label: row.label, updatedAt });
    }
    if (identity.access !== 'owner') return reply(403, { error: 'read_only' });
    const source = request.headers.get('origin');
    if ((source !== null && source !== origin) || (identity.credential === 'cookie' && source !== origin) ||
        request.headers.get('sec-fetch-site') === 'cross-site') return reply(403, { error: 'wrong_origin' });
    if (method === 'POST' && url.pathname === ticketPath && await emptyBody(request)) {
      const ticket = randomBytes(32).toString('base64url');
      issue.run(account, digest(ticket), clock);
      return reply(200, { ticket });
    }
    if (method === 'DELETE' && url.pathname === path && await emptyBody(request)) {
      // Deleting the account row also revokes every outstanding ticket. An old PUT cannot insert a row.
      remove.run(account);
      return reply(200, { status: 'empty', label: null });
    }
    if (method !== 'PUT' || url.pathname !== path) return reply(405, { error: 'method_or_body' });
    const body = await smallJson(request);
    if (!body || Object.keys(body).length !== 2 || !Object.hasOwn(body, 'label') ||
        !Object.hasOwn(body, 'ticket') || !isReportLabel(body.label) ||
        typeof body.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.ticket)) {
      return reply(400, { error: 'invalid_report' });
    }
    const received = now();
    const changed = commit.run(body.label, received, account, digest(body.ticket), received - TICKET_LIFETIME, received);
    if (!changed.changes) return reply(409, { error: 'expired_or_replaced' });
    return reply(200, { status: 'shared', label: body.label, updatedAt: new Date(received).toISOString() });
  };
}
