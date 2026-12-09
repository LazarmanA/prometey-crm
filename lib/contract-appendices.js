'use strict';
// Приложения к стандартному договору ПРОМЕТЕЙ: полностью заполняются из сделки.
function contractAppendices({doc,entity,client,order,object,signBlock,on,lo,UNITS,esc,num,qty,shortName,dateWords,signer,T}){
 if(!doc.orderIds?.length||!doc.items?.length)return '';
 const detail=doc.renderContext?.contractDetails||{},period=String(order.start||'')+(order.end?' — '+order.end:'');
 const pricing=doc.items.map((i,n)=>`<tr><td class="c">${n+1}</td><td>${esc(i.description)}</td><td>${esc(UNITS[i.unit]||i.unit||'')}</td><td class="n">${qty(i.quantity)}</td><td class="n">${num(i.quantity?i.gross/i.quantity:0)}</td><td class="n">${num(i.gross)}</td></tr>`).join('');
 const rows=[
  ['Дата и время начала работ',detail.startDateTime||order.start],
  ['Адрес объекта',detail.address||object.address||order.address],
  ['Контактное лицо, телефон',detail.contact||[client.contact,client.phone].filter(Boolean).join(', ')],
  ['Наименование техники',doc.items.map(x=>x.description).join('; ')],
  ['Режим работы',detail.workSchedule],
  ['Продолжительность',detail.duration||period],
  ['Характер работ',detail.workType||order.note||order.name],
  ['Условия оплаты',detail.paymentTerms||'100% предварительная оплата'],
  ['Дополнительные условия',detail.extraTerms||'Не предусмотрены']
 ];
 const detailTable=rows.map(([name,value])=>`<tr><td style="width:35%"><b>${esc(name)}</b></td><td>${esc(value)}</td></tr>`).join('');
 const signing=()=>`<table class="plain" width="100%" style="margin-top:24px"><tr><td style="width:50%">Заказчик: ______________ / ${esc(shortName(client.signatoryName||client.name))}</td><td>Исполнитель: ${signBlock(entity,on,lo)} / ${esc(shortName(signer))}</td></tr></table>`;
 return `<div style="page-break-before:always"><p style="text-align:right"><b>Приложение № 1</b><br>к договору № ${esc(doc.number)} от ${esc(dateWords)}</p>
  <h2 style="text-align:center">ПРОТОКОЛ СОГЛАСОВАНИЯ ЦЕН</h2><p>Заказчик: ${esc(client.name)}. Исполнитель: ${esc(entity.name)}.</p>
  <table class="items" ${T}><thead><tr><th>№</th><th>Наименование</th><th>Ед.</th><th>Кол-во</th><th>Цена с НДС, ₽</th><th>Сумма с НДС, ₽</th></tr></thead><tbody>${pricing}</tbody></table>
  <p style="text-align:right"><b>Итого: ${num(doc.totalGross)} ₽</b></p><p style="text-align:right">${doc.vatRate?'В том числе НДС '+esc(doc.vatRate)+'%: '+num(doc.vatTotal)+' ₽':'Без НДС'}</p>${signing()}</div>
 <div style="page-break-before:always"><p style="text-align:right"><b>Приложение № 2</b><br>к договору № ${esc(doc.number)} от ${esc(dateWords)}</p>
  <h2 style="text-align:center">ЗАЯВКА НА РАБОТУ СПЕЦТЕХНИКИ</h2><p>Заказчик: <b>${esc(client.name)}</b> · ИНН ${esc(client.inn)}</p>
  <table class="req" ${T}>${detailTable}</table><p>Тарифы и общая стоимость указаны в Приложении № 1.</p>${signing()}</div>`;
}
module.exports=contractAppendices;
