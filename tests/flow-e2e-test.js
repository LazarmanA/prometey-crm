'use strict';
// Сквозной путь, как у людей: лид с Авито → менеджер берёт → «Победа → сделка» (реквизиты на месте) → договор-счёт PDF → смены → бухгалтер: «Сделать УПД» → PDF и XML.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'prometey-flow-'));
process.env.DB_FILE=path.join(temp,'db.sqlite');process.env.DOCUMENTS_DIR=path.join(temp,'documents');process.env.UPLOADS_DIR=path.join(temp,'up');
try{process.env.PROMETEY_CHROMIUM=process.env.PROMETEY_CHROMIUM||chromium.executablePath()}catch{}
const SHOTS=process.env.SHOTS;let checks=0;const ok=(c,l)=>{assert.ok(c,l);checks++;console.log('PASS',l)};
const server=require('../server');
(async()=>{let browser;try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const req=async(tok,p,method='GET',body)=>{const r=await fetch(base+p,{method,headers:{authorization:'Bearer '+tok,'content-type':'application/json'},body:body&&JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>null)}};
 const login=async(e,p)=>{const t=(await req('','/api/login','POST',{email:e,password:p})).body.token;const pv=(await req(t,'/api/privacy')).body;if(pv.required)await req(t,'/api/privacy/accept','POST',{agree:true,version:pv.version});return t};
 const D=await login('director@prometey.local','director');
 // заявка пришла с Авито: ответственный не назначен
 const lead=(await req(D,'/api/leads','POST',{name:'Сергей (Авито)',phone:'+7 916 555-12-34',source:'avito',ownerId:'',note:'Объявление: Аренда экскаватора-погрузчика JCB 3CX · 2 500 ₽/час'})).body;
 browser=await chromium.launch({args:['--no-sandbox']});
 const mk=async(email,pass)=>{const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:1500,height:950},acceptDownloads:true});page.setDefaultTimeout(20000);page.errors=[];page.on('pageerror',e=>{page.errors.push(e.message);console.log('PAGEERR',e.message)});
  await page.addInitScript(()=>{try{localStorage.setItem('prometey_intro_seen','1')}catch{}});await page.goto(base);await page.locator('#login-email').fill(email);await page.locator('#login-pass').fill(pass);await page.getByRole('button',{name:'Войти',exact:true}).click();await page.locator('.nav, #consent-agree').first().waitFor();
  if(await page.locator('#consent-agree').count()){await page.locator('#consent-agree').check();await page.locator('#consent-ok').click()}await page.locator('.nav').waitFor();return page};
 // ---- менеджер ----
 const m=await mk('manager@prometey.local','manager');
 await m.locator('.nav [data-page="leads"]').click();await m.locator('.ld-tabs').waitFor();ok(/Не обработан\s*1/.test(await m.locator('.ld-tabs').innerText()),'manager sees the new Avito lead (no responsible yet)');
 await m.locator('.ld-open').first().click();await m.locator('.ld-feed').waitFor();ok((await m.locator('#ld-note').inputValue()).includes('JCB 3CX'),'lead card: request text on top');
 await m.locator('[data-lda="take"]').click();await m.waitForFunction(()=>/В работе/.test(document.querySelector('.ld-card-head')?.innerText||''));ok(await m.locator('[data-lda="take"]').count()===0,'«Взять в работу»: card refreshed, status «В работе»');
 await m.locator('[data-lda="win"]').click();await m.locator('#lw-rq').waitFor();
 await m.locator('[data-rq="inn"]').fill('7701234500');await m.locator('[data-rq="name"]').fill('ООО «Ромашка-Строй»');await m.locator('[data-rq="kpp"]').fill('770101001');await m.locator('[data-rq="legalAddress"]').fill('г. Москва, ул. Ленина, д. 1, офис 5');
 await m.locator('[data-rq="signatoryName"]').fill('Петрова Мария Сергеевна');await m.locator('[data-rq="signatoryPosition"]').fill('Генеральный директор');
 await m.locator('#lw-what').fill('Экскаватор-погрузчик');await m.locator('#lw-addr').fill('Москва, ул. Профсоюзная, 65');
 const r0=m.locator('#lw-rows tr').first();await r0.locator('[data-k="text"]').fill('Экскаватор-погрузчик JCB 3CX');await r0.locator('[data-k="unit"]').selectOption('hour');await r0.locator('[data-k="quantity"]').fill('8');await r0.locator('[data-k="saleRate"]').fill('2500');await r0.locator('[data-k="purchaseRate"]').fill('1800');
 if(SHOTS)await m.screenshot({path:path.join(SHOTS,'e1-win.png')});
 await m.locator('.modal .save').click();await m.locator('#deal-doc').waitFor();ok(/Ромашка-Строй/.test(await m.locator('.ws-hero').innerText()),'«Победа → сделка»: deal opened at once');
 const order=(await req(D,'/api/orders')).body.find(o=>o.leadId===lead.id);ok(order&&(await req(D,'/api/leads/'+lead.id)).body.status==='won','lead is «Победа» and linked to the deal');
 // договор-счёт в одно окно
 await m.locator('[data-dd-tab="documents"]').click();await m.getByRole('button',{name:'Договор-счёт',exact:true}).click();await m.locator('#doc-lines tr').first().waitFor();
 ok(await m.locator('#doc-rq .rq-short.ok').isVisible(),'document window: customer requisites already complete');
 ok(/20\s000/.test(await m.locator('#doc-total').innerText()),'lines and total prefilled from the deal: 8 ч × 2 500');
 if(SHOTS)await m.screenshot({path:path.join(SHOTS,'e2-doc.png')});
 const [dl]=await Promise.all([m.waitForEvent('download'),m.locator('.modal .save').click()]);const pdf=fs.readFileSync(await dl.path());ok(pdf.subarray(0,4).toString()==='%PDF','«Выпустить и скачать PDF»: договор-счёт downloaded in one click');
 const docs=(await req(D,'/api/documents?orderId='+order.id)).body;const doc=(Array.isArray(docs)?docs:docs.items||[]).find(x=>x.type==='contract_invoice');ok(doc&&doc.totalGross===20000,'contract-invoice issued for 20 000 ₽');
 const Documents=require('../lib/documents'),{Store}=require('../lib/database');const sd=new Store(process.env.DB_FILE).read();
 const html=Documents.docHtml(sd,sd.documents.find(x=>x.id===doc.id),'chromium');
 ok(/Договор-счёт № ДС-2026-\d+ от «\d+» [а-я]+ 2026 г\./.test(html)&&html.includes('Всего наименований 1, на сумму 20')&&/Двадцать тысяч рублей 00 копеек/.test(html)&&html.includes('Оплатить не позднее')&&html.includes('7701234500')&&html.includes('770101001')&&html.includes('акцепт'),'document is fully filled: number, date in words, parties with INN/KPP, total in words, due date, terms');
 // смены за два дня
 await m.locator('[data-dd-tab="shifts"]').click();await m.locator('#dd-add').click();await m.waitForFunction(()=>document.querySelectorAll('.dd-table tbody tr').length===1);await m.locator('#dd-add').click();await m.waitForFunction(()=>document.querySelectorAll('.dd-table tbody tr').length===2);
 ok(await m.locator('.dd-table tbody tr').first().locator('[data-f="quantity"]').inputValue()==='8','new shift takes hours per day from the deal (8 ч)');
 // ---- бухгалтер ----
 const a=await mk('director@prometey.local','director');
 await a.locator('.nav [data-page="accounting"]').click();await a.locator('.upd-ready').waitFor();ok(/PR-\d+ · ООО «Ромашка-Строй»/.test(await a.locator('.upd-ready').innerText()),'«Бухгалтерия»: deal ready for УПД on the first screen');
 await a.locator('.upd-ready [data-deal-upd]').first().click();await a.locator('.upd-name').first().waitFor();
 ok(/Договор-счёт № ДС-/.test(await a.locator('.upd-ro').innerText()),'УПД basis = the issued contract-invoice');ok(/40\s000,00/.test(await a.locator('.modal .summary-strip').innerText()),'УПД total = 2 days × 8 ч × 2 500');
 if(SHOTS)await a.screenshot({path:path.join(SHOTS,'e3-upd.png')});
 const [u]=await Promise.all([a.waitForEvent('download'),a.locator('.modal .save').click()]);ok(fs.readFileSync(await u.path()).subarray(0,4).toString()==='%PDF','«Провести и скачать УПД»: PDF downloaded');
 await a.locator('#upd-xml').waitFor();const [x]=await Promise.all([a.waitForEvent('download'),a.locator('#upd-xml').click()]);ok(/^ON_NSCHFDOPPR_7701234500-770101001_/.test(x.suggestedFilename()),'XML for ЭДО (ФНС 5.03) downloaded');
 const real=(await req(D,'/api/accounting/realizations')).body.find(r=>(r.orderIds||[]).includes(order.id));ok(real&&real.status==='posted','realization posted');
 await a.locator('.modal .save').click();await a.waitForTimeout(500);ok(await a.locator('.upd-ready').count()===0,'deal disappears from «Можно оформить УПД»');
 ok(!m.errors.length&&!a.errors.length,'no page errors');
 console.log(`OK flow e2e: ${checks} checks`);
}catch(e){console.error(e);process.exitCode=1}finally{try{await browser?.close()}catch{};server.close();fs.rmSync(temp,{recursive:true,force:true})}})();
