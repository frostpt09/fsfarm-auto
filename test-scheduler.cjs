const assert = require('node:assert/strict')
const localStorage = {getItem:()=>null}
const fs=require('node:fs')
const code=fs.readFileSync('FS农场自动化.user.js','utf8')
const routes=[]
let handler, fetch=async (path,init)=>{
 const b=init.body && JSON.parse(init.body)
 routes.push([path,b])
 const data=handler(path,b)
 return {ok:!data.status,status:data.status||200,json:async()=>data}
}
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
  log=()=>{}
  renderStats=()=>{}
  refreshPageUI=async()=>{}
  showManualGuide=()=>{}
  userId='x';running=true;cfg.mode='single';cfg.mainCrop='tomato';cfg.actionGapMs=0
  scoped=true
  const tools=Object.values(batchRules).map(x=>x[0])
  const empty=slot=>({slot,empty:true,buff:true})
  const base=()=>({land:{key:'yellow_land',growthSpeedMultiplier:2,needsWater:true},
    player:{id:'x',land:'yellow_land',ownedToolKinds:tools,hasGoldenHoe:true,buffGolden:Array(12).fill(1),tools:{29:20},seeds:{tomato:50}},
    plots:Array.from({length:12},(_,i)=>empty(i))})
  boot={crops:[{id:'tomato',growMinutes:[30,30,5]}],shopItems:[{id:'29',growthMinutes:0}]}
  acceptFarm(base())
  handler=(path,b)=>{
    let f=structuredClone(farm)
    if(!b)return f
    assert.equal(path,'/FSfarm/api/farm/action')
    for(const i of b.slots??f.plots.map(p=>p.slot)){
      const p=f.plots[i]
      switch(b.action){
        case 'plant_all': Object.assign(p,{cropId:b.cropId,empty:false,stageIndex:0,canWater:true,canWeed:true,canFertilizeBase:true,remainRealMs:900000});break
        case 'water_all':p.canWater=false;break
        case 'weed_all':p.canWeed=false;break
        case 'fertilize_all':assert.equal(b.itemId,29);p.canFertilizeBase=false;break
        case 'harvest_all':f.plots[i]=empty(i);break
        case 'compost_all':assert(b.confirm);f.plots[i]=empty(i);break
        case 'clear_all':f.plots[i]=empty(i);break
        default:throw Error(b.action)
      }
    }
    return {farm:f}
  }
  const plan=await plannedActions()
  assert.equal(routes.length,0);assert.equal(plan.length,12)
  await tick(true)
  assert.deepEqual(routes.map(r=>r[1]?.action),['plant_all','water_all','weed_all','fertilize_all'])
  assert.equal(routes[0][1].slots.length,12)
  assert(!('slots' in routes[1][1]))
  assert.equal(await tick(),300000)
  assert.equal(routes.length,5)
  const p=farm.plots[0];p.remainRealMs=48000
  assert.equal(nextDelay(false,observedAt+10000),39500)
  assert.equal(nextDelay(true,observedAt),15000)
  p.remainRealMs=10
  assert.equal(nextDelay(false,observedAt),5000)
  const list=[0,1].map(slot=>({slot,action:'plant',extra:{cropId:'tomato'}}))
  acceptFarm(base())
  scoped=false
  assert.equal(nextBatch(list),null)
  scoped=true
  assert.deepEqual(nextBatch(list).slots,[0,1])
  farm.player.ownedToolKinds=[]
  assert.equal(nextBatch(list),null)
  acceptFarm(base())
  for(const p of farm.plots)Object.assign(p,{empty:false,canWater:true})
  assert.equal(nextBatch(list.map(r=>({...r,action:'water'}))),null)
  for(const [a,field] of [['clear','canClear'],['compost','canCompost'],['harvest','canHarvest']]){
    acceptFarm(base())
    for(const p of farm.plots)Object.assign(p,{empty:false,cropId:'tomato',stageIndex:3,buff:a!=='compost',[field]:true})
    const group=nextBatch(await plannedActions())
    assert.equal(group.body.action,a+'_all')
    assert.equal(group.slots.length,12)
  }
  merging=true;cfg.mode='gmax'
  assert.deepEqual(nextBatch(await plannedActions()).slots,[3,7,11])
  cfg.mode='collectMax'
  acceptFarm(base());farm.player.gigantamaxStatues=[];farm.player.statues=[]
  farm.player.seeds.wheat=12
  setupTeams()
  const before=JSON.stringify(teams)
  const req=await plannedActions()
  assert.equal(JSON.stringify(teams),before)
  assert.deepEqual(nextBatch(req).slots,GMAX_BLOCK)
  for(const p of farm.plots) Object.assign(p,{empty:false,cropId:'wheat',stageIndex:3,canHarvest:true,canFertilizeBase:true})
  farm.plots[5].gigantamaxNextFertilizerId=30
  farm.player.tools[30]=1
  const hint=await plannedActions()
  assert.equal(hint.length,1);assert.equal(hint[0].slot,5)
  assert.equal(nextBatch(hint),null)
  handler=()=>({status:429})
  assert.equal(await tick(),30000)
  assert.equal(await tick(),60000)
  assert(running)
  assert(!routes.some(r=>r[0].includes('recycle')))
  console.log('7 batch actions, 48 -> 4 requests, timing, scope, protected plots, backoff OK')
})()})();`)
