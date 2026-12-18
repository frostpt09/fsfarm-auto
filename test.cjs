const assert = require('node:assert/strict')
const code = require('fs').readFileSync('FS农场自动化.user.js','utf8')
const localStorage={getItem:()=>null}
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
 cfg.mode='gmax'; userId='u'; running=true; cfg.actionGapMs=0
 let calls=[]
 act=async (slot,a,x)=>calls.push(x?.itemId||a)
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
})()})();`)
