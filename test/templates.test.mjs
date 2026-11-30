import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPrivateEntry } from '../templates/privacy-entry/entry.mjs';
import { acceptsRelayObservation } from '../templates/privacy-entry/source-check.mjs';
import { clockResponse, createDisplayClock, displayTime } from '../templates/clock/server-time.mjs';
import { projectHealth, privatePushMessage } from '../templates/health/projection.mjs';
import { redactConfirmed, visibleLogins } from '../templates/logs/login-records.mjs';
import { makeShareCopy } from '../templates/media/upload.mjs';

test('display follows server receipt, uses configured time zone and supports daylight saving', async () => {
  let elapsed=10;
  const clock=createDisplayClock(async ()=>(await clockResponse(()=>Date.UTC(2000,5,1))).json(),()=>elapsed);
  assert.equal(clock.instant(),null);await clock.sync();elapsed+=3000;assert.equal(clock.instant(),'2000-06-01T00:00:03.000Z');
  assert.notEqual(displayTime(clock.instant(),'UTC'),displayTime(clock.instant(),'America/New_York'));
  assert.throws(()=>displayTime('2000-01-01T12:00:00','UTC'));
});
test('log preview is scoped, apply is atomic, assistant projection has only two fields', () => {
  const db=new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE logins(id INTEGER PRIMARY KEY, account_id TEXT, received_at TEXT, result TEXT, source_ip TEXT)");
    const insert=db.prepare('INSERT INTO logins VALUES(?,?,?,?,?)');
    insert.run(1,'A','sample time','ok','synthetic-source');insert.run(2,'B','sample time','ok','synthetic-source');
    assert.deepEqual(Object.keys(redactConfirmed(db,'A',[1])[0]),['id','received_at','result']);
    assert.throws(()=>redactConfirmed(db,'A',[1,2],{apply:true}));assert.equal(db.prepare('SELECT source_ip FROM logins WHERE id=1').get().source_ip,'synthetic-source');
    redactConfirmed(db,'A',[1],{apply:true});assert.equal(db.prepare('SELECT source_ip FROM logins WHERE id=1').get().source_ip,null);
    assert.deepEqual(visibleLogins(db,'A'),[{receivedAt:null,result:'ok'}]);
  } finally { db.close(); }
});
test('entry verifies the path before forwarding, rebuilds headers and refuses origin redirects', async () => {
  const publicOrigin='https://entry.example.invalid',fixedOrigin='https://origin.example.invalid';
  let verified=false, routed=0, redirect=false;
  const handler=createPrivateEntry({publicOrigin,fixedOrigin,routes:['POST /place-labels/ticket'],originToken:'synthetic-relay',
    enrolled:()=>({userToken:'synthetic-user-grant',credential:'cookie',browserScope:'fixture-scope-A'}),
    verifyPath:async()=>verified,send:async r=>{
      routed++;assert.equal(new URL(r.url).origin,fixedOrigin);
      assert.deepEqual([...r.headers.keys()],['authorization','x-entry-authorization']);
      return redirect?Response.redirect('https://other.example.invalid'):new Response('ok');
    }});
  const req=()=>new Request(publicOrigin+'/place-labels/ticket',{method:'POST',headers:{
    origin:publicOrigin,'x-place-scope':'fixture-scope-A','x-forwarded-for':'synthetic-source','cookie':'synthetic'
  }});
  assert.equal((await handler(req())).status,503);assert.equal(routed,0);
  verified=true;assert.equal((await handler(req())).status,200);redirect=true;assert.equal((await handler(req())).status,502);
  assert.equal((await handler(new Request(publicOrigin+'/other'))).status,404);
});
test('health projection retains actual sleep instants and distinguishes metrics while dropping source and zone metadata', () => {
  const permitted=new Set(['sleep_stage','hrv_rmssd']);
  assert.equal(projectHealth({type:'steps',value:0},permitted),null);
  const sample=projectHealth({type:'sleep_stage',stage:'deep',start:'2000-01-01T22:00:00+02:00',end:'2000-01-01T22:10:00+02:00',
    sourceApp:'private test',device:'fixture',zoneOffset:'private'},permitted);
  assert.deepEqual(sample,{type:'sleep_stage',stage:'deep',start:'2000-01-01T20:00:00.000Z',end:'2000-01-01T20:10:00.000Z'});
  assert.equal(projectHealth({type:'hrv_sdnn'},permitted),null);
  assert.throws(()=>projectHealth({type:'hrv_rmssd',value:5,unit:'bpm',at:sample.start},permitted));
  assert.deepEqual(privatePushMessage(),{title:'新消息',body:'打开应用查看。'});
});
test('unrecognized attachments never fall through to the original file', async () => {
  await assert.rejects(makeShareCopy(new File(['synthetic'],'photo.jpg',{type:'image/jpeg'})),/No cleaner/);
  const mp4=new Uint8Array([0,0,0,20,102,116,121,112,105,115,111,109,0,0,0,0,109,112,52,50]);
  const file=new File([mp4],'sample.mp4',{type:'video/mp4'});
  await assert.rejects(makeShareCopy(file),/No cleaner/);
  await assert.rejects(makeShareCopy(file,{movie:async f=>f}),/No clean video/);
});

test('source observation fails closed when an extra forwarded source appears', () => {
  const peers=new Set(['fixture-peer']), values=new Set(['fixture-relay']);
  const observation={authenticated:true,peer:'fixture-peer',forwardedValues:['fixture-relay']};
  assert.equal(acceptsRelayObservation(observation,peers,values),true);
  assert.equal(acceptsRelayObservation({...observation,forwardedValues:['fixture-relay','unapproved-source']},peers,values),false);
  assert.equal(acceptsRelayObservation({...observation,authenticated:false},peers,values),false);
});
