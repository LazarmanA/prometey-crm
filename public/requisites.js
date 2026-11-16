'use strict';
// Реквизиты заказчика прямо там, где они нужны (счёт, договор, УПД, перевод лида в сделку): ИНН → «Найти по ИНН» заполняет остальное.
// Если всё заполнено — показываем одну строку с галочкой и кнопкой «Изменить».
function reqComplete(c){const inn=String(c.inn||'').replace(/\D/g,'');if(c.person)return !!String(c.name||'').trim();return !!String(c.name||'').trim()&&/^\d{10}(\d{2})?$/.test(inn)&&(inn.length===12||/^\d{9}$/.test(String(c.kpp||'').replace(/\D/g,'')))&&!!String(c.legalAddress||'').trim()}
function requisitesBlock(host,client={},{title='Заказчик',open=null,allowPerson=true}={}){
 const st={...client,legalAddress:client.legalAddress||(client.address&&client.address!=='—'?client.address:'')};let expanded=open??!reqComplete(st),dirty=false;
 const field=(k,label,extra='')=>`<label class="rq-f"><span>${label}</span><input class="field" data-rq="${k}" value="${esc(st[k]||'')}" ${extra}></label>`;
 const draw=()=>{const done=reqComplete(st);
  if(!expanded){host.innerHTML=`<div class="rq rq-short ${done?'ok':'bad'}"><span class="rq-ico">${done?'✓':'!'}</span><div><b>${esc(title)}:</b> ${esc(st.name||'не указан')}${st.person?' · физлицо':''}${st.inn?' · ИНН '+esc(st.inn):''}${st.kpp?' · КПП '+esc(st.kpp):''}<div class="muted small">${esc(st.legalAddress||'адрес не указан')}</div></div><button type="button" class="btn btn-light btn-sm rq-edit">Изменить</button></div>`;host.querySelector('.rq-edit').onclick=()=>{expanded=true;draw()};return}
  host.innerHTML=`<div class="rq"><div class="rq-head"><b>${esc(title)}</b>${allowPerson?`<label class="rq-person"><input type="checkbox" data-rq-person${st.person?' checked':''}> Физическое лицо</label>`:''}</div>
   <div class="rq-inn">${field('inn',st.person?'ИНН (если есть)':'ИНН','inputmode="numeric" maxlength="12" placeholder="10 или 12 цифр"')}${st.person?'':'<button type="button" class="btn btn-dark btn-sm rq-find">Найти по ИНН</button>'}</div>
   <div class="rq-grid">${field('name',st.person?'ФИО':'Название','placeholder="'+(st.person?'Иванов Иван Иванович':'ООО «Ромашка»')+'"')}${st.person?'':field('kpp','КПП','inputmode="numeric" maxlength="9"')}${field('legalAddress',st.person?'Адрес (регистрации)':'Юридический адрес')}
    ${st.person?'':field('signatoryName','Подписант (ФИО)','placeholder="Иванов Иван Иванович"')+field('signatoryPosition','Должность подписанта','placeholder="Генеральный директор"')}</div>
   <p class="muted small rq-msg">${st.person?'Для физлица достаточно ФИО.':'Впишите ИНН и нажмите «Найти по ИНН» — название, КПП, адрес и директор заполнятся сами.'}</p></div>`;
  host.querySelectorAll('[data-rq]').forEach(i=>i.oninput=()=>{st[i.dataset.rq]=i.value;dirty=true});
  host.querySelector('[data-rq-person]')?.addEventListener('change',e=>{st.person=e.target.checked;dirty=true;draw()});
  const find=host.querySelector('.rq-find');if(find)find.onclick=async()=>{const inn=String(st.inn||'').replace(/\D/g,'');if(!/^\d{10}(\d{2})?$/.test(inn)){toast('ИНН — 10 цифр у организации или 12 у ИП',true);return host.querySelector('[data-rq="inn"]').focus()}
   find.disabled=true;find.textContent='Ищу…';try{const r=await api('/api/company/lookup',{method:'POST',body:JSON.stringify({kind:'inn',query:inn})});Object.assign(st,{name:r.shortName||r.name||st.name,fullName:r.name||'',kpp:r.kpp||'',legalAddress:r.address||st.legalAddress,ogrn:r.ogrn||'',signatoryName:r.signatoryName||st.signatoryName||'',signatoryPosition:r.signatoryPosition||st.signatoryPosition||'',phone:st.phone||r.phone||'',email:st.email||r.email||''});dirty=true;draw();toast('Нашли: '+st.name)}
   catch(e){find.disabled=false;find.textContent='Найти по ИНН';const m=host.querySelector('.rq-msg');if(m){m.textContent=/вручную/i.test(e.message)?e.message:e.message+'. Впишите реквизиты вручную.';m.classList.add('warn-text')}}};
 };
 draw();
 return {get:()=>({...st,inn:String(st.inn||'').replace(/\D/g,''),kpp:String(st.kpp||'').replace(/\D/g,'')}),complete:()=>reqComplete(st),dirty:()=>dirty,expand:()=>{expanded=true;draw()},
  // сохранить в карточку компании (если поменяли)
  async save(id=client.id){if(!dirty||!id)return st;const v=this.get();const r=await api('/api/clients/'+encodeURIComponent(id)+'/requisites',{method:'PATCH',body:JSON.stringify({name:v.name,inn:v.inn,kpp:v.kpp,legalAddress:v.legalAddress,signatoryName:v.signatoryName||'',signatoryPosition:v.signatoryPosition||'',ogrn:v.ogrn||'',fullName:v.fullName||'',person:!!v.person,...(v.phone?{phone:v.phone}:{}),...(v.email?{email:v.email}:{})})});dirty=false;Object.assign(st,r);return r}};
}
