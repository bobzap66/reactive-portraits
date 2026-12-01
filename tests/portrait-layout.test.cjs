const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeAbsentDisplay,portraitLayout}=require('../portrait-layout.js');
const people=['gm','a','b','c','d','e'].map(id=>({id}));
const absent={b:true,d:true};
test('legacy and invalid settings default to dim',()=>{
 for(const mode of [undefined,null,'','bogus'])assert.equal(normalizeAbsentDisplay(mode),'dim');
 assert.deepEqual(portraitLayout(people,absent,undefined,true),{people,columns:6,visibleColumns:6,display:'dim'});
});
test('controller always retains absent participants and their order',()=>{
 for(const mode of ['dim','hide','collapse'])assert.deepEqual(portraitLayout(people,absent,mode,false),{people,columns:6,visibleColumns:6,display:'dim'});
});
test('hide retains original slots',()=>{
 assert.deepEqual(portraitLayout(people,absent,'hide',true),{people,columns:6,visibleColumns:6,display:'hide'});
});
test('collapse removes absent portraits without changing full-roster sizing',()=>{
 assert.deepEqual(portraitLayout(people,absent,'collapse',true),{people:[people[0],people[1],people[3],people[5]],columns:6,visibleColumns:4,display:'collapse'});
 assert.deepEqual(portraitLayout(people,{d:true},'collapse',true).people.map(p=>p.id),['gm','a','b','c','e']);
 assert.deepEqual(portraitLayout(people,{},'collapse',true).people,people);
 assert.equal(people.length,6);
});
test('empty or entirely absent roster is safe',()=>{
 assert.deepEqual(portraitLayout([],{},'collapse',true),{people:[],columns:1,visibleColumns:1,display:'collapse'});
 const result=portraitLayout(people,Object.fromEntries(people.map(p=>[p.id,true])),'collapse',true);
 assert.equal(result.people.length,0);
 assert.equal(result.columns,6);
 assert.equal(result.visibleColumns,1);
});
