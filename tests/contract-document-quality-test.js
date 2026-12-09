'use strict';
const assert=require('node:assert/strict');
const Docx=require('../lib/docx');
const {readZip,writeZip}=require('../lib/zip');
let checks=0;const ok=(v,label)=>{assert.ok(v,label);checks++;console.log('PASS',label)};
const ctx={
 doc:{type:'contract',number:'ДГ-2026-000005',date:'2026-12-09'},
 entity:{name:'ООО «РУССТРОЙ»',shortName:'РУССТРОЙ',inn:'9724232549',kpp:'772401001',address:'г. Москва, ул. Нагатинская, д. 2',bankAccount:'40702810920000262930',bankName:'ООО Банк Точка',bik:'044525104',correspondentAccount:'30101810745374525104',signatoryName:'Соколов Руслан Алексеевич',signatoryPosition:'Генеральный директор'},
 client:{name:'ООО «ПРИМЕР»',inn:'7700000000',kpp:'770001001',legalAddress:'г. Москва',bankAccount:'40702810000000000000',bankName:'Банк Пример',bik:'044525000',correspondentAccount:'30101810000000000000',signatoryName:'Иванов Иван Иванович',signatoryPosition:'Генеральный директор',contact:'Иван Иванов',phone:'+7 900 000-00-00'},
 order:{name:'Разработка грунта',start:'2026-12-10',end:'2026-12-11',address:'г. Москва, строительный объект'},
 object:{address:'г. Москва, строительный объект'},
 items:[{description:'Экскаватор-погрузчик',quantity:1,unit:'shift',rate:32000,gross:32000,net:26229.51,vat:5770.49}],
 totals:{totalGross:32000,totalNet:26229.51,vatTotal:5770.49,vatRate:22},
 details:{startDateTime:'2026-12-10T09:00',contact:'Иван Иванов, +7 900 000-00-00',workSchedule:'09:00–18:00',duration:'1 смена',workType:'Разработка грунта',paymentTerms:'100% предоплата',extraTerms:'Не предусмотрены'},
 images:{}
};
const fields=Docx.fieldList().flatMap(g=>g.fields.map(f=>f.key));
for(const f of ['Клиент.Подписант','Клиент.ПодписантРод','Клиент.РасчетныйСчет','Заявка.ДатаВремя','Заявка.РежимРаботы','Строка.ЦенаСНДС'])ok(fields.includes(f),'new placeholder '+f);
const base=Docx.sample();
const txt=b=>[...readZip(b).get('word/document.xml').toString('utf8').matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(m=>m[1]).join('');
const out=Docx.fill(base,ctx);ok(!txt(out).includes('{{'),'original contract sample leaves no unresolved placeholders');
const adapt=(buffer,add)=>{const zip=readZip(buffer),xml=zip.get('word/document.xml').toString('utf8'),next=xml.replace('</w:body>',add+'</w:body>');assert.notEqual(next,xml);zip.set('word/document.xml',Buffer.from(next));return writeZip(zip)};
const extra=adapt(base,'<w:p><w:r><w:t>{{Клиент.Подписант}}</w:t></w:r></w:p><w:p><w:r><w:t>{{Заявка.Контакт}}</w:t></w:r></w:p>');
const filled=txt(Docx.fill(extra,ctx));
ok(filled.includes('Иванов Иван Иванович')&&filled.includes('Иван Иванов, +7 900 000-00-00'),'client signer and request contact inserted');
const missing=structuredClone(ctx);missing.client.signatoryName='';
assert.throws(()=>Docx.fill(extra,missing),/Клиент.Подписант/);ok(true,'cannot issue with missing required signer');
const stranger=adapt(base,'<w:p><w:r><w:t>ООО «ЧУЖАЯ КОМПАНИЯ»</w:t></w:r></w:p>');
assert.throws(()=>Docx.fill(stranger,ctx),/другой организации/);ok(true,'cannot issue with another customer from stale template');
const bare=adapt(base,'<w:p><w:r><w:t>{{НесуществующееПоле}}</w:t></w:r></w:p>');
assert.throws(()=>Docx.fill(bare,ctx),/Неизвестные поля/);ok(true,'unknown tags cannot pass silently');
console.log('OK: '+checks+' assertions');