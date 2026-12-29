const assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
return (async()=>{
 userId='u';running=true;
 const shopItems=[], crops=[];
 for(const [i,id] of ['wheat','tomato','watermelon','cabbage'].entries()){
   const seed=String(22+i); SEED_ITEM[id]=seed;
   crops.push({id,name:id,attributes:i===1?['fruit','vegetable']:[],harvestAmount:i===1?20:5,growMinutes:[30,30,30]})
   shopItems.push({id:seed,price:2,enabled:true,category:'SEED'})
   shopItems.push({enabled:true,category:'FARM_RECYCLE',costText:id+' ×10',rewardSeniority:10})
 }
 for(const [id,rawGrowthMinutes,yieldPct,price] of [['28',15,10,2],['29',30,30,5],['30',60,100,200],['50',60,75,15]])
   shopItems.push({id,enabled:true,toolKind:'FERTILIZER',redLandOnly:id==='50',rawGrowthMinutes,growthMinutes:rawGrowthMinutes,yieldPct,price})
 boot={shopItems,crops}
 assert.equal(saleValue(crops[1],[{category:'FARM_RECYCLE',costText:'水果 ×10 + 蔬菜 ×10',rewardSeniority:100}]),5)
 for(const [key,growthSpeedMultiplier,harvestMultiplier] of [['yellow_land',1.5,1],['red_land',1,1.1],['black_land',.25,2]]){
   const land={key,growthSpeedMultiplier,harvestMultiplier,needsWater:key!=='red_land',autoWeed:key==='red_land',shopDiscountPct:key==='yellow_land'?50:0,fertilizerGrowthMultiplier:key==='black_land'?.25:1}
   activeLand=null
   const data={land,player:{id:userId,land:key,hasGoldenHoe:true,nextCompostMultiplier:3,seeds:{wheat:1,tomato:1,watermelon:1,cabbage:1},tools:{28:10,29:10,30:10,50:10}},plots:Array.from({length:12},(_,slot)=>({slot,empty:true}))}
   acceptFarm(data)
   selected=optimize(land)
   assert.equal(selected.main.crop.id,'tomato')
   cfg.mainCrop='wheat'
   assert.equal(optimize(land).main.crop.id,'wheat')
   cfg.mainCrop='missing'
   assert.equal(optimize(land),null)
   cfg.mainCrop='auto'
   assert(selected.net>0)
   if(key!=='red_land') assert(!selected.main.seq.includes('50'))
   let request
   act=async(slot,a,x)=>{request=[a,x?.cropId||x?.itemId];return true}
   await handlePlot(data.plots[3],'single')
   assert.deepEqual(request,['plant',(selected.fill||selected.main).crop.id])
   await handlePlot({slot:3,canHarvest:true,buff:true,cropId:'tomato',stageIndex:3},'single')
   assert.equal(request[0],'harvest')
   cfg.useGold=false
   const noGold=optimize(land)
   assert(!noGold.center && !noGold.main.seq.includes('30'))
   const singleRate=optimize(land,true)
   assert.equal(singleRate.strategy,'single')
   assert(!singleRate.rows.gold && !singleRate.rows.max)
   farm.tax={effectiveRate:99}
   assert.equal(optimize(land,true).net,singleRate.net)
   cfg.useGold=true
   farm.player.hasGoldenHoe=false
   assert.equal(optimize(land,true).strategy,'single')
   farm.player.hasGoldenHoe=true
   cfg.mode='hourly'
   selected=singleRate
   assert(!usesTeams())
   request=null
   await runMode()
   assert.equal(request[0],'plant')
   cfg.mode='profit'
   console.log(key,'optimizer OK')
 }
 shopItems.forEach(x=>x.rewardSeniority=0)
 assert.equal(optimize(farm.land),null)
})()})();`)
