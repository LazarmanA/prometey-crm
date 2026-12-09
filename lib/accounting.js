// Бухгалтерия: учёт и проверка выполненных работ, реализации (УПД), выгрузка в ЭДО, оплаты, выписка банка,
// взаиморасчёты с покупателями, акт сверки, продажи и НДС. Аналог 1С «Реализация (акты, накладные, УПД)» без лишних полей.
const crypto=require('node:crypto');
const Access=require('./access');
const Edo=require('./edo');
const {settings}=require('./admin');
const Odt=require('./odt');
const Finance=require('./finance');
const Tochka=require('./tochka');
const Reconcile=require('./bank-reconcile');
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const str=v=>String(v??'').trim();
const digits=v=>String(v??'').replace(/\D/g,'');
const round=v=>Math.round((Number(v)+Number.EPSILON)*100)/100;
const isDay=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const today=()=>new Date(Date.now()+3*3600000).toISOString().slice(0,10);
const shortDate=iso=>{const [y,m,d]=String(iso).split('-');return `${d}.${m}.${y.slice(2)}`};
const addDays=(iso,n)=>new Date(Date.parse(iso+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const UNITS=['shift','hour','trip','unit','day','machine_hour','km','ton','m3'];
const VAT=[22,20,10,7,5,0,'none'];

// Строка документа: из количества, цены (с НДС или без) и ставки — сумма без НДС, НДС, всего. Как в образце УПД:
// 8 ч × 4250 ₽ с НДС 22% → всего 34 000,00; без НДС 27 868,85; НДС 6 131,15; цена без НДС 3 483,61.
function calcLine(quantity,rate,vatRate,pricesIncludeVat){
 const q=Number(quantity),r=Number(rate);if(!(q>0)||!(r>=0)||q>1e9||r>1e12)fail('Проверьте количество и цену в строках');
 const k=vatRate==='none'||vatRate===0?0:Number(vatRate)/100;let net,vat,gross;
 if(pricesIncludeVat){gross=round(q*r);net=k?round(gross/(1+k)):gross;vat=round(gross-net)}else{net=round(q*r);vat=round(net*k);gross=round(net+vat)}
 return {quantity:q,rate:r,price:round(net/q),net,vat,gross};
}

function createAccounting({store,renderForm,files,Docx,pdfLib}){
 const finance=require('./finance').createFinance({calcLine,csv:(...a)=>csv(...a)});
 const tochka=Tochka.createTochka();

 // Opt-in background synchronization. Only unambiguous ReadStatements credits get posted.
 // CRM never sends any payment instruction to the bank.
 const auto={running:false,lastAt:'',lastError:'',lastCreated:0,lastReview:0,lastState:'disabled'};
 const accountIds=d=>(d.legalEntities||[]).filter(e=>digits(e.bik)==='044525104'&&/^\d{20}$/.test(digits(e.bankAccount)))
  .map(e=>digits(e.bankAccount)+'/044525104');
 async function autoSync(){
  if(auto.running)return;
  auto.running=true;
  try{
   const snap=store.read();
   if(snap.settings?.accounting?.tochkaAutoPost!==true){auto.lastState='disabled';return}
   const status=tochka.status();
   if(!status.configured||status.expired){auto.lastState='unavailable';auto.lastError=status.expired?'JWT банка истёк':'Токен Точки не настроен';return}
   const accounts=accountIds(snap);
   if(!accounts.length){auto.lastState='unavailable';auto.lastError='В реквизитах нашей организации нет расчётного счёта Точки';return}
   const now=today(),from=new Date(Date.parse(now+'T00:00:00Z')-14*86400000).toISOString().slice(0,10);
   let created=0,review=0;
   for(const accountId of accounts){
    const res=await tochka.incoming({from,to:now,requestedAccount:accountId,
     clientIndex:(snap.clients||[]).filter(c=>!c.archivedAt).map(c=>({id:c.id,name:c.name,inn:c.inn})),
     fallbackAccounts:accounts});
    if(res.state!=='ready'){auto.lastState=res.state;continue}
    const result=store.transaction(d=>{
     if(d.settings?.accounting?.tochkaAutoPost!==true)return {changed:false,body:{created:0,review:0}};
     const r=Reconcile.apply(d,res.rows,{userId:'system:tochka'});
     if(r.created){
      (d.audit||=[]).unshift({id:'log_'+crypto.randomUUID(),at:new Date().toISOString(),userId:'system:tochka',
       action:'payment.tochka.auto',entity:'accounting',entityId:'tochka',
       details:'Банк Точка: автоматически разнесено '+r.created+' поступлений по сделкам на '+r.total+' ₽'});
      d.audit=d.audit.slice(0,1000);
     }
     return {changed:r.created>0,body:r};
    }).body;
    created+=result.created||0;review+=result.review||0;auto.lastState='ready';
   }
   auto.lastCreated=created;auto.lastReview=review;auto.lastError='';auto.lastAt=new Date().toISOString();
  }catch(e){auto.lastError=String(e?.message||e).slice(0,250);auto.lastState='error';auto.lastAt=new Date().toISOString()}
  finally{auto.running=false}
 }
 const autoTimer=setInterval(()=>{void autoSync()},5*60*1000);autoTimer.unref?.();
 const startupTimer=setTimeout(()=>{void autoSync()},20*1000);startupTimer.unref?.();

 // факсимиле организации: подпись руководителя, печать, подпись главного бухгалтера
 const imgData=ref=>{if(!files||!ref||!Docx)return null;try{const f=files.logoFile(ref);if(!f)return null;const buf=require('node:fs').readFileSync(f),sz=Docx.imageSize(buf);return sz?{buf,...sz,b64:buf.toString('base64'),uri:`data:${sz.mime};base64,${buf.toString('base64')}`,ratio:sz.w/Math.max(1,sz.h)}:null}catch{return null}};
 const fax=(e,on)=>on&&e?{sig:imgData(e.signatureImage),stamp:imgData(e.stampImage),acc:imgData(e.accountantSignatureImage)}:{};
 function ctx(d,u){const p=Access.perms(d,u);return {p,read:Access.at(p,'accounting','read'),edit:Access.at(p,'accounting','edit'),cfg:settings(d)}}
 const need=(c,level)=>{if(!(level==='edit'?c.edit:c.read))fail(level==='edit'?'Действие доступно бухгалтерии':'Раздел «Бухгалтерия» недоступен',403)};

 // ---------- журнал работ ----------
 // Индексы по id строятся один раз на снимок данных: отчёты не перебирают таблицы для каждой строки.
 const indexCache=new WeakMap();
 function idx(d){let x=indexCache.get(d);if(!x){const by=list=>new Map((list||[]).map(v=>[v.id,v]));x={assignments:by(d.assignments),orders:by(d.orders),clients:by(d.clients),equipment:by(d.equipment),objects:by(d.objects),realizations:by(d.realizations),users:by(d.users)};indexCache.set(d,x)}return x}
 function workRow(d,s){const I=idx(d);const a=I.assignments.get(s.assignmentId)||{},o=I.orders.get(a.orderId)||{},c=I.clients.get(o.clientId)||{},e=I.equipment.get(a.equipmentId)||{},obj=I.objects.get(a.objectId)||{},r=s.realizationId?I.realizations.get(s.realizationId):null;
  const priced=s.billableQuantity!=null&&s.saleRate!=null;
  const sum=priced?round(s.billableQuantity*s.saleRate+(Number(s.overtime)>0?Number(s.overtime)*Number(s.overtimeSaleRate||0):0)):null;
  const cost=priced?round(s.billableQuantity*(s.purchaseRate||0)+(s.extras||0)+(Number(s.overtime)>0?Number(s.overtime)*Number(s.overtimePurchaseRate||0):0)):null;
  return {id:s.id,date:s.date,orderId:o.id||'',order:o.number?o.number+' · '+(o.name||''):'—',clientId:c.id||'',client:c.name||'—',objectId:obj.id||'',object:obj.name||'—',address:obj.address||o.address||'',equipmentId:e.id||'',equipment:[e.type,e.model].filter(Boolean).join(' ')||'Техника',plate:e.plate||'',ownership:e.ownership||'',manager:I.users.get(o.managerId)?.name||'—',
   hours:s.hours,downtime:s.downtime||0,overtime:s.overtime||0,overtimeSaleRate:s.overtimeSaleRate||0,unit:s.unit||'',billableQuantity:s.billableQuantity??null,saleRate:s.saleRate??null,purchaseRate:s.purchaseRate??null,extras:s.extras||0,priced,sum,cost,profit:priced?round(sum-cost):null,
   comment:s.comment||'',docRef:s.docRef||'',check:s.check||{status:'new'},realizationId:s.realizationId||'',realization:r?{id:r.id,number:r.number,status:r.status}:null}}
 function workList(d,q){const from=q.get('from')||'',to=q.get('to')||'';if((from&&!isDay(from))||(to&&!isDay(to)))fail('Проверьте период');
  let rows=d.shifts.filter(s=>(!from||s.date>=from)&&(!to||s.date<=to)).map(s=>workRow(d,s));
  for(const k of ['clientId','orderId','equipmentId'])if(q.get(k))rows=rows.filter(r=>r[k]===q.get(k));
  const st=q.get('status');if(st==='billed')rows=rows.filter(r=>r.realizationId);else if(st==='unbilled')rows=rows.filter(r=>!r.realizationId);else if(st==='unpriced')rows=rows.filter(r=>!r.priced);else if(st)rows=rows.filter(r=>(r.check.status||'new')===st&&!r.realizationId);
  const own=q.get('ownership');if(own&&own!=='all')rows=rows.filter(r=>r.ownership===own);
  const query=str(q.get('q')).toLocaleLowerCase('ru');if(query)rows=rows.filter(r=>[r.client,r.order,r.object,r.equipment,r.plate,r.docRef,r.comment].some(v=>String(v).toLocaleLowerCase('ru').includes(query)));
  rows.sort((a,b)=>b.date.localeCompare(a.date)||a.client.localeCompare(b.client,'ru'));
  const sumOf=list=>round(list.reduce((s,r)=>s+(r.sum||0),0));
  return {rows,totals:{count:rows.length,sum:sumOf(rows),cost:round(rows.reduce((s,r)=>s+(r.cost||0),0)),unchecked:rows.filter(r=>!r.realizationId&&(r.check.status||'new')==='new').length,rejected:rows.filter(r=>!r.realizationId&&r.check.status==='rejected').length,unpriced:rows.filter(r=>!r.priced).length,readyToBill:sumOf(rows.filter(r=>!r.realizationId&&r.check.status==='checked'&&r.priced))}}}
 function chatNote(d,u,orderId,text){const o=d.orders.find(x=>x.id===orderId);if(!o)return;const messages=o.chatMessages||[];if(messages.length>=5000)return;messages.push({id:'msg_'+crypto.randomUUID(),seq:(messages.at(-1)?.seq||0)+1,userId:u.id,text:text.slice(0,4000),nonce:'acc_'+crypto.randomUUID().replace(/-/g,''),at:new Date().toISOString()});o.chatMessages=messages}

 // ---------- реализации ----------
 const entityOf=(d,id)=>(d.legalEntities||[]).find(x=>x.id===id)||(!id&&(d.legalEntities||[])[0])||null;
 function payState(d){ // Allocate payments tagged to an order before client-wide FIFO.
  const byClient=new Map();
  const get=id=>byClient.get(id)||byClient.set(id,{docs:[],payments:[]}).get(id);
  for(const r of (d.realizations||[]).filter(r=>r.status==='posted').sort((a,b)=>a.date.localeCompare(b.date)||String(a.number).localeCompare(String(b.number),'ru',{numeric:true})))get(r.clientId).docs.push(r);
  for(const p of d.payments||[])get(p.clientId).payments.push(p);
  const state=new Map(),advance=new Map();
  for(const [clientId,x] of byClient){
   const paid=new Map(x.docs.map(r=>[r.id,0]));let leftover=0;
   const allocate=(p,eligible)=>{
    let left=round(p.amount);
    for(const r of eligible){
     if(left<=0)break;
     const used=paid.get(r.id)||0,remaining=round(Math.max(0,Number(r.totals.gross)-used));
     const part=round(Math.min(left,remaining));
     paid.set(r.id,round(used+part));left=round(left-part);
    }
    return left;
   };
   for(const p of x.payments.filter(p=>p.orderId)){
    const eligible=x.docs.filter(r=>(r.orderIds||[]).includes(p.orderId));
    leftover=round(leftover+allocate(p,eligible));
   }
   for(const p of x.payments.filter(p=>!p.orderId))leftover=round(leftover+allocate(p,x.docs));
   for(const r of x.docs)state.set(r.id,{paid:paid.get(r.id)||0,debt:round(Math.max(0,Number(r.totals.gross)-(paid.get(r.id)||0)))});
   advance.set(clientId,leftover);
  }
  return {state,advance};
 }
 function realizationView(d,r,ps=payState(d)){const c=d.clients.find(x=>x.id===r.clientId)||{},e=entityOf(d,r.legalEntityId)||{},pay=ps.state.get(r.id)||{paid:0,debt:r.status==='posted'?r.totals.gross:0},term=settings(d).accounting.paymentTermDays,due=addDays(r.date,term);
  return {...r,client:c.name||'—',clientInn:c.inn||'',legalEntity:e.name||'—',orders:(r.orderIds||[]).map(id=>{const o=d.orders.find(x=>x.id===id);return o?{id:o.id,number:o.number,name:o.name}:null}).filter(Boolean),author:d.users.find(x=>x.id===r.createdBy)?.name||'—',paid:pay.paid,debt:r.status==='posted'?pay.debt:0,dueDate:due,overdue:r.status==='posted'&&pay.debt>0&&due<today()}}
 function nextNumber(d,entityId,date){const year=date.slice(0,4);const nums=(d.realizations||[]).filter(r=>r.legalEntityId===entityId&&r.date.slice(0,4)===year).map(r=>Number(r.number)).filter(Number.isFinite);return String((nums.length?Math.max(...nums):0)+1)}
 // Строки «Заполнить по выполненным работам»
 function proposeLines(d,c,{clientId,from,to,orderId,group='equipment',includeUnchecked=false},excludeRealization){
  const cfg=c.cfg,okei=cfg.accounting.okei;
  const shifts=d.shifts.map(s=>({s,w:workRow(d,s)})).filter(({s,w})=>w.clientId===clientId&&(!from||s.date>=from)&&(!to||s.date<=to)&&(!orderId||w.orderId===orderId)&&w.priced&&(!s.realizationId||s.realizationId===excludeRealization)&&(includeUnchecked||!cfg.accounting.workCheckRequired?w.check.status!=='rejected':w.check.status==='checked'));
  const groups=new Map();
  for(const {s,w} of shifts){
   const parts=[[s.unit||'shift',s.billableQuantity,s.saleRate,'']];
   if(Number(s.overtime)>0&&Number(s.overtimeSaleRate)>0)parts.push(['hour',Number(s.overtime),Number(s.overtimeSaleRate),'переработка ']);
   for(const [unit,quantity,rate,prefix] of parts){
    const key=group==='shift'?s.id+prefix:[w.orderId,w.equipmentId,unit,rate,prefix].join('|');
    const g=groups.get(key)||groups.set(key,{unit,rate,prefix,part:prefix?'overtime':'base',quantity:0,dates:[],shiftIds:new Set(),w}).get(key);
    g.quantity=Math.round((g.quantity+quantity)*1000)/1000;g.dates.push(s.date);g.shiftIds.add(s.id);
   }
  }
  return [...groups.values()].map(g=>{const dates=g.dates.sort(),w=g.w;const [code,unitName]=okei[g.unit]||['',g.unit];
   const name=`Услуги ${g.prefix}${w.equipment}${w.plate?' ('+w.plate+')':''} за период ${shortDate(dates[0])}-${shortDate(dates.at(-1))}${w.address?' ('+w.address+')':''}`.replace(/\s+/g,' ').slice(0,1000);
   return {name,unit:g.unit,okei:code,unitName,quantity:g.quantity,rate:g.rate,shiftIds:[...g.shiftIds],part:g.part,orderId:w.orderId}}).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
 }
 function buildRealization(d,c,u,b,old){
  const date=str(b.date??old?.date)||today();if(!isDay(date))fail('Укажите дату реализации');
  const clientId=str(b.clientId??old?.clientId),client=d.clients.find(x=>x.id===clientId);if(!client)fail('Выберите покупателя');
  const entity=entityOf(d,str(b.legalEntityId??old?.legalEntityId));if(!entity)fail('Заполните реквизиты нашей организации в разделе «Документы»',409);
  const vatRate=b.vatRate===undefined?(old?old.vatRate:c.cfg.vat.defaultRate):(b.vatRate==='none'?'none':Number(b.vatRate));if(!VAT.includes(vatRate))fail('Некорректная ставка НДС');
  const pricesIncludeVat=b.pricesIncludeVat===undefined?(old?old.pricesIncludeVat:c.cfg.vat.pricesIncludeVat):b.pricesIncludeVat===true;
  const basisIn=b.basis===undefined?old?.basis||{}:b.basis||{};const basis={name:str(basisIn.name)||'Договор',number:str(basisIn.number).slice(0,60),date:str(basisIn.date)};if(basis.date&&!isDay(basis.date))fail('Проверьте дату договора');
  const rawLines=b.lines===undefined?old?.lines:b.lines;if(!Array.isArray(rawLines)||!rawLines.length)fail('Добавьте хотя бы одну строку');if(rawLines.length>500)fail('Не больше 500 строк');
  const used=new Set();const okei=c.cfg.accounting.okei;
  const lines=rawLines.map((l,i)=>{const name=str(l.name);if(!name||name.length>1000)fail(`Строка ${i+1}: укажите наименование`);const unit=UNITS.includes(l.unit)?l.unit:'unit';const [defCode,defName]=okei[unit]||['','шт'];const code=l.okei===undefined?defCode:str(l.okei);if(code&&!/^\d{3,4}$/.test(code))fail(`Строка ${i+1}: код ОКЕИ — 3–4 цифры`);
   const shiftIds=[...new Set(Array.isArray(l.shiftIds)?l.shiftIds.map(String):[])],part=l.part==='overtime'?'overtime':'base';
   for(const id of shiftIds){if(used.has(id+'|'+part))fail('Одна и та же работа указана в двух строках');used.add(id+'|'+part);const s=d.shifts.find(x=>x.id===id);if(!s)fail('Работа не найдена: '+id);const w=workRow(d,s);if(w.clientId!==clientId)fail('Работа от '+w.date+' относится к другому покупателю',409);if(s.realizationId&&s.realizationId!==old?.id){const other=(d.realizations||[]).find(x=>x.id===s.realizationId);fail(`Работа от ${w.date} уже в реализации №${other?.number||'?'}`,409)}if(c.cfg.accounting.workCheckRequired&&w.check.status!=='checked')fail(`Работа от ${w.date} (${w.equipment}) не проверена бухгалтерией`,409)}
   return {id:str(l.id)||'ln_'+crypto.randomUUID().slice(0,8),name,unit,okei:code,unitName:str(l.unitName)||defName,shiftIds,part,orderId:str(l.orderId),...calcLine(l.quantity,l.rate,vatRate,pricesIncludeVat)}});
  const totals={net:round(lines.reduce((s,l)=>s+l.net,0)),vat:round(lines.reduce((s,l)=>s+l.vat,0)),gross:round(lines.reduce((s,l)=>s+l.gross,0))};
  let number=str(b.number??old?.number);if(!number)number=nextNumber(d,entity.id,date);if(number.length>40)fail('Номер до 40 символов');
  if((d.realizations||[]).some(r=>r.id!==old?.id&&r.legalEntityId===entity.id&&r.date.slice(0,4)===date.slice(0,4)&&String(r.number)===number))fail(`Номер ${number} уже занят в ${date.slice(0,4)} году`,409);
  const orderIds=[...new Set([...lines.map(l=>l.orderId).filter(Boolean),...(Array.isArray(b.orderIds)?b.orderIds:old?.orderIds||[])])].filter(id=>d.orders.some(o=>o.id===id&&o.clientId===clientId));
  return {number,date,clientId,legalEntityId:entity.id,vatRate,pricesIncludeVat,basis,lines,totals,orderIds,operation:str(b.operation??old?.operation)||'Услуги оказаны в полном объеме',comment:str(b.comment??old?.comment).slice(0,2000)};
 }
 function reserve(d,r){for(const s of d.shifts)if(s.realizationId===r.id)s.realizationId='';for(const l of r.lines)for(const id of l.shiftIds){const s=d.shifts.find(x=>x.id===id);if(s)s.realizationId=r.id}}
 function requisites(d,r){const e=entityOf(d,r.legalEntityId),c=d.clients.find(x=>x.id===r.clientId)||{},cfg=settings(d);const problems=[];
  if(!e)problems.push('нет реквизитов нашей организации');else{if(!/^\d{10}(\d{2})?$/.test(e.inn||''))problems.push('ИНН нашей организации');if(String(e.inn||'').length===10&&!/^\d{9}$/.test(e.kpp||''))problems.push('КПП нашей организации');if(!str(e.address))problems.push('адрес нашей организации')}
  const ci=String(c.inn||'').replace(/\D/g,'');if(!/^\d{10}(\d{2})?$/.test(ci))problems.push('ИНН покупателя');if(ci.length===10&&!/^\d{9}$/.test(String(c.kpp||'').replace(/\D/g,'')))problems.push('КПП покупателя');if(!str(c.legalAddress||c.address))problems.push('юридический адрес покупателя');
  return {problems,seller:e&&{name:e.name,inn:e.inn,kpp:e.kpp,address:e.address,bankAccount:e.bankAccount,bankName:e.bankName,bik:e.bik,correspondentAccount:e.correspondentAccount,edoId:e.edoId||''},buyer:{name:c.fullName||c.name,inn:ci,kpp:String(c.kpp||'').replace(/\D/g,''),address:c.legalAddress||c.address||'',edoId:c.edoId||''},signer:{name:cfg.accounting.signerName||e?.signatoryName||'',position:cfg.accounting.signerPosition||e?.signatoryPosition||'Генеральный директор'}}}
 function xmlFor(d,r){const q=requisites(d,r);if(q.problems.length)fail('Для ЭДО не хватает: '+q.problems.join(', '),409);return Edo.updXml(r,q.seller,q.buyer,q.signer,{program:'ПРОМЕТЕЙ CRM '+require('../package.json').version})}

 // ---------- печатные формы ----------
 const h=v=>String(v??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
 const rub=n=>new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(n)||0);
 const page=(title,body,landscape)=>`<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${h(title)}</title><style>@page{size:A4 ${landscape?'landscape':'portrait'};margin:10mm}body{font-family:Arial,'DejaVu Sans',sans-serif;font-size:9px;color:#000}table{border-collapse:collapse;width:100%}td,th{border:1px solid #000;padding:2px 3px;vertical-align:top}th{font-weight:normal;background:#f2f2f2}.n{text-align:right;white-space:nowrap}.c{text-align:center}.nb td{border:0;padding:1px 3px}.box{border:2px solid #000;padding:4px}.h1{font-size:13px;font-weight:bold}.small{font-size:7px;color:#333}.sig td{border:0;border-bottom:1px solid #000;height:18px}.sig .l{border:0;width:1%;white-space:nowrap}</style><body>${body}</body></html>`;
 function updHtml(d,r,on=true){const q=requisites(d,r),s=q.seller||{},b=q.buyer,e=entityOf(d,r.legalEntityId)||{},f=fax(e,on),im=(x,hh)=>x?`<img src="${x.uri}" alt="" style="height:${hh}px;vertical-align:bottom">`:'',rate=r.vatRate==='none'?'без НДС':r.vatRate+'%';
  const rows=r.lines.map((l,i)=>`<tr><td class="c">${i+1}</td><td>${h(l.name)}</td><td class="c">${h(l.okei||'—')}</td><td class="c">${h(l.unitName)}</td><td class="n">${h(String(l.quantity).replace('.',','))}</td><td class="n">${rub(l.price)}</td><td class="n">${rub(l.net)}</td><td class="c">без акциза</td><td class="c">${rate}</td><td class="n">${r.vatRate==='none'?'без НДС':rub(l.vat)}</td><td class="n">${rub(l.gross)}</td></tr>`).join('');
  return page('УПД №'+r.number,`<table class="nb"><tr><td style="width:16%" class="box"><b>Универсальный передаточный документ</b><br><br>Статус: <b>${r.vatRate==='none'?2:1}</b><div class="small">1 — счёт-фактура и передаточный документ (акт)<br>2 — передаточный документ (акт)</div></td><td>
   <div class="h1">Счёт-фактура № ${h(r.number)} от ${Edo.ruDate(r.date)}</div><div>Исправление № — от —</div>
   <table class="nb"><tr><td style="width:28%">Продавец:</td><td><b>${h(s.name)}</b></td></tr><tr><td>Адрес:</td><td>${h(s.address)}</td></tr><tr><td>ИНН/КПП продавца:</td><td>${h(s.inn)}${s.kpp?'/'+h(s.kpp):''}</td></tr><tr><td>Грузоотправитель и его адрес:</td><td>—</td></tr><tr><td>Грузополучатель и его адрес:</td><td>—</td></tr><tr><td>К платёжно-расчётному документу №</td><td>—</td></tr><tr><td>Документ об отгрузке:</td><td>№ п/п 1–${r.lines.length} № ${h(r.number)} от ${Edo.ruDate(r.date)}</td></tr><tr><td>Покупатель:</td><td><b>${h(b.name)}</b></td></tr><tr><td>Адрес:</td><td>${h(b.address)}</td></tr><tr><td>ИНН/КПП покупателя:</td><td>${h(b.inn)}${b.kpp?'/'+h(b.kpp):''}</td></tr><tr><td>Валюта: наименование, код</td><td>Российский рубль, 643</td></tr></table></td></tr></table>
   <table style="margin-top:6px"><thead><tr><th>№</th><th>Наименование товара (описание выполненных работ, оказанных услуг)</th><th>Код ОКЕИ</th><th>Ед. изм.</th><th>Кол-во</th><th>Цена за ед. без НДС</th><th>Стоимость без НДС</th><th>Акциз</th><th>Ставка</th><th>Сумма НДС</th><th>Стоимость с НДС</th></tr></thead><tbody>${rows}<tr><td></td><td colspan="5"><b>Всего к оплате</b></td><td class="n"><b>${rub(r.totals.net)}</b></td><td class="c">X</td><td></td><td class="n"><b>${r.vatRate==='none'?'без НДС':rub(r.totals.vat)}</b></td><td class="n"><b>${rub(r.totals.gross)}</b></td></tr></tbody></table>
   <table class="sig" style="margin-top:10px"><tr><td class="l">Руководитель организации</td><td style="width:22%;text-align:center">${im(f.sig,26)}</td><td style="width:22%">${h(q.signer.name)}</td><td class="l">Главный бухгалтер</td><td style="width:22%;text-align:center">${im(f.acc,26)}</td><td style="width:15%">${h(e.accountantName||'')}</td></tr></table>
   <table class="nb" style="margin-top:8px"><tr><td style="width:30%">Основание передачи (сдачи) / получения (приёмки)</td><td>${r.basis?.number?`${h(r.basis.name)} № ${h(r.basis.number)}${r.basis.date?' от '+Edo.ruDate(r.basis.date):''}`:'Без документа-основания'}</td></tr><tr><td>Данные о транспортировке и грузе</td><td>—</td></tr></table>
   <table class="nb" style="margin-top:6px"><tr><td style="width:50%;vertical-align:top"><b>Товар (груз) передал / услуги, результаты работ сдал</b><table class="sig"><tr><td>${h(q.signer.position)}</td><td style="text-align:center">${im(f.sig,26)}</td><td>${h(q.signer.name)}</td></tr></table>Дата отгрузки, передачи (сдачи): ${Edo.ruDate(r.date)}<br>Иные сведения: ${h(r.operation)}<br><br><b>${h(s.name)}, ИНН/КПП ${h(s.inn)}${s.kpp?'/'+h(s.kpp):''}</b><br><span style="position:relative;display:inline-block">М.П.${f.stamp?`<img src="${f.stamp.uri}" alt="" style="position:absolute;left:24px;top:-70px;height:115px;opacity:.9">`:''}</span></td><td style="vertical-align:top"><b>Товар (груз) получил / услуги, результаты работ принял</b><table class="sig"><tr><td></td><td></td><td></td></tr></table>Дата получения (приёмки): ____________<br>Иные сведения о получении, приёмке: ____________<br><br><b>${h(b.name)}, ИНН/КПП ${h(b.inn)}${b.kpp?'/'+h(b.kpp):''}</b><br>М.П.</td></tr></table>`,true)}
 function reconciliation(d,clientId,from,to){
  const c=d.clients.find(x=>x.id===clientId);if(!c)fail('Покупатель не найден',404);if(!isDay(from)||!isDay(to)||from>to)fail('Проверьте период');
  const docs=(d.realizations||[]).filter(r=>r.status==='posted'&&r.clientId===clientId),pays=(d.payments||[]).filter(p=>p.clientId===clientId);
  const opening=round(docs.filter(r=>r.date<from).reduce((s,r)=>s+r.totals.gross,0)-pays.filter(p=>p.date<from).reduce((s,p)=>s+p.amount,0));
  const rows=[...docs.filter(r=>r.date>=from&&r.date<=to).map(r=>({date:r.date,doc:`Реализация (УПД) № ${r.number} от ${Edo.ruDate(r.date)}`,debit:r.totals.gross,credit:0})),...pays.filter(p=>p.date>=from&&p.date<=to).map(p=>({date:p.date,doc:`Оплата${p.number?' (п/п № '+p.number+')':''} от ${Edo.ruDate(p.date)}`,debit:0,credit:p.amount}))].sort((a,b)=>a.date.localeCompare(b.date)||b.debit-a.debit);
  const debit=round(rows.reduce((s,r)=>s+r.debit,0)),credit=round(rows.reduce((s,r)=>s+r.credit,0));
  return {client:{id:c.id,name:c.fullName||c.name,inn:c.inn||''},entity:entityOf(d,'')?.name||'',from,to,opening,rows,debit,credit,closing:round(opening+debit-credit)};
 }
 function reconciliationHtml(d,x,on=true){const e=entityOf(d,'')||{},cfg=settings(d),f=fax(e,on);const bal=v=>v>0?`${rub(v)} в пользу ${h(e.name||'продавца')}`:v<0?`${rub(-v)} в пользу ${h(x.client.name)}`:'0,00';
  return page('Акт сверки',`<div class="h1" style="text-align:center">Акт сверки взаимных расчётов</div><p style="text-align:center">за период с ${Edo.ruDate(x.from)} по ${Edo.ruDate(x.to)}<br>между ${h(e.name)} и ${h(x.client.name)}${x.client.inn?' (ИНН '+h(x.client.inn)+')':''}</p>
  <p>Мы, нижеподписавшиеся, составили настоящий акт сверки о том, что состояние взаимных расчётов по данным учёта следующее:</p>
  <table><thead><tr><th>Дата</th><th>Документ</th><th>Дебет</th><th>Кредит</th></tr></thead><tbody><tr><td colspan="2"><b>Сальдо начальное</b></td><td class="n">${x.opening>0?rub(x.opening):''}</td><td class="n">${x.opening<0?rub(-x.opening):''}</td></tr>${x.rows.map(r=>`<tr><td>${Edo.ruDate(r.date)}</td><td>${h(r.doc)}</td><td class="n">${r.debit?rub(r.debit):''}</td><td class="n">${r.credit?rub(r.credit):''}</td></tr>`).join('')}<tr><td colspan="2"><b>Обороты за период</b></td><td class="n"><b>${rub(x.debit)}</b></td><td class="n"><b>${rub(x.credit)}</b></td></tr><tr><td colspan="2"><b>Сальдо конечное</b></td><td class="n"><b>${x.closing>0?rub(x.closing):''}</b></td><td class="n"><b>${x.closing<0?rub(-x.closing):''}</b></td></tr></tbody></table>
  <p>По данным ${h(e.name)} на ${Edo.ruDate(x.to)} задолженность: <b>${bal(x.closing)}</b>.</p>
  <table class="nb" style="margin-top:20px"><tr><td style="width:50%">От ${h(e.name)}<br><br>${h(cfg.accounting.signerPosition)} ${f.sig?`<img src="${f.sig.uri}" alt="" style="height:30px;vertical-align:bottom">`:'____________'} ${h(cfg.accounting.signerName||e.signatoryName||'')}<br><br><span style="position:relative;display:inline-block">М.П.${f.stamp?`<img src="${f.stamp.uri}" alt="" style="position:absolute;left:24px;top:-70px;height:115px;opacity:.9">`:''}</span></td><td>От ${h(x.client.name)}<br><br>____________ / ____________ /<br><br>М.П.</td></tr></table>`)}
 function updOdt(d,r,on=true){const q=requisites(d,r),s=q.seller||{},b=q.buyer,e=entityOf(d,r.legalEntityId)||{},f=fax(e,on),sg=(x,hh=0.9)=>x?{b64:x.b64,h:hh,w:hh*x.ratio}:null,vatFree=r.vatRate==='none',rate=vatFree?'без НДС':r.vatRate+'%',P=Odt.para;const ii=(x)=>`${x.inn||''}${x.kpp?'/'+x.kpp:''}`;
  const head=Odt.table({widths:[4.5,6,17.2],border:false,rows:[
   [{text:['Универсальный','передаточный','документ'],bold:true,border:true},{text:`Счёт-фактура № ${r.number} от ${Edo.ruDate(r.date)}`,bold:true,size:11,colspan:2}],
   [{text:`Статус: ${vatFree?2:1}`,bold:true,border:true},{text:'Исправление № — от —',colspan:2}],
   [{text:['1 — счёт-фактура и передаточный документ (акт)','2 — передаточный документ (акт)'],size:6},'Продавец:',{text:s.name||'',bold:true}],
   ['','Адрес:',s.address||''],['','ИНН/КПП продавца:',ii(s)],['','Грузоотправитель и его адрес:','—'],['','Грузополучатель и его адрес:','—'],['','К платёжно-расчётному документу №','— от —'],
   ['','Документ об отгрузке:',`№ п/п 1–${r.lines.length} № ${r.number} от ${Edo.ruDate(r.date)}`],['','Покупатель:',{text:b.name,bold:true}],['','Адрес:',b.address],['','ИНН/КПП покупателя:',ii(b)],['','Валюта: наименование, код','Российский рубль, 643'],['','Идентификатор государственного контракта','—']]});
  const c=(t,o={})=>({text:t,align:'center',size:7,...o}),n=t=>({text:t,align:'end'});
  const items=Odt.table({widths:[0.7,10,1.2,1.4,1.6,2.2,2.6,1.5,1.3,2.4,2.8],size:7.5,rows:[
   [c('№ п/п'),c('Наименование товара (описание выполненных работ, оказанных услуг), имущественного права'),c('Код ОКЕИ'),c('Ед. изм.'),c('Коли-чество (объём)'),c('Цена (тариф) за единицу'),c('Стоимость без налога — всего'),c('В том числе акциз'),c('Нало-говая ставка'),c('Сумма налога'),c('Стоимость с налогом — всего')],
   [c('А'),c('1а'),c('2'),c('2а'),c('3'),c('4'),c('5'),c('6'),c('7'),c('8'),c('9')],
   ...r.lines.map((l,i)=>[c(String(i+1)),l.name,c(l.okei||'—'),c(l.unitName),n(String(l.quantity).replace('.',',')),n(rub(l.price)),n(rub(l.net)),c('без акциза'),c(rate),n(vatFree?'без НДС':rub(l.vat)),n(rub(l.gross))]),
   [{text:''},{text:'Всего к оплате',bold:true,colspan:5},{text:rub(r.totals.net),align:'end',bold:true},c('X'),{text:''},{text:vatFree?'без НДС':rub(r.totals.vat),align:'end',bold:true},{text:rub(r.totals.gross),align:'end',bold:true}]]});
  const u=t=>({text:t||'',underline:true,align:'center'}),cap=t=>({text:t,size:6,align:'center'});
  const sign=Odt.table({widths:[5,3.5,5,0.6,5,3.5,5.1],border:false,rows:[['Руководитель организации или иное уполномоченное лицо',f.sig?{...u(''),text:undefined,images:[sg(f.sig)]}:u(''),u(q.signer.name),'','Главный бухгалтер или иное уполномоченное лицо',f.acc?{...u(''),text:undefined,images:[sg(f.acc)]}:u(''),u(e.accountantName||'')],['',cap('(подпись)'),cap('(ф.и.о.)'),'','',cap('(подпись)'),cap('(ф.и.о.)')]]});
  const basis=r.basis?.number?`${r.basis.name} № ${r.basis.number}${r.basis.date?' от '+Edo.ruDate(r.basis.date):''}`:'Без документа-основания';
  const base=Odt.table({widths:[7,20.7],border:false,rows:[['Основание передачи (сдачи) / получения (приёмки)',u(basis)],['Данные о транспортировке и грузе',u('—')]]});
  const sides=Odt.table({widths:[13.85,13.85],border:false,rows:[
   [{text:'Товар (груз) передал / услуги, результаты работ, права сдал',bold:true},{text:'Товар (груз) получил / услуги, результаты работ, права принял',bold:true}],
   [f.sig?{images:[sg(f.sig,1)],imagesBefore:q.signer.position+'   ',imagesAfter:'   '+q.signer.name}:`${q.signer.position}   ________________   ${q.signer.name}`,'________________   ________________   ________________'],
   [`Дата отгрузки, передачи (сдачи): ${Edo.ruDate(r.date)}`,'Дата получения (приёмки): «___» ____________ 20___ г.'],
   [`Иные сведения об отгрузке, передаче: ${r.operation}`,'Иные сведения о получении, приёмке: ________________'],
   ['Ответственный за правильность оформления факта хозяйственной жизни: ________________','Ответственный за правильность оформления факта хозяйственной жизни: ________________'],
   [{text:`${s.name||''}, ИНН/КПП ${ii(s)}`,bold:true},{text:`${b.name}, ИНН/КПП ${ii(b)}`,bold:true}],[f.stamp?{images:[{b64:f.stamp.b64,h:3.4,w:3.4*f.stamp.ratio,float:{x:0.6,y:-2.4}}],imagesBefore:'М.П.'}:'М.П.','М.П.']]});
  return Odt.document([head,items,sign,base,sides],{landscape:true})}
 function reconOdt(d,x,on=true){const e=entityOf(d,'')||{},cfg=settings(d),P=Odt.para,f=fax(e,on);const bal=v=>v>0?`${rub(v)} руб. в пользу ${e.name||'продавца'}`:v<0?`${rub(-v)} руб. в пользу ${x.client.name}`:'отсутствует';const n=(v,bold)=>({text:v?rub(v):'',align:'end',bold});
  const t=Odt.table({widths:[2.4,10.6,3,3],rows:[[{text:'Дата',bold:true,align:'center'},{text:'Документ',bold:true,align:'center'},{text:'Дебет',bold:true,align:'center'},{text:'Кредит',bold:true,align:'center'}],[{text:'Сальдо начальное',bold:true,colspan:2},n(Math.max(x.opening,0),true),n(Math.max(-x.opening,0),true)],...x.rows.map(r=>[Edo.ruDate(r.date),r.doc,n(r.debit),n(r.credit)]),[{text:'Обороты за период',bold:true,colspan:2},n(x.debit,true),n(x.credit,true)],[{text:'Сальдо конечное',bold:true,colspan:2},n(Math.max(x.closing,0),true),n(Math.max(-x.closing,0),true)]]});
  const sig=Odt.table({widths:[9.5,9.5],border:false,rows:[[`От ${e.name||''}`,`От ${x.client.name}`],[' ',' '],[f.sig?{images:[{b64:f.sig.b64,h:1,w:f.sig.ratio}],imagesBefore:(cfg.accounting.signerPosition||'Генеральный директор')+'  ',imagesAfter:'  '+(cfg.accounting.signerName||e.signatoryName||'')}:`${cfg.accounting.signerPosition||'Генеральный директор'} ________________ ${cfg.accounting.signerName||e.signatoryName||''}`,'________________ / ________________ /'],[' ',' '],[f.stamp?{images:[{b64:f.stamp.b64,h:3.4,w:3.4*f.stamp.ratio,float:{x:0.6,y:-2.4}}],imagesBefore:'М.П.'}:'М.П.','М.П.']]});
  return Odt.document([P('Акт сверки взаимных расчётов',{align:'center',bold:true,size:12}),P(`за период с ${Edo.ruDate(x.from)} по ${Edo.ruDate(x.to)}`,{align:'center',size:9}),P(`между ${e.name||''} и ${x.client.name}${x.client.inn?' (ИНН '+x.client.inn+')':''}`,{align:'center',size:9}),P(' '),P('Мы, нижеподписавшиеся, составили настоящий акт сверки о том, что состояние взаимных расчётов по данным учёта следующее:',{size:9}),t,P(`По данным ${e.name||''} на ${Edo.ruDate(x.to)} задолженность ${bal(x.closing)}.`,{bold:true,size:9}),P(' '),sig])}
 function docxFor(d,r,t,on){const e=entityOf(d,r.legalEntityId)||{},c=d.clients.find(x=>x.id===r.clientId)||{};const fs=require('node:fs');
  const images={};if(on)for(const [k,fld] of [['signature','signatureImage'],['stamp','stampImage'],['accountant','accountantSignatureImage']]){const x=imgData(e[fld]);if(x)images[k]={...x}}const lg=imgData(e.logo);if(lg)images.logo=lg;
  const items=r.lines.map(l=>({description:l.name,quantity:l.quantity,unit:l.unit||l.unitName,rate:l.price,priceNet:l.price,gross:l.gross,net:l.net,vat:r.vatRate==='none'?null:l.vat,okei:l.okei||''}));
  return Docx.fill(fs.readFileSync(files.templateFile?files.templateFile(t):t.path),{doc:{number:r.number,date:r.date},entity:e,client:{...c,name:c.fullName||c.name,legalAddress:c.legalAddress||c.address},order:{},object:{},items,totals:{totalGross:r.totals.gross,totalNet:r.totals.net,vatTotal:r.totals.vat,vatRate:r.vatRate==='none'?0:r.vatRate},images})}
 async function pdf(form){const os=require('node:os'),fs=require('node:fs'),path=require('node:path');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'prometey-acc-'));const out=path.join(dir,'doc.pdf');try{await renderForm(form,out);return fs.readFileSync(out)}finally{fs.rmSync(dir,{recursive:true,force:true})}}

 // ---------- отчёты ----------
 function debts(d){const ps=payState(d),rows=new Map();for(const r of (d.realizations||[]).filter(r=>r.status==='posted')){const x=rows.get(r.clientId)||rows.set(r.clientId,{clientId:r.clientId,realized:0,paid:0,debt:0,overdue:0,last:''}).get(r.clientId);const v=realizationView(d,r,ps);x.realized=round(x.realized+r.totals.gross);x.debt=round(x.debt+v.debt);if(v.overdue)x.overdue=round(x.overdue+v.debt);if(r.date>x.last)x.last=r.date}
  for(const p of d.payments||[]){const x=rows.get(p.clientId)||rows.set(p.clientId,{clientId:p.clientId,realized:0,paid:0,debt:0,overdue:0,last:''}).get(p.clientId);x.paid=round(x.paid+p.amount)}
  return [...rows.values()].map(x=>({...x,client:d.clients.find(c=>c.id===x.clientId)?.name||'—',advance:ps.advance.get(x.clientId)||0,balance:round(x.realized-x.paid)})).sort((a,b)=>b.balance-a.balance)}
 function sales(d,from,to){if((from&&!isDay(from))||(to&&!isDay(to)))fail('Проверьте период');const list=(d.realizations||[]).filter(r=>r.status==='posted'&&(!from||r.date>=from)&&(!to||r.date<=to)).sort((a,b)=>a.date.localeCompare(b.date));
  const byClient=new Map(),byRate=new Map();for(const r of list){const c=byClient.get(r.clientId)||byClient.set(r.clientId,{clientId:r.clientId,client:d.clients.find(x=>x.id===r.clientId)?.name||'—',count:0,net:0,vat:0,gross:0}).get(r.clientId);c.count++;c.net=round(c.net+r.totals.net);c.vat=round(c.vat+r.totals.vat);c.gross=round(c.gross+r.totals.gross);const k=String(r.vatRate);const v=byRate.get(k)||byRate.set(k,{rate:r.vatRate,net:0,vat:0,gross:0}).get(k);v.net=round(v.net+r.totals.net);v.vat=round(v.vat+r.totals.vat);v.gross=round(v.gross+r.totals.gross)}
  const register=list.map(r=>{const c=d.clients.find(x=>x.id===r.clientId)||{};return {id:r.id,date:r.date,number:r.number,client:c.name||'—',inn:c.inn||'',kpp:c.kpp||'',vatRate:r.vatRate,net:r.totals.net,vat:r.totals.vat,gross:r.totals.gross,edoStatus:r.edoStatus||'none'}});
  return {from,to,totals:{count:list.length,net:round(list.reduce((s,r)=>s+r.totals.net,0)),vat:round(list.reduce((s,r)=>s+r.totals.vat,0)),gross:round(list.reduce((s,r)=>s+r.totals.gross,0))},byClient:[...byClient.values()].sort((a,b)=>b.gross-a.gross),byRate:[...byRate.values()],register}}
 function ordersControl(d,from,to){const byOrder=new Map();for(const s of d.shifts){if((from&&s.date<from)||(to&&s.date>to))continue;const w=workRow(d,s);(byOrder.get(w.orderId)||byOrder.set(w.orderId,[]).get(w.orderId)).push(w)}const items=new Map();for(const i of d.orderItems)if(!i.archivedAt)items.set(i.orderId,(items.get(i.orderId)||0)+i.saleRate*i.quantity);const docsByOrder=new Map();for(const r of (d.realizations||[]).filter(r=>r.status==='posted'))for(const id of r.orderIds||[])(docsByOrder.get(id)||docsByOrder.set(id,[]).get(id)).push(r);
  return d.orders.filter(o=>!o.archivedAt&&o.status!=='cancelled').map(o=>{const plan=round(items.get(o.id)||0);const work=byOrder.get(o.id)||[];const actual=round(work.reduce((s,w)=>s+(w.sum||0),0)),checked=round(work.filter(w=>w.check.status==='checked'||w.realizationId).reduce((s,w)=>s+(w.sum||0),0));const docs=docsByOrder.get(o.id)||[];const billed=round(docs.reduce((s,r)=>s+r.lines.filter(l=>l.orderId===o.id||(!l.orderId&&r.orderIds.length===1)).reduce((z,l)=>z+l.gross,0),0));
  return {id:o.id,number:o.number,name:o.name,client:d.clients.find(c=>c.id===o.clientId)?.name||'—',manager:d.users.find(u=>u.id===o.managerId)?.name||'—',status:o.status,plan,actual,checked,billed,toBill:round(checked-billed),unpriced:work.filter(w=>!w.priced).length,unchecked:work.filter(w=>!w.realizationId&&w.check.status!=='checked').length,open:round(work.filter(w=>!w.realizationId&&w.priced&&w.check.status!=='rejected').reduce((s,w)=>s+(w.sum||0),0))}}).filter(x=>x.plan||x.actual||x.billed).sort((a,b)=>b.toBill-a.toBill)}
 const csv=rows=>'﻿'+rows.map(r=>r.map(v=>{let s=String(v??'');if(/^\s*[=+@-]/.test(s)&&!/^-?\d/.test(s.trim()))s="'"+s;return /[";'\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s}).join(';')).join('\r\n')+'\r\n';
 const num=v=>String(v).replace('.',',');

 // ---------- маршрутизация ----------
 return async function handle(req,res,url,u,b,send){
  const p=url.pathname,q=url.searchParams,method=req.method;
  const tx=fn=>store.transaction(d=>{const c=ctx(d,u);const out=fn(d,c);return {changed:out.changed!==false,body:out.body??out}}).body;
  const read=fn=>{const d=store.read();const c=ctx(d,u);need(c,'read');return fn(d,c)};
  const audit=(d,action,id,details)=>{d.audit.unshift({id:'log_'+crypto.randomUUID(),at:new Date().toISOString(),userId:u.id,action,entity:'accounting',entityId:id,details:String(details).slice(0,300)});d.audit=d.audit.slice(0,1000)};
  const file=(name,type,buf,inline=false)=>{res.statusCode=200;res.setHeader('Content-Type',type);res.setHeader('Content-Length',buf.length);res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Disposition',`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);res.end(buf)};
  {const r=await finance({p,q,method,b,u,tx,read,need,audit,file,send});if(r!==undefined)return r}

  if(p==='/api/accounting/tochka/status'&&method==='GET')return send(200,read((d,c)=>({...tochka.status(),canEdit:c.edit,auto:{...auto,enabled:d.settings?.accounting?.tochkaAutoPost===true}})));
  if(p==='/api/accounting/tochka/config'&&method==='POST'){
   const result=tx((d,c)=>{need(c,'edit');
    if(typeof b.enabled!=='boolean')fail('Передайте enabled=true или false');
    d.settings||={};d.settings.accounting||={};d.settings.accounting.tochkaAutoPost=b.enabled;
    audit(d,'tochka.auto.setting','tochka',b.enabled?'Авторазнесение включено':'Авторазнесение выключено');
    return {enabled:b.enabled};
   });
   if(result.enabled)void autoSync();
   return send(200,result);
  }
  const ourTochkaAccounts=()=>read(d=>(d.legalEntities||[]).filter(e=>String(e.bik||'').replace(/\D/g,'')==='044525104'&&/^\d{20}$/.test(String(e.bankAccount||'').replace(/\D/g,''))).map(e=>String(e.bankAccount).replace(/\D/g,'')+'/044525104'));
  if(p==='/api/accounting/tochka/accounts'&&method==='GET')return send(200,await tochka.accounts(ourTochkaAccounts()));
  if(p==='/api/accounting/tochka/incomings'&&method==='GET'){
   const clients=read(d=>d.clients.filter(c=>!c.archivedAt).map(c=>({id:c.id,name:c.name,inn:c.inn})));
   const now=today(),from=q.get('from')||now.slice(0,8)+'01',to=q.get('to')||now;
   const result=await tochka.incoming({from,to,requestedAccount:q.get('accountId')||'',clientIndex:clients,fallbackAccounts:ourTochkaAccounts()});
   if(result.state!=='ready')return send(200,{...result,matching:{all:0,matched:0,duplicate:0,review:0}});
   const preview=read(d=>{
    const report=Reconcile.planned(d,result.rows);
    report.rows=report.rows.map(x=>{
     if(x.status!=='review'||!x.clientId||x.reason!=='В назначении платежа нет точного номера счёта или сделки')return x;
     const account=(d.legalEntities||[]).find(e=>digits(e.bankAccount)+'/'+digits(e.bik)===x.accountId);
     const candidates=(d.orders||[]).filter(o=>!o.archivedAt&&o.status!=='cancelled'&&o.clientId===x.clientId&&account&&(!o.legalEntityId||o.legalEntityId===account.id))
      .map(o=>({id:o.id,number:o.number,name:o.name})).slice(0,100);
     return {...x,candidates};
    });
    return report;
   });
   return send(200,{...result,rows:result.rows.map((r,i)=>({...r,reconcile:preview.rows[i]})),matching:preview.totals});
  }
  if(p==='/api/accounting/tochka/reconcile'&&method==='POST'){
   // Resolve transaction facts directly from the bank, not from caller-controlled rows.
   read((d,c)=>{need(c,'edit');return true});
   const clients=read(d=>d.clients.filter(c=>!c.archivedAt).map(c=>({id:c.id,name:c.name,inn:c.inn})));
   const now=today(),from=str(b.from)||now.slice(0,8)+'01',to=str(b.to)||now;
   const result=await tochka.incoming({from,to,requestedAccount:str(b.accountId),clientIndex:clients,fallbackAccounts:ourTochkaAccounts()});
   if(result.state!=='ready')return send(200,{state:result.state,created:0,review:0,duplicate:0,total:0});
   const out=tx((d,c)=>{need(c,'edit');
    const manual=b.manual&&typeof b.manual==='object'&&!Array.isArray(b.manual)?b.manual:{};
    const r=Reconcile.apply(d,result.rows,{userId:u.id,manual});
    if(r.created)audit(d,'payment.tochka.reconcile','tochka',`Точка: разнесено ${r.created} оплат на ${Edo.money2(r.total)} ₽`);
    return r;
   });
   return send(200,{state:'ready',...out});
  }
  if(p==='/api/accounting/summary'&&method==='GET')return send(200,read((d,c)=>{const w=workList(d,new URLSearchParams()).totals,m=today().slice(0,7),ps=payState(d);const posted=(d.realizations||[]).filter(r=>r.status==='posted');return {canEdit:c.edit,work:w,drafts:(d.realizations||[]).filter(r=>r.status==='draft').length,month:{count:posted.filter(r=>r.date.startsWith(m)).length,gross:round(posted.filter(r=>r.date.startsWith(m)).reduce((s,r)=>s+r.totals.gross,0))},debt:round(posted.reduce((s,r)=>s+(ps.state.get(r.id)?.debt||0),0)),overdue:round(posted.map(r=>realizationView(d,r,ps)).filter(v=>v.overdue).reduce((s,v)=>s+v.debt,0)),notSent:posted.filter(r=>!['sent','signed'].includes(r.edoStatus||'none')).length,settings:{workCheckRequired:c.cfg.accounting.workCheckRequired,vat:c.cfg.vat,okei:c.cfg.accounting.okei}}}));
  if(p==='/api/accounting/signers'&&method==='GET')return send(200,read((d,c)=>({canEdit:c.edit,canSettings:Access.at(c.p,'settings','yes'),entities:(d.legalEntities||[]).filter(e=>!e.archivedAt).map(e=>({id:e.id,name:e.shortName||e.name,signatoryName:e.signatoryName||'',signatoryPosition:e.signatoryPosition||'',accountantName:e.accountantName||'',signatureImage:e.signatureImage||null,stampImage:e.stampImage||null,accountantSignatureImage:e.accountantSignatureImage||null})),templates:(d.templates||[]).filter(t=>t.type==='upd'&&!t.archivedAt).map(t=>({id:t.id,name:t.name,isDefault:!!t.isDefault}))})));
  const sg=p.match(/^\/api\/accounting\/signers\/([^/]+)$/);
  if(sg&&method==='PATCH')return send(200,tx((d,c)=>{need(c,'edit');const e=(d.legalEntities||[]).find(x=>x.id===sg[1]);if(!e)fail('Организация не найдена',404);const name=str(b.accountantName).replace(/[<>]/g,'').slice(0,120);e.accountantName=name;e.updatedAt=new Date().toISOString();audit(d,'signers.update',e.id,'Главный бухгалтер: '+(name||'—'));return {id:e.id,accountantName:name}}));
  if(p==='/api/accounting/work'&&method==='GET')return send(200,read(d=>workList(d,q)));
  if(p==='/api/accounting/clients'&&method==='GET')return send(200,read(d=>d.clients.filter(c=>!c.archivedAt).map(c=>({id:c.id,name:c.name,fullName:c.fullName||'',inn:c.inn||'',kpp:c.kpp||'',legalAddress:c.legalAddress||c.address||'',edoId:c.edoId||'',ready:/^\d{10}(\d{2})?$/.test(c.inn||'')&&(String(c.inn).length===12||/^\d{9}$/.test(c.kpp||''))&&!!str(c.legalAddress||c.address)})).sort((a,b)=>a.name.localeCompare(b.name,'ru'))));
  const cl=p.match(/^\/api\/accounting\/clients\/([^/]+)$/);
  if(cl&&method==='PATCH')return send(200,tx((d,c)=>{need(c,'edit');const x=d.clients.find(z=>z.id===cl[1]);if(!x)fail('Покупатель не найден',404);const inn=str(b.inn??x.inn).replace(/\D/g,''),kpp=str(b.kpp??x.kpp).replace(/\D/g,'');if(inn&&!/^\d{10}(\d{2})?$/.test(inn))fail('ИНН — 10 или 12 цифр');if(kpp&&!/^\d{9}$/.test(kpp))fail('КПП — 9 цифр');const edoId=str(b.edoId??x.edoId);if(edoId.length>60||/[^\w.\-]/.test(edoId))fail('Идентификатор ЭДО: латиница, цифры, точка, дефис');Object.assign(x,{inn,kpp,legalAddress:str(b.legalAddress??x.legalAddress).slice(0,500),fullName:str(b.fullName??x.fullName).slice(0,300),edoId,updatedAt:new Date().toISOString()});audit(d,'client.requisites',x.id,x.name);return {id:x.id,inn,kpp,legalAddress:x.legalAddress,fullName:x.fullName,edoId}}));
  const wk=p.match(/^\/api\/accounting\/work\/([^/]+)$/);
  if(wk&&method==='PATCH')return send(200,tx((d,c)=>{need(c,'edit');const s=d.shifts.find(x=>x.id===wk[1]);if(!s)fail('Работа не найдена',404);if(s.realizationId){const r=(d.realizations||[]).find(x=>x.id===s.realizationId);fail(`Работа в реализации №${r?.number||'?'}. Сначала уберите её из реализации`,409)}
   if(b.unit!==undefined||b.billableQuantity!==undefined||b.saleRate!==undefined){const unit=b.unit??s.unit??'shift';if(!UNITS.includes(unit))fail('Укажите единицу');const n=(v,l)=>{const x=Number(v);if(!Number.isFinite(x)||x<0||x>1e12)fail('Некорректно: '+l);return x};s.unit=unit;s.billableQuantity=n(b.billableQuantity??s.billableQuantity,'количество');s.saleRate=n(b.saleRate??s.saleRate,'ставка клиенту');s.purchaseRate=n(b.purchaseRate??s.purchaseRate??0,'себестоимость');s.extras=n(b.extras??s.extras??0,'доп. расходы');if(!(s.billableQuantity>0))fail('Количество должно быть больше нуля')}
   if(b.docRef!==undefined)s.docRef=str(b.docRef).slice(0,100);if(b.comment!==undefined)s.comment=str(b.comment).slice(0,2000);s.updatedAt=new Date().toISOString();audit(d,'work.update',s.id,'Изменена работа от '+s.date);return workRow(d,s)}));
  if(p==='/api/accounting/work/check'&&method==='POST')return send(200,tx((d,c)=>{need(c,'edit');const ids=Array.isArray(b.ids)?[...new Set(b.ids.map(String))]:[];if(!ids.length||ids.length>2000)fail('Выберите работы');const status=b.status;if(!['checked','rejected','new'].includes(status))fail('Некорректный статус проверки');const comment=str(b.comment).slice(0,1000);if(status==='rejected'&&!comment)fail('Напишите, что исправить — менеджер увидит это в чате сделки');
   let done=0;const notes=new Map();for(const id of ids){const s=d.shifts.find(x=>x.id===id);if(!s)fail('Работа не найдена',404);if(s.realizationId)fail('Работа от '+s.date+' уже в реализации',409);const w=workRow(d,s);if(status==='checked'&&!w.priced)fail(`Работа от ${s.date} (${w.equipment}) без расценки — укажите количество и ставку`,409);s.check={status,by:u.id,at:new Date().toISOString(),comment};done++;if(status==='rejected'&&w.orderId)(notes.get(w.orderId)||notes.set(w.orderId,[]).get(w.orderId)).push(`${w.date} ${w.equipment}${w.plate?' ('+w.plate+')':''}`)}
   for(const [orderId,list] of notes)chatNote(d,u,orderId,`Бухгалтерия вернула на доработку: ${list.join('; ')}. Причина: ${comment}`);
   audit(d,'work.check',ids[0],`${status==='checked'?'Проверено':status==='rejected'?'Возвращено':'Снята отметка'}: ${done}`);return {ok:true,count:done}}));

  if(p==='/api/accounting/realizations/fill'&&method==='POST')return send(200,read((d,c)=>{need(c,'edit');const clientId=str(b.clientId);if(!d.clients.some(x=>x.id===clientId))fail('Выберите покупателя');const from=str(b.from),to=str(b.to);if((from&&!isDay(from))||(to&&!isDay(to)))fail('Проверьте период');const lines=proposeLines(d,c,{clientId,from,to,orderId:str(b.orderId),group:b.group==='shift'?'shift':'equipment',includeUnchecked:false},str(b.realizationId));
   const notReady=d.shifts.map(s=>workRow(d,s)).filter(w=>w.clientId===clientId&&!w.realizationId&&(!from||w.date>=from)&&(!to||w.date<=to)&&(!w.priced||(c.cfg.accounting.workCheckRequired&&w.check.status!=='checked'))).length;
   const contracts=(d.documents||[]).filter(x=>x.type==='contract'&&x.clientId===clientId&&x.status!=='cancelled').map(x=>({number:x.number,date:x.date||String(x.issuedAt||x.createdAt).slice(0,10)}));
   return {lines,notReady,contracts,vatRate:c.cfg.vat.defaultRate,pricesIncludeVat:c.cfg.vat.pricesIncludeVat}}));
  if(p==='/api/accounting/realizations'&&method==='GET')return send(200,read(d=>{const ps=payState(d);let list=(d.realizations||[]).map(r=>realizationView(d,r,ps));const from=q.get('from'),to=q.get('to');if(from)list=list.filter(r=>r.date>=from);if(to)list=list.filter(r=>r.date<=to);for(const k of ['clientId','status'])if(q.get(k))list=list.filter(r=>r[k]===q.get(k));if(q.get('edo'))list=list.filter(r=>(r.edoStatus||'none')===q.get('edo'));if(q.get('pay')==='debt')list=list.filter(r=>r.debt>0);if(q.get('pay')==='overdue')list=list.filter(r=>r.overdue);const query=str(q.get('q')).toLocaleLowerCase('ru');if(query)list=list.filter(r=>[r.number,r.client,r.clientInn,r.comment].some(v=>String(v).toLocaleLowerCase('ru').includes(query)));return list.sort((a,b)=>b.date.localeCompare(a.date)||String(b.number).localeCompare(String(a.number),'ru',{numeric:true})).map(({lines,...r})=>({...r,lineCount:lines.length}))}));
  if(p==='/api/accounting/realizations'&&method==='POST')return send(201,tx((d,c)=>{need(c,'edit');const v=buildRealization(d,c,u,b,null);const r={id:'rl_'+crypto.randomUUID(),...v,status:'draft',edoStatus:'none',fileGuid:crypto.randomUUID(),createdBy:u.id,createdAt:new Date().toISOString()};(d.realizations||=[]).push(r);reserve(d,r);audit(d,'realization.create',r.id,'Реализация №'+r.number);return realizationView(d,r)}));
  // УПД по сделке в одно окно: все выполненные работы сделки с ценой → проведённая реализация (УПД)
  const dealUpd=(d,c,orderId)=>{const o=d.orders.find(x=>x.id===str(orderId)&&!x.archivedAt);if(!o)fail('Сделка не найдена',404);const cl=d.clients.find(x=>x.id===o.clientId)||{};
   const works=d.shifts.map(s=>workRow(d,s)).filter(w=>w.orderId===o.id&&!w.realizationId);
   const lines=proposeLines(d,c,{clientId:o.clientId,orderId:o.id,includeUnchecked:true});
   const docs=(d.documents||[]).filter(x=>['contract','contract_invoice'].includes(x.type)&&x.status!=='cancelled'&&((x.orderIds||[]).includes(o.id)||(x.type==='contract'&&x.clientId===o.clientId))).sort((a,b)=>(a.type==='contract'?0:1)-(b.type==='contract'?0:1)||String(b.date).localeCompare(String(a.date)));
   const bd=docs[0];const basis=bd?{name:bd.type==='contract'?'Договор':'Договор-счёт',number:bd.number,date:String(bd.date||bd.issuedAt||'').slice(0,10)}:{name:'Заказ',number:o.number,date:String(o.createdAt||'').slice(0,10)};
   const entity=entityOf(d,'');const q=requisites(d,{legalEntityId:entity?.id,clientId:o.clientId});
   return {o,cl,works,lines,basis,entity,problems:q.problems}};
  if(p==='/api/accounting/deal-upd/preview'&&method==='POST')return send(200,read((d,c)=>{need(c,'edit');const x=dealUpd(d,c,b.orderId),vatRate=c.cfg.vat.defaultRate,pi=c.cfg.vat.pricesIncludeVat;
   const calc=x.lines.map(l=>({...l,...calcLine(l.quantity,l.rate,vatRate,pi)}));
   return {order:{id:x.o.id,number:x.o.number,name:x.o.name},client:{id:x.cl.id,name:x.cl.name,inn:x.cl.inn||'',kpp:x.cl.kpp||'',legalAddress:x.cl.legalAddress||x.cl.address||''},lines:calc,
    totals:{net:round(calc.reduce((a,l)=>a+l.net,0)),vat:round(calc.reduce((a,l)=>a+l.vat,0)),gross:round(calc.reduce((a,l)=>a+l.gross,0))},
    works:x.works.length,unpriced:x.works.filter(w=>!w.priced).length,rejected:x.works.filter(w=>w.check.status==='rejected').length,basis:x.basis,problems:x.problems,date:today(),vatRate,pricesIncludeVat:pi,
    done:(d.realizations||[]).filter(r=>(r.orderIds||[]).includes(x.o.id)).map(r=>({id:r.id,number:r.number,date:r.date,status:r.status,gross:r.totals.gross}))}}));
  if(p==='/api/accounting/deal-upd'&&method==='POST')return send(201,tx((d,c)=>{need(c,'edit');const x=dealUpd(d,c,b.orderId);if(!x.lines.length)fail('В сделке нет выполненных работ с ценой — внесите смены на вкладке «Смены»',409);
   const now=new Date().toISOString(),edited=new Map((Array.isArray(b.lines)?b.lines:[]).map(l=>[[...(l.shiftIds||[])].sort().join(','),l]));
   const lines=x.lines.map(l=>{const e=edited.get([...l.shiftIds].sort().join(','));return e?{...l,name:str(e.name)||l.name}:l});
   for(const l of lines)for(const id of l.shiftIds){const s=d.shifts.find(z=>z.id===id);if(s&&s.check?.status!=='checked')s.check={status:'checked',by:u.id,at:now,comment:'Проверено при формировании УПД'}}
   const v=buildRealization(d,c,u,{clientId:x.o.clientId,date:str(b.date)||today(),number:str(b.number),lines,basis:x.basis,orderIds:[x.o.id],...(b.vatRate!==undefined?{vatRate:b.vatRate}:{}),...(b.pricesIncludeVat!==undefined?{pricesIncludeVat:b.pricesIncludeVat===true}:{})},null);
   const r={id:'rl_'+crypto.randomUUID(),...v,status:'draft',edoStatus:'none',fileGuid:crypto.randomUUID(),createdBy:u.id,createdAt:now};(d.realizations||=[]).push(r);reserve(d,r);
   const q=requisites(d,r);if(q.problems.length)fail('Чтобы провести УПД, заполните: '+q.problems.join(', '),409);
   r.status='posted';r.postedAt=now;r.postedBy=u.id;audit(d,'realization.post',r.id,`УПД №${r.number} по сделке ${x.o.number} на ${Edo.money2(r.totals.gross)} ₽`);return realizationView(d,r)}));
  if(p==='/api/accounting/realizations/xml-zip'&&method==='POST'){const d=store.read(),c=ctx(d,u);need(c,'read');const ids=Array.isArray(b.ids)?b.ids.map(String):[];if(!ids.length||ids.length>500)fail('Выберите реализации');const files=ids.map(id=>{const r=(d.realizations||[]).find(x=>x.id===id);if(!r)fail('Реализация не найдена',404);if(r.status!=='posted')fail(`Реализация №${r.number} не проведена`,409);const x=xmlFor(d,r);return {name:x.fileName,data:x.bytes}});if(c.edit)store.transaction(dd=>{for(const id of ids){const r=dd.realizations.find(x=>x.id===id);if(r&&(r.edoStatus||'none')==='none')r.edoStatus='exported'}audit(dd,'realization.xml',ids[0],'Выгрузка в ЭДО: '+ids.length);return {changed:true}});return file('UPD_'+today()+'.zip','application/zip',Edo.zip(files))}
  const rm=p.match(/^\/api\/accounting\/realizations\/([^/]+)(?:\/(post|unpost|xml|pdf|edo))?$/);
  if(rm){const id=rm[1],action=rm[2];
   const find=d=>{const r=(d.realizations||[]).find(x=>x.id===id);if(!r)fail('Реализация не найдена',404);return r};
   if(!action&&method==='GET')return send(200,read(d=>{const r=find(d);return {...realizationView(d,r),requisites:requisites(d,r).problems,work:r.lines.flatMap(l=>l.shiftIds).map(sid=>d.shifts.find(s=>s.id===sid)).filter(Boolean).map(s=>workRow(d,s))}}));
   if(!action&&method==='PATCH')return send(200,tx((d,c)=>{need(c,'edit');const r=find(d);if(r.status!=='draft')fail('Проведённую реализацию сначала отмените (кнопка «Отменить проведение»)',409);Object.assign(r,buildRealization(d,c,u,b,r),{updatedAt:new Date().toISOString(),updatedBy:u.id});reserve(d,r);audit(d,'realization.update',r.id,'Реализация №'+r.number);return realizationView(d,r)}));
   if(!action&&method==='DELETE')return send(200,tx((d,c)=>{need(c,'edit');const r=find(d);if(r.status!=='draft')fail('Удалить можно только черновик',409);for(const s of d.shifts)if(s.realizationId===r.id)s.realizationId='';d.realizations=d.realizations.filter(x=>x!==r);audit(d,'realization.delete',r.id,'Удалён черновик №'+r.number);return {ok:true}}));
   if(action==='post'&&method==='POST')return send(200,tx((d,c)=>{need(c,'edit');const r=find(d);if(r.status==='posted')fail('Уже проведена',409);Object.assign(r,buildRealization(d,c,u,{},r));const q=requisites(d,r);if(q.problems.length)fail('Перед проведением заполните: '+q.problems.join(', '),409);r.status='posted';r.postedAt=new Date().toISOString();r.postedBy=u.id;reserve(d,r);audit(d,'realization.post',r.id,`Проведена №${r.number} на ${Edo.money2(r.totals.gross)} ₽`);return realizationView(d,r)}));
   if(action==='unpost'&&method==='POST')return send(200,tx((d,c)=>{need(c,'edit');const r=find(d);if(r.status!=='posted')fail('Реализация не проведена',409);if(r.edoStatus==='signed')fail('Документ подписан покупателем в ЭДО. Оформите корректировку (УКД), а не отмену',409);r.status='draft';r.unpostedAt=new Date().toISOString();audit(d,'realization.unpost',r.id,'Отменено проведение №'+r.number);return realizationView(d,r)}));
   if(action==='edo'&&method==='PATCH')return send(200,tx((d,c)=>{need(c,'edit');const r=find(d);if(!['none','exported','sent','signed','rejected'].includes(b.edoStatus))fail('Некорректный статус ЭДО');if(r.status!=='posted'&&b.edoStatus!=='none')fail('Сначала проведите реализацию',409);r.edoStatus=b.edoStatus;r.edoComment=str(b.comment).slice(0,500);audit(d,'realization.edo',r.id,`ЭДО №${r.number}: ${b.edoStatus}`);return realizationView(d,r)}));
   if(action==='xml'&&method==='GET'){const d=store.read(),c=ctx(d,u);need(c,'read');const r=find(d);if(r.status!=='posted')fail('Выгрузить в ЭДО можно проведённую реализацию',409);const x=xmlFor(d,r);if(c.edit&&(r.edoStatus||'none')==='none')store.transaction(dd=>{const z=dd.realizations.find(v=>v.id===r.id);z.edoStatus='exported';audit(dd,'realization.xml',r.id,'Выгрузка в ЭДО №'+r.number);return {changed:true}});return file(x.fileName,'application/xml; charset=windows-1251',x.bytes)}
   if(action==='pdf'&&method==='GET'){const d=store.read(),c=ctx(d,u);need(c,'read');const r=find(d);if(q.get('format')==='html'){const html=Buffer.from(updHtml(d,r,q.get('fax')!=='0'));res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'");return file(`УПД_${r.number}.html`,'text/html; charset=utf-8',html,true)}const on=q.get('fax')!=='0';
    if(q.get('template')){const t=(d.templates||[]).find(x=>x.id===q.get('template')&&x.type==='upd'&&!x.archivedAt);if(!t)fail('Образец УПД не найден',404);
     const buf=docxFor(d,r,t,on);if(q.get('format')!=='docx'&&pdfLib?.docxPdfAvailable?.()){const os=require('node:os'),fs=require('node:fs'),path=require('node:path');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'prometey-upd-'));try{const out=path.join(dir,'u.pdf');await pdfLib.convertDocxToPdf(buf,out);return file(`УПД_${r.number}_${r.date}.pdf`,'application/pdf',fs.readFileSync(out))}catch{}finally{fs.rmSync(dir,{recursive:true,force:true})}}
     return file(`УПД_${r.number}_${r.date}.docx`,'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buf)}
    return file(`УПД_${r.number}_${r.date}.pdf`,'application/pdf',await pdf({fodt:updOdt(d,r,on),html:updHtml(d,r,on)}))}
  }

  if(p==='/api/accounting/payments'&&method==='GET')return send(200,read(d=>{let list=(d.payments||[]).map(x=>({...x,client:d.clients.find(c=>c.id===x.clientId)?.name||'—',author:d.users.find(v=>v.id===x.createdBy)?.name||'—'}));const from=q.get('from'),to=q.get('to');if(from)list=list.filter(x=>x.date>=from);if(to)list=list.filter(x=>x.date<=to);if(q.get('clientId'))list=list.filter(x=>x.clientId===q.get('clientId'));return list.sort((a,b)=>b.date.localeCompare(a.date))}));
  if(p==='/api/accounting/payments'&&method==='POST')return send(201,tx((d,c)=>{need(c,'edit');const date=str(b.date)||today();if(!isDay(date))fail('Укажите дату оплаты');const client=d.clients.find(x=>x.id===str(b.clientId));if(!client)fail('Выберите покупателя');const amount=round(Number(b.amount));if(!(amount>0)||amount>1e12)fail('Сумма оплаты должна быть больше нуля');const x={id:'pay_'+crypto.randomUUID(),date,clientId:client.id,amount,number:str(b.number).slice(0,40),purpose:str(b.purpose).slice(0,500),source:'manual',createdBy:u.id,createdAt:new Date().toISOString()};(d.payments||=[]).push(x);audit(d,'payment.create',x.id,`Оплата ${Edo.money2(amount)} ₽ от ${client.name}`);return x}));
  const pm=p.match(/^\/api\/accounting\/payments\/([^/]+)$/);
  if(pm&&method==='DELETE')return send(200,tx((d,c)=>{need(c,'edit');const x=(d.payments||[]).find(z=>z.id===pm[1]);if(!x)fail('Оплата не найдена',404);d.payments=d.payments.filter(z=>z!==x);audit(d,'payment.delete',x.id,`Удалена оплата ${Edo.money2(x.amount)} ₽`);return {ok:true}}));
  if(['/api/accounting/bank/preview','/api/accounting/bank/import'].includes(p)&&method==='POST'){
   // Поступления: плательщик — заказчик по ИНН. Списания: получатель — поставщик по ИНН (оплата подрядчику) или прочий расход.
   const plan=d=>{if(typeof b.text!=='string'||b.text.length>3_000_000)fail('Загрузите файл выписки до 3 МБ');const docs=Edo.parseBankStatement(b.text);const ours=new Set((d.legalEntities||[]).map(e=>String(e.inn||'')).filter(Boolean));const accounts=new Set((d.legalEntities||[]).map(e=>String(e.bankAccount||'')).filter(Boolean));
    return docs.map(x=>{const incoming=ours.has(x.receiverInn)||accounts.has(x.receiverAccount);const outgoing=!incoming&&(ours.has(x.payerInn)||accounts.has(x.payerAccount));const bankRef=crypto.createHash('sha256').update([x.date,x.number,x.amount,x.payerInn,x.payerAccount].join('|')).digest('hex').slice(0,24);
     if(outgoing){const partners=(d.partners||[]).filter(p=>!p.archivedAt&&x.receiverInn&&String(p.inn||'')===x.receiverInn);const duplicate=(d.expenses||[]).some(e=>e.bankRef===bankRef);
      return {...x,bankRef,direction:'out',status:duplicate?'duplicate':partners.length===1?'out_ready':'out_other',partnerId:partners.length===1?partners[0].id:'',client:partners.length===1?partners[0].name:(x.receiverName||'')}}
     const clients=d.clients.filter(c=>x.payerInn&&String(c.inn||'')===x.payerInn);const duplicate=(d.payments||[]).some(p=>p.bankRef===bankRef);
     return {...x,bankRef,direction:incoming?'in':'other',status:!incoming?'outgoing':duplicate?'duplicate':clients.length===1?'ready':clients.length>1?'ambiguous':'unknown',clientId:clients.length===1?clients[0].id:'',client:clients.length===1?clients[0].name:''}})};
   if(p.endsWith('/preview'))return send(200,read((d,c)=>{need(c,'edit');const rows=plan(d);const sumOf=st=>round(rows.filter(r=>st.includes(r.status)).reduce((s,r)=>s+r.amount,0));return {rows,summary:{ready:rows.filter(r=>r.status==='ready').length,sum:sumOf(['ready']),outReady:rows.filter(r=>r.status==='out_ready').length,outSum:sumOf(['out_ready']),outOther:rows.filter(r=>r.status==='out_other').length,unknown:rows.filter(r=>['unknown','ambiguous'].includes(r.status)).length,duplicate:rows.filter(r=>r.status==='duplicate').length,outgoing:rows.filter(r=>r.status==='outgoing').length}}}));
   return send(200,tx((d,c)=>{need(c,'edit');const rows=plan(d);const pick=new Set(Array.isArray(b.refs)?b.refs:rows.filter(r=>['ready','out_ready'].includes(r.status)).map(r=>r.bankRef));const cats=b.categories&&typeof b.categories==='object'?b.categories:{};let created=0,sum=0,outCreated=0,outSum=0;
    for(const r of rows){if(!pick.has(r.bankRef))continue;
     if(r.status==='ready'){(d.payments||=[]).push({id:'pay_'+crypto.randomUUID(),date:r.date,clientId:r.clientId,amount:round(r.amount),number:r.number,purpose:r.purpose.slice(0,500),source:'bank',bankRef:r.bankRef,createdBy:u.id,createdAt:new Date().toISOString()});created++;sum=round(sum+r.amount)}
     else if(r.status==='out_ready'||r.status==='out_other'){const cat=Finance.CATEGORIES.some(([k])=>k===cats[r.bankRef])?cats[r.bankRef]:(r.partnerId?'suppliers':'other');(d.expenses||=[]).push({id:'exp_'+crypto.randomUUID(),date:r.date,amount:round(r.amount),partnerId:r.partnerId||'',payee:r.client||r.receiverName||'',category:r.partnerId?cat:(cat==='suppliers'?'other':cat),number:r.number,purpose:r.purpose.slice(0,500),method:'bank',source:'bank',bankRef:r.bankRef,createdBy:u.id,createdAt:new Date().toISOString()});outCreated++;outSum=round(outSum+r.amount)}}
    audit(d,'payment.import','bank',`Из выписки: поступлений ${created} на ${Edo.money2(sum)} ₽, расходов ${outCreated} на ${Edo.money2(outSum)} ₽`);return {created,sum,outCreated,outSum}}));
  }
  if(p==='/api/accounting/debts'&&method==='GET')return send(200,read(d=>debts(d)));
  if(p==='/api/accounting/orders'&&method==='GET')return send(200,read(d=>ordersControl(d,q.get('from')||'',q.get('to')||'')));
  if(p==='/api/accounting/sales'&&method==='GET')return send(200,read(d=>sales(d,q.get('from')||'',q.get('to')||'')));
  if(p==='/api/accounting/sales.csv'&&method==='GET'){const x=read(d=>sales(d,q.get('from')||'',q.get('to')||''));const rate=v=>v==='none'?'без НДС':v+'%';return file(`Реестр_реализаций_${x.from||'начало'}_${x.to||today()}.csv`,'text/csv; charset=utf-8',Buffer.from(csv([['Дата','Номер','Покупатель','ИНН','КПП','Ставка НДС','Без НДС','НДС','Всего','ЭДО'],...x.register.map(r=>[Edo.ruDate(r.date),r.number,r.client,r.inn,r.kpp,rate(r.vatRate),num(r.net),num(r.vat),num(r.gross),r.edoStatus]),[],['Итого','','','','','',num(x.totals.net),num(x.totals.vat),num(x.totals.gross),'']])))}
  if(p==='/api/accounting/work.csv'&&method==='GET'){const x=read(d=>workList(d,q));const st={new:'не проверено',checked:'проверено',rejected:'возвращено'};return file(`Журнал_работ_${today()}.csv`,'text/csv; charset=utf-8',Buffer.from(csv([['Дата','Покупатель','Сделка','Объект','Техника','Госномер','Часы','Простой','Переработка','Кол-во','Ед.','Ставка','Сумма','Себестоимость','Путевой лист','Проверка','Реализация'],...x.rows.map(r=>[Edo.ruDate(r.date),r.client,r.order,r.object,r.equipment,r.plate,num(r.hours),num(r.downtime),num(r.overtime),r.billableQuantity==null?'':num(r.billableQuantity),r.unit,r.saleRate==null?'':num(r.saleRate),r.sum==null?'':num(r.sum),r.cost==null?'':num(r.cost),r.docRef,st[r.check.status]||r.check.status,r.realization?'№'+r.realization.number:''])])))}
  if(p==='/api/accounting/reconciliation'&&method==='GET'){const x=read(d=>reconciliation(d,q.get('clientId'),q.get('from'),q.get('to')));if(q.get('format')==='pdf'){const d=store.read();return file(`Акт_сверки_${x.client.name}_${x.to}.pdf`,'application/pdf',await pdf({fodt:reconOdt(d,x,q.get('fax')!=='0'),html:reconciliationHtml(d,x,q.get('fax')!=='0')}))}return send(200,x)}
  fail('Операция бухгалтерии не найдена',404);
 };
}
module.exports={createAccounting,calcLine};
