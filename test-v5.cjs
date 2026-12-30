const assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const code=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
 userId='me'
 const land={key:'yellow_land'},player={id:userId,land:land.key,seeds:{sun:1},crops:{potato:10}}
 const plots=Array.from({length:16},(_,slot)=>({slot,empty:true}))
 const beds=Array.from({length:8},(_,i)=>({slot:i+100,empty:true}))
 acceptFarm({land,player,plots:[...plots,...beds]})
 assert.equal(fieldCount(),16)
 assert.throws(()=>acceptFarm({land,player,plots:[...plots,...beds,beds[0]]}))
 boot={crops:[{id:'sun',ornamental:true,name:'向日葵'},{id:'potato'}]}
 assert.deepEqual(bedOrders({flower:'向日葵'}).map(x=>x[1].slot),[100])
 player.seeds.sun=8
 assert.deepEqual(bedOrders({flower:'向日葵'}).map(x=>x[1].slot),[100,101,102,103,104,105,106,107])
 player.seeds.sun=1
 assert.deepEqual(bedOrders({}),[])
 const y={animals:[{slot:2,due:true},{slot:7,adult:true}],eggs:{cache:1},fishing:{inventory:{FISH_CAGE:1},traps:[{slot:1,storedCount:2}]},trough:{capacity:10,used:2},feedOptions:[{name:'土豆',source:'crop',quantity:12,cropId:9,key:'potato',staple:true}]}
 assert.deepEqual(yardOrders(y,{}),[])
 const opts={eggs:true,traps:true,deploy:true,chicken:true,pig:true,feed:'土豆',take:true}
 const orders=yardOrders(y,opts).map(x=>x[1])
 assert.deepEqual(orders.map(x=>x.action),['collect_eggs','claim','deploy','take_out','feed','trough_deposit'])
 assert.equal(orders[2].waterSlot,2)
 assert.equal(orders.at(-1).quantity,1) // 12 - 10 reserved - 1 chick
 y.feedOptions[0].quantity=10
 assert.equal(yardOrders(y,opts).length,4)
 const hen={id:11,species:'chicken',adult:true,meatYield:4}
 const bag={animalBag:[hen,{id:'12',speciesName:'鸡',stageLabel:'成年',meatName:'生鸡肉',meatYield:4},
   {...hen,id:13,isMidpart:true},{...hen,id:14,speciesName:'中分鸡'},
   {...hen,id:15,meatYield:10},{...hen,id:16,adult:false,stageLabel:'成年'},
   {...hen,id:17,stageLabel:'幼崽'},{...hen,id:18,meatYield:3},
   {...hen,id:19,species:'pig',meatYield:8},{...hen,id:20,adult:undefined},
   {...hen,id:21,meatName:'生猪排'}]}
 const dismantled=opt=>workshopOrders(bag,opt).map(([route,b])=>{
   assert.equal(route,'workshop/dismantle-animal')
   return b.bagId
 })
 assert.deepEqual(dismantled({}),[])
 assert.deepEqual(dismantled({meat:true}),[19])
 assert.deepEqual(dismantled({chickenMeat:true}),[11,12])
 assert.deepEqual(dismantled({meat:true,chickenMeat:true}),[11,12,19])
 const w={fishBag:[{id:2,fishKey:'koi',fishName:'锦鲤',meatYield:3},{id:3,fishName:'对虾',meatYield:2}],animalBag:[{species:'chicken',adult:true,id:1,meatYield:10},{species:'pig',adult:false,id:2,meatYield:2}],workers:{free:1},stations:[{stationKey:'barrel',unlocked:true,discoveredRecipes:[{name:'酿酒',ingredients:[{cropKey:'potato',quantity:10}]}]}]}
 const want={fish:true,meat:true,recipe:'酿酒'}
 assert.deepEqual(workshopOrders(w,want).map(x=>x[0]),['workshop/dismantle-fish','workshop/start'])
 player.crops.potato=9
 assert.deepEqual(workshopOrders(w,want),[['workshop/dismantle-fish',{fishId:3}]])
 const w2={workers:{free:1},stations:[{stationKey:'machine',unlocked:true,discoveredRecipes:[{id:42,name:'菜籽油',ingredients:[{cropKey:'@oil',quantity:10}]}]}]}
 assert.deepEqual(workshopOrders(w2,{recipe:'菜籽油'}),[['workshop/batch/start',{stationKey:'machine',mode:'custom',items:[{recipeId:42,count:1}],continuous:false}]])
 assert.equal(farmTax(0,0,3000),0)
 assert.equal(farmTax(0,0,15000),7200)
 assert.equal(farmTax(0,60000,100),99)
 assert.equal(farmTax(5900,22500,200),100)
 assert.equal(farmTax(0,0,6000,true),1350)
 assert(!code.includes('/api/market'))
 console.log('v5 beds, yard, workshop, tax OK')
})();`)
