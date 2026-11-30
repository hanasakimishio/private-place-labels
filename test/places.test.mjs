import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPlaceHandler } from '../server/handler.mjs';
import { PlaceSharing, createWebTransport } from '../src/browser.mjs';
import { matchPlace, isPublicLabel, OUTSIDE, UNCERTAIN } from '../src/match.mjs';

const origin = 'https://app.example.invalid';
const scope = 'fixture-scope-A';
const rule = label => ({ name:'private test note', latitude:0, longitude:0, radius:100, label });
const fix = (longitude = 0, accuracy = 5, timestamp = 1000) => ({ coords:{ latitude:0, longitude, accuracy }, timestamp });

function site(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let clock = 1_000_000;
  const identities = {
    a: {accountId:'a',access:'owner',credential:'token'},
    b: {accountId:'b',access:'owner',credential:'token'},
    reader: {accountId:'a',access:'reader',credential:'token'},
    session: {accountId:'a',access:'owner',credential:'cookie',browserScope:scope}
  };
  const handle = createPlaceHandler({ db, origin, now:() => clock,
    authenticate: request => identities[request.headers.get('x-test-login')] });
  const call = (actor, method = 'GET', suffix = '', body, extra = {}) => handle(new Request(origin + '/place-labels' + suffix, {
    method, headers:{'x-test-login':actor, 'content-type':'application/json', ...extra},
    body:body === undefined ? undefined : JSON.stringify(body)
  }));
  const ticket = async (actor = 'a') => (await (await call(actor,'POST','/ticket')).json()).ticket;
  const put = (actor, label, ticket, extra={}) => call(actor,'PUT','',{label,ticket,...extra});
  return {call,ticket,put,handle,advance(ms){clock+=ms;}};
}

test('local matching respects error circles, sample age, overlap and distinct private names', () => {
  const sites=[rule('在看展'), {...rule('在看展'),name:'another private note'}];
  assert.equal(matchPlace(sites,fix(),1000),'在看展');
  assert.equal(matchPlace(sites,fix(1),1000),OUTSIDE);
  assert.equal(matchPlace(sites,fix(0.0009),1000),UNCERTAIN);
  assert.equal(matchPlace([...sites,rule('Library')],fix(),1000),UNCERTAIN);
  for (const sample of [fix(0,151),fix(0,-1),fix(0,5,1001),fix(0,5,-60_000),fix(NaN),null]) {
    assert.equal(matchPlace(sites,sample,1000),UNCERTAIN);
  }
  assert.equal(matchPlace([],fix(),1000),UNCERTAIN);
  for (const label of ['',OUTSIDE,'位置未更新','0.000,0.000','a\\nb','x'.repeat(33)]) assert.equal(isPublicLabel(label),false);
});

test('server reads and writes belong to the verified account; reader grants cannot mutate', async t => {
  const s=site(t);
  assert.equal((await s.call('missing')).status,401);
  const data=await s.ticket();
  assert.equal((await s.put('b','Library',data)).status,409);
  assert.equal((await s.put('reader','Library',data)).status,403);
  assert.equal((await s.put('a','Library',data,{latitude:0})).status,400);
  assert.equal((await s.put('a','Library',data,{accountId:'b'})).status,400);
  assert.equal((await s.put('a','Library',data)).status,200);
  assert.equal((await s.put('a','Library',data)).status,409);
  const response=await s.call('reader');
  assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  assert.deepEqual(await response.json(),{status:'shared',label:'Library',updatedAt:new Date(1_000_000).toISOString()});
  assert.deepEqual(await (await s.call('b')).json(),{status:'empty',label:null});
});

test('tickets, withdrawal, replacement and expiry preserve ordering; reads mask old labels after six hours', async t => {
  const s=site(t);
  const earlier=await s.ticket(), newer=await s.ticket();
  assert.equal((await s.put('a','Cafe',earlier)).status,409);
  assert.equal((await s.call('a','DELETE')).status,200);
  assert.equal((await s.put('a','Cafe',newer)).status,409);
  const timedOut=await s.ticket();s.advance(120_001);
  assert.equal((await s.put('a','Cafe',timedOut)).status,409);
  assert.equal((await s.put('a','Workshop',await s.ticket())).status,200);
  s.advance(6*3_600_000);
  const stale=await (await s.call('a')).json();
  assert.equal(stale.status,'stale');assert.equal(stale.label,null);
  await s.call('a','DELETE');assert.deepEqual(await (await s.call('a')).json(),{status:'empty',label:null});
});

test('stale tabs, cross-origin cookie writes and query-string account selection are rejected', async t => {
  const s=site(t);
  assert.equal((await s.call('session','POST','/ticket',undefined,{'x-place-scope':scope})).status,403);
  assert.equal((await s.call('session','POST','/ticket',undefined,{origin:'https://other.example.invalid','x-place-scope':scope})).status,403);
  assert.equal((await s.call('session','DELETE','',undefined,{origin,'x-place-scope':'fixture-scope-B'})).status,403);
  assert.equal((await s.call('session','POST','/ticket',undefined,{origin,'x-place-scope':scope})).status,200);
  assert.equal((await s.call('a','GET','?account=b')).status,400);
  assert.equal((await s.call('a','POST','/ticket',{})).status,405);
});

function memoryStorage() {
  const values=new Map();
  return {values, getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
}
test('embedded browser client transmits only a label and ticket; manual mode needs no location', async t => {
  const s=site(t), storage=memoryStorage(), bodies=[];
  const transport=createWebTransport('/place-labels',scope,{origin,fetch:async (url,init)=>{
    assert.equal(init.cache,'no-store');assert.equal(init.redirect,'error');
    if(init.body)bodies.push(JSON.parse(init.body));
    return s.handle(new Request(url,{...init,headers:{...init.headers,origin,'x-test-login':'session'}}));
  }});
  const c=new PlaceSharing({scope,transport,storage,visible:()=>true,position:async()=>{throw Error('denied');}});
  assert.equal(await c.shareManual('Museum'),false);
  await c.enable();assert.equal(await c.shareManual('Museum'),true);
  assert.equal((await transport.read()).label,'Museum');
  await c.refresh([rule('Cafe')]);assert.equal((await transport.read()).label,UNCERTAIN);
  assert.deepEqual(bodies.map(Object.keys),[['label','ticket'],['label','ticket']]);
  assert.deepEqual([...storage.values.values()],['on']);await c.disable();assert.equal((await transport.read()).status,'empty');
  assert.throws(()=>createWebTransport('https://other.example.invalid',scope,{origin}),/same-origin/);
  for (const missingScope of [undefined, 123456789]) {
    assert.throws(()=>createWebTransport('/place-labels',missingScope,{origin}),/scope/);
    assert.throws(()=>new PlaceSharing({scope:missingScope,transport,storage}),/scope/);
  }
});
test('offline withdrawal survives reopening without queuing a fix, and a late location callback cannot republish', async () => {
  const storage=memoryStorage(), sent=[];let offline=false, resolveFix, started;
  const waiting=new Promise(resolve=>{started=resolve;});
  const transport={ticket:async()=>'test',publish:async s=>{sent.push(s);},withdraw:async()=>{if(offline)throw Error('offline');}};
  const args={scope,storage,transport,visible:()=>true,position:()=>new Promise(resolve=>{resolveFix=resolve;started();})};
  const c=new PlaceSharing(args);await c.enable();
  const earlier=c.refresh([rule('Home')]);await waiting;offline=true;
  await assert.rejects(c.disable());resolveFix(fix(0,3,Date.now()));assert.equal(await earlier,false);
  assert.deepEqual(sent,[]);const [saved]=storage.values.values();assert.match(saved,/^withdraw\//);
  c.dispose();const reopened=new PlaceSharing(args);await assert.rejects(reopened.enable());
  offline=false;await reopened.flushWithdrawal();assert.equal(reopened.enabled,false);assert.equal(storage.values.size,0);
});
test('a hidden document skips automatic location and denied or unsupported geolocation keeps manual sharing available', async () => {
  let called=0;const storage=memoryStorage(), sent=[];
  const transport={ticket:async()=>{called++;return 'fixture';},publish:async s=>sent.push(s),withdraw:async()=>{}};
  const client=new PlaceSharing({scope,storage,transport,visible:()=>false,position:()=>assert.fail()});
  await client.enable();assert.equal(await client.refresh([rule('Museum')]),false);assert.equal(called,0);
  await client.shareManual('Museum');assert.deepEqual(sent,['Museum']);
});

test('storage failing during opt-out cannot prevent an immediate server withdrawal', async () => {
  const storage=memoryStorage();let withdrawals=0;
  const c=new PlaceSharing({scope,storage,transport:{withdraw:async()=>{withdrawals++;}},visible:()=>true});
  await c.enable();
  storage.setItem=()=>{throw Error('storage full');};
  await c.disable();
  assert.equal(withdrawals,1);assert.equal(c.enabled,false);
});
