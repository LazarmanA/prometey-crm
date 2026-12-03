'use strict';
// UI regression: #reset links must work both on first load and in an already opened CRM tab.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'prometey-reset-links-'));
process.env.DB_FILE=path.join(temp,'db.sqlite');
process.env.DOCUMENTS_DIR=path.join(temp,'docs');
process.env.RECORDINGS_DIR=path.join(temp,'records');
process.env.NODE_ENV='test';
process.env.COOKIE_SECURE='false';
const server=require('../server');
const seed=require('../storage/data.demo.json');
const manager=seed.users.find(x=>x.role==='manager');
(async()=>{
 let browser;try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1250,height:850}});
  const errors=[];page.on('pageerror',err=>errors.push(err.message));
  await page.goto(origin+'/');
  await page.locator('#login-email').fill(seed.users.find(x=>x.role==='director').email);
  await page.locator('#login-pass').fill('director');
  await page.locator('#login-form button[type=submit]').click();
  await page.locator('.nav').waitFor();

  // An old server-provided URL must not override the browser's reachable origin.
  const link=await page.evaluate(()=>localResetUrl({url:'http://127.0.0.1:2/#reset=invalid',
    link:'#reset=ABCDEFGHIJKLMNOPQRSTUVWX'}));
  assert.equal(link,origin+'/#reset=ABCDEFGHIJKLMNOPQRSTUVWX');

  const reset=await page.evaluate(async userId=>{
   const r=await fetch('/api/admin/users/'+encodeURIComponent(userId)+'/reset-link',
    {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
   return {status:r.status,...await r.json()};
  },manager.id);
  assert.equal(reset.status,201);
  assert.match(reset.link,/^#reset=[A-Za-z0-9_-]{16,64}$/);

  // The key regression: hash-only navigation does not reload the document.
  await page.evaluate(fragment=>{location.hash=fragment},reset.link);
  await page.locator('#fg-form #ob-pass').waitFor();
  assert.match(await page.locator('h2').innerText(),/Новый пароль/);
  await page.locator('#ob-pass').fill('New-Manager-2026!!');
  await page.locator('#fg-form button[type=submit]').click();
  await page.waitForFunction(()=>!location.hash.includes('reset='));
  const check=await page.evaluate(async()=>{
   await fetch('/api/logout',{method:'POST'});
   const old=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'manager@prometey.local',password:'manager'})});
   const fresh=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'manager@prometey.local',password:'New-Manager-2026!!'})});
   return {old:old.status,fresh:fresh.status};
  });
  assert.equal(check.old,401);assert.equal(check.fresh,200);
  assert.deepEqual(errors,[]);
  console.log('PASS recovery links: browser origin, hashchange routing, password reset and old password invalidation');
 }catch(e){console.error(e);process.exitCode=1}
 finally{await browser?.close();server.close();fs.rmSync(temp,{recursive:true,force:true})}
})();
