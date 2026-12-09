'use strict';
const assert=require('node:assert/strict');
const {createTochka,normalize}=require('../lib/tochka');
const jwt=['eyJhbGciOiJSUzI1NiJ9',Buffer.from(JSON.stringify({exp:4102444800})).toString('base64url'),'signature'].join('.');
const accountId='40702810920000262930/044525104';
const statement={accountId,status:'Ready',Transaction:[
 {transactionId:'A',creditDebitIndicator:'Credit',status:'Booked',documentProcessDate:'2026-12-08',documentNumber:'123',description:'За аренду',Amount:{amount:12000.50,currency:'RUB'},DebtorParty:{name:'ООО ПЛАТЕЛЬЩИК',inn:'7700000000'}},
 {transactionId:'A',creditDebitIndicator:'Credit',status:'Booked',documentProcessDate:'2026-12-08',description:'Дубль',Amount:{amount:12000.50,currency:'RUB'}},
 {transactionId:'B',creditDebitIndicator:'Debit',status:'Booked',documentProcessDate:'2026-12-08',Amount:{amount:1000,currency:'RUB'}},
 {transactionId:'C',creditDebitIndicator:'Credit',status:'Pending',documentProcessDate:'2026-12-08',Amount:{amount:500,currency:'RUB'}},
 {transactionId:'D',creditDebitIndicator:'Credit',status:'Booked',documentProcessDate:'2026-12-08',Amount:{amount:80,currency:'USD'}},
 {transactionId:'E',creditDebitIndicator:'Credit',status:'Booked',documentProcessDate:'2026-12-09',Amount:{amount:1500,currency:'RUB'},DebtorParty:{name:'ИП',inn:'7700111122'}}
]};
(async()=>{
 assert.equal(normalize(statement).length,2,'only unique booked RUB credits');
 let init=0,get=0,accounts=0,processing=true;
 const fetcher=async(url,initParams)=>{
  assert.match(initParams.headers.Authorization,/^Bearer /);
  if(url.endsWith('/accounts')){accounts++;return {ok:true,json:async()=>({Data:{Account:[{accountId,status:'Enabled',currency:'RUB'}]}})}}
  if(url.endsWith('/statements')&&initParams.method==='POST'){init++;const body=JSON.parse(initParams.body);assert.deepEqual(body.Data.Statement,{accountId,startDateTime:'2026-12-01',endDateTime:'2026-12-09'});return {ok:true,json:async()=>({Data:{Statement:{statementId:'1234',status:'Created'}}})}}
  if(url.includes('/statements/1234')){get++;assert.match(url,/40702810920000262930\/044525104/);return {ok:true,json:async()=>({Data:{Statement:[processing?{...statement,status:'Processing',Transaction:[]}:statement]}})}}
  throw Error('Unexpected request: '+url);
 };
 const bank=createTochka({env:{TOCHKA_JWT:jwt},fetcher,now:()=>Date.parse('2026-12-09')});
 assert.equal(bank.status().configured,true);
 let r=await bank.incoming({from:'2026-12-01',to:'2026-12-09'});
 assert.equal(r.state,'processing');assert.equal(r.total,null);assert.equal(r.rows.length,0);
 processing=false;
 r=await bank.incoming({from:'2026-12-01',to:'2026-12-09',clientIndex:[{id:'cl1',name:'Клиент',inn:'7700000000'}]});
 assert.equal(r.state,'ready');assert.equal(r.rows.length,2);
 assert.equal(r.total,13500.50);
 assert.equal(r.rows.find(x=>x.id==='A').client.id,'cl1');
 assert.equal(init,1,'no new statement on refresh');assert.equal(get,2);assert.equal(accounts,2);
 await assert.rejects(bank.incoming({from:'2026-12-10',to:'2026-12-01'}),/дата позже/);
 await assert.rejects(bank.incoming({from:'2025-01-01',to:'2026-12-09'}),/не более 93/);
 const blank=createTochka({env:{},fetcher:async()=>{throw Error('must not fetch')}});
 assert.equal(blank.status().configured,false);
 await assert.rejects(blank.incoming({from:'2026-12-01',to:'2026-12-09'}),/TOCHKA_JWT/);
 const expired=createTochka({env:{TOCHKA_JWT:['h',Buffer.from(JSON.stringify({exp:1})).toString('base64url'),'s'].join('.')}});
 assert.equal(expired.status().expired,true);
 const denied=createTochka({env:{TOCHKA_JWT:jwt},fetcher:async()=>({ok:false,status:403})});
 await assert.rejects(denied.accounts(),/ReadAccountsBasic/);
 // ReadStatements-only key: works from the CRM's own verified Tochka account without ReadAccounts.
 let stmtCalls=0;
 const readOnly=createTochka({env:{TOCHKA_JWT:jwt},now:()=>Date.parse('2026-12-09'),fetcher:async(url,opt)=>{
  if(url.endsWith('/accounts'))throw new Error('Forbidden account listing: should never be called');
  if(url.endsWith('/statements')&&opt.method==='POST')return {ok:true,json:async()=>({Data:{Statement:{statementId:'ready1'}}})};
  if(url.endsWith('/statements/ready1')){stmtCalls++;return {ok:true,json:async()=>({Data:{Statement:[statement]}})}}
  throw Error('Unexpected '+url);
 }});
 const withKnown=await readOnly.incoming({from:'2026-12-01',to:'2026-12-09',fallbackAccounts:[accountId],clientIndex:[{id:'cl1',name:'Клиент',inn:'7700000000'}]});
 assert.equal(withKnown.state,'ready');assert.equal(withKnown.total,13500.50);assert.equal(stmtCalls,1);
 const ambiguous=await readOnly.incoming({from:'2026-12-01',to:'2026-12-09',fallbackAccounts:[accountId],clientIndex:[{id:'cl1',name:'A',inn:'7700000000'},{id:'cl2',name:'B',inn:'7700000000'}]});
 assert.equal(ambiguous.rows.find(x=>x.id==='A').matchStatus,'ambiguous');
 assert.equal(ambiguous.rows.find(x=>x.id==='A').client,null);
 console.log('OK: Tochka read-only API verified with mocked responses');
})().catch(e=>{console.error(e);process.exitCode=1});
