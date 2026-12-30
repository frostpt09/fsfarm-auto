const fs=require('fs'),assert=require('node:assert/strict')
const store=new Map(),localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}
const code=fs.readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
 log=()=>{}
 cfg.actionGapMs=0
 const crops=[{id:'a',costKey:'cabbage',name:'大白菜',harvestAmount:1},{id:'b',costKey:'rose',name:'玫瑰',ornamental:true,harvestAmount:1}]
 const node=(id,prereqIds,cropKey,quantity)=>({id,name:id,prereqIds,costs:[{cropKey,quantity}]})
 const tree={trees:[{cropKey:'land_transform',revision:8,nodes:[node('one',[],'cabbage',3),node('two',['one'],'rose',1)]}],unlockedNodeIds:[]}
 const scan=techPlan(tree,crops,{a:2,b:1})
 assert.equal(scan.ready.length,0)
 assert.deepEqual([...scan.missing],[['a',1]])
 assert.equal(techPlan(tree,crops,{a:3,b:1}).ready[0].body.revision,8)
 assert.throws(()=>techPlan({...tree,trees:[]},crops,{}))
 const wrong=structuredClone(tree);wrong.trees[0].nodes[0].costs[0].quantity=-1
 assert.throws(()=>techPlan(wrong,crops,{}))
 await assert.rejects(api('/FSfarm/api/tech-tree/unlock',{}),/科技/)
 userId='test';running=true;cfg.mode='tech';cfg.modules.garden=cfg.modules.backyard=true
 const seed=(cropId,id)=>({category:'SEED',enabled:true,cropId,id,price:5})
 boot={crops,shopItems:[seed('a','sa'),seed('b','sb')],currentUserId:userId}
 const empty=slot=>({slot,empty:true})
 const f={land:{key:'yellow_land'},player:{land:'yellow_land',id:userId,crops:{a:2,b:0},seeds:{a:1,b:1},seniority:2350},plots:Array.from({length:12},(_,i)=>empty(i))}
 acceptFarm(structuredClone(f))
 assert.equal(fieldCount(),12)
 const posts=[]
 api=async(path,b)=>{
   if(path.endsWith('/bootstrap')) return boot
   if(path.includes('/farm?'))return structuredClone(f)
   if(path.endsWith('/tech-tree'))return structuredClone(tree)
   if(path.endsWith('/unlock')){
     assert.equal(b.revision,8); assert.equal(b.cropKey,'land_transform')
     const first=b.nodeId==='one'
     assert.equal(first,posts.length===0)
     const id=first?'a':'b',n=first?3:1
     assert(f.player.crops[id]>=n)
     f.player.crops[id]-=n
     tree.unlockedNodeIds.push('land_transform:'+b.nodeId)
     posts.push(b.nodeId)
     if(first) f.plots.push(empty(12),empty(13),empty(14),empty(15),empty(100))
     return {ok:true}
   }
   if(path.endsWith('/farm/action')){
     const i=f.plots.findIndex(p=>p.slot===b.slot)
     if(b.action==='plant'){
       assert.equal(b.cropId,b.slot===100?'b':'a')
       assert(f.player.seeds[b.cropId]-->0)
       f.plots[i]={slot:b.slot,cropId:b.cropId,canHarvest:true,ornamental:b.slot===100,ornamentalKind:'bouquet'}
     }else{
       assert.equal(b.action,'harvest')
       if(f.plots[i].ornamentalKind==='seeds')f.player.seeds.b+=2
       else f.player.crops[f.plots[i].cropId]++
       f.plots[i]=empty(b.slot)
     }
     return {farm:structuredClone(f)}
   }
   throw Error(path)
 }
 await loadBoot()
 toggle=async()=>{running=false}
 for(let i=0;i<10 && running;i++){
   await techTick()
   const flower=f.plots.find(p=>p.slot===100&&!p.empty)
   if(flower&&f.player.seeds.b===0){
     flower.ornamentalKind='seeds'
     acceptFarm(structuredClone(f))
   }
 }
 assert.deepEqual(posts,['one','two'])
 assert(!running)
 assert.equal(fieldCount(),16)
 assert.equal(pageFarm(farm).plots.length,17)
 assert.equal(farm.plots.length,16)
 console.log('Tech scan, prerequisites, autonomous planting, harvest, unlock, expansion, flowers and stop OK')
 const t={day:0,week:0,configured:true}
 assert.equal(expectedTax(t,[.75,6000,3000],1,0),675)
 assert.equal(expectedTax(t,[.75,3000,0],2,0),506.25)
 farm.tax={...t};farm.vatTax={...t}
 boot.shopItems.push({category:'FARM_RECYCLE',enabled:true,costText:'大白菜 ×2',rewardSeniority:20},{category:'FARM_RECYCLE',enabled:true,costText:'生产制品「日式清酒」 ×1',rewardSeniority:1500})
 const r={name:'测试加工',ingredients:[{cropKey:'cabbage',quantity:3}],outputs:[{productName:'日式清酒',probabilityPct:90}],durationMinutes:5}
 const w={stations:[{unlocked:true,stationKey:'brew',discoveredRecipes:[r]}],jobs:[{stationKey:'brew'}],workers:{count:5,free:4}}
 assert.match(productionReport(w),/加工增值 1320/)
 farm.player.crops.a=3
 assert.equal(workshopOrders(w,{recipe:r.name}).length,1)
 assert.equal(warehouseValue(),20)
 const breeding={breed:true,chicken:true,feed:'小麦'}
 const feedOptions=[{name:'小麦',source:'crop',quantity:13,cropId:1,staple:true}]
 const y={feedOptions,inventory:{chicken:1},animals:[1,2,5,6].map(slot=>({slot,isMidpart:slot!==2,adult:true}))}
 assert.deepEqual(yardOrders(y,breeding)[0][1],{action:'take_out',slot:2})
 assert.deepEqual(yardOrders(y,{breed:true}),[])
 assert.deepEqual(yardOrders({...y,feedOptions:[]},breeding),[])
 assert.deepEqual(yardOrders({...y,animals:[y.animals[1],...[1,5,6].map(slot=>({slot,adult:false}))],feedOptions:[{...feedOptions[0],quantity:100}]},breeding),[])
 assert.deepEqual(yardOrders({...y,animals:[{slot:1,adult:false,due:true}]},{breed:true,feed:'小麦'}),[])
 const coop=structuredClone(y)
 coop.inventory.chicken=0
 assert.deepEqual(yardOrders(coop,{breed:true}),[])
 coop.animalBag=[{id:11,species:'chicken',name:'中分鸡',isMidpart:false},{id:12,species:'chicken',speciesName:'中分鸡'}]
 assert.deepEqual(yardOrders(coop,{breed:true})[0][1],{action:'take_out',slot:2})
 coop.animals[1].isMidpart=1
 assert.deepEqual(yardOrders(coop,{breed:true}),[])
 coop.animals.splice(1,1)
 coop.inventory.chicken=2
 assert.deepEqual(yardOrders(coop,{breed:true,place:true}),[['backyard/action',{action:'put_back',slot:2,bagId:12}]])
 assert.deepEqual(yardOrders(coop,{}),[])
 const refill=yardOrders(coop,{breed:true})[0]
 const other=['backyard/action',{action:'collect_eggs'}]
 lastDone.set(orderKey(refill),5)
 assert.equal(pickExtra([[other,refill]],6,true),refill)
 blockedUntil.set(orderKey(refill),10)
 assert.equal(pickExtra([[other,refill]],6,true),other)
 blockedUntil.delete(orderKey(refill))
 coop.animalBag=[]
 assert.deepEqual(yardOrders(coop,breeding)[0][1],{action:'place',slot:2,species:'chicken'})
 coop.inventory.chicken=0
 assert.deepEqual(yardOrders(coop,{breed:true}),[])
 const shared={animals:[1,2].map(slot=>({slot,due:true,adult:false})),trough:{capacity:10,used:0},
   feedOptions:[{source:'crop',name:'小麦',quantity:11,key:'wheat',cropId:1,staple:true}]}
 const feeding={chicken:true,pig:true,feed:'小麦'}
 assert.deepEqual(yardOrders(shared,feeding).map(o=>o[1].action),['feed'])
 shared.feedOptions[0].quantity=13
 assert.deepEqual(yardOrders(shared,feeding).map(o=>o[1].quantity||o[1].action),['feed','feed',1])
 const orders=yardOrders({eggs:{cache:2},trough:{capacity:10,used:0},feedOptions:[{source:'crop',name:'小麦',quantity:15,key:'wheat'}]},{eggs:true,pig:true,feed:'小麦'})
 lastDone.set(orderKey(orders[0]),1)
 assert.equal(pickExtra([orders],2)[1].action,'trough_deposit')
 running=true;beginLedger()
 const next=structuredClone(farm);next.player.crops.a+=8
 pendingAction={path:'/FSfarm/api/farm/action',body:{action:'harvest_all'}}
 recordChange(farm,next);assert.equal(ledger.gross,80)
 cfg.modules={animals:true,field:true}
 cfg.mode='recipeGrow';cfg.autoBuy=true;cfg.reserve=0
 Object.assign(extra,breeding,{buyChick:true,place:true})
 boot.shopItems.push({category:'SEED',name:'小鸡幼崽',id:'chick',enabled:true,price:25})
 const pen={feedOptions,animals:structuredClone(y.animals),inventory:{chicken:0,pig:0},animalBag:[]}
 assert.deepEqual(yardOrders(pen,activeExtras()),[['young',{species:'chicken'}]])
 assert.deepEqual(yardOrders(pen,{place:true,buyPig:true}),[['young',{species:'pig'}]])
 assert.deepEqual(yardOrders({...pen,animals:pen.animals.map(a=>({...a,isMidpart:true}))},activeExtras()),[])
 assert.equal(yardOrders({...pen,animalBag:[{species:'chicken',speciesName:'中分鸡',id:14}]},activeExtras())[0][1].action,'take_out')
 assert.deepEqual(yardOrders({...pen,inventory:{}},activeExtras()),[])
 farm.backyardUnlocked=true;farm.player.seniority=2024
 const events=[]
 let deliver=false
 api=async(path,b)=>{
   if(path.endsWith('/backyard'))return structuredClone(pen)
   if(path.endsWith('/buy')){
     events.push('buy');assert.equal(b.quantity,1);assert.equal(b.itemId,'chick')
     if(deliver)pen.inventory.chicken++
     return {farm:structuredClone(farm)}
   }
   if(path.endsWith('/backyard/action')){
     events.push(b.action);assert.equal(b.slot,2)
     if(b.action==='take_out')pen.animals.splice(1,1)
     else {pen.animals.push({slot:2,adult:false,isMidpart:false});pen.inventory.chicken--}
     return {}
   }
   throw Error(path)
 }
 loadFarm=async()=>{}
 const cycle=async()=>{nextExtra=0;await runExtras()}
 await cycle();assert.deepEqual(events,[])
 farm.player.seniority=2025;delete exhausted.chick;blockedUntil.clear()
 await cycle();await cycle();assert.deepEqual(events,['buy'])
 blockedUntil.clear();await cycle();assert.deepEqual(events,['buy'])
 pen.inventory.chicken=1
 await cycle();assert.deepEqual(events,['buy','take_out','place'])
 console.log('Tax, production value, multiple workers, inventory, chicken, fairness and ledger OK')
})()})();`)
