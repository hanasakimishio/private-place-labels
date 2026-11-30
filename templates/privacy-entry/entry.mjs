// Mount behind your own trusted relay. The deployment supplies both enrollment and a live path check.
// Private data is held at the edge until the check succeeds; this helper never chooses a destination from user input.
export function createPrivateEntry({ publicOrigin, fixedOrigin, routes, enrolled, verifyPath, originToken, send }) {
  const target = new URL(fixedOrigin);
  const entry = new URL(publicOrigin);
  if (target.protocol !== 'https:' || target.origin !== fixedOrigin || entry.protocol !== 'https:' ||
      entry.origin !== publicOrigin || entry.origin === target.origin || !originToken ||
      !Array.isArray(routes) || !routes.length || typeof verifyPath !== 'function' || typeof enrolled !== 'function' ||
      typeof send !== 'function') {
    throw new TypeError('Configure a fixed HTTPS origin, allowed routes, enrollment and origin verification.');
  }
  const permitted = new Set(routes);
  const reject = status => new Response(null,{ status, headers:{ 'Cache-Control':'no-store' } });
  return async request => {
    const inbound = new URL(request.url);
    if (inbound.origin !== publicOrigin || inbound.search || !permitted.has(request.method + ' ' + inbound.pathname)) return reject(404);
    const grant = await enrolled(request);
    if (!grant || !['cookie','token'].includes(grant.credential) || typeof grant.userToken !== 'string' || !grant.userToken) return reject(403);
    if (grant.credential === 'cookie' && (request.headers.get('x-place-scope') !== grant.browserScope ||
        !grant.browserScope || (request.method !== 'GET' && request.headers.get('origin') !== publicOrigin))) return reject(403);
    if (request.headers.get('sec-fetch-site') === 'cross-site') return reject(403);
    try { if (!await verifyPath(request, { send, fixedOrigin })) return reject(503); } catch { return reject(503); }
    const url = new URL(fixedOrigin);
    url.pathname = inbound.pathname;
    // Authenticate the relay and the end user separately. The origin must verify both.
    const headers = new Headers({ 'X-Entry-Authorization':'Bearer ' + originToken, Authorization:'Bearer ' + grant.userToken });
    for (const key of ['accept','content-type']) if (request.headers.has(key)) headers.set(key,request.headers.get(key));
    const init = { method:request.method, headers, redirect:'manual', cache:'no-store' };
    if (request.body) { init.body = request.body; init.duplex = 'half'; }
    const response = await send(new Request(url,init));
    if (response.status >= 300 && response.status < 400) return reject(502);
    // Only public response headers cross the boundary. Never forward upstream cookies or redirects by default.
    const resultHeaders = new Headers({ 'Cache-Control':'private, no-store' });
    if (response.headers.has('content-type')) resultHeaders.set('Content-Type',response.headers.get('content-type'));
    return new Response(response.body,{ status:response.status, headers:resultHeaders });
  };
}
