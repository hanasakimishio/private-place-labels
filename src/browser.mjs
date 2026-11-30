import { isPublicLabel, matchPlace, UNCERTAIN } from './match.mjs';

function validScope(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

export function createWebTransport(endpoint, scope, {
  origin = globalThis.location.origin,
  fetch: send = globalThis.fetch.bind(globalThis)
} = {}) {
  const url = new URL(endpoint, origin);
  if (url.origin !== origin || url.username || url.password || url.search || url.hash ||
      !validScope(scope)) throw new TypeError('Expected a same-origin endpoint and opaque account scope.');
  const base = url.href.replace(/\/$/, '');
  async function request(method, suffix = '', body) {
    const headers = { 'X-Place-Scope': scope };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await send(base + suffix, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store'
    });
    if (!response.ok) throw new Error('Place request failed (' + response.status + ').');
    return response.json();
  }
  return {
    read: () => request('GET'),
    ticket: async () => (await request('POST','/ticket')).ticket,
    publish: (label, ticket) => request('PUT','',{ label, ticket }),
    withdraw: () => request('DELETE')
  };
}

function currentPosition() {
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, {
    enableHighAccuracy: true, maximumAge: 0, timeout: 12_000
  }));
}

// Supply the opaque scope issued by your existing login and call dispose on logout.
// The only persisted values are consent and an outstanding withdrawal. Rules stay with the host.
export class PlaceSharing {
  #serial = 0;
  #closed = false;
  #inFlightWithdrawal = null;
  #localWithdrawal = null;
  #storage;
  #key;
  #io;
  #position;
  #visible;

  constructor({ scope, transport, storage = globalThis.localStorage, position = currentPosition,
    visible = () => globalThis.document.visibilityState === 'visible' }) {
    if (!validScope(scope)) throw new TypeError('Supply an opaque account scope.');
    this.#key = 'place-labels/v1/' + scope;
    this.#storage = storage;
    this.#io = transport;
    this.#position = position;
    this.#visible = visible;
  }

  #choice() {
    try { return this.#storage.getItem(this.#key); } catch { return null; }
  }
  get enabled() { return !this.#closed && !this.#localWithdrawal && this.#choice() === 'on'; }
  get withdrawalPending() { return !!this.#localWithdrawal || this.#choice()?.startsWith('withdraw/') === true; }

  async enable() {
    if (this.#closed) throw new Error('Account session ended.');
    const serial = ++this.#serial;
    await this.flushWithdrawal();
    if (this.#closed || serial !== this.#serial || this.withdrawalPending) return false;
    this.#storage.setItem(this.#key, 'on');
    return true;
  }

  async disable() {
    if (this.#closed) throw new Error('Account session ended.');
    ++this.#serial;
    const saved = this.#choice();
    this.#localWithdrawal ??= saved?.startsWith('withdraw/') ? saved : 'withdraw/' + crypto.randomUUID();
    try { this.#storage.setItem(this.#key, this.#localWithdrawal); } catch {
      // A full or blocked store must not prevent a live withdrawal.
    }
    await this.flushWithdrawal();
  }

  async flushWithdrawal() {
    if (this.#closed || !this.withdrawalPending) return;
    if (this.#inFlightWithdrawal) return this.#inFlightWithdrawal;
    const marker = this.#localWithdrawal ?? this.#choice();
    this.#inFlightWithdrawal = (async () => {
      await this.#io.withdraw();
      if (this.#closed) return;
      const saved = this.#choice();
      if (saved === marker || (this.#localWithdrawal === marker && saved === 'on')) this.#storage.removeItem(this.#key);
      if (this.#localWithdrawal === marker) this.#localWithdrawal = null;
    })();
    try { await this.#inFlightWithdrawal; } finally { this.#inFlightWithdrawal = null; }
  }

  async #send(makeLabel, requiresVisible) {
    if (!this.enabled) return false;
    const serial = ++this.#serial;
    const active = () => this.enabled && serial === this.#serial && (!requiresVisible || this.#visible());
    if (!active()) return false;
    const ticket = await this.#io.ticket();
    if (!active()) return false;
    const label = await makeLabel();
    if (!active()) return false;
    await this.#io.publish(label, ticket);
    return active();
  }

  shareManual(label) {
    if (!isPublicLabel(label)) throw new TypeError('Invalid public label.');
    return this.#send(() => label, false);
  }

  async refresh(places) {
    if (!this.enabled) { await this.flushWithdrawal(); return false; }
    if (!Array.isArray(places)) throw new TypeError('Expected local place rules.');
    if (!places.length) { await this.disable(); return false; }
    return this.#send(async () => {
      try { return matchPlace(places, await this.#position()); }
      catch { return UNCERTAIN; }
    }, true);
  }

  dispose() { this.#closed = true; ++this.#serial; }
}
