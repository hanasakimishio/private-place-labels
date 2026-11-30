import { chromium, webkit, devices } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { createPlaceHandler } from '../../server/handler.mjs';

// Every request is served in memory. The mock geolocation belongs to the browser context.
const origin = 'https://app.example.invalid';
const assets = new Map(await Promise.all(['src/browser.mjs','src/match.mjs','templates/media/upload.mjs'].map(async name =>
  ['/'+name, await readFile(new URL('../../'+name,import.meta.url),'utf8')])));
for (const [name,engine,device,executablePath] of [
  ['Chromium',chromium,'Pixel 7',process.env.CHROMIUM_EXECUTABLE],
  ['WebKit',webkit,'iPhone 13',process.env.WEBKIT_EXECUTABLE]
]) {
  const browser = await engine.launch({ headless:true, ...(executablePath ? {executablePath} : {}) });
  const db = new DatabaseSync(':memory:');
  try {
    const writes = [];
    const api = createPlaceHandler({ db, origin, authenticate:() => ({
      accountId:'browser-test',access:'owner',credential:'cookie',browserScope:'fixture-browser'
    })});
    const context = await browser.newContext({ ...devices[device], serviceWorkers:'block', geolocation:{latitude:0,longitude:0,accuracy:4} });
    await context.grantPermissions(['geolocation'],{origin});
    await context.route('**/*', async route => {
      const req=route.request(),url=new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (url.protocol === 'blob:') return route.continue();
      if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Local integration test</title>'});
      if (assets.has(url.pathname)) return route.fulfill({contentType:'text/javascript',body:assets.get(url.pathname)});
      if (url.pathname.startsWith('/place-labels')) {
        const incoming=new Request(url,{method:req.method(),headers:await req.allHeaders(),body:req.postData()??undefined});
        if(req.method()==='PUT') writes.push(await incoming.clone().json());
        const response=await api(incoming);
        return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
      }
      return route.abort();
    });
    const page=await context.newPage();await page.goto(origin);
    const result=await page.evaluate(async () => {
      const { PlaceSharing,createWebTransport }=await import('/src/browser.mjs');
      const { makeShareCopy }=await import('/templates/media/upload.mjs');
      const scope='fixture-browser',transport=createWebTransport('/place-labels',scope);
      const sharing=new PlaceSharing({scope,transport});
      const off=await sharing.shareManual('Cafe');
      await sharing.enable();await sharing.shareManual('Cafe');
      const rules=[{name:'private note',latitude:0,longitude:0,radius:200,label:'在看展'}];
      const mock=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject));
      const age=Date.now()-mock.timestamp;
      const expectedFromBrowser=age>=0&&age<=60000?'在看展':'位置待确认';
      await sharing.refresh(rules);
      const browserResult=(await transport.read()).label;
      // Some WebKit automation builds give the simulated position a timestamp in the future.
      // Exercise the actual browser result above AND a known fresh fixture through the same client below.
      const fresh=new PlaceSharing({scope,transport,position:async()=>({coords:mock.coords,timestamp:Date.now()})});
      await fresh.refresh(rules);
      const visible=(await transport.read()).label;
      fresh.dispose();
      await sharing.disable();const withdrawn=(await transport.read()).status;
      const canvas=document.createElement('canvas');canvas.width=canvas.height=16;
      canvas.getContext('2d').fillRect(0,0,16,16);
      const original=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg'));
      const raw=new Uint8Array(await original.arrayBuffer()),text=new TextEncoder().encode('SYNTHETIC-PRIVATE-COMMENT');
      const comment=new Uint8Array([255,254,0,text.length+2,...text]);
      const copy=await makeShareCopy(new File([raw.subarray(0,2),comment,raw.subarray(2)],'original-name.jpg',{type:'image/jpeg'}));
      const leftover=new TextDecoder().decode(await copy.arrayBuffer()).includes('SYNTHETIC-PRIVATE-COMMENT');
      return {off,clockHandled:browserResult===expectedFromBrowser,visible,withdrawn,file:copy.name,mtime:copy.lastModified,leftover};
    });
    assert.deepEqual(result,{off:false,clockHandled:true,visible:'在看展',withdrawn:'empty',file:'photo.jpg',mtime:0,leftover:false});
    assert.deepEqual(writes.map(value=>Object.keys(value).sort()),[['label','ticket'],['label','ticket'],['label','ticket']]);
    console.log(name + ' passed manual sharing, permissioned foreground matching, withdrawal and local JPEG export.');
  } finally { db.close(); await browser.close(); }
}
