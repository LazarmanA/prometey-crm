'use strict';
// Точка Open Banking: просмотр ТОЛЬКО входящих проведённых платежей.
// https://developers.tochka.com/docs/tochka-api/opisanie-metodov/vypiski
// Никакой записи в банк, нет автоматической отметки счетов оплаченными.
// JWT задаётся только через серверную переменную TOCHKA_JWT.
const BASE='https://enter.tochka.com/uapi';
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const digits=x=>String(x||'').replace(/\D/g,'');
const day=x=>{const s=String(x||'');const time=Date.parse(s+'T00:00:00Z');if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==s)fail('Неверная дата');return s};
const array=x=>Array.isArray(x)?x:x&&typeof x==='object'?[x]:[];
const collection=(data,single,plural)=>array(data?.[single]??data?.[plural]??[]);
const accountId=x=>{const s=String(x||'');if(!/^\d{20}\/\d{9}$/.test(s))fail('Некорректный accountId (ожидается номер счёта/БИК)');return s};
const accountPath=x=>accountId(x).split('/').map(encodeURIComponent).join('/');
const maskAccount=x=>{const a=String(x||'').split('/');return a[0]?('••••'+a[0].slice(-4)+(a[1]?'/'+a[1]:'')):''};
const round=x=>Math.round((Number(x)+Number.EPSILON)*100)/100;
function normalize(statement){
 const all=collection({Transaction:statement?.Transaction},'Transaction','Transactions'),seen=new Set(),out=[];
 for(const tx of all){
  if(String(tx.creditDebitIndicator||'').toLowerCase()!=='credit'||String(tx.status||'').toLowerCase()!=='booked')continue;
  const amount=Number(tx.Amount?.amount??tx.amount);
  if(!Number.isFinite(amount)||amount<=0)continue;
  if((tx.Amount?.currency||'RUB')!=='RUB')continue;
  const date=String(tx.documentProcessDate||tx.date||'').slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))continue;
  const id=String(tx.transactionId||tx.paymentId||[date,tx.documentNumber,amount,tx.DebtorParty?.inn,tx.description].join('|'));
  if(seen.has(id))continue;seen.add(id);
  out.push({id,date,amount:round(amount),number:String(tx.documentNumber||''),purpose:String(tx.description||'').slice(0,500),
   payerName:String(tx.DebtorParty?.name||''),payerInn:digits(tx.DebtorParty?.inn),payerAccount:String(tx.DebtorAccount?.identification||''),
   accountId:String(statement.accountId||'')});
 }
 return out.sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));
}
function createTochka({env=process.env,fetcher=globalThis.fetch,now=()=>Date.now()}={}){
 const jobs=new Map();
 const token=()=>String(env.TOCHKA_JWT||env.TOCHKA_API_TOKEN||'').trim();
 function status(){
  const t=token(),configured=/^[\w-]+\.[\w-]+\.[\w-]+$/.test(t);
  let expired=false;
  if(configured){try{const p=JSON.parse(Buffer.from(t.split('.')[1],'base64url').toString('utf8'));expired=Number.isFinite(p.exp)&&p.exp*1000<=now()}catch{}}
  return {configured,expired,provider:'Точка',readOnly:true,accountConfigured:!!env.TOCHKA_ACCOUNT_ID};
 }
 async function request(method,path,body){
  const t=token();
  if(!t)fail('Точка не подключена: настройте TOCHKA_JWT на сервере',409);
  if(!status().configured)fail('JWT Точки имеет неверный формат',409);
  if(status().expired)fail('Срок действия JWT Точки истёк. Создайте новый ключ с ReadStatements',401);
  let res;
  try{res=await fetcher(BASE+path,{method,headers:{'Authorization':'Bearer '+t,'Accept':'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(15000)})}
  catch(e){fail('Нет связи с API Точки: проверьте доступность банка и серверный интернет',502)}
  if(!res?.ok){
   const code=res?.status||502;
   if(code===401)fail('Точка отклонила JWT (401). Проверьте срок действия ключа',502);
   if(code===403)fail(path.endsWith('/accounts')?'Точка запретила список счетов (403): нужны ReadAccountsBasic/Detail. Укажите счёт Точки в реквизитах организации CRM':'Точка запретила просмотр выписки (403): для JWT нужны ReadStatements и доступ к указанному счёту',403);
   if(code===429)fail('Точка ограничила частоту запросов (429)',503);
   fail('API Точки ответил HTTP '+code+'. Проверьте accountId и права JWT',502);
  }
  let json;try{json=await res.json()}catch{fail('API Точки вернул не JSON',502)}
  if(!json||typeof json!=='object'||!json.Data)fail('API Точки вернул ответ без Data',502);
  return json;
 }
 async function accounts(fallbackAccounts=[]){
  // ReadStatements access may not include ReadAccountsBasic/ReadAccountsDetail.
  // Accounts from our own CRM legal entities are already known and need no extra bank scope.
  const preferred=String(env.TOCHKA_ACCOUNT_ID||'').trim();
  const known=[...new Set([preferred,...fallbackAccounts.map(x=>typeof x==='string'?x:x.accountId)].filter(Boolean))]
   .filter(x=>/^\d{20}\/\d{9}$/.test(x)&&x.endsWith('/044525104'));
  if(known.length)return known.map(x=>({accountId:x,customerCode:'',status:'Enabled',currency:'RUB',masked:maskAccount(x)}));
  const raw=await request('GET','/open-banking/v1.0/accounts');
  const list=collection(raw.Data,'Account','Accounts').filter(a=>a&&a.accountId&&a.status!=='Deleted');
  return list.map(a=>({accountId:String(a.accountId),customerCode:String(a.customerCode||''),status:a.status||'',currency:a.currency||'',masked:maskAccount(a.accountId)}))
    .filter(x=>/^\d{20}\/\d{9}$/.test(x.accountId));
 }
 async function incoming({from,to,requestedAccount,clientIndex=[],fallbackAccounts=[]}={}){
  const start=day(from),end=day(to);
  if(start>end)fail('Начальная дата позже конечной');
  if((Date.parse(end)-Date.parse(start))/86400000>92)fail('За один запрос не более 93 календарных дней');
  const list=await accounts(fallbackAccounts);
  const configured=String(env.TOCHKA_ACCOUNT_ID||'').trim();
  const chosen=String(requestedAccount||configured||'').trim();
  if(chosen&&!list.some(a=>a.accountId===chosen))fail('Счёт отсутствует среди доступных JWT счетов',403);
  const a=chosen?list.find(x=>x.accountId===chosen):list.filter(x=>x.currency==='RUB'&&x.status==='Enabled')[0];
  if(!a)return {state:'no_accounts',accounts:list,rows:[],total:0};
  const key=[a.accountId,start,end].join('|');
  let job=jobs.get(key);
  if(!job||now()-job.createdAt>15*60000){
   const init=await request('POST','/open-banking/v1.0/statements',{Data:{Statement:{accountId:a.accountId,startDateTime:start,endDateTime:end}}});
   const info=init.Data.Statement||init.Data.statement||{};
   if(!info.statementId)fail('Точка не вернула statementId',502);
   job={id:String(info.statementId),createdAt:now()};jobs.set(key,job);
  }
  const response=await request('GET','/open-banking/v1.0/accounts/'+accountPath(a.accountId)+'/statements/'+encodeURIComponent(job.id));
  const values=collection(response.Data,'Statement','Statements');
  if(!values.length)fail('В ответе Точки отсутствует Statement',502);
  const state=values.some(x=>String(x.status||'').toLowerCase()==='error')?'error':values.every(x=>String(x.status||'').toLowerCase()==='ready')?'ready':'processing';
  if(state==='error'){jobs.delete(key);fail('Банк сообщил об ошибке формирования выписки. Повторите запрос',502)}
  if(state!=='ready')return {state,accounts:list,selectedAccount:a.accountId,rows:[],total:null};
  // Deduplicate if bank spreads one statement across multiple items.
  const uniques=new Map();
  for(const s of values)for(const tx of normalize(s))uniques.set(tx.id,{...tx,accountId:a.accountId});
  const byInn=new Map();
  for(const c of clientIndex){const inn=digits(c.inn);if(!inn)continue;const found=byInn.get(inn)||[];found.push({id:c.id,name:c.name});byInn.set(inn,found)}
  const rows=[...uniques.values()].sort((x,y)=>y.date.localeCompare(x.date)).map(x=>{
   const found=byInn.get(x.payerInn)||[];
   return {...x,client:found.length===1?found[0]:null,matchStatus:found.length===1?'matched':found.length>1?'ambiguous':'unmatched'};
  });
  return {state,accounts:list,selectedAccount:a.accountId,rows,total:round(rows.reduce((sum,x)=>sum+x.amount,0))};
 }
 return {status,accounts,incoming,normalize};
}
module.exports={createTochka,normalize,maskAccount};
