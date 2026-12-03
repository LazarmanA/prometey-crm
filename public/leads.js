'use strict';
// Лиды: заявки с рекламы (Авито, Директ) и ручные. Статусы: Не обработан → В работе → Отправлено КП → Победа (в сделку) / Некачественный (архив).
const leadSources={own:'Вручную',call:'Входящий звонок',website:'Сайт',avito:'Авито',direct:'Яндекс Директ',email:'Почта',referral:'Рекомендация',other:'Другое'};
const leadStates={new:'Не обработан',in_progress:'В работе',kp_sent:'Отправлено КП',won:'Победа',junk:'Некачественный'};
const LEAD_TABS=[['active','Активные',l=>['new','in_progress','kp_sent'].includes(l.status)],['new','Не обработан',l=>l.status==='new'],['in_progress','В работе',l=>l.status==='in_progress'],['kp_sent','Отправлено КП',l=>l.status==='kp_sent'],['won','Победа',l=>l.status==='won'],['junk','Некачественные',l=>l.status==='junk'],['all','Все',()=>true]];
const leadUi={tab:'active',q:'',source:'',owner:'',picked:new Set()};
const leadBadge=st=>`<span class="ld-badge ld-${esc(st)}">${esc(leadStates[st]||st)}</span>`;
const leadDate=v=>v?new Date(v).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';

async function leadsPage(p){
 const [leads,meta]=await Promise.all([api('/api/leads'),api('/api/leads/meta')]);
 const count=Object.fromEntries(LEAD_TABS.map(([k,,f])=>[k,leads.filter(f).length]));
 const ids=new Set(leads.map(l=>l.id));for(const id of [...leadUi.picked])if(!ids.has(id))leadUi.picked.delete(id);
 p.innerHTML=`<div class="page-head"><div><h1>Лиды</h1><p>Заявки с Авито и Директа приходят сами, остальные добавляйте вручную. Победа — лид уходит в сделку.</p></div>
  <div class="actions">${meta.admin&&leads.length?'<button class="btn btn-light" id="ld-clear">Очистить все лиды</button>':''}<button class="btn btn-primary" id="create-lead">+ Добавить лид</button></div></div>
  <div class="ld-tabs" role="tablist">${LEAD_TABS.map(([k,name])=>`<button type="button" role="tab" class="ld-tab ld-tab-${k}${leadUi.tab===k?' on':''}" aria-selected="${leadUi.tab===k}" data-ld-tab="${k}">${esc(name)} <b>${count[k]}</b></button>`).join('')}</div>
  <div class="ld-filters"><input class="field" id="ld-q" type="search" placeholder="Имя, телефон, ИНН, техника…" value="${esc(leadUi.q)}">
   <select class="field" id="ld-src"><option value="">Все источники</option>${Object.entries(leadSources).map(([k,v])=>`<option value="${k}"${leadUi.source===k?' selected':''}>${esc(v)}</option>`).join('')}</select>
   <select class="field" id="ld-own"><option value="">Все ответственные</option><option value="none"${leadUi.owner==='none'?' selected':''}>Не назначен</option>${meta.people.map(v=>`<option value="${esc(v.id)}"${leadUi.owner===v.id?' selected':''}>${esc(v.name)}</option>`).join('')}</select></div>
  <div id="ld-bulk"></div><div class="panel co-table-wrap"><div id="ld-table"></div></div>`;
 const rows=()=>{const f=LEAD_TABS.find(t=>t[0]===leadUi.tab)[2],q=leadUi.q.trim().toLowerCase();return leads.filter(f).filter(l=>(!leadUi.source||l.source===leadUi.source)&&(!leadUi.owner||(leadUi.owner==='none'?!l.ownerId:l.ownerId===leadUi.owner))&&(!q||[l.name,l.company,l.phone,l.inn,l.equipment,l.address,l.note].join(' ').toLowerCase().includes(q)))};
 const draw=()=>{const list=rows(),box=p.querySelector('#ld-table');
  box.innerHTML=list.length?`<table class="table co-table ld-table"><thead><tr><th class="co-chk"><input type="checkbox" id="ld-all" aria-label="Выбрать все"${list.every(l=>leadUi.picked.has(l.id))?' checked':''}></th><th>Лид</th><th>Источник</th><th>Статус</th><th>Ответственный</th><th>Что нужно</th><th>Следующий шаг</th><th>Пришёл</th><th></th></tr></thead><tbody>${list.map(l=>`<tr class="ld-row ld-row-${esc(l.status)}" data-lead="${esc(l.id)}"><td class="co-chk"><input type="checkbox" data-ld-pick="${esc(l.id)}"${leadUi.picked.has(l.id)?' checked':''} aria-label="Выбрать"></td>
   <td><button type="button" class="link-btn ld-open" data-id="${esc(l.id)}"><b>${esc(l.name)}</b></button><div class="muted small">${esc([l.company!==l.name?l.company:'',l.phone].filter(Boolean).join(' · '))}</div></td>
   <td>${esc(leadSources[l.source]||l.source)}</td><td>${leadBadge(l.status)}</td><td>${l.ownerId?esc(l.owner):'<span class="muted">Не назначен</span>'}</td>
   <td class="small">${esc(l.equipment||'—')}${l.address?`<div class="muted">${esc(l.address)}</div>`:''}</td>
   <td class="small${l.overdue?' ld-late':''}">${l.nextAction||l.nextAt?esc(l.nextAction||'Действие')+'<div class="muted">'+esc(leadDate(l.nextAt))+(l.overdue?' · просрочено':'')+'</div>':'—'}</td>
   <td class="small muted">${esc(leadDate(l.createdAt))}</td><td class="ld-quick">${leadQuick(l)}</td></tr>`).join('')}</tbody></table>`:empty(leads.length?'В этой вкладке лидов нет':'Лидов пока нет. Добавьте вручную или подключите Авито / Директ.');
  box.querySelector('#ld-all')?.addEventListener('change',e=>{for(const l of list)e.target.checked?leadUi.picked.add(l.id):leadUi.picked.delete(l.id);draw()});
  box.querySelectorAll('[data-ld-pick]').forEach(c=>c.onchange=()=>{c.checked?leadUi.picked.add(c.dataset.ldPick):leadUi.picked.delete(c.dataset.ldPick);bulk()});
  box.querySelectorAll('.ld-open').forEach(b=>b.onclick=()=>leadDetail(b.dataset.id,meta));
  box.querySelectorAll('[data-ld-act]').forEach(b=>b.onclick=()=>leadAction(b.dataset.ldAct,leads.find(l=>l.id===b.dataset.id),meta,b));
  bulk()};
 const bulk=()=>{const n=leadUi.picked.size,box=p.querySelector('#ld-bulk');if(!n){box.innerHTML='';return}
  box.innerHTML=`<div class="co-bulk ld-bulk"><b>Выбрано: ${n}</b><div class="co-bulk-actions">
   ${meta.canAssign?`<select class="field" id="ldb-owner" aria-label="Ответственный"><option value="">Назначить ответственного…</option>${meta.people.map(v=>`<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('')}</select>`:''}
   <button type="button" class="btn btn-light btn-sm" data-ldb="in_progress">В работу</button><button type="button" class="btn btn-light btn-sm" data-ldb="new">Не обработан</button><button type="button" class="btn btn-light btn-sm" data-ldb="junk">Некачественный</button>
   ${meta.admin?'<button type="button" class="btn btn-danger btn-sm" data-ldb="delete">Удалить</button>':''}</div><button type="button" class="link-btn" id="ldb-clear">Снять выделение</button></div>`;
  const run=async body=>{try{const r=await api('/api/leads/bulk',{method:'POST',body:JSON.stringify({ids:[...leadUi.picked],...body})});toast('Готово: '+r.done);leadUi.picked.clear();await renderPage()}catch(e){toast(e.message,true)}};
  box.querySelector('#ldb-owner')?.addEventListener('change',e=>{if(e.target.value)run({action:'owner',ownerId:e.target.value})});
  box.querySelectorAll('[data-ldb]').forEach(b=>b.onclick=()=>{const v=b.dataset.ldb;if(v==='delete'){if(b.dataset.sure!=='1'){b.dataset.sure='1';b.textContent=`Точно удалить ${n}?`;return}return run({action:'delete'})}run({action:'status',status:v})});
  box.querySelector('#ldb-clear').onclick=()=>{leadUi.picked.clear();draw()}};
 p.querySelectorAll('[data-ld-tab]').forEach(b=>b.onclick=()=>{leadUi.tab=b.dataset.ldTab;p.querySelectorAll('[data-ld-tab]').forEach(x=>{x.classList.toggle('on',x===b);x.setAttribute('aria-selected',x===b)});draw()});
 p.querySelector('#ld-q').oninput=e=>{leadUi.q=e.target.value;draw()};
 p.querySelector('#ld-src').onchange=e=>{leadUi.source=e.target.value;draw()};
 p.querySelector('#ld-own').onchange=e=>{leadUi.owner=e.target.value;draw()};
 p.querySelector('#create-lead').onclick=()=>leadForm(meta);
 p.querySelector('#ld-clear')?.addEventListener('click',()=>modal('Очистить все лиды?',`<p>Будут удалены <b>все ${leads.length}</b> лидов вместе с историей. Компании, сделки и КП останутся. Отменить нельзя.</p><div class="form-group"><label for="ld-confirm">Для подтверждения напишите УДАЛИТЬ</label><input class="field" id="ld-confirm" autocomplete="off"></div>`,async()=>{if(val('ld-confirm').trim().toUpperCase()!=='УДАЛИТЬ')throw new Error('Напишите УДАЛИТЬ');const r=await api('/api/leads/bulk',{method:'POST',body:JSON.stringify({ids:leads.map(l=>l.id),action:'delete'})});leadUi.picked.clear();toast('Удалено лидов: '+r.done)},'Удалить все'));
 draw();
}
function leadQuick(l){const b=(act,text,cls='btn-light')=>`<button type="button" class="btn ${cls} btn-sm" data-ld-act="${act}" data-id="${esc(l.id)}">${text}</button>`;
 if(l.status==='new')return b('take','Взять в работу','btn-primary');
 if(l.status==='in_progress')return b('kp','КП')+' '+b('win','Создать сделку','btn-win');
 if(l.status==='kp_sent')return b('kp','Ещё КП')+' '+b('win','Создать сделку','btn-win');
 if(l.status==='won')return l.orderId?`<span class="muted small">Сделка ${esc(l.order||'')}</span>`:b('deal','Создать сделку','btn-win');
 return b('restore','Вернуть в работу');
}
async function leadAction(act,l,meta,btn){if(btn)btn.disabled=true;
 try{
  const inCard=!!document.querySelector('.modal .ld-feed'),again=async()=>{if(inCard){await leadDetail(l.id,meta);renderLeadsBehind()}else renderPage()};
  if(act==='take'){await api('/api/leads/'+encodeURIComponent(l.id)+'/take',{method:'POST',body:'{}'});toast('Лид в работе — он ваш');return again()}
  if(act==='restore'){await api('/api/leads/'+encodeURIComponent(l.id),{method:'PATCH',body:JSON.stringify({status:'in_progress'})});toast('Лид снова в работе');return again()}
  if(act==='junk'){modalRoot.innerHTML='';return modal('Некачественный лид',`<p>Лид уйдёт в архив «Некачественные». Его можно вернуть в работу.</p>${input('ld-reason','Причина','Не целевой')}`,()=>api('/api/leads/'+encodeURIComponent(l.id),{method:'PATCH',body:JSON.stringify({status:'junk',junkReason:val('ld-reason')})}),'В архив')}
  if(act==='kp'){if(typeof kpEditor!=='function')throw new Error('Раздел КП недоступен');modalRoot.innerHTML='';
   kpPreset={leadId:l.id,clientId:l.clientId||'',clientName:l.company||l.name,clientInn:l.inn||'',contactName:l.company&&l.company!==l.name?l.name:'',...(l.equipment?{items:[{name:l.equipment,specs:'',unit:'shift',rate:'',minOrder:''}]}:{})};
   kpOpen='new';current='proposals';return renderApp()}
  if(act==='win'){modalRoot.innerHTML='';return openLeadDeal(l,meta)}
  if(act==='win'||act==='deal'){const r=act==='win'?await api('/api/leads/'+encodeURIComponent(l.id)+'/win',{method:'POST',body:'{}'}):l;modalRoot.innerHTML='';
   if(act==='win')toast('Победа! Компания: '+(r.client||l.company||l.name));
   const nh=new Date(Date.now()+3600e3);nh.setMinutes(0,0,0);const start=new Date(nh.getTime()-nh.getTimezoneOffset()*6e4).toISOString().slice(0,16);
   return openOrderCreate({clientId:r.clientId,leadId:l.id,start,name:(l.equipment||'Аренда техники')+' — '+(r.client||l.company||l.name),address:l.address||'',equipmentType:l.equipment||'',note:l.note||('Из лида: '+l.name)})}
 }catch(e){toast(e.message,true);if(btn)btn.disabled=false}
}
function leadForm(meta){
 modal('Новый лид',`<p class="muted">Достаточно имени или телефона — остальное можно дописать позже.</p><div class="form-grid">${input('ld-name','Контактное лицо')}${input('ld-phone','Телефон','','tel')}${input('ld-company','Компания')}${input('ld-inn','ИНН','','text',false,'inputmode="numeric" maxlength="12"')}${input('ld-email','Почта','','email')}${select('ld-source','Источник',Object.entries(leadSources),'own')}${input('ld-equipment','Какая техника нужна','','text',false,'placeholder="Экскаватор-погрузчик, 3 смены"')}${input('ld-address','Адрес объекта')}
  ${select('ld-owner','Ответственный',meta.canAssign?[['','Не назначен'],...meta.people.map(v=>[v.id,v.name])]:[[me.id,me.name],['','Не назначен']],me.id)}${select('ld-status','Статус',[['new','Не обработан'],['in_progress','В работе']],'new')}
  <div class="form-group full"><label for="ld-note">Комментарий</label><textarea class="field" id="ld-note" rows="3"></textarea></div></div>`,
 ()=>{if(!val('ld-name').trim()&&!val('ld-phone').trim()&&!val('ld-company').trim())throw new Error('Укажите имя, телефон или компанию');
  return api('/api/leads',{method:'POST',body:JSON.stringify({name:val('ld-name'),phone:val('ld-phone'),company:val('ld-company'),inn:val('ld-inn'),email:val('ld-email'),source:val('ld-source'),equipment:val('ld-equipment'),address:val('ld-address'),ownerId:val('ld-owner'),status:val('ld-status'),note:val('ld-note')})})},'Добавить лид');
 const own=document.getElementById('ld-owner'),st=document.getElementById('ld-status');own.onchange=()=>{if(own.value&&own.value!==me.id)st.value='in_progress'};
}
async function leadDetail(id,meta){
 const [l,events]=await Promise.all([api('/api/leads/'+encodeURIComponent(id)),api('/api/leads/'+encodeURIComponent(id)+'/events')]);
 const closed=['won','junk'].includes(l.status);
 const statusItems=Object.entries(leadStates).filter(([k])=>k!=='won'||l.status==='won');
 const owners=meta.canAssign?[['','Не назначен'],...meta.people.map(v=>[v.id,v.name])]:[[l.ownerId||'',l.ownerId?l.owner:'Не назначен'],...(!l.ownerId?[[me.id,me.name]]:[])];
 modal('Лид · '+l.name,`<div class="ld-card-head">${leadBadge(l.status)}<span class="muted small">${esc(leadSources[l.source]||l.source)} · пришёл ${esc(leadDate(l.createdAt))}</span>${l.client?`<span class="small">Компания: <b>${esc(l.client)}</b></span>`:''}${l.order?`<span class="small">Сделка: <b>${esc(l.order)}</b></span>`:''}${l.proposals?.length?`<span class="small">КП: ${l.proposals.map(p=>esc(p.number)).join(', ')}</span>`:''}</div>
  <div class="ld-actions">${l.status==='new'?'<button type="button" class="btn btn-primary btn-sm" data-lda="take">Взять в работу</button>':''}${!closed?'<button type="button" class="btn btn-light btn-sm" data-lda="kp">Создать КП</button><button type="button" class="btn btn-win btn-sm" data-lda="win">Победа → в сделку</button><button type="button" class="btn btn-light btn-sm" data-lda="junk">Некачественный</button>':''}${l.status==='won'&&!l.orderId?'<button type="button" class="btn btn-win btn-sm" data-lda="deal">Создать сделку</button>':''}${l.status==='junk'?'<button type="button" class="btn btn-light btn-sm" data-lda="restore">Вернуть в работу</button>':''}</div>
  <div class="form-grid">${input('ld-name','Контактное лицо',l.name)}<div class="form-group"><label for="ld-phone">Телефон</label><div class="ld-phone"><input class="field" id="ld-phone" type="tel" value="${esc(l.phone||'')}">${l.phone?`<a class="btn btn-light btn-sm" href="tel:${esc(String(l.phone).replace(/[^+\d]/g,''))}">Позвонить</a>`:''}</div></div>${input('ld-equipment','Какая техника нужна',l.equipment,'text',false,'placeholder="Экскаватор-погрузчик, 3 смены"')}${input('ld-address','Адрес объекта',l.address)}
   <div class="form-group full"><label for="ld-note">Комментарий / текст заявки</label><textarea class="field" id="ld-note" rows="3">${esc(l.note||'')}</textarea></div></div>
  <details class="ld-more"${l.company||l.inn||l.nextAction?' open':''}><summary>Компания, ответственный, следующий шаг</summary><div class="form-grid">${input('ld-company','Компания',l.company)}${input('ld-inn','ИНН',l.inn,'text',false,'inputmode="numeric" maxlength="12"')}${input('ld-email','Почта',l.email,'email')}${select('ld-source','Источник',Object.entries(leadSources),l.source)}
   ${select('ld-status','Статус',statusItems,l.status)}${select('ld-owner','Ответственный',owners,l.ownerId||'')}${input('ld-action','Следующий шаг',l.nextAction,'text',false,'placeholder="Перезвонить, отправить КП…"')}${input('ld-due','Когда',l.nextAt?new Date(new Date(l.nextAt).getTime()-new Date().getTimezoneOffset()*6e4).toISOString().slice(0,16):'','datetime-local')}</div></details>
  <h3 class="ld-h">Лента и история</h3><div class="ld-compose">${select('ld-event-type','Тип',[['note','Комментарий'],['call','Звонок'],['message','Сообщение'],['email','Письмо'],['meeting','Встреча']],'call')}<div class="form-group"><label for="ld-event-text">Что было</label><input class="field" id="ld-event-text" placeholder="Позвонил, обсудили…"></div><button type="button" class="btn btn-light btn-sm" id="ld-event-add">Добавить</button></div>
  <div class="ld-feed">${events.slice().reverse().map(e=>`<div class="ld-ev ld-ev-${esc(e.type)}"><div class="muted small">${esc(leadDate(e.at))} · ${esc(e.author)}</div><div>${esc(e.text)}</div></div>`).join('')||empty('История пуста')}</div>`,
 async()=>{await api('/api/leads/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({name:val('ld-name'),phone:val('ld-phone'),company:val('ld-company'),inn:val('ld-inn'),email:val('ld-email'),source:val('ld-source'),equipment:val('ld-equipment'),address:val('ld-address'),status:val('ld-status'),ownerId:val('ld-owner'),nextAction:val('ld-action'),nextAt:val('ld-due'),note:val('ld-note')})});
  if(val('ld-event-text').trim())await api('/api/leads/'+encodeURIComponent(id)+'/events',{method:'POST',body:JSON.stringify({type:val('ld-event-type'),text:val('ld-event-text')})})});
 document.getElementById('ld-event-add').onclick=async e=>{const text=val('ld-event-text').trim();if(!text)return document.getElementById('ld-event-text').focus();e.currentTarget.disabled=true;try{await api('/api/leads/'+encodeURIComponent(id)+'/events',{method:'POST',body:JSON.stringify({type:val('ld-event-type'),text})});await leadDetail(id,meta)}catch(err){toast(err.message,true);e.currentTarget.disabled=false}};
 modalRoot.querySelectorAll('[data-lda]').forEach(b=>b.onclick=()=>leadAction(b.dataset.lda,l,meta,b));
}
function renderLeadsBehind(){if(current==='leads')renderPage()}
// Победа → сделка за один шаг: заказчик (ИНН → «Найти по ИНН»), что/где/когда, техника и цены (из КП, если было). После — сразу открывается сделка.
async function openLeadDeal(l,meta){
 try{
  const [fleet,kp]=await Promise.all([api('/api/equipment').catch(()=>[]),(async()=>{const id=l.proposals?.at(-1)?.id;if(!id||typeof kpEditor!=='function')return null;try{return await api('/api/proposals/'+encodeURIComponent(id))}catch{return null}})()]);
  const eqLabel=e=>[e.type,e.model,e.plate].filter(Boolean).join(' · ');const units=[['shift','смена'],['hour','час'],['trip','рейс'],['day','сутки'],['machine_hour','маш.-ч'],['km','км'],['ton','тонна'],['m3','м³'],['unit','ед.']];
  let rows=(kp?.items||[]).filter(i=>i.name||i.equipmentId).map(i=>{const e=fleet.find(x=>x.id===i.equipmentId);return {text:e?eqLabel(e):i.name,unit:i.unit||'shift',quantity:1,saleRate:i.rate||'',purchaseRate:''}});
  if(!rows.length)rows=[{text:l.equipment||'',unit:'shift',quantity:1,saleRate:'',purchaseRate:''}];
  const nh=new Date(Date.now()+3600e3);nh.setMinutes(0,0,0);const start=new Date(nh.getTime()-nh.getTimezoneOffset()*6e4).toISOString().slice(0,16);
  modal('Создать сделку из заявки',`<p class="muted">Заполните, что знаете, — остальное можно дописать в сделке. После сохранения сразу откроется сделка: оттуда выставляется счёт.</p>
   <div id="lw-rq"></div><p class="small" id="lw-hint"></p>
   <div class="form-grid">${input('lw-what','Что нужно (вид техники)',l.equipment||rows[0].text||'','text',true,'placeholder="Экскаватор-погрузчик"')}${input('lw-addr','Адрес работ',l.address||'','text',true,'placeholder="Москва, ул. Профсоюзная, 65"')}${input('lw-start','Начало',start,'datetime-local',true)}${input('lw-end','Окончание (если известно)','','datetime-local')}</div>
   <h4 class="line-h">Техника и цены${kp?` <span class="muted small">— из КП ${esc(kp.number||'')}</span>`:''}</h4>
   <datalist id="lw-fleet">${fleet.filter(e=>!e.archivedAt).map(e=>`<option value="${esc(eqLabel(e))}"></option>`).join('')}</datalist>
   <div class="table-wrap"><table class="table lw-rows"><thead><tr><th>Техника (из парка или впишите)</th><th style="width:110px">Ед.</th><th style="width:80px">Кол-во</th><th style="width:120px">Цена клиенту</th><th style="width:120px">Себестоимость</th><th style="width:30px"></th></tr></thead><tbody id="lw-rows"></tbody></table></div>
   <button type="button" class="btn btn-light btn-sm" id="lw-add">+ Ещё техника</button>
   <div class="form-group full" style="margin-top:10px"><label for="lw-note">Комментарий</label><textarea class="field" id="lw-note" rows="2">${esc(l.note||'')}</textarea></div>`,async()=>{
   readRows();const c=rq.get();if(!c.person&&!String(c.name||'').trim())throw new Error('Укажите заказчика: впишите ИНН и нажмите «Найти по ИНН» или впишите название');
   if(!val('lw-what').trim()||!val('lw-addr').trim())throw new Error('Заполните «Что нужно» и адрес работ');
   const lines=rows.filter(r=>String(r.text).trim()).map(r=>{const e=fleet.find(x=>eqLabel(x)===String(r.text).trim());const [type,...rest]=String(r.text).split('·').map(x=>x.trim());if(r.saleRate===''||!(Number(r.saleRate)>=0))throw new Error('Укажите цену клиенту для «'+r.text+'»');return {...(e?{equipmentId:e.id}:{type,model:rest.join(' ')}),unit:r.unit,quantity:Number(r.quantity)||1,saleRate:Number(r.saleRate),purchaseRate:Number(r.purchaseRate)||0}});
   const res=await api('/api/leads/'+encodeURIComponent(l.id)+'/deal',{method:'POST',body:JSON.stringify({client:{...c,phone:c.phone||l.phone,email:c.email||l.email},deal:{equipmentType:val('lw-what'),address:val('lw-addr'),start:val('lw-start'),end:val('lw-end'),ownership:'mixed',note:val('lw-note')},lines})});
   toast('Сделка '+res.orderNumber+' создана');setTimeout(()=>{current='orders';workspaceSelection={kind:'orders',id:res.orderId};renderApp()},0)
  },'Создать сделку');
  document.querySelector('.modal')?.classList.add('modal-wide');
  const rq=requisitesBlock(document.getElementById('lw-rq'),{name:l.company||'',inn:l.inn||'',phone:l.phone||'',email:l.email||''},{title:'Заказчик',open:true});
  // подсказка: компания с таким ИНН уже в базе — сделка будет на неё
  document.getElementById('lw-rq').addEventListener('change',async e=>{if(e.target.dataset.rq!=='inn')return;const inn=e.target.value.replace(/\D/g,'');const h=document.getElementById('lw-hint');if(!/^\d{10}(\d{2})?$/.test(inn)){h.textContent='';return}try{const r=await api('/api/contractors?q='+inn);const hit=r.items.find(x=>x.clientId&&x.inn===inn);h.innerHTML=hit?`✓ Компания уже есть в базе: <b>${esc(hit.name)}</b> — сделка будет на неё.`:''}catch{}});
  const readRows=()=>document.querySelectorAll('#lw-rows tr').forEach((tr,i)=>{for(const k of ['text','unit','quantity','saleRate','purchaseRate'])rows[i][k]=tr.querySelector(`[data-k="${k}"]`).value});
  const draw=()=>{document.getElementById('lw-rows').innerHTML=rows.map((r,i)=>`<tr><td><input class="field" data-k="text" list="lw-fleet" value="${esc(r.text)}" placeholder="Автокран 25 т"></td><td><select class="field" data-k="unit">${units.map(([v,t])=>`<option value="${v}"${r.unit===v?' selected':''}>${t}</option>`).join('')}</select></td><td><input class="field" data-k="quantity" type="number" min="0.01" step="any" value="${esc(r.quantity)}"></td><td><input class="field" data-k="saleRate" type="number" min="0" step="0.01" value="${esc(r.saleRate)}" placeholder="₽"></td><td><input class="field" data-k="purchaseRate" type="number" min="0" step="0.01" value="${esc(r.purchaseRate)}" placeholder="₽"></td><td>${rows.length>1?`<button type="button" class="link-btn" data-x="${i}" aria-label="Убрать">✕</button>`:''}</td></tr>`).join('');
   document.querySelectorAll('#lw-rows [data-x]').forEach(b=>b.onclick=()=>{readRows();rows.splice(+b.dataset.x,1);draw()})};
  draw();document.getElementById('lw-add').onclick=()=>{readRows();rows.push({text:'',unit:rows.at(-1)?.unit||'shift',quantity:1,saleRate:'',purchaseRate:''});draw()};
 }catch(e){toast(e.message,true)}
}
