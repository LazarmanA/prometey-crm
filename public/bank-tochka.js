/* Поступления Точка Банка: безопасная read-only панель бухгалтерии. */
async function accBank(box){
 const [status,data]=await Promise.all([api('/api/bank/tochka/status'),api('/api/bank/tochka/incoming')]);
 const rub=n=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'}).format(Number(n)||0);
 const iso=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
 const now=new Date(),start=new Date(now);start.setDate(start.getDate()-6);
 const operations=data.items||[];
 box.innerHTML=`<section class="panel" style="padding:20px">
  <div class="page-head"><div><h2>Точка Банк · входящие платежи</h2><p>Зачисления из банковской выписки. Поступления не проводятся автоматически в бухгалтерию.</p></div>
  <span class="badge">${status.configured?'Токен задан на сервере':'Не подключено'}</span></div>
  ${status.configured?'':`<p class="code-note">Для подключения администратор должен отозвать старый JWT, создать новый с доступом к счетам и выпискам и задать TOCHKA_API_TOKEN в окружении сервера. Не вводите токен в CRM или переписку.</p>`}
  <div class="kpi-grid" style="margin:12px 0"><div class="kpi"><div class="label">Сохранено поступлений</div><div class="value">${status.counts.incoming}</div></div><div class="kpi"><div class="label">Поступления за выбранный период</div><div class="value money">${rub(data.totalRub)}</div></div></div>
  <div class="actions" style="flex-wrap:wrap;align-items:end">
   <label>Счёт в Точке<br><select id="bt-account" class="field" style="min-width:280px"><option value="">Нажмите «Получить счета»</option></select></label>
   <button type="button" class="btn btn-light" id="bt-accounts" ${status.configured?'':'disabled'}>Получить счета</button>
   <label>С<br><input id="bt-from" class="field" type="date" value="${iso(start)}"></label>
   <label>По<br><input id="bt-to" class="field" type="date" value="${iso(now)}"></label>
   <button type="button" class="btn btn-primary" id="bt-start" ${status.configured&&status.canSync?'':'disabled'}>Запросить выписку</button>
  </div>
  <p class="muted small" style="margin-top:10px">Сначала запросите выписку, затем получите её, когда банк завершит формирование. Можно выбрать период до 31 дня. Для повторной загрузки уже полученных операций дубликаты отсекаются.</p>
  <div id="bt-feedback" role="status" aria-live="polite"></div>
  <div id="bt-jobs" style="margin:12px 0"></div>
 </section>
 <section class="panel" style="padding:18px;margin-top:16px">
  <h3>Зачисления на расчётный счёт</h3>
  ${data.hasMore?'<p class="muted">Показаны только первые 500 операций. Уменьшите период.</p>':''}
  <div class="table-wrap"><table class="table"><thead><tr><th>Дата</th><th>Плательщик</th><th>ИНН</th><th>Назначение</th><th>Клиент в CRM</th><th style="text-align:right">Приход</th></tr></thead>
  <tbody>${operations.map(x=>`<tr><td>${esc(x.date)}</td><td>${esc(x.payerName||'—')}</td><td>${esc(x.payerInn||'—')}</td>
   <td title="${esc(x.purpose||'')}">${esc((x.purpose||'—').slice(0,200))}</td><td>${x.suggestedClientId?`<button class="btn btn-light btn-sm" data-bt-client="${esc(x.suggestedClientId)}">${esc(x.suggestedClientName)}</button>`:`<span class="muted">${x.matchStatus==='ambiguous'?'Несколько компаний':'Не найден'}</span>`}</td>
   <td style="text-align:right;white-space:nowrap"><b>${rub(x.amount)}</b></td></tr>`).join('')||'<tr><td colspan="6" class="muted">Поступлений пока нет. Запросите выписку за нужный период.</td></tr>'}</tbody></table></div>
 </section>`;
 const feedback=box.querySelector('#bt-feedback');
 const message=(text,error=false)=>{feedback.textContent=text;feedback.style.color=error?'#b42318':''};
 const jobs=()=>{
  const rows=status.jobs||[];
  box.querySelector('#bt-jobs').innerHTML=rows.length?'<h4>Ожидающие выписки</h4>'+rows.map(j=>`<div class="row" style="flex-wrap:wrap;gap:12px;align-items:center;margin-bottom:8px"><span>${esc(j.accountId)} · ${esc(j.from)} – ${esc(j.to)} · ${esc(j.status)}</span><button type="button" class="btn btn-light btn-sm" data-bt-collect="${esc(j.id)}">Получить готовую выписку</button></div>`).join(''):'';
  box.querySelectorAll('[data-bt-collect]').forEach(btn=>btn.onclick=()=>collect(btn.dataset.btCollect,btn));
 };
 const collect=async(jobId,button)=>{
  button.disabled=true;
  try{
   const r=await api('/api/bank/tochka/collect',{method:'POST',body:JSON.stringify({jobId})});
   if(!r.ready){message('Банк ещё формирует выписку ('+r.status+'). Повторите проверку позже.');return}
   toast('Получено поступлений: '+r.created+' · дубликатов: '+(r.duplicates||0));
   await renderPage();
  }catch(e){message(e.message,true)}
  finally{button.disabled=false}
 };
 jobs();
 box.querySelector('#bt-accounts').onclick=async e=>{
  e.currentTarget.disabled=true;
  try{
   const res=await api('/api/bank/tochka/accounts');
   const accounts=(res.accounts||[]).filter(a=>a.currency==='RUB'&&a.status==='Enabled');
   const select=box.querySelector('#bt-account');
   select.innerHTML=accounts.map(a=>`<option value="${esc(a.accountId)}">${esc(a.name)} · ${esc(a.accountId)}</option>`).join('')||'<option value="">Доступных рублёвых счетов нет</option>';
   message('Доступных рублёвых счетов: '+accounts.length);
  }catch(e){message(e.message,true)}finally{e.currentTarget.disabled=false}
 };
 box.querySelector('#bt-start').onclick=async e=>{
  const accountId=box.querySelector('#bt-account').value,from=box.querySelector('#bt-from').value,to=box.querySelector('#bt-to').value;
  if(!accountId)return message('Сначала получите и выберите расчётный счёт.',true);
  e.currentTarget.disabled=true;
  try{
   const result=await api('/api/bank/tochka/start',{method:'POST',body:JSON.stringify({accountId,from,to})});
   message('Запрос выписки принят. Нажмите «Получить готовую выписку» ниже.');
   const j={id:result.job.id,accountId,from,to,status:result.job.status};
   status.jobs=[j,...(status.jobs||[]).filter(x=>x.id!==j.id)];jobs();
  }catch(err){message(err.message,true)}finally{e.currentTarget.disabled=false}
 };
 box.querySelectorAll('[data-bt-client]').forEach(b=>b.onclick=()=>{
  current='clients';workspaceSelection={kind:'clients',id:b.dataset.btClient};renderApp();
 });
}
