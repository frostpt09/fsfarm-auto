const assert = require('node:assert/strict')
const code = require('fs').readFileSync('FS农场自动化.user.js','utf8')
const localStorage={getItem:()=>null}
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
 cfg.mode='gmax';cfg.mainCrop='tomato'; userId='u'; running=true; cfg.actionGapMs=0
 let calls=[]
 const warnings=[]
 log=(msg,warn)=>{if(warn)warnings.push(msg)}
 act=async (slot,a,x)=>preview?false:calls.push(x?.itemId||a)
 boot={crops:[{id:'tomato',growMinutes:[30,30,30]}],shopItems:[{id:'29',growthMinutes:35}]}
 for(const key of Object.keys(plans)){
 activeLand=null
 const data={land:{key,needsWater:key!=='red_land'},player:{id:userId,land:key,hasGoldenHoe:true,tools:{28:5,29:5,30:1,50:3}},plots:Array.from({length:12},(_,slot)=>({slot,stageIndex:3,buff:true,cropId:'tomato',canHarvest:true}))}
 acceptFarm(data)
 assert.equal(yieldFertOrder()[0],key==='red_land'?'50':'29')
 const center=data.plots[5]
 for(const id of [28,29,30]){
 center.gigantamaxNextFertilizerId=id
 await handlePlot(center,'center')
 assert.equal(calls.pop(),String(id))
 }
 data.plots[0].stageIndex=1
 await handlePlot(center,'center')
 assert.equal(calls.length,0)
 await handlePlot({...center,canWater:true},'center')
 assert.equal(calls.pop(),'water')
 data.land.fertilizerGrowthMultiplier=.25
 assert.equal(wouldSkipStage({...center,stageIndex:0,remainRealMs:1000},'29'),true)
 data.player.hasGoldenHoe=false;acceptFarm(data);assert.equal(merging,false)
 assert.throws(()=>acceptFarm({...data,plots:[]}))
 data.player.offlineMode=true;assert.throws(()=>acceptFarm(data))
 console.log(key,'OK')
 }
 cfg.mainCrop='lemon'
 boot={crops:[{id:'lemon',growMinutes:[15,60,30]}],shopItems:[
   {id:'28',growthMinutes:30,yieldPct:10},{id:'29',growthMinutes:60,yieldPct:50},{id:'30',growthMinutes:1000,yieldPct:300}]}
 activeLand=null
 acceptFarm({land:{key:'yellow_land',needsWater:true,growthSpeedMultiplier:2},
   player:{id:userId,land:'yellow_land',hasGoldenHoe:true,buffGolden:Array(12).fill(1),tools:{28:80,29:48,30:72}},
   plots:Array.from({length:12},(_,slot)=>({slot,cropId:'lemon',buff:true,stageIndex:3,canHarvest:true,fertPct:30}))})
 const p=farm.plots[5]
 Object.assign(p,{stageIndex:1,remainRealMs:25*60000,fertPct:0,canFertilizeBase:true,canHarvest:false})
 calls=[]
 await handlePlot(p,'center')
 assert.deepEqual(calls,['28'])
 Object.assign(p,{fertPct:10,canFertilizeBase:false})
 await handlePlot(p,'center')
 assert.equal(calls.length,1)
 Object.assign(p,{stageIndex:2,canFertilizeBase:true})
 await handlePlot(p,'center')
 assert.deepEqual(calls,['28','29'])
 Object.assign(p,{stageIndex:3,fertPct:60,canHarvest:true,gigantamaxNextFertilizerId:30})
 farm.plots[0].stageIndex=2
 await handlePlot(p,'center')
 assert.equal(calls.length,2)
 farm.plots[0].stageIndex=3
 await handlePlot(p,'center')
 assert.deepEqual(calls,['28','29','30'])
 console.log('Lemon center 8/9 -> 9/9, no duplicate, no premature gold OK')
 resetRecipe('lemon')
 calls=[]
 farm.plots[0].stageIndex=2
 Object.assign(p,{stageIndex:1,canHarvest:false,canFertilizeBase:false,gigantamaxNextFertilizerId:28})
 await handlePlot(p,'center')
 await handlePlot(p,'center')
 assert.deepEqual(calls,['28'])
 assert(warnings.some(s=>s.includes('不重复')))
 p.gigantamaxNextFertilizerId=77
 await handlePlot(p,'center')
 assert(running)
 p.gigantamaxNextFertilizerId='29'
 farm.plots[0].mutated=true
 await handlePlot(p,'center')
 assert.equal(calls.length,1)
 farm.plots[0].mutated=false
 await handlePlot(p,'center')
 assert.deepEqual(calls,['28','29'])
 p.gigantamaxNextFertilizerId=28
 await handlePlot(p,'center')
 assert.equal(calls.length,2)
 Object.assign(p,{stageIndex:3,canHarvest:true,gigantamaxNextFertilizerId:null})
 farm.plots[0].stageIndex=3
 for(let i=0;i<2;i++){
   observeRecipe()
   await plannedActions()
   await handlePlot(p,'center')
   await handlePlot(farm.plots[0],'outer')
 }
 assert.equal(recipeState.missing,2)
 assert.equal(calls.length,2)
 p.gigantamaxNextFertilizerId=30
 observeRecipe()
 await handlePlot(p,'center')
 assert.deepEqual(calls,['28','29','30'])
 p.gigantamaxNextFertilizerId=0
 for(let i=0;i<3;i++)observeRecipe()
 await handlePlot(p,'center')
 assert.equal(calls.pop(),'harvest')
 console.log('Early/repeated/unknown/delayed recipe and recovery OK')
 assert.deepEqual(taxBudget({day:0,week:5000}),{day:15000,week:55000,room:15000})
 assert.equal(taxBudget({day:15000,week:5000}).room,0)
 assert.equal(taxBudget({day:100,week:60000}).room,0)
 assert.equal(taxBudget({day:100,week:2,weekRate:99}).room,0)
 assert.equal(taxBudget({configured:false}),null)
 assert.equal(taxBudget({week:17}),null)
 assert.equal(manualBatches(200,10,10,20),2)
 assert.equal(manualBatches(200,10,10,9),0)
 const guide={}
 panel={querySelector:()=>guide}
 boot={crops:[{id:'wheat',name:'小麦'}],shopItems:[{category:'FARM_RECYCLE',name:'麦',costText:'小麦 ×10',rewardSeniority:10}]}
 farm.player.crops={wheat:100}
 farm.tax={configured:true,day:14980,week:59950,dayRate:50,weekRate:30}
 showManualGuide()
 for(const s of ['日 50% / 周 30%','日 80 / 周 50','最多 2 组'])assert(guide.textContent.includes(s),guide.textContent)
 farm.tax.configured=false
 showManualGuide()
 assert(guide.textContent.includes('未启用'))
 assert(!code.includes('/shop/recycle'))
 console.log('Daily/weekly marginal tax, split at 99%, manual redemption OK')
 const black={key:'black_land',fertilizerGrowthMultiplier:0.25,shopDiscountPct:0}
 farm.land=black
 const tool={price:4,originalPrice:10,rawGrowthMinutes:60,effectiveGrowthMinutes:20}
 assert.deepEqual(materialQuote(tool,black),{price:4,minutes:20})
 assert.equal(materialQuote(tool,{key:'yellow_land',fertilizerGrowthMultiplier:1}).minutes,80)
 assert.equal(materialQuote({...tool,price:0,techFree:true},black).price,0)
 assert(!techFree({price:0}))
 assert(!techFree({techFree:true,price:0,jishiPrice:1}))
 const freeItem={id:'28',name:'普通肥',enabled:true,price:0,stock:2,techFree:true}
 boot.shopItems=[freeItem,{id:'29',price:0,enabled:true}]
 cfg.autoBuy=true
 api=async(path,body)=>{
   assert.equal(path,'/FSfarm/api/shop/buy')
   assert.equal(body.quantity,2)
   return {farm}
 }
 activeLand=null
 farm.player.land=black.key
 assert.equal(await buy('29',5),false)
 assert.equal(await buy('28',5),true)
 calls=[]
 const repeat={slot:3,longTerm:true,longTermCount:1,longTermRemaining:5,canCompost:true,stageIndex:2,canWater:true}
 await handlePlot(repeat,'single')
 await prepare({...repeat,canWater:false,canWeed:true},{id:'wheat',drain:true})
 await sidePlot({...repeat,canWater:false,stageIndex:3,canHarvest:true})
 assert.deepEqual(calls,['water','weed','harvest'])
 resetRecipe('lemon')
 recipeState.last='29'
 const changed=structuredClone(farm)
 changed.plots[0]={slot:0,empty:true}
 acceptFarm(changed)
 assert.equal(recipeState.last,null)
 assert.equal(sameRecipeGroup(changed.plots[5]),false)
 changed.plots[0]={slot:0,cropId:'lemon',buff:true,buffPct:100,stageIndex:0}
 assert.equal(sameRecipeGroup(changed.plots[5]),false)
 changed.plots[0].buffPct=200
 assert.equal(sameRecipeGroup(changed.plots[5]),true)
 console.log('v2.1 technology, stock, regrowth and replacement OK')
})()})();`)
