import { test } from 'node:test';
import { deepEqual, equal, notEqual } from 'node:assert/strict';
import { catalogLabel, jakartaWeek, nextProduct, type Product } from '../src/lib/catalog';

const product = (id:string,weight:number):Product => ({id,weight,name:id,persona:'SELLER',category:'Kuliner',knowledge:'Info',target:'',shopId:'123'});

test('rotasi memenuhi bobot dan mengabaikan produk yang dijeda',()=>{
  const catalog=[product('utama',3),product('kedua',1),product('jeda',0)];
  const history:string[]=[];
  for(let i=0;i<8;i++) history.push(nextProduct(catalog,history)!.id);
  deepEqual(history.reduce<Record<string,number>>((counts,id)=>({...counts,[id]:(counts[id]??0)+1}),{}),{utama:6,kedua:2});
  equal(nextProduct(catalog,[],'kedua')?.id,'kedua');
  equal(nextProduct(catalog,[],'jeda')?.id,'utama');
});

test('nama katalog mengikuti persona dan kategori usaha offline',()=>{
  equal(catalogLabel('SELLER','Kuliner'),'Produk');
  equal(catalogLabel('SERVICE','Kuliner'),'Layanan');
  equal(catalogLabel('UMKM_OFFLINE','Kuliner'),'Menu');
});

test('slot mingguan berganti tepat pada Senin pukul 00.00 WIB',()=>{
  notEqual(jakartaWeek(Date.parse('2026-11-22T16:59:59Z')),jakartaWeek(Date.parse('2026-11-22T17:00:00Z')));
  equal(jakartaWeek(Date.parse('2026-11-22T17:00:00Z')),jakartaWeek(Date.parse('2026-11-29T16:59:59Z')));
});
