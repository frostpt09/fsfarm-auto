const assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const src=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(src.slice(0,src.indexOf('  // 等页面加载完'))+`
cfg.mode='recipeGrow';cfg.modules.workshop=true;cfg.growCount=1
boot={crops:[{id:'wheat',name:'小麦'},{id:'sun',name:'向日葵',costKey:'sunflower',ornamental:true}],shopItems:[]}
farm={player:{crops:{wheat:4},seeds:{sun:10}},beds:[]}
const input=(cropKey,quantity)=>({cropKey,quantity})
const output=(productKey,quantity)=>({productKey,quantity,probabilityPct:100})
const flour={name:'面粉',recipeKey:'flour',id:1,ingredients:[input('wheat',10)],outputs:[output('crude_flour',3)]}
const bun={name:'包子',recipeKey:'bun',id:2,ingredients:[input('crude_flour',6),input('food:88',4)],outputs:[output('bun',1)]}
const w={workers:{free:2},jobs:[],stations:[
  {unlocked:true,stationKey:'machine',discoveredRecipes:[flour]},
  {unlocked:true,stationKey:'pot',discoveredRecipes:[bun]}],
  materialInventory:[{productKey:'crude_flour',usableAsInput:true,quantity:2},{productKey:'food:88',usableAsInput:true,quantity:4}]}
extra.recipe='craft:pot:bun';cfg.growDish='别的菜'
const orders=()=>workshopOrders(w,activeExtras())
const gap=()=>recipeCropPlan(w).missing.get('wheat')||0
assert.equal(gap(),16)
const dough={id:3,recipeKey:'dough',name:'面团',ingredients:[input('crude_flour',4)],outputs:[output('dough',2)]}
w.stations[0].discoveredRecipes.push(dough)
bun.ingredients[0]=input('dough',3)
assert.equal(gap(),16)
w.materialInventory[0].quantity=8
assert.equal(orders()[0][1].items[0].recipeId,3)
w.materialInventory[0].quantity=2
bun.ingredients[0]=input('crude_flour',6)
assert.deepEqual(orders(),[])
farm.player.crops.wheat=10
assert.equal(orders()[0][1].items[0].recipeId,1)
w.stations[0].stationKey='universal_machine'
w.batchMachine={unlocked:false}
assert.deepEqual(orders(),[['workshop/start',{stationKey:'universal_machine',inputs:[input('wheat',10)]}]])
w.stations[0].stationKey='machine'
farm.player.crops.wheat=0
w.jobs=[{id:42,stationKey:'machine',inputs:flour.ingredients,status:'running'}]
assert.equal(gap(),10)
w.jobs.push({...w.jobs[0],id:43})
assert.equal(gap(),0)
assert.deepEqual(orders(),[])
w.jobs[0].status='ready'
assert.deepEqual(orders(),[['workshop/claim',{jobId:42}]])
w.jobs=[];w.materialInventory[0].quantity=8
assert.equal(orders()[0][1].items[0].recipeId,2)
w.jobs=[{id:44,stationKey:'pot',status:'running',inputs:bun.ingredients}]
w.materialInventory[0].quantity=2
assert.equal(gap(),0)
w.jobs=[];w.stations[0].unlocked=false
assert.equal(gap(),0)
assert.deepEqual(orders(),[])
w.stations[0].unlocked=true
flour.ingredients=[input('seed:sunflower',10)]
w.materialInventory[0].quantity=3
assert(recipeCropPlan(w).seedGoals.has('sun'))
assert.deepEqual(orders(),[])
farm.player.seeds.sun=11
assert.equal(orders()[0][1].items[0].recipeId,1)
cfg.modules.field=false
assert(!linkedCraft())
assert.equal(orders()[0][1].items[0].recipeId,2)
console.log('Linked crafting, yield, claims, in-flight jobs, seed reserve and opt-out OK')
})();`)
