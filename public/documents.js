let documentType='all',documentView='docs';
const docTypeLabel=t=>({invoice:'Счёт на оплату',contract:'Договор',contract_invoice:'Договор-счёт',act:'Акт',upd:'УПД'}[t]||t);
const docStatusLabel=s=>({issued:'Сформирован',formed:'Сформирован',sent:'Отправлен',signed:'Подписан',completed:'Завершён',cancelled:'Отменён'}[s]||s||'—');
const paymentLabel=s=>({unpaid:'Не оплачен',partial:'Частично',paid:'Оплачен',overdue:'Просрочен',cancelled:'Отменён'}[s]||s||'—');
const docUnits=[['shift','Смена'],['hour','Час'],['trip','Рейс'],['unit','Единица'],['day','Сутки'],['machine_hour','Машино-час'],['km','Км'],['ton','Тонна'],['m3','м³']];

async function documentsPage(p){
 const views=[['docs','Документы'],['companies','Наши организации'],['templates','Шаблоны счёта и договора']];
 const viewTabs=`<div class="segmented doc-views">${views.map(([v,t])=>`<button data-doc-view="${v}" class="${documentView===v?'active':''}">${t}</button>`).join('')}</div>`;
 if(documentView!=='docs'){p.innerHTML=`<div class="page-head"><div><h1>Документы</h1><p>Счета, договоры, реквизиты, логотипы и свои шаблоны.</p></div></div>${viewTabs}<div id="doc-view"></div>`;p.querySelectorAll('[data-doc-view]').forEach(b=>b.onclick=()=>{documentView=b.dataset.docView;renderPage()});return documentView==='companies'?ourCompaniesView(p.querySelector('#doc-view')):templatesView(p.querySelector('#doc-view'))}
 const qs=new URLSearchParams();if(documentType!=='all')qs.set('type',documentType);
 const [docs,entities]=await Promise.all([api('/api/documents?'+qs),api('/api/documents/legal-entities')]);
 const entity=entities[0];
 p.innerHTML=`<div class="page-head"><div><h1>Документы</h1><p>Единый реестр счетов, договоров и связанных файлов.</p></div>${can('settings')?'<button class="btn btn-dark" id="doc-settings">Реквизиты организации</button>':''}</div>
 ${!entity?'<div class="code-note"><b>Перед выпуском документов заполните реквизиты нашей организации.</b></div>':`<div class="doc-entity">${typeof logoImg==='function'?logoImg(entity.logo,'doc-entity-logo'):''}<b>${esc(entity.name||'Организация')}</b><span>ИНН ${esc(entity.inn||'—')} · НДС ${Number(entity.vatRate||0)}%</span></div>`}
 ${viewTabs}<div class="segmented doc-tabs">${[['all','Все'],['invoice','Счета на оплату'],['contract_invoice','Договоры-счета'],['contract','Договоры'],['act','Акты'],['upd','УПД']].map(([v,t])=>`<button data-doc-type="${v}" class="${documentType===v?'active':''}">${t}</button>`).join('')}</div>
 <div class="panel"><div class="table-wrap"><table class="table"><thead><tr><th>Документ</th><th>Компания / сделка</th><th>Дата</th><th>Сумма</th><th>Статус</th><th>Оплата</th><th></th></tr></thead><tbody>${docs.map(docRow).join('')}</tbody></table>${!docs.length?empty('Документов пока нет'):''}</div></div>`;
 p.querySelectorAll('[data-doc-view]').forEach(b=>b.onclick=()=>{documentView=b.dataset.docView;renderPage()});p.querySelectorAll('[data-doc-type]').forEach(b=>b.onclick=()=>{documentType=b.dataset.docType;renderPage()});
 p.querySelector('#doc-settings')?.addEventListener('click',()=>openLegalEntity(entity||{}));
 bindDocumentRows(p,docs);
}
function docRow(d){return `<tr><td><b>${esc(d.number||'Черновик')}</b><div class="muted small">${esc(docTypeLabel(d.type))}${d.templateName?' · шаблон «'+esc(d.templateName)+'»':''}</div></td><td>${esc(d.clientName)}<div class="muted small">${d.orders.map(o=>esc(o.number)).join(', ')||'Без сделки'}</div></td><td>${esc(d.date||'—')}</td><td>${['invoice','contract_invoice'].includes(d.type)?money(d.totalGross):'—'}</td><td>${esc(docStatusLabel(d.status))}</td><td>${['invoice','contract_invoice'].includes(d.type)?esc(paymentLabel(d.paymentStatus)):'—'}</td><td><div class="actions"><a class="btn btn-light btn-sm" href="/api/documents/${encodeURIComponent(d.id)}/file" download>${d.file&&d.file.ext==='docx'?'Word':'PDF'}</a>${d.templateId&&!(d.file&&d.file.ext==='docx')?`<a class="btn btn-light btn-sm" href="/api/documents/${encodeURIComponent(d.id)}/file?format=docx" download title="Договор по своему шаблону в Word">Word</a>`:''}${['invoice','contract_invoice'].includes(d.type)?`<select class="field doc-payment" data-payment="${esc(d.id)}"><option value="unpaid" ${d.paymentStatus==='unpaid'?'selected':''}>Не оплачен</option><option value="partial" ${d.paymentStatus==='partial'?'selected':''}>Частично</option><option value="paid" ${d.paymentStatus==='paid'?'selected':''}>Оплачен</option><option value="overdue" ${d.paymentStatus==='overdue'?'selected':''}>Просрочен</option><option value="cancelled" ${d.paymentStatus==='cancelled'?'selected':''}>Отменён</option></select>`:''}</div></td></tr>`}
function bindDocumentRows(root,docs){root.querySelectorAll('[data-payment]').forEach(s=>s.onchange=async()=>{s.disabled=true;try{await api('/api/documents/'+s.dataset.payment+'/status',{method:'PATCH',body:JSON.stringify({paymentStatus:s.value})});toast('Статус оплаты обновлён')}catch(e){toast(e.message,true)}finally{renderPage()}})}

function openLegalEntity(x={}){openLegalEntityModal(x);const inn=document.getElementById('le-inn');if(inn&&can('settings')){const b=document.createElement('button');b.type='button';b.className='btn btn-light btn-sm le-find';b.textContent='Заполнить по ИНН';inn.after(b);b.onclick=async()=>{try{const r=await api('/api/company/lookup',{method:'POST',body:JSON.stringify({kind:'inn',query:inn.value})});for(const [id,k] of [['le-name','name'],['le-short','shortName'],['le-kpp','kpp'],['le-ogrn','ogrn'],['le-address','address'],['le-sign','signatoryName'],['le-position','signatoryPosition'],['le-phone','phone'],['le-email','email']]){const f=document.getElementById(id);if(f&&r[k])f.value=r[k]}toast('Реквизиты заполнены — проверьте и сохраните')}catch(e){toast(e.message,true)}}}const bik=document.getElementById('le-bik');if(bik&&can('settings')){const b=document.createElement('button');b.type='button';b.className='btn btn-light btn-sm le-find';b.textContent='Найти банк по БИК';bik.after(b);b.onclick=async()=>{try{const r=await api('/api/company/lookup',{method:'POST',body:JSON.stringify({kind:'bik',query:bik.value})});document.getElementById('le-bank').value=r.bankName||'';document.getElementById('le-corr').value=r.correspondentAccount||'';toast('Банк найден')}catch(e){toast(e.message,true)}}}const h=document.getElementById('le-logo');if(h&&typeof logoEditor==='function')h.append(logoEditor('legalEntity',x.id,x.logo))}
function openLegalEntityModal(x={}){modal(x.id?'Реквизиты организации':'Наша организация',`<p class="muted">Эти данные подставляются в счета и договоры.</p><div class="form-grid">
 ${input('le-name','Полное наименование',x.name,'text',true)}${input('le-short','Короткое название',x.shortName)}${input('le-inn','ИНН',x.inn,'text',true)}${input('le-kpp','КПП',x.kpp)}${input('le-ogrn','ОГРН',x.ogrn)}${input('le-phone','Телефон',x.phone)}${input('le-email','E-mail',x.email)}${input('le-address','Юридический адрес',x.address,'text',true)}${input('le-account','Расчётный счёт',x.bankAccount,'text',true)}${input('le-bank','Банк',x.bankName,'text',true)}${input('le-bik','БИК',x.bik,'text',true)}${input('le-corr','Корреспондентский счёт',x.correspondentAccount,'text',true)}${input('le-sign','Подписант',x.signatoryName)}${input('le-position','Должность подписанта',x.signatoryPosition||'Генеральный директор')}${input('le-basis','Основание полномочий подписанта',x.signatoryBasis||'')}${x.id?'<div class="form-group full"><label>Логотип для счетов и договоров</label><div id="le-logo"></div></div>':''}${select('le-vat','НДС',[['22','22%'],['20','20% (до 2026)'],['10','10%'],['7','7%'],['5','5%'],['0','Без НДС']],String(x.vatRate??22))}</div>`,()=>api('/api/documents/legal-entities'+(x.id?'/'+x.id:''),{method:x.id?'PATCH':'POST',body:JSON.stringify({name:val('le-name'),shortName:val('le-short'),inn:val('le-inn'),kpp:val('le-kpp'),address:val('le-address'),bankAccount:val('le-account'),bankName:val('le-bank'),bik:val('le-bik'),correspondentAccount:val('le-corr'),signatoryName:val('le-sign'),signatoryPosition:val('le-position'),signatoryBasis:val('le-basis'),vatRate:Number(val('le-vat')),ogrn:val('le-ogrn'),phone:val('le-phone'),email:val('le-email')})}))}

// Счёт, договор-счёт, договор — одно окно: заказчик (реквизиты с «Найти по ИНН»), строки с ценами, итог. Остальное — в «Настройках».
async function startDocument(orderId,type,forcedSource,opts={}){
 try{
  const entities=await api('/api/documents/legal-entities');if(!entities.length){if(can('settings'))return openLegalEntity({});throw Error('Руководитель должен заполнить реквизиты организации')}
  const entity=entities[0],withLines=['invoice','contract_invoice'].includes(type)||(type==='contract'&&!!orderId);
  const [tpls,draft]=await Promise.all([api('/api/templates?type='+type).catch(()=>[]),api('/api/documents/preview',{method:'POST',body:JSON.stringify({type,orderId,clientId:opts.clientId||'',legalEntityId:entity.id,draft:true,source:'plan'})})]);
  const tplDefault=(tpls.find(t=>t.isDefault)||{}).id||'';
  const plan=draft.planItems||[],actual=draft.actualItems||[];let source=forcedSource||(type==='contract'?'plan':actual.length?'actual':'plan');
  const fromRequest=()=>[{description:'Услуги спецтехники с экипажем: '+(draft.request?.equipmentType||'техника'),quantity:1,unit:'shift',rate:''}];
  let lines=(source==='actual'?actual:plan).map(i=>({description:i.description,quantity:i.quantity,unit:i.unit,rate:i.rate,sourceType:i.sourceType,sourceId:i.sourceId}));if(withLines&&!lines.length)lines=fromRequest();
  const title=type==='contract_invoice'?'Договор-счёт':type==='invoice'?'Счёт на оплату':'Договор';
  const saved=draft.contractDetails||{};
   const contractInputs=type==='contract'&&orderId?`<fieldset class="doc-contract-extra"><legend><b>Данные для заполненной заявки и приложений к договору</b></legend><div class="form-grid">
 <label>Дата и время начала работ<input class="field" id="doc-ct-start" type="datetime-local" value="${esc(saved.startDateTime||(String(draft.request?.start||'').includes('T')?draft.request.start.slice(0,16):''))}"></label>
 <label>Адрес объекта<input class="field" id="doc-ct-address" value="${esc(saved.address||draft.request?.address||draft.order?.address||'')}"></label>
 <label>Контактное лицо, телефон<input class="field" id="doc-ct-contact" value="${esc(saved.contact||[draft.client?.contact,draft.client?.phone].filter(Boolean).join(', '))}"></label>
 <label>Режим работы<input class="field" id="doc-ct-schedule" placeholder="Например: 09:00–18:00" value="${esc(saved.workSchedule||'')}"></label>
 <label>Продолжительность работ<input class="field" id="doc-ct-duration" value="${esc(saved.duration||[draft.request?.start,draft.request?.end].filter(Boolean).join(' — '))}"></label>
 <label>Характер работ<input class="field" id="doc-ct-work" value="${esc(saved.workType||draft.order?.name||draft.request?.equipmentType||'')}"></label>
 <label>Условия оплаты<input class="field" id="doc-ct-payment" value="${esc(saved.paymentTerms||'100% предварительная оплата')}"></label>
 <label>Дополнительные условия<input class="field" id="doc-ct-extra" value="${esc(saved.extraTerms||'Не предусмотрены')}"></label>
 </div><p class="muted small">Поля заявки проверяются перед выпуском. Незаполненный договор не будет создан.</p></fieldset>`:'';
   modal(title+(draft.order?' · '+draft.order.number:''),`<div id="doc-rq"></div>${contractInputs}
   ${withLines?`<div class="doc-lines-head"><b>Что выставляем</b>${plan.length&&actual.length?`<div class="seg"><button type="button" data-src="plan"${source==='plan'?' class="on"':''}>По плану (${plan.length})</button><button type="button" data-src="actual"${source==='actual'?' class="on"':''}>По сменам (${actual.length})</button></div>`:`<span class="muted small">${source==='actual'?'по отработанным сменам':plan.length?'по технике сделки':'впишите услугу и цену'}</span>`}</div>
   <div class="table-wrap"><table class="table doc-lines"><thead><tr><th>Наименование</th><th style="width:90px">Кол-во</th><th style="width:120px">Ед.</th><th style="width:130px">Цена, ₽</th><th style="width:120px" class="num">Сумма</th><th style="width:34px"></th></tr></thead><tbody id="doc-lines"></tbody></table></div>
   <div class="actions spread"><button type="button" class="btn btn-light btn-sm" id="doc-add-line">+ Строка</button><div class="doc-total" id="doc-total"></div></div>`:`<p class="muted">${draft.order?'Договор на оказание услуг спецтехники с экипажем: стороны, условия оплаты и приёмки, реквизиты — всё заполнится само.':'Рамочный договор с компанией — сделки можно привязать потом.'}</p>`}
   <details class="doc-more"><summary>Настройки: организация, ${withLines?'НДС, ':''}шаблон, подпись</summary><div class="form-grid">${select('doc-entity','Наша организация',entities.map(e=>[e.id,e.name]),entity.id,true)}${tpls.length?select('doc-template','Шаблон',[['','Встроенный шаблон ПРОМЕТЕЙ'],...tpls.map(t=>[t.id,'Свой: '+t.name])],tplDefault):''}${withLines?select('doc-vat','НДС',[['22','22%'],['20','20% (до 2026)'],['10','10%'],['7','7%'],['5','5%'],['0','Без НДС']],String(entity.vatRate??22))+select('doc-vat-included','Цены в строках',[['yes','с НДС'],['no','без НДС (НДС добавится сверху)']],'yes'):''}</div><div class="doc-fax" id="doc-fax-box"></div></details>`,async()=>{
   if(!rq.complete()){const missing=rq.missing();rq.expand();throw new Error('Для выпуска документа заполните: '+missing.join('; ')+'. Автопоиск заполняет только общедоступные сведения, банковские реквизиты и телефон укажите отдельно.')}
   if(rq.dirty())await rq.save(draft.client.id);
   const fx=document.getElementById('doc-fax');const vat=withLines?Number(val('doc-vat')):Number(entity.vatRate??22);
   const input={type,orderId,clientId:opts.clientId||'',facsimile:fx?fx.checked:true,legalEntityId:val('doc-entity'),templateId:tpls.length?val('doc-template'):'',source,vatRate:vat,vatIncluded:withLines?val('doc-vat-included')==='yes':true};
   if(type==='contract'&&orderId){input.contractDetails={startDateTime:val('doc-ct-start'),address:val('doc-ct-address'),contact:val('doc-ct-contact'),workSchedule:val('doc-ct-schedule'),duration:val('doc-ct-duration'),workType:val('doc-ct-work'),paymentTerms:val('doc-ct-payment'),extraTerms:val('doc-ct-extra')}}
    if(withLines){readLines();const bad=lines.findIndex(l=>!String(l.description).trim()||!(Number(l.quantity)>0)||l.rate===''||!(Number(l.rate)>=0));if(bad>=0)throw new Error(`Строка ${bad+1}: заполните наименование, количество и цену`);input.items=lines.map(l=>({...l,quantity:Number(l.quantity),rate:Number(l.rate)}))}
   const doc=await api('/api/documents/issue',{method:'POST',body:JSON.stringify(input)});if(!doc.file)throw new Error('Документ не создан: '+(doc.fileError||'ошибка генерации'));downloadDocument(doc.id);if(doc.templateId&&doc.file.ext==='pdf'&&doc.file.hasDocx)setTimeout(()=>downloadDocument(doc.id,'docx'),600);toast(title+' '+doc.number+' готов — скачивается '+(doc.file.ext==='pdf'?'PDF':'Word (.docx)'))
  },'Выпустить и скачать PDF');
  const rq=requisitesBlock(document.getElementById('doc-rq'),draft.client||{},{title:'Заказчик',open:type==='contract',showBank:type==='contract'});
  const U=(typeof docUnits!=='undefined'?docUnits:[['shift','Смена'],['hour','Час']]);
  const readLines=()=>{document.querySelectorAll('#doc-lines tr').forEach((tr,i)=>{const l=lines[i];if(!l)return;l.description=tr.querySelector('[data-l="description"]').value;l.quantity=tr.querySelector('[data-l="quantity"]').value;l.unit=tr.querySelector('[data-l="unit"]').value;l.rate=tr.querySelector('[data-l="rate"]').value})};
  const total=()=>{readLines();let sum=0;document.querySelectorAll('#doc-lines tr').forEach((tr,i)=>{const l=lines[i],v=(Number(l.quantity)||0)*(Number(l.rate)||0);sum+=v;tr.querySelector('.doc-sum').textContent=money(v)});const t=document.getElementById('doc-total');if(t)t.innerHTML=`Итого: <b>${money(sum)}</b>`};
  const drawLines=()=>{const tb=document.getElementById('doc-lines');if(!tb)return;tb.innerHTML=lines.map((l,i)=>`<tr><td><input class="field" data-l="description" value="${esc(l.description)}" placeholder="Услуги автокрана 25 т"></td><td><input class="field" data-l="quantity" type="number" min="0" step="any" value="${esc(l.quantity)}"></td><td><select class="field" data-l="unit">${U.map(([v,t])=>`<option value="${v}"${l.unit===v?' selected':''}>${t}</option>`).join('')}${String(l.unit).startsWith('custom:')?`<option value="${esc(l.unit)}" selected>${esc(l.unit.slice(7))}</option>`:''}</select></td><td><input class="field" data-l="rate" type="number" min="0" step="0.01" value="${esc(l.rate)}" placeholder="0"></td><td class="num doc-sum"></td><td><button type="button" class="link-btn" data-del="${i}" aria-label="Удалить строку">✕</button></td></tr>`).join('');
   tb.querySelectorAll('input,select').forEach(x=>x.addEventListener('input',total));tb.querySelectorAll('[data-del]').forEach(b=>b.onclick=()=>{readLines();lines.splice(+b.dataset.del,1);if(!lines.length)lines=fromRequest();drawLines()});total()};
  drawLines();
  document.getElementById('doc-add-line')?.addEventListener('click',()=>{readLines();const last=lines.at(-1)||{};lines.push({description:'',quantity:1,unit:last.unit||'shift',rate:''});drawLines();document.querySelector('#doc-lines tr:last-child [data-l="description"]').focus()});
  document.querySelectorAll('[data-src]').forEach(b=>b.onclick=()=>{source=b.dataset.src;document.querySelectorAll('[data-src]').forEach(x=>x.classList.toggle('on',x===b));lines=(source==='actual'?actual:plan).map(i=>({description:i.description,quantity:i.quantity,unit:i.unit,rate:i.rate,sourceType:i.sourceType,sourceId:i.sourceId}));if(!lines.length)lines=fromRequest();drawLines()});
  const drawFax=()=>{const box=document.getElementById('doc-fax-box');if(!box)return;const x=entities.find(e=>e.id===val('doc-entity'))||entity;const has=x.signatureImage||x.stampImage;
   box.innerHTML=has?`<label class="check-line"><input type="checkbox" id="doc-fax" checked> <span><b>С подписью и печатью</b><br><span class="muted small">Снимите галочку, если документ будут подписывать от руки</span></span><span class="doc-fax-pics">${x.signatureImage?`<img src="${esc(logoUrl(x.signatureImage))}" alt="">`:''}${x.stampImage?`<img src="${esc(logoUrl(x.stampImage))}" alt="">`:''}</span></label>`:`<p class="muted small">Подпись и печать не загружены — в документе будет строка для подписи от руки.${can('settings')?' Загрузить: «Документы → Наши организации».':''}</p>`};
  document.getElementById('doc-entity')?.addEventListener('change',drawFax);drawFax();
  document.querySelector('.modal')?.classList.add('modal-wide');
 }catch(e){toast(e.message,true)}
}
function invoicePreviewRows(items){return items.map((i,n)=>`<tr><td><input class="field doc-desc" data-i="${n}" value="${esc(i.description)}"></td><td><input class="field doc-qty" data-i="${n}" type="number" min="0.0001" step="any" value="${i.quantity}"></td><td><select class="field doc-unit" data-i="${n}">${docUnits.map(([v,t])=>`<option value="${v}" ${i.unit===v?'selected':''}>${t}</option>`).join('')}</select></td><td><input class="field doc-rate" data-i="${n}" type="number" min="0" step="0.01" value="${i.rate}"></td><td>${money(i.gross)}</td></tr>`).join('')}
function showDocumentPreview(preview,input){
 const active=preview.type==='contract'&&preview.activeContracts.length?`<div class="code-note"><b>У клиента уже есть действующий договор:</b>${preview.activeContracts.map(c=>`<div class="actions spread"><span>${esc(c.number)} · ${esc(c.date)}</span><button type="button" class="btn btn-light btn-sm" data-use-contract="${esc(c.id)}">Использовать этот договор</button></div>`).join('')}</div>`:'';
 const table=['invoice','contract_invoice'].includes(preview.type)?`<div class="table-wrap"><table class="table"><thead><tr><th>Наименование</th><th>Кол-во</th><th>Ед.</th><th>Цена</th><th>Сумма</th></tr></thead><tbody id="doc-preview-lines">${invoicePreviewRows(preview.items)}</tbody></table></div><div class="summary-strip"><span>Без НДС: <b>${money(preview.totalNet)}</b></span><span>НДС: <b>${money(preview.vatTotal)}</b></span><span>Итого: <b>${money(preview.totalGross)}</b></span></div>`:`<p><b>${esc(preview.client.name)}</b> · ${preview.order?'сделка '+esc(preview.order.number):'рамочный договор (без сделки — сделки можно привязать потом)'}. ${input.templateId?'Договор будет заполнен по вашему шаблону Word — получите PDF и .docx.':'Договор будет создан по базовому шаблону аренды/оказания услуг спецтехники.'}</p>`;
 modal('Предпросмотр · '+docTypeLabel(preview.type),`${active}<div class="code-note"><b>Заказчик:</b> ${esc(preview.client.name)} · ИНН ${esc(preview.client.inn||'не заполнен')} · КПП ${esc(preview.client.kpp||'—')} · ${esc(preview.client.legalAddress||preview.client.address||'адрес не заполнен')}<br><b>Исполнитель:</b> ${esc(preview.legalEntity?.name||'—')} · ИНН ${esc(preview.legalEntity?.inn||'—')}<br><b>Подпись и печать:</b> ${input.facsimile===false?'нет — подпишут от руки':preview.facsimile?.signature||preview.facsimile?.stamp?'будут в документе':'не загружены'}</div>${table}<p class="muted small">Номер присваивается только при выпуске и после этого не переиспользуется.</p>`,async()=>{
  const final={...input};if(['invoice','contract_invoice'].includes(preview.type)){final.items=preview.items.map((row,i)=>({...row,description:document.querySelector(`.doc-desc[data-i="${i}"]`).value,quantity:Number(document.querySelector(`.doc-qty[data-i="${i}"]`).value),unit:document.querySelector(`.doc-unit[data-i="${i}"]`).value,rate:Number(document.querySelector(`.doc-rate[data-i="${i}"]`).value)}))}
  const doc=await api('/api/documents/issue',{method:'POST',body:JSON.stringify(final)});downloadDocument(doc.id);if(doc.templateId&&doc.file&&doc.file.ext!=='docx')setTimeout(()=>downloadDocument(doc.id,'docx'),600);toast('Документ '+doc.number+' сформирован')
 },'Выпустить и скачать');
 modalRoot.querySelectorAll('[data-use-contract]').forEach(b=>b.onclick=async()=>{try{await api('/api/documents/'+b.dataset.useContract+'/link-order',{method:'POST',body:JSON.stringify({orderId:input.orderId})});modalRoot.innerHTML='';toast('Действующий договор привязан к сделке');renderPage()}catch(e){toast(e.message,true)}})
}
async function startBundle(orderId){
 try{const entities=await api('/api/documents/legal-entities');if(!entities.length){if(can('settings'))return openLegalEntity({});throw Error('Реквизиты организации не заполнены')}const entity=entities[0];const tpl=(await api('/api/templates?type=contract').catch(()=>[])).find(t=>t.isDefault);const input={orderId,legalEntityId:entity.id,source:'plan',vatRate:Number(entity.vatRate??22),vatIncluded:true,facsimile:true,contractTemplateId:tpl?.id||''};const preview=await api('/api/documents/preview',{method:'POST',body:JSON.stringify({...input,type:'invoice'})});modal('Комплект документов',`<p>Будут выпущены <b>договор${tpl?' (по шаблону «'+esc(tpl.name)+'»)':''} + счёт</b>. Счёт: ${preview.items.length} позиций на ${money(preview.totalGross)}.</p><p class="muted">Если у клиента уже есть действующий договор, лучше открыть «Договор» отдельно и выбрать «Использовать этот договор».</p>`,async()=>{const result=await api('/api/documents/bundle',{method:'POST',body:JSON.stringify({...input,items:preview.items})});downloadDocument(result.invoice.id);setTimeout(()=>downloadDocument(result.contract.id),500);toast('Комплект документов сформирован')},'Выпустить комплект')}
 catch(e){toast(e.message,true)}
}
function downloadDocument(id,format){const a=document.createElement('a');a.href='/api/documents/'+encodeURIComponent(id)+'/file'+(format?'?format='+format:'');a.download='';document.body.appendChild(a);a.click();a.remove()}

// Из раздела «Компании» договор доступен независимо от наличия сделки.
// Рамочный договор не требует техники; договор по сделке включает заявку и цены.
function clientDocument(clientId,type,deals=[]){
 const open=deals.filter(o=>!o.archivedAt&&o.status!=='cancelled');
 if(type!=='contract'){
  if(!open.length)return toast('У компании нет действующих сделок — счёт выставляется по сделке. Создайте сделку.',true);
  if(open.length===1)return startDocument(open[0].id,type);
 }
 if(type==='contract'&&!open.length)return quickCompanyContract(clientId,null);
 const opts=[...(type==='contract'?[['none','Рамочный договор — без сделки']]:[]),
  ...open.map(o=>[o.id,[...new Set([o.number,o.name].filter(Boolean))].join(' · ')])];
 modal(docTypeLabel(type)+' для компании',
  '<p class="muted">'+(type==='contract'
   ?'Рамочный договор не требует сделки. Выберите сделку, если в договор нужно включить технику, тарифы и заявку.'
   :'Выберите сделку — из неё будут взяты техника, количество и ставки.')+'</p>'+
   select('cd-deal',type==='contract'?'Вариант договора':'Сделка',opts,opts[0][0],true),
  ()=>{const v=val('cd-deal'),deal=v&&v!=='none'?v:null;
   setTimeout(()=>type==='contract'?quickCompanyContract(clientId,deal):startDocument(deal,type),0);
  },'Сформировать');
}
async function quickCompanyContract(clientId,orderId=null){
 try{
  const entities=await api('/api/documents/legal-entities');
  if(!entities.length)throw new Error('Руководитель должен заполнить реквизиты нашей организации');
  const draftInput={type:'contract',legalEntityId:entities[0].id,draft:true,...(orderId?{orderId}:{clientId})};
  let draft=await api('/api/documents/preview',{method:'POST',body:JSON.stringify(draftInput)});
  const entity=entities.find(e=>e.id===draft.order?.legalEntityId)||entities[0];
  if(entity.id!==draftInput.legalEntityId){
   draft=await api('/api/documents/preview',{method:'POST',body:JSON.stringify({...draftInput,legalEntityId:entity.id})});
  }
  if(draft.contractMissing?.length){
   toast('Для готового договора заполните: '+draft.contractMissing.join('; '),true);
   return startDocument(orderId,'contract','plan',orderId?{}:{clientId});
  }
  const input={type:'contract',legalEntityId:entity.id,templateId:'',facsimile:true,source:'plan',
   vatRate:Number(entity.vatRate??22),vatIncluded:true,...(orderId?{orderId}:{clientId})};
  const doc=await api('/api/documents/issue',{method:'POST',body:JSON.stringify(input)});
  if(!doc.file)throw new Error('Договор выпущен, но PDF не создан: '+(doc.fileError||'ошибка генерации'));
  downloadDocument(doc.id);
  toast('Готовый договор '+doc.number+' сформирован и скачан');
  if(typeof renderPage==='function')renderPage();
 }catch(e){toast(e.message,true)}
}

async function quickContract(orderId){
 try{
  const [entities,templates]=await Promise.all([api('/api/documents/legal-entities'),api('/api/templates?type=contract').catch(()=>[])]);
  const prelim=await api('/api/documents/preview',{method:'POST',body:JSON.stringify({type:'contract',orderId,draft:true})});
  const entity=entities.find(e=>e.id===prelim.order?.legalEntityId)||entities[0];
  if(!entity)throw new Error('В CRM не заполнены реквизиты нашей организации');
  if(prelim.contractMissing?.length){
   toast('Для готового договора заполните: '+prelim.contractMissing.join('; '),true);
   return startDocument(orderId,'contract','plan');
  }
  const input={type:'contract',orderId,legalEntityId:entity.id,templateId:'' /* one-click always uses checked built-in template; legacy custom templates may be incomplete */,facsimile:true,source:'plan',vatRate:Number(entity.vatRate??22),vatIncluded:true};
  const doc=await api('/api/documents/issue',{method:'POST',body:JSON.stringify(input)});
  if(!doc.file)throw new Error(doc.fileError||'Договор не сформирован');
  downloadDocument(doc.id);
  toast('Готовый договор '+doc.number+' сформирован');
 }catch(e){toast(e.message,true)}
}

async function mountDocumentsPanel(p,kind,id,extra={}){
 try{const d=await api('/api/documents/summary?kind='+encodeURIComponent(kind)+'&id='+encodeURIComponent(id)),panel=document.createElement('section');panel.className='ws-panel documents-panel';panel.innerHTML=`<div class="chat-heading"><h3>Документы</h3><span class="badge">${d.count} всего</span></div><div class="doc-metrics"><div><span>Договоры</span><b>${d.contracts}</b></div><div><span>Счета</span><b>${d.invoices}</b></div><div><span>Не оплачено</span><b>${money(d.unpaid)}</b></div>${kind==='orders'?`<div><span>Поступило по сделке</span><b>${money(d.paid||0)}</b></div>`:''}</div>${kind==='orders'?`<div class="actions"><button class="btn btn-dark btn-sm" data-new-invoice>Счёт на оплату</button><button class="btn btn-primary btn-sm" data-new-contract-invoice>Договор-счёт</button><button class="btn btn-primary btn-sm" data-new-contract>Сформировать договор · 1 клик</button>${can('accounting','edit')&&typeof openDealUpd==='function'?'<button class="btn btn-light btn-sm" data-new-upd>УПД по сделке</button>':''}</div>`:kind==='clients'&&can('documents','own')?`<div class="actions"><button class="btn btn-dark btn-sm" data-client-doc="invoice">Счёт на оплату</button><button class="btn btn-primary btn-sm" data-client-doc="contract_invoice">Договор-счёт</button><button class="btn btn-primary btn-sm" data-client-doc="contract">Сформировать договор</button></div>`:''}<div class="doc-recent">${kind==='orders'&&d.receipts?.length?`<div class="doc-receipts"><b>Поступления по сделке</b>${d.receipts.map(x=>`<div class="small" style="padding:5px 0">✓ ${esc(x.date)} · <b>${money(x.amount)}</b> · ${esc(x.source==='tochka'?'Точка / банк':x.source==='bank'?'Выписка':'Внесено вручную')}${x.documentId?' · по счёту':''}</div>`).join('')}</div>`:''}${d.recent.map(x=>`<a href="/api/documents/${encodeURIComponent(x.id)}/file" download><span><b>${esc(x.number)}</b><small>${esc(docTypeLabel(x.type))} · ${esc(x.date)}</small></span><strong>${['invoice','contract_invoice'].includes(x.type)?money(x.totalGross):docStatusLabel(x.status)}</strong></a>`).join('')||'<p class="muted">Документов пока нет</p>'}</div>`;p.querySelector('.ws-board').append(panel);panel.querySelector('[data-new-invoice]')?.addEventListener('click',()=>startDocument(id,'invoice'));panel.querySelector('[data-new-contract-invoice]')?.addEventListener('click',()=>startDocument(id,'contract_invoice'));panel.querySelector('[data-new-actual]')?.addEventListener('click',()=>startDocument(id,'invoice','actual'));panel.querySelector('[data-new-contract]')?.addEventListener('click',()=>quickContract(id));panel.querySelector('[data-new-upd]')?.addEventListener('click',()=>openDealUpd(id));panel.querySelector('[data-new-bundle]')?.addEventListener('click',()=>startBundle(id));panel.querySelectorAll('[data-client-doc]').forEach(b=>b.addEventListener('click',()=>clientDocument(id,b.dataset.clientDoc,extra.deals||[])))
 }catch(e){console.warn('Documents panel:',e.message)}
}
