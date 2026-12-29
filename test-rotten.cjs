const fs=require('node:fs'),assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const code=fs.readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
 running=true
 const calls=[]
 act=async(slot,action)=>{calls.push([slot,action]);return true}
 const t={slot:0,cropId:'tomato',mutated:true,mutationPropName:'烂番茄',canCompost:true,canHarvest:true,stageIndex:3}
 farm={plots:[t],player:{seeds:{tomato:1}}}
 boot={crops:[{id:'tomato',harvestAmount:3}],shopItems:[]}
 const plan={frontier:[],missing:new Map([['tomato',1]])}
 cfg.mode='tech'
 techJobs.set(0,{main:{crop:{id:'tomato'}},yieldN:30})
 assert.equal(techGap(plan,'tomato'),1)
 assert.equal(techTargets(plan,false).length,1)
 await techPlot(t,plan,false)
 assert.equal(techJobs.size,0)
 await finishOldCrops()
 await prepare(t,{id:'tomato'})
 await sidePlot(t)
 for(const mode of ['hourly','profit','single','gmax']){
   cfg.mode=mode
   await handlePlot(t,'center')
 }
 assert.deepEqual(calls,Array.from({length:8},()=>[0,'harvest']))
 calls.length=0
 cfg.mode='tech'
  for(const changes of [{potatoMine:true},{locked:true},{blocked:true},
    {isGiant:true,giantRep:1},{canHarvest:false},{canHarvest:false,canCompost:true}])
    await techPlot({...t,...changes},plan,false)
  assert.deepEqual(calls,[])
  // 非烂番茄的成熟变异作物也要收割腾地，不能一直在科技模式里占着格子。
  await techPlot({...t,mutationPropName:'冰西瓜',cropId:'watermelon'},plan,false)
  assert.deepEqual(calls,[[0,'harvest']])
  calls.length=0
  await techPlot({...t,canHarvest:false,canClear:true,blocked:false},plan,false)
  assert.deepEqual(calls,[[0,'clear']])
  calls.length=0
  await techPlot({...t,canHarvest:false,canWater:true},plan,false)
 await techPlot({...t,blocked:true,canClear:true},plan,false)
 await techPlot({...t,isGiant:true,giantRep:0},plan,false)
 await techPlot({...t,mutationPropName:'变异道具'},plan,false)
 assert.deepEqual(calls,[[0,'water'],[0,'clear'],[0,'harvest'],[0,'harvest']])
 calls.length=0
 assert(!rottenTomato({...t,mutated:false}))
 assert(!rottenTomato({...t,cropId:'lemon',mutationPropName:''}))
 accountCycles([t],[{empty:true}])
 assert.equal(resumeAt[0],0)
 console.log('Rotten tomato: technology, rotation, teams, maturity, giant and mine guards OK')
})()})();`)
