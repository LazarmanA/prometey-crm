'use strict';
// Реквизиты заказчика прямо там, где они нужны (счёт, договор, УПД, перевод лида в сделку): ИНН → «Найти по ИНН» заполняет остальное.
// Если всё заполнено — показываем одну строку с галочкой и кнопкой «Изменить».
// Список конкретно недостающих полей; автопоиск заполняет только сведения госреестра.
// Банковские реквизиты покупателя и контактный телефон DaData не гарантирует.
function reqMissing(c,contract=false){
 const v=k=>String(c?.[k]||'').trim(), digits=k=>v(k).replace(/\D/g,''), missing=[];
 if(c?.person){if(!v('name'))missing.push('ФИО заказчика');return missing}
 if(!v('name'))missing.push('Название заказчика');
 if(!/^\d{10}(\d{2})?$/.test(digits('inn')))missing.push('ИНН (10 или 12 цифр)');
 if(digits('inn').length===10&&!/^\d{9}$/.test(digits('kpp')))missing.push('КПП (9 цифр)');
 if(!v('legalAddress')||v('legalAddress')==='—')missing.push('Юридический адрес');
 if(contract){
  for(const [k,label] of [['phone','Телефон заказчика'],['signatoryName','ФИО подписанта'],['signatoryPosition','Должность подписанта'],['signatoryBasis','Основание полномочий'],['bankName','Наименование банка']])if(!v(k))missing.push(label);
  for(const [k,label,len] of [['bankAccount','Расчётный счёт',20],['bik','БИК',9],['correspondentAccount','Корреспондентский счёт',20]])if(digits(k).length!==len)missing.push(label+' ('+len+' цифр)');
 }
 return missing;
}
function reqComplete(c,contract=false){return reqMissing(c,contract).length===0}
function requisitesBlock(host,client={},{title='Заказчик',open=null,allowPerson=true,showBank=false}={}){
 const st={...client,legalAddress:client.legalAddress||(client.address&&client.address!=='—'?client.address:'')};let expanded=open??!reqComplete(st,showBank),dirty=false;
 const field=(k,label,extra='')=>`<label class="rq-f"><span>${label}</span><input class="field" data-rq="${k}" value="${esc(st[k]||'')}" ${extra}></label>`;
 const draw=()=>{const done=reqComplete(st,showBank);
  if(!expanded){host.innerHTML=`<div class="rq rq-short ${done?'ok':'bad'}"><span class="rq-ico">${done?'✓':'!'}</span><div><b>${esc(title)}:</b> ${esc(st.name||'не указан')}${st.person?' · физлицо':''}${st.inn?' · ИНН '+esc(st.inn):''}${st.kpp?' · КПП '+esc(st.kpp):''}<div class="muted small">${esc(st.legalAddress||'адрес не указан')}</div></div><button type="button" class="btn btn-light btn-sm rq-edit">Изменить</button></div>`;host.querySelector('.rq-edit').onclick=()=>{expanded=true;draw()};return}
  host.innerHTML=`<div class="rq"><div class="rq-head"><b>${esc(title)}</b>${allowPerson?`<label class="rq-person"><input type="checkbox" data-rq-person${st.person?' checked':''}> Физическое лицо</label>`:''}</div>
   <div class="rq-inn">${field('inn',st.person?'ИНН (если есть)':'ИНН','inputmode="numeric" maxlength="12" placeholder="10 или 12 цифр"')}${st.person?'':'<button type="button" class="btn btn-dark btn-sm rq-find">Найти по ИНН</button>'}</div><p class="rq-lookup-status" role="status" aria-live="polite" style="margin:4px 0 12px;color:var(--text-secondary,#667085)"></p>
   <div class="rq-grid">${field('name',st.person?'ФИО':'Название','placeholder="'+(st.person?'Иванов Иван Иванович':'ООО «Ромашка»')+'"')}${st.person?'':field('kpp','КПП','inputmode="numeric" maxlength="9"')}${field('legalAddress',st.person?'Адрес (регистрации)':'Юридический адрес')}
    ${st.person?'':field('signatoryName','Подписант (ФИО)','placeholder="Иванов Иван Иванович"')+field('signatoryPosition','Должность подписанта','placeholder="Генеральный директор"')}</div>${showBank&&!st.person?`<p class="muted small"><b>Банковские реквизиты заказчика для договора</b></p><div class="rq-grid">${field('phone','Телефон заказчика')}${field('email','E-mail (необязательно)')}${field('bankName','Банк')}${field('bankAccount','Расчётный счёт','inputmode="numeric" maxlength="20"')}${field('bik','БИК','inputmode="numeric" maxlength="9"')}${field('correspondentAccount','Корреспондентский счёт','inputmode="numeric" maxlength="20"')}${field('signatoryBasis','Основание полномочий','placeholder="Устава"')}</div>`:''}
   <p class="muted small rq-msg"></p></div>`;
  const hint=()=>{const m=host.querySelector('.rq-msg');if(!m)return;const missing=reqMissing(st,showBank);
   m.textContent=missing.length?'Для выпуска документа ещё нужны: '+missing.join('; ')+'. Реквизиты можно заполнить вручную.':'Все обязательные реквизиты заполнены. Можно выпускать документ.';
   m.classList.toggle('warn-text',!!missing.length);
  };
  host.querySelectorAll('[data-rq]').forEach(i=>i.oninput=()=>{st[i.dataset.rq]=i.value;dirty=true;hint()});
  host.querySelector('[data-rq-person]')?.addEventListener('change',e=>{st.person=e.target.checked;dirty=true;draw()});
  hint();
  const find=host.querySelector('.rq-find');if(find)find.onclick=async()=>{const inn=String(st.inn||'').replace(/\D/g,'');if(!/^\d{10}(\d{2})?$/.test(inn)){toast('ИНН — 10 цифр у организации или 12 у ИП',true);return host.querySelector('[data-rq="inn"]').focus()}
   find.disabled=true;find.textContent='Ищу…';const status=host.querySelector('.rq-lookup-status');if(status)status.textContent='Проверяю ИНН '+inn+'…';try{const r=await api('/api/company/lookup',{method:'POST',body:JSON.stringify({kind:'inn',query:inn})});
    if(String(st.inn||'').replace(/\D/g,'')!==inn){toast('ИНН изменился во время поиска. Нажмите «Найти» повторно.',true);return}
    Object.assign(st,{name:r.shortName||r.name||st.name,fullName:r.name||st.fullName||'',kpp:r.kpp||st.kpp||'',legalAddress:r.address||st.legalAddress,ogrn:r.ogrn||st.ogrn||'',signatoryName:r.signatoryName||st.signatoryName||'',signatoryPosition:r.signatoryPosition||st.signatoryPosition||'',phone:st.phone||r.phone||'',email:st.email||r.email||''});
    dirty=true;draw();
    const m=host.querySelector('.rq-msg');const line=host.querySelector('.rq-lookup-status');if(line)line.textContent=r.source==='crm'?'Взяты сохранённые сведения CRM (не данные реестра).':'Сведения организации получены по ИНН.';if(r.source==='crm'&&m){m.textContent='Данные взяты из карточки компании в CRM (не проверены по ЕГРЮЛ). Для актуального поиска руководитель должен подключить ключ DaData в настройках.';m.classList.add('warn-text')}
    toast((r.source==='crm'?'Найдено в CRM: ':'Найдено в реестре: ')+st.name+'. Банковские реквизиты и телефон проверьте отдельно.')}
   catch(e){find.disabled=false;find.textContent='Найти по ИНН';const top=host.querySelector('.rq-lookup-status');if(top){top.textContent='Не удалось заполнить по ИНН: '+e.message;top.style.color='#b42318'}const m=host.querySelector('.rq-msg');if(m){m.textContent='Поиск по ИНН: '+e.message+' Введённые вами реквизиты в форме сохранены.';m.classList.add('warn-text')}}};
 };
 draw();
 return {get:()=>({...st,inn:String(st.inn||'').replace(/\D/g,''),kpp:String(st.kpp||'').replace(/\D/g,'')}),complete:()=>reqComplete(st,showBank),missing:()=>reqMissing(st,showBank),dirty:()=>dirty,expand:()=>{expanded=true;draw()},
  // сохранить в карточку компании (если поменяли)
  async save(id=client.id){if(!dirty||!id)return st;const v=this.get();const r=await api('/api/clients/'+encodeURIComponent(id)+'/requisites',{method:'PATCH',body:JSON.stringify({name:v.name,inn:v.inn,kpp:v.kpp,legalAddress:v.legalAddress,signatoryName:v.signatoryName||'',signatoryPosition:v.signatoryPosition||'',ogrn:v.ogrn||'',fullName:v.fullName||'',person:!!v.person,...(v.phone?{phone:v.phone}:{}),...(v.email?{email:v.email}:{}),...(showBank?{bankName:v.bankName||'',bankAccount:v.bankAccount||'',bik:v.bik||'',correspondentAccount:v.correspondentAccount||'',signatoryBasis:v.signatoryBasis||'Устава'}:{})})});dirty=false;Object.assign(st,r);return r}};
}
