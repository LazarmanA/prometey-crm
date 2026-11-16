'use strict';
// УПД по сделке в одно окно (для бухгалтера): все отработанные смены с ценой → проведённый УПД → PDF и XML для ЭДО.
async function openDealUpd(orderId){
 try{
  const p=await api('/api/accounting/deal-upd/preview',{method:'POST',body:JSON.stringify({orderId})});
  const unit=u=>(typeof unitNames!=='undefined'&&unitNames[u])||u;const r2=n=>new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(n)||0);
  const warn=[p.unpriced?`${p.unpriced} смен(ы) без цены или количества — их нет в УПД. Цену ставят на вкладке «Смены» сделки.`:'',p.rejected?`${p.rejected} смен(ы) возвращено менеджеру — в УПД не вошли.`:''].filter(Boolean);
  const done=p.done.length?`<div class="code-note"><b>Уже оформлено по сделке:</b> ${p.done.map(r=>`<button type="button" class="link-btn" data-upd-pdf="${esc(r.id)}">УПД № ${esc(r.number)} от ${esc(r.date.split('-').reverse().join('.'))} · ${r2(r.gross)} ₽${r.status==='posted'?'':' (черновик)'}</button>`).join(' · ')}</div>`:'';
  if(!p.lines.length){modal('УПД по сделке '+p.order.number,`${done}<p><b>Нет отработанных смен с ценой, которые ещё не вошли в УПД.</b></p><p class="muted">${p.works?'Все смены сделки уже в УПД или без цены.':'В сделке пока нет смен. Менеджер вносит их на вкладке «Смены» — дата, техника, количество и цена.'}</p>${warn.map(w=>`<p class="warn-text">${esc(w)}</p>`).join('')}`,()=>{},'Понятно');bindPdf();return}
  modal('УПД по сделке '+p.order.number,`${done}<div id="upd-rq"></div>
   <div class="form-grid upd-top"><div class="form-group"><label for="upd-date">Дата УПД</label><input class="field" id="upd-date" type="date" value="${esc(p.date)}"></div><div class="form-group"><label>Основание</label><div class="field upd-ro">${esc(p.basis.name)} № ${esc(p.basis.number)}${p.basis.date?' от '+esc(p.basis.date.split('-').reverse().join('.')):''}</div></div></div>
   <div class="table-wrap"><table class="table"><thead><tr><th>Услуга (можно поправить текст)</th><th class="num">Кол-во</th><th>Ед.</th><th class="num">Цена</th><th class="num">Сумма</th></tr></thead><tbody>${p.lines.map((l,i)=>`<tr><td><textarea class="field upd-name" data-i="${i}" rows="2">${esc(l.name)}</textarea></td><td class="num">${esc(String(l.quantity).replace('.',','))}</td><td>${esc(unit(l.unit))}</td><td class="num">${r2(l.rate)}</td><td class="num"><b>${r2(l.gross)}</b></td></tr>`).join('')}</tbody></table></div>
   <div class="summary-strip"><span>Без НДС: <b>${r2(p.totals.net)} ₽</b></span><span>НДС ${p.vatRate==='none'?'—':p.vatRate+'%'}: <b>${r2(p.totals.vat)} ₽</b></span><span>Всего: <b>${r2(p.totals.gross)} ₽</b></span></div>
   ${warn.map(w=>`<p class="warn-text small">${esc(w)}</p>`).join('')}<p class="muted small">Смены из УПД автоматически отмечаются «Проверено». Номер присвоится по порядку.</p>`,async()=>{
   if(!rq.complete()){rq.expand();throw new Error('Для УПД нужны ИНН, КПП и юридический адрес покупателя — нажмите «Найти по ИНН»')}
   if(rq.dirty())await rq.save(p.client.id);
   const lines=p.lines.map((l,i)=>({shiftIds:l.shiftIds,name:document.querySelector(`.upd-name[data-i="${i}"]`).value}));
   const r=await api('/api/accounting/deal-upd',{method:'POST',body:JSON.stringify({orderId,date:val('upd-date'),lines})});
   setTimeout(()=>updDone(r),0);
  },'Провести и скачать УПД');
  document.querySelector('.modal')?.classList.add('modal-wide');
  const rq=requisitesBlock(document.getElementById('upd-rq'),{...p.client},{title:'Покупатель',allowPerson:false});bindPdf();
 }catch(e){toast(e.message,true)}
 function bindPdf(){document.querySelectorAll('[data-upd-pdf]').forEach(b=>b.onclick=()=>accDownload('/api/accounting/realizations/'+encodeURIComponent(b.dataset.updPdf)+'/pdf').catch(e=>toast(e.message,true)))}
}
async function updDone(r){
 try{await accDownload('/api/accounting/realizations/'+encodeURIComponent(r.id)+'/pdf')}catch(e){toast(e.message,true)}
 modal('УПД № '+r.number+' проведён',`<p>Документ на <b>${new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2}).format(r.totals?.gross||r.gross||0)} ₽</b> проведён, PDF скачивается.</p><p>Чтобы отправить покупателю через ЭДО (Диадок, СБИС, Контур), скачайте XML и загрузите его у оператора.</p>
  <div class="actions"><button type="button" class="btn btn-light" id="upd-pdf">Скачать PDF ещё раз</button><button type="button" class="btn btn-dark" id="upd-xml">Скачать XML для ЭДО</button></div>`,()=>{if(typeof renderPage==='function')renderPage()},'Готово');
 document.getElementById('upd-pdf').onclick=()=>accDownload('/api/accounting/realizations/'+encodeURIComponent(r.id)+'/pdf').catch(e=>toast(e.message,true));
 document.getElementById('upd-xml').onclick=()=>accDownload('/api/accounting/realizations/'+encodeURIComponent(r.id)+'/xml').then(()=>toast('XML скачан — загрузите его в ЭДО')).catch(e=>toast(e.message,true));
}
