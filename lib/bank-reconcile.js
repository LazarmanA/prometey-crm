'use strict';
// Reconciliation of verified bank credits to one invoice/deal.
// Only unequivocal matching is automatic; no bank writes and no guessing by amount.
// A transaction is recorded once under a stable bank reference.
const crypto=require('node:crypto');
const round=n=>Math.round((Number(n)+Number.EPSILON)*100)/100;
const digits=s=>String(s||'').replace(/\D/g,'');
const norm=s=>String(s||'').toUpperCase().replace(/Ё/g,'Е').replace(/[‐‑‒–—−]/g,'-').replace(/\s+/g,' ').trim();
const fail=(msg,status=409)=>{throw Object.assign(new Error(msg),{status})};
const amountOk=n=>Number.isFinite(Number(n))&&Number(n)>0&&Number(n)<=1e12;
function bankRef(tx){
 const account=String(tx.accountId||''),id=String(tx.id||'');
 if(!account||!id)fail('Банковская операция не имеет идентификатора счёта или платежа',502);
 return 'tochka:'+crypto.createHash('sha256').update(account+'\u0000'+id).digest('hex').slice(0,40);
}
function cited(text,number){
 const n=norm(number),hay=norm(text);if(!n||!hay)return false;
 let at=hay.indexOf(n);while(at!==-1){
  const before=at?hay[at-1]:'',after=hay[at+n.length]||'';
  if(!/[А-ЯA-Z0-9]/.test(before)&&!/[А-ЯA-Z0-9]/.test(after))return true;
  at=hay.indexOf(n,at+1);
 }
 return false;
}
const sum=arr=>round(arr.reduce((n,x)=>n+Number(x.amount||0),0));
const done=d=>new Map((d.payments||[]).filter(p=>p.bankRef).map(p=>[p.bankRef,p]));
function match(d,tx,overrides={}){
 const key=bankRef(tx),base={key,bankRef:key,transactionId:String(tx.id),date:String(tx.date||''),amount:round(tx.amount),payerName:String(tx.payerName||''),payerInn:digits(tx.payerInn),purpose:String(tx.purpose||''),accountId:String(tx.accountId),clientId:'',client:'',orderId:'',order:'',documentId:'',document:'',status:'review',reason:''};
 const ret=(status,reason,extras={})=>({...base,...extras,status,reason});
 if(!amountOk(tx.amount))return ret('review','Сумма банковского поступления некорректна');
 if((d.payments||[]).some(p=>p.bankRef===key))return ret('duplicate','Платёж уже учтён в CRM');
 const clients=(d.clients||[]).filter(c=>!c.archivedAt&&base.payerInn&&digits(c.inn)===base.payerInn);
 if(clients.length!==1)return ret('review',clients.length?'Несколько клиентов с этим ИНН':'Нет клиента с таким ИНН');
 const c=clients[0],clientPart={clientId:c.id,client:c.name};
 const ours=(d.legalEntities||[]).find(e=>String(e.bankAccount||'')+'/'+digits(e.bik)===tx.accountId);
 if(!ours)return ret('review','Получающий расчётный счёт отсутствует среди организаций CRM',clientPart);
 const allInvoices=(d.documents||[]).filter(x=>['invoice','contract_invoice'].includes(x.type)&&x.status!=='cancelled'&&x.paymentStatus!=='cancelled'&&cited(base.purpose,x.number));
 const allOrders=(d.orders||[]).filter(o=>o.status!=='cancelled'&&!o.archivedAt&&cited(base.purpose,o.number));
 if(allInvoices.length>1||allOrders.length>1)return ret('review','В назначении указано несколько счетов или сделок',clientPart);
 const invoice=allInvoices[0],orderMention=allOrders[0];
 if(invoice){
  if(invoice.clientId!==c.id)return ret('review','ИНН плательщика не совпадает с заказчиком счёта',clientPart);
  if(invoice.legalEntityId&&invoice.legalEntityId!==ours.id)return ret('review','Счёт выписан другой нашей организацией',clientPart);
  if(!Array.isArray(invoice.orderIds)||invoice.orderIds.length!==1)return ret('review','Счёт не привязан ровно к одной сделке',clientPart);
  const o=(d.orders||[]).find(o=>o.id===invoice.orderIds[0]&&o.clientId===c.id);
  if(!o||o.status==='cancelled')return ret('review','Сделка счёта не найдена или закрыта',clientPart);
  if(orderMention&&orderMention.id!==o.id)return ret('review','В назначении счёт и сделка не совпадают',clientPart);
  const paid=sum((d.payments||[]).filter(p=>p.documentId===invoice.id));
  const remaining=round(Number(invoice.totalGross)-paid);
  const info={...clientPart,orderId:o.id,order:o.number,documentId:invoice.id,document:invoice.number};
  if(invoice.paymentStatus==='paid'&&remaining>0.01)return ret('review','Счёт ранее отмечен оплаченным вручную — нужна сверка',info);
  if(remaining<=0.01)return ret('review','Счёт уже оплачен; проверьте избыточный платёж',info);
  if(base.amount>remaining+0.01)return ret('review','Поступление больше остатка по счёту; требуется распределение переплаты',info);
  return ret('matched_invoice','Совпадают ИНН плательщика и номер счёта',info);
 }
 if(orderMention){
  if(orderMention.clientId!==c.id)return ret('review','ИНН плательщика не совпадает с клиентом сделки',clientPart);
  if(orderMention.legalEntityId&&orderMention.legalEntityId!==ours.id)return ret('review','Сделка оформлена от другой нашей организации',clientPart);
  const related=(d.documents||[]).filter(doc=>['invoice','contract_invoice'].includes(doc.type)&&doc.status!=='cancelled'&&doc.paymentStatus!=='cancelled'&&doc.clientId===c.id&&(!doc.legalEntityId||doc.legalEntityId===ours.id)&&
   Array.isArray(doc.orderIds)&&doc.orderIds.length===1&&doc.orderIds[0]===orderMention.id);
  if(related.length===1){
   const doc=related[0],already=sum((d.payments||[]).filter(p=>p.documentId===doc.id));
   const balance=round(Number(doc.totalGross)-already);
   if(balance>0&&base.amount<=balance+0.01&&!(doc.paymentStatus==='paid'&&balance>0.01))
    return ret('matched_invoice','Номер сделки указан, в сделке ровно один неоплаченный счёт',{...clientPart,orderId:orderMention.id,order:orderMention.number,documentId:doc.id,document:doc.number});
  }
  return ret('matched_order','Совпадают ИНН плательщика и номер сделки',{...clientPart,orderId:orderMention.id,order:orderMention.number});
 }
 return ret('review','В назначении платежа нет точного номера счёта или сделки',clientPart);
}
function planned(d,bankRows){
 const rows=bankRows.map(x=>match(d,x));
 return {rows,totals:{all:rows.length,matched:rows.filter(x=>x.status.startsWith('matched_')).length,duplicate:rows.filter(x=>x.status==='duplicate').length,review:rows.filter(x=>x.status==='review').length}};
}
function apply(d,bankRows,{userId='system',manual={}}={}){
 const ordered=[...bankRows].sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.id).localeCompare(String(b.id)));
 let created=0,total=0;const rows=[];
 for(const tx of ordered){
  let x=match(d,tx);
  // For ambiguous purpose, allow an explicitly chosen deal ONLY when account and payer INN match.
  const selected=manual&&manual[x.bankRef];
  if(selected&&x.status==='review'){
   const clients=(d.clients||[]).filter(c=>!c.archivedAt&&digits(c.inn)===digits(tx.payerInn));
   const o=(d.orders||[]).find(o=>o.id===String(selected)&&!o.archivedAt&&o.status!=='cancelled');
   const own=(d.legalEntities||[]).find(e=>String(e.bankAccount||'')+'/'+digits(e.bik)===tx.accountId);
   if(clients.length!==1||!o||o.clientId!==clients[0].id||!own||(o.legalEntityId&&o.legalEntityId!==own.id))fail('Нельзя вручную отнести платёж к чужой организации или сделке');
   if(x.reason.includes('уже')||x.reason.includes('больше остатка'))fail('Проверьте уже оплаченный счёт или переплату отдельно');
   // Do not silently override an explicit reference to another client/invoice/deal.
   if(x.reason.includes('не совпадает')||x.reason.includes('несколько'))fail('Назначение противоречиво: ручное разнесение запрещено');
   x={...x,status:'matched_order',reason:'Привязано бухгалтерией вручную',orderId:o.id,order:o.number,clientId:clients[0].id,client:clients[0].name,documentId:'',document:''};
  }
  if(!['matched_order','matched_invoice'].includes(x.status)){
   rows.push(x);continue;
  }
  // Existing manually entered payment with same bank-document number/date/amount is suspicious,
  // even when it lacks a bankRef. Never double-count it automatically.
  const possible=(d.payments||[]).some(p=>!p.bankRef&&p.clientId===x.clientId&&p.date===tx.date&&round(p.amount)===x.amount);
  if(possible){rows.push({...x,status:'review',reason:'Возможный дубль оплаты, внесённой вручную'});continue}
  const p={id:'pay_'+crypto.randomUUID(),date:x.date,clientId:x.clientId,orderId:x.orderId,documentId:x.documentId||'',legalEntityId:(d.legalEntities||[]).find(e=>String(e.bankAccount||'')+'/'+digits(e.bik)===tx.accountId)?.id||'',amount:x.amount,
   number:String(tx.number||'').slice(0,40),purpose:String(x.purpose||'').slice(0,500),source:'tochka',bankRef:x.bankRef,bankAccountId:x.accountId,transactionId:x.transactionId,
   createdBy:userId,createdAt:new Date().toISOString()};
  (d.payments||=[]).push(p);
  if(x.documentId){
   const doc=(d.documents||[]).find(y=>y.id===x.documentId);
   if(doc){
    const paid=sum(d.payments.filter(y=>y.documentId===doc.id));
    doc.paymentStatus=paid+0.01>=Number(doc.totalGross)?'paid':'partial';
    doc.paidAmount=paid;doc.updatedAt=new Date().toISOString();
    if(doc.paymentStatus==='paid')doc.paidAt=p.createdAt;
   }
  }
  created++;total=round(total+x.amount);rows.push({...x,status:'imported',paymentId:p.id,reason:'Поступление учтено в сделке'});
 }
 return {rows,created,total,duplicate:rows.filter(x=>x.status==='duplicate').length,review:rows.filter(x=>x.status==='review').length};
}
module.exports={bankRef,cited,match,planned,apply};
