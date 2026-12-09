'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const Company=require('../lib/company');
const reqSource=fs.readFileSync(path.resolve(__dirname,'../public/requisites.js'),'utf8');
const missing=vm.runInNewContext(reqSource+';reqMissing',{});
const base={name:'ООО «ГГК»',inn:'9717175917',kpp:'770101001',legalAddress:'Москва',signatoryName:'Иванов Иван Иванович',signatoryPosition:'Генеральный директор',signatoryBasis:'Устава'};
const partial={...base,bankAccount:'14234567894',correspondentAccount:'000000',bik:'044000000',bankName:'Тест'};
const fields=[...missing(partial,true)];
assert(fields.includes('Телефон заказчика'),'Must identify missing phone');
assert(fields.includes('Расчётный счёт (20 цифр)'),'Must identify short bank account');
assert(fields.includes('Корреспондентский счёт (20 цифр)'),'Must identify short correspondent account');
assert(!fields.includes('ИНН (10 или 12 цифр)'),'Must not wrongly blame valid INN');
assert(!fields.includes('Юридический адрес'),'Must not wrongly blame provided legal address');
assert(missing({...base,legalAddress:'—'},false).includes('Юридический адрес'));
const complete={...base,phone:'+7 999 123-45-67',bankAccount:'40702810000000000001',correspondentAccount:'30101810000000000001',bik:'044525000',bankName:'Банк'};
assert.equal(missing(complete,true).length,0);
const existing={id:'c1',...base,phone:'+7 999 123-45-67'};
(async()=>{
 const company=Company.createCompany({env:{}});
 const cached=await company.lookupInn({clients:[existing],settings:{}},base.inn);
 assert.equal(cached.source,'crm');
 assert.equal(cached.partial,true);
 assert.equal(cached.name,base.name);
 await assert.rejects(company.lookupInn({clients:[],settings:{}},base.inn),e=>e.status===409&&e.code==='no_key'&&/DaData/.test(e.message));
 const key='a'.repeat(40),calls=[];
 const old=globalThis.fetch;
 try{
  globalThis.fetch=async (url,opts)=>{
   calls.push({url,opts});
   return {ok:true,status:200,json:async()=>({suggestions:[{value:'ООО «ГГК»',data:{name:{full_with_opf:'ООО «ГГК»',short_with_opf:'ООО «ГГК»'},inn:base.inn,kpp:'770101001',address:{value:'Москва'},management:{name:'Иванов Иван Иванович',post:'Директор'},state:{status:'ACTIVE'}}}]})};
  };
  const lookup=Company.createCompany({env:{PROMETEY_DADATA_KEY:key}});
  const found=await lookup.lookupInn({clients:[],settings:{}},base.inn);
  assert.equal(found.source,'dadata');assert.equal(found.partial,false);
  assert.equal(found.kpp,'770101001');
  assert.match(calls[0].url,/\/findById\/party$/);
  assert.equal(calls[0].opts.headers.authorization,'Token '+key);
  globalThis.fetch=async()=>({ok:false,status:401});
  await assert.rejects(lookup.lookupInn({clients:[],settings:{}},base.inn),/Ключ DaData не подходит/);
 }finally{globalThis.fetch=old}
 console.log('PASS: INN lookup with DaData / CRM fallback / missing key; required field checks');
})().catch(e=>{console.error(e);process.exitCode=1});
