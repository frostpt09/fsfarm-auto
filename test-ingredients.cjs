const assert=require('node:assert/strict')
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
const localStorage={getItem:()=>null,setItem(){}}
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
return (async()=>{
 cfg.mode='recipeGrow';cfg.modules={field:true,workshop:true}
 cfg.discover=running=cfg.autoBuy=true;cfg.reserve=0;cfg.actionGapMs=0
 boot={crops:[{name:'小麦',id:'wheat'},{name:'南瓜',id:'pumpkin'}],
   shopItems:['盒装牛奶','糖','黄油','鸡蛋'].map((name,i)=>({id:String(i+1),name,category:'FARM_FOOD',enabled:true,price:10}))}
 farm={player:{seniority:2020,crops:{},seeds:{}},beds:[],plots:[]}
 const pot={stationKey:'big_pot',unlocked:true,recipeBook:{recipes:[
   {recipeKey:'bigpot_milk_wheat_porridge',name:'牛奶麦仁粥',unlocked:false},
   {recipeKey:'bigpot_pumpkin_soup',name:'南瓜浓汤',unlocked:false}]}}
 const w={jobs:[],workers:{free:0},stations:[pot],materialInventory:[]}
 const orders=()=>workshopOrders(w,activeExtras()).filter(o=>o[0]==='ingredient').map(o=>o[1])
 assert.equal(orders().find(o=>o.key==='1').quantity,2)
 assert.equal(orders().reduce((n,o)=>n+o.quantity*10,0),20,'共用同一采购预算')
 w.materialInventory.push({productKey:'food:1',quantity:1,usableAsInput:true})
 assert.equal(orders().find(o=>o.key==='1').quantity,1)
 cfg.autoBuy=false;assert.deepEqual(orders(),[]);cfg.autoBuy=true
 cfg.discover=false;extra.recipe='craft:big_pot:dessert';cfg.growCount=2
 pot.discoveredRecipes=[{recipeKey:'dessert',name:'测试',id:12,ingredients:[
   {cropKey:'food:1',quantity:2},{cropKey:'food:4',quantity:1}],outputs:[]}]
 assert.deepEqual(orders(),[{key:'1',quantity:2}])
 cfg.reserve=2010;assert.deepEqual(orders(),[{key:'1',quantity:1}])
 cfg.reserve=0
 const posts=[]
 log=()=>{};loadFarm=async()=>farm
 api=async(path,b)=>{
   if(!b)return w
   assert.equal(path,'/FSfarm/api/shop/buy')
   posts.push([b.itemId,b.quantity])
   farm.player.seniority-=10*b.quantity
   w.materialInventory[0].quantity+=b.quantity
   return {}
 }
 await runExtras()
 assert.deepEqual(posts,[['1',2]])
 assert.equal(farm.player.seniority,2000)
 assert.deepEqual(orders(),[])
 farm.player.seniority=3000
 assert.deepEqual(orders(),[{key:'1',quantity:1}])
 assert.equal(await buy('4',1,'ingredient'),false)
 api=async(path,b)=>{
   if(!b)return w
   posts.push([b.itemId,b.quantity])
   return {}
 }
 nextExtra=0;await runExtras()
 assert.equal(posts.length,2)
 blockedUntil.clear();nextExtra=0;await runExtras()
 assert.equal(posts.length,2,'库存未确认时不能重买')
 w.materialInventory[0].quantity++
 assert.deepEqual(orders(),[])
 w.materialInventory[0].quantity--
 assert.equal(orders().length,1,'确认到账后可再次补货')
 cfg.modules.workshop=false;assert.deepEqual(orders(),[])
 console.log('Ingredient purchases OK')
})()})();`)
