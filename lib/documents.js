const crypto=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const {renderPdf,convertWithLibreOffice,libreOfficePath,convertDocxToPdf,docxPdfAvailable}=require('./pdf');
const Docx=require('./docx');
const Forms=require('./docforms');
let files=null;
function configure(o){files=o.files||files}

const UNITS={shift:'смена',hour:'час',trip:'рейс',unit:'ед.',day:'сутки',machine_hour:'маш.-ч',km:'км',ton:'тонна',m3:'м³'};
const TYPES={invoice:{prefix:'СЧ',label:'Счёт'},contract:{prefix:'ДГ',label:'Договор'},contract_invoice:{prefix:'ДС',label:'Договор-счёт'},act:{prefix:'АКТ',label:'Акт'},upd:{prefix:'УПД',label:'УПД'}};
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const str=v=>String(v??'').trim();
const round=v=>Math.round((Number(v)+Number.EPSILON)*100)/100;
const esc=s=>String(s??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const money=n=>new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(n)||0)+' ₽';
const Access=require('./access');
const pp=u=>u.perms||Access.perms(null,u);
const docsAll=u=>Access.at(pp(u),'documents','all');
const docsAny=u=>Access.at(pp(u),'documents','own');
function canSeeOrder(user,order){return !!order&&docsAny(user)&&(docsAll(user)||order.managerId===user.id||(order.participantIds||[]).includes(user.id))}
function canEditOrder(user,order){return !!order&&docsAny(user)&&(docsAll(user)||order.managerId===user.id)}
function canSeeClient(data,user,client){return !!client&&docsAny(user)&&(docsAll(user)||client.managerId===user.id||data.orders.some(o=>o.clientId===client.id&&canSeeOrder(user,o)))}
function day(v){const s=str(v).slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return '';const d=new Date(s+'T00:00:00Z');return Number.isNaN(+d)?'':d.toISOString().slice(0,10)===s?s:''}
function numeric(v,label,min=0){const n=Number(v);if(!Number.isFinite(n)||n<min||n>1e12)fail('Некорректное значение: '+label);return n}
function validateItems(items,vatRate,vatIncluded=true){
 if(!Array.isArray(items)||!items.length)fail('В документе должна быть хотя бы одна строка');if(items.length>200)fail('Не более 200 строк в одном документе');
 let totalNet=0,vatTotal=0,totalGross=0;
 const clean=items.map((x,i)=>{const description=str(x.description);if(!description||description.length>500)fail(`Строка ${i+1}: заполните наименование`);const quantity=numeric(x.quantity,'Количество',0.0001),rate=numeric(x.rate,'Цена',0);const unit=str(x.unit);if(!UNITS[unit]&&!/^custom:[\p{L}\p{N} ._\-]{1,30}$/u.test(unit))fail(`Строка ${i+1}: неизвестная единица`);const grossBase=round(quantity*rate);let net,vat,gross;if(vatRate===0){net=gross=grossBase;vat=0}else if(vatIncluded){gross=grossBase;net=round(gross/(1+vatRate/100));vat=round(gross-net)}else{net=grossBase;vat=round(net*vatRate/100);gross=round(net+vat)}totalNet=round(totalNet+net);vatTotal=round(vatTotal+vat);totalGross=round(totalGross+gross);return {position:i+1,description,quantity,unit,rate,net,vat,gross,sourceType:str(x.sourceType),sourceId:str(x.sourceId)};});
 return {items:clean,totalNet,vatTotal,totalGross};
}
function legalEntity(data,id){const list=data.legalEntities||[];return list.find(x=>x.id===id)||(!id&&list[0])||null}
function validateLegalEntity(x){if(!x)fail('Сначала заполните реквизиты нашей организации в разделе «Документы»',409);for(const [k,l] of [['name','Наименование'],['inn','ИНН'],['address','Юридический адрес'],['bankAccount','Расчётный счёт'],['bankName','Банк'],['bik','БИК'],['correspondentAccount','Корреспондентский счёт']])if(!str(x[k]))fail('Заполните реквизит нашей организации: '+l,409);const inn=str(x.inn).replace(/\D/g,''),account=str(x.bankAccount).replace(/\D/g,''),bik=str(x.bik).replace(/\D/g,''),corr=str(x.correspondentAccount).replace(/\D/g,'');if(!/^\d{10}(\d{2})?$/.test(inn))fail('Проверьте ИНН нашей организации',409);if(x.kpp&&!/^\d{9}$/.test(str(x.kpp).replace(/\D/g,'')))fail('Проверьте КПП нашей организации',409);if(!/^\d{20}$/.test(account))fail('Расчётный счёт должен содержать 20 цифр',409);if(!/^\d{9}$/.test(bik))fail('БИК должен содержать 9 цифр',409);if(!/^\d{20}$/.test(corr))fail('Корреспондентский счёт должен содержать 20 цифр',409);return x}
function invoicePlanItems(data,order){return data.orderItems.filter(i=>i.orderId===order.id&&!i.archivedAt).map(i=>{const eq=data.equipment.find(e=>e.id===i.equipmentId);const per=i.start?(' ('+[i.start,i.end&&i.end!==i.start?i.end:''].filter(Boolean).map(x=>x.split('-').reverse().join('.')).join(' — ')+')'):'';return {description:'Услуги спецтехники с экипажем: '+([eq?.type,eq?.model].filter(Boolean).join(' ')||'техника')+(eq?.plate?' ('+eq.plate+')':'')+per,quantity:i.quantity,unit:i.unit,rate:i.saleRate,sourceType:'orderItem',sourceId:i.id}})}
function invoiceActualItems(data,order){
 const assignments=data.assignments.filter(a=>a.orderId===order.id);const rows=[];
 for(const s of data.shifts){const a=assignments.find(a=>a.id===s.assignmentId);if(!a||s.billableQuantity==null||s.saleRate==null)continue;const eq=data.equipment.find(e=>e.id===a.equipmentId);rows.push({description:[eq?.type,eq?.model,eq?.plate,s.date].filter(Boolean).join(' · '),quantity:s.billableQuantity,unit:s.unit||'shift',rate:s.saleRate,sourceType:'shift',sourceId:s.id});if(Number(s.overtime)>0&&Number(s.overtimeSaleRate)>0)rows.push({description:'Переработка · '+[eq?.type,eq?.model,eq?.plate,s.date].filter(Boolean).join(' · '),quantity:s.overtime,unit:'hour',rate:s.overtimeSaleRate,sourceType:'shiftOvertime',sourceId:s.id})}
 return rows;
}

function contractChecklist(data,client,entity,order,extra={}){
 const missing=[];
 const need=(label,value)=>{if(!str(value))missing.push(label)};
 if(!client.person){
  for(const [label,k] of [['Название заказчика','name'],['ИНН заказчика','inn'],['КПП заказчика','kpp'],['Юридический адрес заказчика','legalAddress'],['ФИО подписанта заказчика','signatoryName'],['Должность подписанта заказчика','signatoryPosition'],['Основание полномочий заказчика','signatoryBasis'],['Расчётный счёт заказчика','bankAccount'],['Банк заказчика','bankName'],['Телефон заказчика','phone'],['БИК заказчика','bik'],['Корреспондентский счёт заказчика','correspondentAccount']]){
   const value=k==='legalAddress'?client.legalAddress||(client.address==='—'?'':client.address):client[k];
   need(label,value);
  }
  for(const [key,length] of [['bankAccount',20],['bik',9],['correspondentAccount',20]])if(client[key]&&str(client[key]).replace(/\D/g,'').length!==length)missing.push('Проверьте '+key+' заказчика');
 }else need('ФИО заказчика',client.name);
 if(entity){for(const [label,key] of [['Наша организация','name'],['ФИО нашего руководителя','signatoryName'],['Должность нашего руководителя','signatoryPosition'],['Основание полномочий нашего руководителя','signatoryBasis'],['Телефон нашей организации','phone']])need(label,entity[key])}
 if(order){
  const details={...(order.contractDetails||{}),...extra};
  const items=data.orderItems.filter(i=>i.orderId===order.id&&!i.archivedAt);
  need('Адрес объекта',(data.objects.find(o=>o.id===order.objectId)||{}).address||order.address);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str(details.startDateTime||order.start)))missing.push('Дата и время начала работ');
  need('Контакт на объекте',details.contact||[client.contact,client.phone].filter(Boolean).join(', '));
  need('Режим работы техники',details.workSchedule);
  need('Продолжительность работ',details.duration||[order.start,order.end].filter(Boolean).join(' — '));
  need('Характер работ',details.workType||order.note||order.name);
  need('Условия оплаты',details.paymentTerms||'100% предварительная оплата');
  if(!items.length)missing.push('Техника и тарифы в сделке');
  else for(const [i,row] of items.entries()){
   if(!(Number(row.quantity)>0))missing.push('Количество техники, строка '+(i+1));
   if(!Number.isFinite(Number(row.saleRate))||Number(row.saleRate)<=0)missing.push('Тариф техники, строка '+(i+1));
  }
 }
 return [...new Set(missing)];
}

function preview(data,user,input){
 const type=str(input.type);if(!['invoice','contract','contract_invoice'].includes(type))fail('Поддерживаются договор, договор-счёт и счёт на оплату');let order=null,client=null;if(input.orderId||type!=='contract'||!input.clientId){order=data.orders.find(o=>o.id===input.orderId&&!o.archivedAt);if(!canSeeOrder(user,order))fail(input.orderId?'Сделка не найдена':'Выберите сделку — счёт выставляется по сделке',input.orderId?404:400);client=data.clients.find(c=>c.id===order.clientId)}else client=data.clients.find(c=>c.id===input.clientId&&!c.archivedAt);if(!canSeeClient(data,user,client))fail('Компания не найдена',404);const rawInn=str(input.inn).replace(/\D/g,'');if(rawInn&&str(client.inn).replace(/\D/g,'')!==rawInn)fail('ИНН в сделке не совпадает с ИНН выбранной компании. Проверьте реквизиты',409);if(!input.draft&&!client.person&&!/^\d{10}(\d{2})?$/.test(str(client.inn).replace(/\D/g,'')))fail('Заполните ИНН заказчика (или отметьте «Физическое лицо»)',409);const entity=legalEntity(data,input.legalEntityId);const source=input.source==='actual'?'actual':'plan';const vatRate=input.vatRate==null?Number(entity?.vatRate??22):numeric(input.vatRate,'НДС',0);if(![0,5,7,10,20,22].includes(vatRate))fail('Поддерживаются ставки НДС 0, 5, 7, 10, 20 или 22%');const vatIncluded=input.vatIncluded!==false;
 let items=[];if(type==='invoice'||type==='contract_invoice'||(type==='contract'&&!!order))items=input.items|| (source==='actual'?invoiceActualItems(data,order):invoicePlanItems(data,order));if(!input.draft&&(type==='invoice'||type==='contract_invoice')&&!items.length)fail(source==='actual'?'Нет закрытых смен с заполненными ставками':'В сделке нет строк техники',409);const calc=(type==='invoice'||type==='contract_invoice'||type==='contract')&&items.length?validateItems(items,vatRate,vatIncluded):{items:[],totalNet:0,vatTotal:0,totalGross:0};const activeContracts=(data.documents||[]).filter(d=>d.type==='contract'&&d.clientId===client.id&&!['cancelled','completed'].includes(d.status)).map(d=>({id:d.id,number:d.number,date:d.date,status:d.status,orderIds:d.orderIds||[]}));
 const contractMissing=type==='contract'?contractChecklist(data,client,entity,order,input.contractDetails||{}):[];
 const draft=input.draft&&order?(()=>{const safe=list=>{try{return validateItems(list,vatRate,vatIncluded).items}catch{return list}};const actual=invoiceActualItems(data,order).filter(i=>!(data.documents||[]).some(dd=>['invoice','contract_invoice'].includes(dd.type)&&dd.status!=='cancelled'&&(dd.items||[]).some(x=>x.sourceType===i.sourceType&&x.sourceId===i.sourceId)));return {planItems:safe(invoicePlanItems(data,order)),actualItems:safe(actual),request:{equipmentType:order.equipmentType||'',address:order.address||'',start:order.start||'',end:order.end||''}}})():{};
 return {...draft,type,source,legalEntity:entity?{...entity}:null,client:{...client},order:order?{id:order.id,number:order.number,name:order.name,address:order.address,objectId:order.objectId,legalEntityId:order.legalEntityId,start:order.start,end:order.end}:null,vatRate,vatIncluded,...calc,contractMissing,contractDetails:order?order.contractDetails||{}:{},activeContracts,facsimile:{signature:!!entity?.signatureImage,stamp:!!entity?.stampImage}};
}
function allocateNumber(data,entityId,type,date){const year=Number(date.slice(0,4)),id=`${entityId}:${type}:${year}`;let seq=(data.documentSequences||[]).find(x=>x.id===id);if(!seq){seq={id,legalEntityId:entityId,type,year,next:1};(data.documentSequences||=[]).push(seq)}const n=seq.next++;return `${TYPES[type].prefix}-${year}-${String(n).padStart(6,'0')}`}
function issue(data,user,input){
 if(input.orderId&&!canEditOrder(user,data.orders.find(o=>o.id===input.orderId&&!o.archivedAt)))fail('Выпускать документы может ответственный менеджер или руководитель',403);const p=preview(data,user,input);{const o=p.order&&data.orders.find(o=>o.id===p.order.id),c=data.clients.find(c=>c.id===p.client.id);if(o?!canEditOrder(user,o):!(docsAny(user)&&(docsAll(user)||c?.managerId===user.id||data.orders.some(x=>x.clientId===c?.id&&!x.archivedAt&&x.managerId===user.id))))fail('Выпускать документы может ответственный менеджер или руководитель',403)}const entity=validateLegalEntity(legalEntity(data,input.legalEntityId)||p.legalEntity);const date=day(input.date||new Date().toISOString())||new Date().toISOString().slice(0,10);let number='ПРЕДПРОСМОТР';const now=new Date().toISOString();const id='doc_'+crypto.randomUUID();const order=p.order?data.orders.find(o=>o.id===p.order.id):null;const client=data.clients.find(c=>c.id===p.client.id);const object=order?data.objects.find(o=>o.id===order.objectId):null;let template=null;if(input.templateId){template=(data.templates||[]).find(t=>t.id===input.templateId&&!t.archivedAt);if(!template)fail('Шаблон договора не найден',404);if(template.type!==p.type&&template.type!=='other')fail('Шаблон «'+template.name+'» предназначен для другого вида документа')}
 let planItems=p.items;if(template&&!planItems.length&&order){try{planItems=validateItems(invoicePlanItems(data,order),p.vatRate,p.vatIncluded).items}catch{planItems=[]}}
 const rawDetails=input.contractDetails&&typeof input.contractDetails==='object'&&!Array.isArray(input.contractDetails)?input.contractDetails:{};
 const contractDetails={...order?.contractDetails||{}};for(const key of ['startDateTime','address','contact','workSchedule','duration','workType','paymentTerms','extraTerms']){if(rawDetails[key]!==undefined)contractDetails[key]=str(rawDetails[key]).slice(0,500)}
 if(p.type==='contract'){const missing=contractChecklist(data,client,entity,order,contractDetails);if(missing.length)fail('Заполните обязательные поля договора: '+missing.join('; '),409)}
 if(p.type==='contract'&&order)order.contractDetails=structuredClone(contractDetails);
 // Предпроверка полного Word-файла ДО присвоения номера и записи документа в реестр.
 if(template){
  if(!files)fail('Хранилище шаблонов не настроено',500);
  const items=planItems||[],totals={totalNet:p.totalNet,vatTotal:p.vatTotal,totalGross:p.totalGross,vatRate:p.vatRate};
  
  const probe={doc:{type:p.type,number:'ПРЕДПРОСМОТР',date,vatRate:p.vatRate},entity,client,order:order||{},object:object||{},items,totals,details:contractDetails,images:{}};
  try{Docx.fill(fs.readFileSync(files.templateFile({fileId:template.fileId})),probe)}
  catch(e){fail('Договор нельзя выпустить: '+String(e.message||e),409)}
 }
 number=allocateNumber(data,entity.id,p.type,date);
 const renderContext={legalEntity:structuredClone(entity),client:structuredClone(client),order:order?structuredClone(order):{},object:object?structuredClone(object):{},contractDetails,...(template?{template:{id:template.id,name:template.name,fileId:template.fileId},planItems}:{})};const doc={id,type:p.type,number,date,legalEntityId:entity.id,clientId:client.id,orderIds:order?[order.id]:[],facsimile:input.facsimile!==false,objectId:object?.id||'',renderContext,status:p.type==='invoice'||p.type==='contract_invoice'?'issued':'formed',paymentStatus:p.type==='invoice'||p.type==='contract_invoice'?'unpaid':'',currency:'RUB',vatRate:p.vatRate,vatIncluded:p.vatIncluded,items:p.items,totalNet:p.totalNet,vatTotal:p.vatTotal,totalGross:p.totalGross,source:p.source,templateId:template?.id||'',templateName:template?.name||'',createdBy:user.id,createdAt:now,updatedAt:now,issuedAt:now,file:null};
 (data.documents||=[]).push(doc);const snapshot=structuredClone(doc);const version={id:'dv_'+crypto.randomUUID(),documentId:id,version:1,snapshot,createdBy:user.id,createdAt:now,reason:'Первичный выпуск'};(data.documentVersions||=[]).push(version);(data.audit||=[]).unshift({id:'log_'+crypto.randomUUID(),at:now,userId:user.id,action:'document.issue',entity:'documents',entityId:id,details:number});data.audit=data.audit.slice(0,1000);return {doc,version,preview:p};
}
function linkOrder(data,user,documentId,orderId){const doc=(data.documents||[]).find(d=>d.id===documentId),order=data.orders.find(o=>o.id===orderId&&!o.archivedAt);if(!doc||!canEditOrder(user,order))fail('Документ или сделка не найдены',404);if(doc.clientId!==order.clientId)fail('Договор принадлежит другой компании',409);doc.orderIds=[...new Set([...(doc.orderIds||[]),order.id])];doc.updatedAt=new Date().toISOString();data.audit.unshift({id:'log_'+crypto.randomUUID(),at:doc.updatedAt,userId:user.id,action:'document.link',entity:'documents',entityId:doc.id,details:'Привязана сделка '+order.number});data.audit=data.audit.slice(0,1000);return doc}
function visible(data,user,doc){if(!docsAny(user))return false;if(docsAll(user))return true;if(doc.createdBy===user.id)return true;return (doc.orderIds||[]).some(id=>canSeeOrder(user,data.orders.find(o=>o.id===id)))||canSeeClient(data,user,data.clients.find(c=>c.id===doc.clientId))}
function list(data,user,q){let docs=(data.documents||[]).filter(d=>visible(data,user,d));const type=q.get('type');if(type&&type!=='all')docs=docs.filter(d=>d.type===type);for(const key of ['clientId','status','paymentStatus','legalEntityId']){const v=q.get(key);if(v)docs=docs.filter(d=>d[key]===v)}const orderId=q.get('orderId');if(orderId)docs=docs.filter(d=>(d.orderIds||[]).includes(orderId));const query=str(q.get('q')).toLocaleLowerCase('ru');if(query)docs=docs.filter(d=>[d.number,data.clients.find(c=>c.id===d.clientId)?.name,data.orders.find(o=>(d.orderIds||[]).includes(o.id))?.number].some(v=>str(v).toLocaleLowerCase('ru').includes(query)));return docs.sort((a,b)=>(b.issuedAt||b.createdAt).localeCompare(a.issuedAt||a.createdAt)).map(d=>decorate(data,d))}
function decorate(data,d){const {renderContext,...publicDoc}=d;const file=d.file?{mime:d.file.mime,ext:d.file.ext||'pdf',hasDocx:!!d.file.docxPath,size:d.file.size,version:d.file.version,generatedAt:d.file.generatedAt}:null;return {...publicDoc,file,clientName:data.clients.find(c=>c.id===d.clientId)?.name||'—',legalEntityName:(data.legalEntities||[]).find(x=>x.id===d.legalEntityId)?.name||'—',orders:(d.orderIds||[]).map(id=>{const o=data.orders.find(x=>x.id===id);return o?{id:o.id,number:o.number,name:o.name}:null}).filter(Boolean)}}
function summary(data,user,kind,id){
 if(!['clients','orders'].includes(kind))fail('Неверная карточка');
 if(kind==='orders'&&!canSeeOrder(user,(data.orders||[]).find(o=>o.id===id)))fail('Сделка недоступна',403);
 if(kind==='clients'&&!canSeeClient(data,user,(data.clients||[]).find(c=>c.id===id)))fail('Компания недоступна',403);
 const docs=list(data,user,new URLSearchParams(kind==='clients'?{clientId:id}:{orderId:id}));
 const invoiceDocs=docs.filter(d=>['invoice','contract_invoice'].includes(d.type)&&d.status!=='cancelled'&&d.paymentStatus!=='cancelled');
 const unpaid=round(invoiceDocs.reduce((s,d)=>{
  if(d.paymentStatus==='paid')return s;
  const paid=round((data.payments||[]).filter(p=>p.documentId===d.id).reduce((a,p)=>a+Number(p.amount||0),0));
  return s+Math.max(0,Number(d.totalGross||0)-paid);
 },0));
 const permittedOrderIds=new Set((data.orders||[]).filter(o=>canSeeOrder(user,o)).map(o=>o.id));
 const receipts=(data.payments||[]).filter(p=>kind==='orders'?p.orderId===id:
  p.clientId===id&&(docsAll(user)||(p.orderId&&permittedOrderIds.has(p.orderId))))
  .sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.createdAt).localeCompare(String(a.createdAt)));
 return {count:docs.length,invoices:docs.filter(d=>d.type==='invoice').length,contracts:docs.filter(d=>d.type==='contract').length,
  unpaid,paid:round(receipts.reduce((a,p)=>a+Number(p.amount||0),0)),
  receipts:receipts.slice(0,8).map(p=>({id:p.id,date:p.date,amount:p.amount,number:p.number||'',purpose:p.purpose||'',source:p.source||'manual',orderId:p.orderId||'',documentId:p.documentId||''})),
  recent:docs.slice(0,6)};
}
function updateStatus(data,user,id,b){const doc=(data.documents||[]).find(d=>d.id===id&&visible(data,user,d));if(!doc)fail('Документ не найден',404);if(!docsAll(user)&&doc.createdBy!==user.id)fail('Нет права изменять документ',403);if(b.status){const allowed=doc.type==='contract'?['formed','sent','signed','completed','cancelled']:['issued','sent','cancelled'];if(!allowed.includes(b.status))fail('Некорректный статус');doc.status=b.status}if(['invoice','contract_invoice'].includes(doc.type)&&b.paymentStatus){if(!['unpaid','partial','paid','overdue','cancelled'].includes(b.paymentStatus))fail('Некорректный статус оплаты');doc.paymentStatus=b.paymentStatus}doc.updatedAt=new Date().toISOString();data.audit.unshift({id:'log_'+crypto.randomUUID(),at:doc.updatedAt,userId:user.id,action:'document.status',entity:'documents',entityId:doc.id,details:[doc.status,doc.paymentStatus].filter(Boolean).join(' / ')});data.audit=data.audit.slice(0,1000);return decorate(data,doc)}
function saveLegalEntity(data,user,b,id){if(!Access.at(pp(user),'settings','yes'))fail('Реквизиты организации изменяет руководитель',403);const list=data.legalEntities||=[];let x=id?list.find(x=>x.id===id):null;if(id&&!x)fail('Организация не найдена',404);const values={name:str(b.name),shortName:str(b.shortName),inn:str(b.inn).replace(/\D/g,''),kpp:str(b.kpp).replace(/\D/g,''),address:str(b.address),bankAccount:str(b.bankAccount).replace(/\D/g,''),bankName:str(b.bankName),bik:str(b.bik).replace(/\D/g,''),correspondentAccount:str(b.correspondentAccount).replace(/\D/g,''),signatoryName:str(b.signatoryName),signatoryPosition:str(b.signatoryPosition)||'Генеральный директор',signatoryBasis:str(b.signatoryBasis??x?.signatoryBasis).slice(0,300),vatRate:Number(b.vatRate??22),ogrn:str(b.ogrn).replace(/\D/g,''),phone:str(b.phone).slice(0,40),email:str(b.email).slice(0,200)};if(values.ogrn&&!/^\d{13}(\d{2})?$/.test(values.ogrn))fail('ОГРН — 13 цифр (ОГРНИП — 15)');if(values.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))fail('Проверьте e-mail организации');if(values.inn&&!/^\d{10}(\d{2})?$/.test(values.inn))fail('Проверьте ИНН');if(values.kpp&&!/^\d{9}$/.test(values.kpp))fail('Проверьте КПП');if(values.bankAccount&&!/^\d{20}$/.test(values.bankAccount))fail('Расчётный счёт должен содержать 20 цифр');if(values.bik&&!/^\d{9}$/.test(values.bik))fail('БИК должен содержать 9 цифр');if(values.correspondentAccount&&!/^\d{20}$/.test(values.correspondentAccount))fail('Корреспондентский счёт должен содержать 20 цифр');if(![0,5,7,10,20,22].includes(values.vatRate))fail('Некорректная ставка НДС');const now=new Date().toISOString();if(x)Object.assign(x,values,{updatedAt:now});else{x={id:'le_'+crypto.randomUUID(),...values,createdAt:now,updatedAt:now};list.push(x);data.legalEntities=list}data.audit.unshift({id:'log_'+crypto.randomUUID(),at:now,userId:user.id,action:'legal-entity.'+(id?'update':'create'),entity:'legalEntities',entityId:x.id,details:x.name||x.id});data.audit=data.audit.slice(0,1000);return x}
// подпись и печать организации (если загружены) — картинками в блоке подписи
function accountantSign(entity,on=true){const src=on&&files&&entity.accountantSignatureImage?files.logoDataUri(entity.accountantSignatureImage):'';return src?`<img src="${src}" alt="" style="height:40px;vertical-align:bottom" height="40">`:'____________'}
function signBlock(entity,on=true,lo=false){if(!on)return '____________';const sig=files&&entity.signatureImage?files.logoDataUri(entity.signatureImage):'',st=files&&entity.stampImage?files.logoDataUri(entity.stampImage):'';if(lo)return `${sig?`<img src="${sig}" alt="" height="42">`:'____________'}${st?` <img src="${st}" alt="" height="110" align="middle">`:''}`;return `<span class="sign-wrap" style="position:relative;display:inline-block;min-width:110px">${sig?`<img src="${sig}" alt="" style="height:42px;vertical-align:bottom">`:'____________'}${st?`<img src="${st}" alt="" style="position:absolute;left:40px;top:-48px;height:124px;opacity:.9">`:''}</span>`}
function logoHead(entity){const uri=files&&entity.logo?files.logoDataUri(entity.logo):'';return uri?`<div class="logo-head"><img src="${uri}" alt=""><span>${esc(entity.shortName||entity.name||'')}<br>ИНН ${esc(entity.inn||'')}</span></div>`:''}
function docHtml(data,doc,engine){const lo=engine==='libreoffice';const html=docHtmlBody(data,doc,lo);return lo?html.replace(/<table>/g,'<table border="1" cellspacing="0" cellpadding="5" width="100%">').replace(/<table class="totals">/g,'<table class="totals" border="1" cellspacing="0" cellpadding="5" align="right">').replace(/<div class="logo-head"><img /g,'<div class="logo-head"><img height="56" '):html}
function docHtmlBody(data,doc,lo){const ctx=doc.renderContext||{},entity=ctx.legalEntity||(data.legalEntities||[]).find(x=>x.id===doc.legalEntityId)||{},client=ctx.client||data.clients.find(c=>c.id===doc.clientId)||{},order=ctx.order||data.orders.find(o=>(doc.orderIds||[]).includes(o.id))||{},object=ctx.object||data.objects.find(o=>o.id===doc.objectId)||{};
 return Forms.forms({data,doc,entity,client,order,object,signBlock,accountantSign,logoHead,lo,UNITS});
}
async function generateFile(store,documentId,directory){const data=store.read(),doc=(data.documents||[]).find(d=>d.id===documentId);if(!doc)fail('Документ не найден',404);const version=(data.documentVersions||[]).filter(v=>v.documentId===doc.id).sort((a,b)=>b.version-a.version)[0];if(!version)fail('Версия документа не найдена',500);const dir=path.join(path.resolve(directory),doc.id);if(doc.file?.path&&fs.existsSync(doc.file.path))return doc.file;
 const snap=version.snapshot,tpl=snap.renderContext?.template;let meta;
 if(tpl){
  // Свой шаблон Word: заполняем .docx; PDF — если на компьютере есть LibreOffice.
  if(!files)fail('Хранилище шаблонов не настроено',500);
  const filled=fillTemplate(data,snap,fs.readFileSync(files.templateFile({fileId:tpl.fileId})));const docxPath=path.join(dir,`v${version.version}.docx`);fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.writeFileSync(docxPath,filled,{mode:0o600});
  meta={path:docxPath,mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',ext:'docx',docxPath,size:filled.length};
  if(docxPdfAvailable()){const pdf=path.join(dir,`v${version.version}.pdf`);try{await convertDocxToPdf(filled,pdf);meta={...meta,path:pdf,mime:'application/pdf',ext:'pdf',size:fs.statSync(pdf).size}}catch(e){console.warn('[documents] PDF из шаблона не создан:',e.message)}}
 }else{const out=path.join(dir,`v${version.version}.pdf`);await renderPdf(engine=>docHtml(data,snap,engine),out);meta={path:out,mime:'application/pdf',ext:'pdf',size:fs.statSync(out).size}}
 return store.transaction(d=>{const x=d.documents.find(x=>x.id===doc.id);if(!x)fail('Документ исчез во время генерации',409);x.file={...meta,version:version.version,generatedAt:new Date().toISOString()};x.fileError='';x.updatedAt=x.file.generatedAt;return {changed:true,body:x.file}}).body}
function fillTemplate(data,doc,buffer){const ctx=doc.renderContext||{};const items=(doc.items&&doc.items.length?doc.items:ctx.planItems)||[];const totals=doc.items&&doc.items.length?{totalNet:doc.totalNet,vatTotal:doc.vatTotal,totalGross:doc.totalGross,vatRate:doc.vatRate}:(()=>{const r=n=>Math.round(n*100)/100;const t={totalNet:0,vatTotal:0,totalGross:0,vatRate:doc.vatRate};for(const i of items){t.totalNet=r(t.totalNet+(i.net||0));t.vatTotal=r(t.vatTotal+(i.vat||0));t.totalGross=r(t.totalGross+(i.gross||0))}return t})();return Docx.fill(buffer,{doc,entity:ctx.legalEntity||{},client:ctx.client||{},order:ctx.order||{},object:ctx.object||{},items,totals,details:ctx.contractDetails||{},images:docImages(ctx.legalEntity||{},doc.facsimile!==false)})}
// картинки организации для шаблона Word: подпись и печать — только если документ выпущен с факсимиле
function docImages(entity,on){const out={};if(!files)return out;for(const [k,f] of [['logo','logo'],['signature','signatureImage'],['stamp','stampImage'],['accountant','accountantSignatureImage']]){if(k!=='logo'&&!on)continue;try{const file=files.logoFile(entity[f]);if(!file)continue;const buf=fs.readFileSync(file),size=Docx.imageSize(buf);if(size)out[k]={...size,buf}}catch{}}return out}
function markFileError(store,id,error){try{store.transaction(d=>{const x=d.documents.find(x=>x.id===id);if(!x)return {changed:false};x.fileError=String(error?.message||error).slice(0,1000);x.updatedAt=new Date().toISOString();return {changed:true}})}catch{}}
module.exports={configure,fillTemplate,UNITS,TYPES,preview,issue,list,summary,decorate,updateStatus,saveLegalEntity,linkOrder,visible,docHtml,generateFile,markFileError,validateItems};
