'use strict';
// Точка.API: только просмотр расчётных счетов и зачислений.
// JWT считывается из окружения сервера; в БД, интерфейс и логи не попадает.
// Документация: https://developers.tochka.com/docs/tochka-api/opisanie-metodov/vypiski
const crypto=require('node:crypto');
const Access=require('./access');
const ORIGIN='https://enter.tochka.com/uapi';
const failure=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const string=v=>String(v??'').trim();
const date=v=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(string(v)))return false;const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v};
const round=n=>Math.round((Number(n)+Number.EPSILON)*100)/100;
const accountId=v=>/^\d{20}\/\d{9}$/.test(string(v));
const idOf=(account,tx)=>{
 const reference=string(tx.paymentId||tx.transactionId);
 const fields=reference?['bank-id',account,reference]:['fallback',account,tx.bookingDateTime||tx.bookingDate||tx.date,tx.amount,tx.documentNumber,tx.purpose,tx.DebtorParty?.inn,tx.DebtorParty?.account];
 return 'btx_'+crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex');
};
function normalize(account,statement){
 const txs=statement.Transaction||[];
 if(!Array.isArray(txs))failure('Выписка банка содержит некорректный список операций',502);
 if(txs.length>20000)failure('Слишком большая выписка: запросите меньший период',413);
 const result=[];
 for(const tx of txs){
  if(string(tx.creditDebitIndicator).toLowerCase()!=='credit')continue;
  if(string(tx.status)&&string(tx.status).toLowerCase()!=='booked')continue;
  // Иной набор обязательных полей не должен приводить к фиктивному приходу.
  const amount=round(tx.Amount?.amount??tx.amount);
  const day=string(tx.documentProcessDate||tx.bookingDateTime||tx.bookingDate||tx.valueDateTime||tx.date).slice(0,10);
  if(!Number.isFinite(amount)||amount<=0||!date(day))failure('Банк прислал операцию без корректной суммы или даты',502);
  const currency=string(tx.Amount?.currency||tx.currency||tx.currencyCode||'RUB').toUpperCase();
  // Для рублёвых поступлений нужен RUB; суммы других валют не суммируем в рублях.
  if(currency!=='RUB')continue;
  const payer=tx.DebtorParty||tx.debtorParty||tx.payer||{};
  result.push({
   id:idOf(account,tx),provider:'tochka',accountId:account,
   paymentId:string(tx.paymentId).slice(0,210),transactionId:string(tx.transactionId).slice(0,210),
   date:day,amount,currency,
   payerName:string(payer.name||tx.payerName).slice(0,300),
   payerInn:string(payer.inn||tx.payerInn).replace(/\D/g,'').slice(0,12),
   payerAccount:string(tx.DebtorAccount?.identification||payer.account||tx.payerAccount).slice(0,40),
   purpose:string(tx.description||tx.purpose||tx.paymentPurpose||tx.remittanceInformationUnstructured).slice(0,1000),
   documentNumber:string(tx.documentNumber).slice(0,40)
  });
 }
 return result;
}
function createTochka({store,env=process.env,transport=fetch}){
 const configured=()=>!!string(env.TOCHKA_API_TOKEN);
 const allowed=(user,data,write=false)=>{
  const p=Access.perms(data,user);
  if(!Access.at(p,'accounting',write?'edit':'read'))failure('Доступ к банковским поступлениям разрешён бухгалтеру и руководителю',403);
 };
 async function bank(method,path,body){
  const token=string(env.TOCHKA_API_TOKEN);
  if(!token)failure('Точка не подключена: укажите TOCHKA_API_TOKEN на сервере',503);
  let response;
  try{response=await transport(ORIGIN+path,{
   method,headers:{'Accept':'application/json','Authorization':'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
   body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(15000)
  })}catch{failure('Банк Точка недоступен. Проверьте соединение и настройки сервера.',502)}
  // Тела ошибок не выводим: банк/прокси могут включать чувствительные сведения.
  if(!response.ok)failure('Точка.API вернул HTTP '+response.status+(response.status===403?'. Проверьте разрешения JWT на чтение счетов и выписок.':''),502);
  try{return await response.json()}catch{failure('Точка.API вернул некорректный JSON',502)}
 }
 const jobs=()=>store.read().bankStatements||[];
 const listAccounts=async()=>{
  const r=await bank('GET','/open-banking/v1.0/accounts');
  const raw=r.Data?.Account||r.Data?.Accounts||r.Data?.accounts||(Array.isArray(r.Data)?r.Data:[]);
  if(!Array.isArray(raw))failure('Неизвестный формат списка счетов Точка.API',502);
  return raw.filter(x=>x&&accountId(x.accountId)).map(x=>({
   accountId:x.accountId,currency:string(x.currency||'RUB'),status:string(x.status),accountType:string(x.accountType),
   name:string(x.name||x.accountDetails?.[0]?.name||'Расчётный счёт').slice(0,100)
  }));
 };
 const fetchStatement=async job=>{
  const r=await bank('GET','/open-banking/v1.0/accounts/'+encodeURIComponent(job.accountId)+'/statements/'+encodeURIComponent(job.statementId));
  const raw=r.Data?.Statement;const statement=Array.isArray(raw)?raw[0]:raw;
  if(!statement||typeof statement!=='object')failure('В ответе банка отсутствует выписка',502);
  if(statement.accountId!==job.accountId||statement.statementId!==job.statementId)failure('Банк вернул выписку от другого счёта или запроса',502);
  return {statement,pages:Number(r.Meta?.totalPages||1)};
 };
 const view=(record,d)=>{
  const candidates=(d.clients||[]).filter(c=>record.payerInn&&String(c.inn||'').replace(/\D/g,'')===record.payerInn&&!c.archivedAt);
  return {...record,suggestedClientId:candidates.length===1?candidates[0].id:'',suggestedClientName:candidates.length===1?candidates[0].name:'',matchStatus:candidates.length===1?'matched':candidates.length>1?'ambiguous':'unmatched'};
 };
 return async function api(user,method,url,body={}){
  const p=url.pathname,q=url.searchParams;
  const data=store.read();
  allowed(user,data,method==='POST');
  if(p==='/api/bank/tochka/status'&&method==='GET'){
   const all=data.bankTransactions||[],pending=(data.bankStatements||[]).filter(j=>j.status!=='ready'&&j.status!=='error');
   return {configured:configured(),provider:'tochka',readOnly:true,canSync:Access.at(Access.perms(data,user),'accounting','edit'),counts:{incoming:all.length,totalRub:round(all.reduce((a,t)=>a+t.amount,0))},
    jobs:pending.slice(-15).reverse().map(j=>({id:j.id,accountId:j.accountId,from:j.from,to:j.to,status:j.status}))};
  }
  if(p==='/api/bank/tochka/accounts'&&method==='GET')return {accounts:await listAccounts()};
  if(p==='/api/bank/tochka/incoming'&&method==='GET'){
   const from=q.get('from')||'',to=q.get('to')||'',account=q.get('accountId')||'';
   if((from&&!date(from))||(to&&!date(to))||(account&&!accountId(account)))failure('Некорректный фильтр поступлений');
   const all=(data.bankTransactions||[]).filter(t=>(!from||t.date>=from)&&(!to||t.date<=to)&&(!account||t.accountId===account))
    .sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));
   return {items:all.slice(0,500).map(t=>view(t,data)),total:all.length,totalRub:round(all.reduce((n,t)=>n+t.amount,0)),hasMore:all.length>500};
  }
  if(p==='/api/bank/tochka/start'&&method==='POST'){
   const account=string(body.accountId),from=string(body.from),to=string(body.to);
   if(!accountId(account)||!date(from)||!date(to)||from>to)failure('Выберите счёт и корректный период');
   const days=Math.round((Date.parse(to)-Date.parse(from))/86400000);
   if(days>30)failure('Запрашивайте не больше 31 дня за один раз');
   if(to>new Date().toISOString().slice(0,10))failure('Нельзя запрашивать будущие даты');
   const existing=(data.bankStatements||[]).find(j=>j.accountId===account&&j.from===from&&j.to===to&&['created','processing'].includes(j.status)&&Date.now()-Date.parse(j.createdAt)<20*3600000);
   if(existing)return {job:{id:existing.id,status:existing.status},reused:true};
   // Init Statement только создаёт банковскую выписку для чтения; платёжек не создаёт.
   const response=await bank('POST','/open-banking/v1.0/statements',{Data:{Statement:{accountId:account,startDateTime:from,endDateTime:to}}});
   const jobRaw=response.Data?.Statement;
   if(!jobRaw?.statementId||!['Created','Processing','Ready'].includes(jobRaw.status)||jobRaw.accountId!==account)failure('Банк не подтвердил создание выписки',502);
   const job={id:'btj_'+crypto.randomUUID(),accountId:account,statementId:string(jobRaw.statementId),
     from,to,status:string(jobRaw.status).toLowerCase(),createdBy:user.id,createdAt:new Date().toISOString()};
   store.transaction(d=>{(d.bankStatements||=[]).push(job);return {changed:true}});
   return {job:{id:job.id,status:job.status},reused:false};
  }
  if(p==='/api/bank/tochka/collect'&&method==='POST'){
   const id=string(body.jobId),job=jobs().find(j=>j.id===id);
   if(!job)failure('Запрошенная выписка не найдена',404);
   if(job.status==='ready')return {ready:true,created:0,duplicate:true};
   const {statement,pages}=await fetchStatement(job);
   const status=string(statement.status).toLowerCase();
   if(status==='error'){store.transaction(d=>{const x=(d.bankStatements||[]).find(z=>z.id===id);if(x)x.status='error';return {changed:true}});failure('Банк сообщил об ошибке формирования выписки',502)}
   if(status!=='ready')return {ready:false,status};
   // Не допускаем тихую потерю данных при пагинации: маленькие периоды безопаснее.
   if(pages>1)failure('Выписка содержит несколько страниц: запросите меньший период',409);
   const incoming=normalize(job.accountId,statement);
   let created=0,duplicates=0;
   store.transaction(d=>{
    d.bankTransactions||=[];const seen=new Set(d.bankTransactions.map(x=>x.id));
    for(const entry of incoming){if(seen.has(entry.id)){duplicates++;continue}d.bankTransactions.push({...entry,loadedAt:new Date().toISOString()});seen.add(entry.id);created++}
    const x=(d.bankStatements||[]).find(z=>z.id===id);if(!x)failure('Выписка не найдена',409);
    x.status='ready';x.collectedAt=new Date().toISOString();
    (d.audit||=[]).unshift({id:'log_'+crypto.randomUUID(),at:x.collectedAt,userId:user.id,
      action:'bank.incoming.import',entity:'bankStatements',entityId:x.id,
      details:'Точка Банк: зачислений добавлено '+created+', повторов '+duplicates});
    return {changed:true};
   });
   return {ready:true,created,duplicates,total:incoming.length};
  }
  failure('Операция банковского API не найдена',404);
 };
}
module.exports={createTochka,normalize,idOf};
