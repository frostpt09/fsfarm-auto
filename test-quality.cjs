const assert=require('node:assert/strict')
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
const storage=new Map()
const localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
return (async()=>{
 userId='tester';running=true;cfg.actionGapMs=0
 cfg.modules={field:false,workshop:true};cfg.mode='recipeGrow';cfg.autoBuy=true
 boot={shopItems:[],crops:[]}
 farm={beds:[],plots:[],player:{seniority:3000,seeds:{},crops:{}}}
 const attr='@attr:effective_food',key='machine_advanced_fertilizer'
 const recipe={id:43,name:'高级肥料',recipeKey:key,ingredients:[{cropKey:attr,quantity:10}]}
 const options=[{key:'normal',stock:9,colorName:'白色'},{key:'delicious',stock:30,colorName:'蓝色'}]
 const book={...recipe,unlocked:true,ingredients:[{cropKey:attr,slotKey:attr,quantity:10,qualityOptions:options}]}
 const s={stationKey:'universal_machine',unlocked:true,discoveredRecipes:[recipe],recipeBook:{recipes:[book]}}
 const w={workers:{free:1},jobs:[],stations:[s],batchMachine:{unlocked:false},materialInventory:[]}
 extra.recipe='craft:universal_machine:'+key
 const storeKey='ff_workshop_quality_filters_v1:tester'
 const set=keys=>storage.set(storeKey,JSON.stringify({[key]:{[attr]:keys}}))
 const orders=()=>workshopOrders(w,activeExtras())
 for(const linked of [false,true]){
   cfg.modules.field=linked
   set(['normal'])
   assert.deepEqual(orders(),[])
   options[0].stock=10
   const [route,b]=orders()[0]
   assert.equal(route,'workshop/batch/start')
   assert.deepEqual(b.filters,{'43':{[attr]:['normal']}})
   assert.equal(b.items[0].recipeId,43)
   w.workers.free=10
   assert.equal(orders()[0][1].items[0].count,1)
   set(['delicious'])
   assert.equal(orders()[0][1].items[0].count,3)
   cfg.craftQueue=['craft:missing:1']
   assert.equal(orders()[0][1].items[0].count,3)
   set([])
   assert.deepEqual(orders(),[])
   cfg.craftQueue=[];w.workers.free=1
   set(['delicious','normal'])
   assert.deepEqual(orders()[0][1].filters['43'][attr],['delicious','normal'])
   set([]);assert.deepEqual(orders(),[])
   set(['unknown']);assert.deepEqual(orders(),[])
   storage.set(storeKey,'invalid');assert.deepEqual(orders(),[])
   storage.delete(storeKey)
   assert(!orders()[0][1].filters)
   options[0].stock=9
 }
 set(['delicious'])
 userId='other';assert(!orders()[0][1].filters);userId='tester'
 const calls=[]
 api=async(path,b)=>{
   if(!b)return w
   calls.push([path,b.filters]);options[1].stock=0
   return {}
 }
 loadFarm=async()=>{};log=()=>{}
 await runExtras()
 assert.deepEqual(calls,[['/FSfarm/api/workshop/batch/start',{'43':{[attr]:['delicious']}}]])
 boot.shopItems=[{id:'139',category:'FARM_FOOD',name:'盒装牛奶',enabled:true,price:10}]
 const milk={cropKey:'food:139',slotKey:'milk',quantity:1,qualityOptions:options}
 recipe.ingredients=[milk];book.ingredients=[milk]
 options[0].stock=0;options[1].stock=5
 storage.set(storeKey,JSON.stringify({[key]:{milk:['normal']}}))
 w.materialInventory=[{productKey:'food:139',usableAsInput:true,quantity:5}]
 assert.deepEqual(orders(),[['ingredient',{key:'139',quantity:1}]])
 storage.set(storeKey,JSON.stringify({[key]:{milk:['delicious']}}))
 options[1].stock=0
 assert.deepEqual(orders(),[])
 console.log('Recipe book quality filters, selected stock, account isolation and request body OK')
})()})();`)
