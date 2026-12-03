'use strict';
const assert=require('node:assert/strict');
const {createTochka,normalize}=require('../lib/tochka');
const data={users:[
 {id:'director',role:'director',name:'Руководитель'},
 {id:'manager',role:'manager',name:'Менеджер'},
 {id:'acc',role:'accountant',name:'Бухгалтер'}
 ],clients:[{id:'cl1',name:'ООО ТестСтрой',inn:'7700000001'}],bankStatements:[],bankTransactions:[],payments:[]};
const store={
 read(){return structuredClone(data)},
 transaction(fn){return fn(data)}
};
const director=data.users[0],manager=data.users[1],accountant=data.users[2];
const account='40702810000000000001/044525000';
const statementId='fake-statement-001'; // Тестовые идентификаторы; доступ к банку не используется
let issued=0,reads=0,usedToken='',calls=0;
const fakeTransport=async(url,request)=>{
 calls++;
 const path=new URL(url).pathname;
 usedToken=request.headers.Authorization;
 if(path.endsWith('/accounts')&&request.method==='GET')return {ok:true,json:async()=>({Data:{Account:[{accountId:account,currency:'RUB',status:'Enabled'}]}})};
 if(path.endsWith('/statements')&&request.method==='POST'){
  issued++;return {ok:true,json:async()=>({Data:{Statement:{accountId:account,statementId,status:'Created'}}})};
 }
 if(path.includes('/statements/')&&request.method==='GET'){
  reads++;
  const transactions=[
   {paymentId:'p1',transactionId:'t1',creditDebitIndicator:'Credit',status:'Booked',Amount:{amount:12000,currency:'RUB'},documentProcessDate:'2026-12-02',DebtorParty:{name:'ООО ТестСтрой',inn:'7700000001'},DebtorAccount:{identification:'40702810000000000999'},description:'Оплата счёта СЧ-1'},
   {paymentId:'p2',transactionId:'t2',creditDebitIndicator:'Debit',status:'Booked',Amount:{amount:8000,currency:'RUB'},documentProcessDate:'2026-12-02',description:'Исходящий платёж'},
   {paymentId:'p3',transactionId:'t3',creditDebitIndicator:'Credit',status:'Pending',Amount:{amount:4000,currency:'RUB'},documentProcessDate:'2026-12-02',description:'Незавершённое зачисление'}
  ];
  return {ok:true,json:async()=>({Data:{Statement:[{accountId:account,statementId,status:reads===1?'Processing':'Ready',Transaction:transactions}]},Meta:{totalPages:1}})};
 }
 throw new Error('Unexpected mocked path: '+path);
};
const api=createTochka({store,env:{TOCHKA_API_TOKEN:'mock-token-never-a-real-key'},transport:fakeTransport});
const req=(user,method,path,body={})=>api(user,method,new URL(path,'http://localhost'),body);
(async()=>{
 let count=0;const ok=(expr,msg)=>{assert(expr,msg);count++};
 const status=await req(director,'GET','/api/bank/tochka/status');
 ok(status.configured&&status.canSync&&status.readOnly,'server-side integration status');
 ok(!JSON.stringify(status).includes('mock-token'),'token never appears in API output');
 await assert.rejects(req(manager,'GET','/api/bank/tochka/status'),e=>e.status===403);count++;
 ok((await req(accountant,'GET','/api/bank/tochka/status')).canSync,'accountant can sync');
 const accounts=await req(accountant,'GET','/api/bank/tochka/accounts');
 ok(accounts.accounts[0].accountId===account,'accounts parsed');
 ok(usedToken==='Bearer mock-token-never-a-real-key','mock transport receives bearer token');
 const job=await req(accountant,'POST','/api/bank/tochka/start',{accountId:account,from:'2026-12-01',to:'2026-12-02'});
 ok(!!job.job.id&&issued===1,'statement initiated');
 const again=await req(accountant,'POST','/api/bank/tochka/start',{accountId:account,from:'2026-12-01',to:'2026-12-02'});
 ok(again.reused&&issued===1,'pending statement reuses job');
 const waiting=await req(accountant,'POST','/api/bank/tochka/collect',{jobId:job.job.id});
 ok(!waiting.ready,'async statement not ready');
 const ready=await req(accountant,'POST','/api/bank/tochka/collect',{jobId:job.job.id});
 ok(ready.ready&&ready.created===1&&data.bankTransactions.length===1,'credit booked imported only');
 ok(data.bankTransactions[0].amount===12000,'amount is correctly stored');
 ok(data.bankTransactions[0].purpose==='Оплата счёта СЧ-1','description is correctly stored');
 ok(data.bankTransactions[0].payerAccount==='40702810000000000999','payer account parsed');
 ok(data.payments.length===0,'bank feed never auto-creates bookkeeping payments');
 const list=await req(accountant,'GET','/api/bank/tochka/incoming');
 ok(list.items.length===1&&list.items[0].suggestedClientId==='cl1','matches payer by exact INN');
 ok(list.totalRub===12000,'incoming total accurate');
 const done=await req(accountant,'POST','/api/bank/tochka/collect',{jobId:job.job.id});
 ok(done.duplicate&&data.bankTransactions.length===1,'no duplicates on repeated collect');
 await assert.rejects(req(accountant,'POST','/api/bank/tochka/start',{accountId:account,from:'2026-02-31',to:'2026-03-01'}),e=>e.status===400);count++;
 await assert.rejects(req(manager,'POST','/api/bank/tochka/start',{accountId:account,from:'2026-12-01',to:'2026-12-02'}),e=>e.status===403);count++;
 const sample=normalize(account,{Transaction:[{paymentId:'test2',creditDebitIndicator:'Credit',status:'Booked',Amount:{amount:2150.50,currency:'RUB'},documentProcessDate:'2026-12-02',DebtorParty:{inn:'7711111111'}}]});
 ok(sample.length===1&&sample[0].amount===2150.5,'bank statement normalization supports ISO booking date');
 console.log('PASS tochka bank read-only: '+count+' checks');
})().catch(err=>{console.error(err);process.exitCode=1});
