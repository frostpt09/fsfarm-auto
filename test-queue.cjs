const assert=require('node:assert/strict')
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
const localStorage={getItem:()=>null}
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
cfg.mode='recipeGrow';cfg.growCount=1;cfg.modules={workshop:true,field:false}
boot={crops:[{id:'wheat'},{id:'rice'}],shopItems:[]}
const crops={wheat:100,rice:100}
farm={player:{seniority:3000,crops,seeds:{}},beds:[],plots:[]}
const make=(id,cropKey)=>({id,unlocked:true,name:cropKey,recipeKey:'r'+id,ingredients:[{cropKey,quantity:10}]})
const rowsQ=[make(1,'wheat'),make(2,'rice')]
const w={workers:{free:10},jobs:[],stations:[{stationKey:'big_pot',unlocked:true,discoveredRecipes:rowsQ,recipeBook:{recipes:rowsQ}}],materialInventory:[]}
extra.recipe='craft:big_pot:r1'
const read=()=>workshopOrders(w,activeExtras())[0]?.[1].items?.[0]
for(const linked of [false,true]){
 cfg.modules.field=linked;cfg.craftQueue=[]
 assert.deepEqual(read(),{recipeId:1,count:10})
 cfg.craftQueue=['craft:big_pot:r2']
 assert.deepEqual(read(),{recipeId:1,count:5})
 cfg.craftPolicy='priority'
 assert.deepEqual(read(),{recipeId:1,count:10})
 crops.wheat=23;assert.deepEqual(read(),{recipeId:1,count:2})
 crops.wheat=3;assert.deepEqual(read(),{recipeId:2,count:10})
 crops.wheat=100;assert.deepEqual(read(),{recipeId:1,count:10})
 cfg.craftPolicy='even'
 w.workers.free=5;crops.wheat=50
 w.jobs=Array.from({length:5},()=>({stationKey:'big_pot',inputs:rowsQ[0].ingredients,status:'running'}))
 assert.deepEqual(read(),{recipeId:2,count:5})
 w.jobs=[];w.workers.free=10
 crops.wheat=0
 assert.deepEqual(read(),{recipeId:2,count:10})
 crops.rice=0
 assert.equal(read(),undefined)
 crops.wheat=27
 assert.deepEqual(read(),{recipeId:1,count:2})
 rowsQ[1].ingredients[0].cropKey='wheat'
 crops.wheat=7
 assert.equal(read(),undefined)
 rowsQ[1].ingredients[0].cropKey='rice'
 crops.wheat=crops.rice=100
}
w.stations[0].discoveredRecipes=[]
assert.equal(read().count,5)
w.jobs=[{stationKey:'big_pot',recipeId:2,status:'ready',id:52}]
assert.deepEqual(workshopOrders(w,activeExtras())[0],['workshop/claim',{jobId:52}])
cfg.discover=true;cfg.modules.field=false
assert.deepEqual(workshopOrders(w,activeExtras()),[])
console.log('Parallel recipe book, shared inventory, refill, linked claims and discovery isolation OK')
})();`)
