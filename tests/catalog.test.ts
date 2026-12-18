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

import { rotationShares } from '../src/lib/catalog';
import { readFileSync } from 'node:fs';

test('persentase rotasi total tepat 100 dan satu angka menggeser yang lain',()=>{
  deepEqual(rotationShares([1,1,1]),[33.4,33.3,33.3]);
  deepEqual(rotationShares([3,1,0]),[75,25,0]);
  deepEqual(rotationShares([0,0]),[0,0]);
  deepEqual(rotationShares([5]),[100]);
  const before=rotationShares([1,1,1,1,1,1,1]);
  const after=rotationShares([7,1,1,1,1,1,1]);
  equal(Math.round(after.reduce((sum,value)=>sum+value,0)*10)/10,100);
  equal(after[0]>before[0]&&after[1]<before[1],true);
});

test('edit/tambah produk membuka popup dan prioritas tampil angka+persentase live',()=>{
  const source=readFileSync(new URL('../src/components/catalog.tsx',import.meta.url),'utf8');
  equal(source.includes('<Modal title={editing?\'Edit produk\':\'Tambah produk\'} wide onClose={closeEditor}>'),true);
  equal(source.includes('onClick={()=>openEditor()}>Tambah produk'),true);
  equal(source.includes('onClick={()=>openEditor(item)}'),true);
  equal(source.includes('scrollTo('),false);
  equal(source.includes('rotationShares(previewItems.map(item=>item.weight))'),true);
  equal(source.includes('Total {percent('),true);
  equal(source.includes('jeda · 0,0%'),true);
});
