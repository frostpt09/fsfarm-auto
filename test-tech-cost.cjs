const fs=require('fs'),assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const code=fs.readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
cfg.mode='tech';cfg.modules.garden=cfg.modules.backyard=true;cfg.autoBuy=true;cfg.useGold=true
boot=require('./calculate.cjs')()
Object.assign(SEED_ITEM,boot.seeds)
for(const i of boot.shopItems){
 const quote={'28':[3,50,40],'29':[9,80,80],'30':[225,1020,330]}[i.id]
 if(quote) [i.price,i.effectiveGrowthMinutes,i.yieldPct]=quote
 if(i.category==='SEED') i.price=({'22':3,'23':3,'24':9,'25':3,'55':4,'56':5})[i.id]??15
}
const slots=Array.from({length:12},(_,i)=>i)
farm={land:boot.lands[0],plots:slots.map(slot=>({empty:true,slot})),player:{hasGoldenHoe:true,nextCompostMultiplier:3,buffGolden:slots.map(()=>0),seniority:11715,tools:{30:15},seeds:{}}}
{
 cfg.mode='recipeGrow';cfg.growCount=2
 assert(recipeGrowing()&&!researching()&&!recipeMode())
 const w={stations:[{recipeBook:{recipes:[
   {name:'炒白菜',recipeKey:'bigpot_stir_fried_cabbage',unlocked:false},
   {name:'伏特加',recipeKey:'special_potato_wheat_vodka',unlocked:false},
   {name:'番茄酱',recipeKey:'bigpot_ketchup',unlocked:true}
 ]}}]}
 farm.player.crops={potato:3,wheat:2}
 const plan=recipeCropPlan(w)
 assert.equal(plan.missing.get('potato'),15)
 assert.equal(plan.missing.get('cabbage'),20)
 assert.equal(plan.missing.size,2)
 assignTech(plan,true)
 assert(techSummary.includes('土豆')&&techSummary.includes('大白菜'))
 cfg.growDish='番茄酱'
 assert.deepEqual([...recipeCropPlan(w).missing],[['tomato',20]])
 cfg.mode='tech';delete farm.player.crops
}
for(const [id,gap] of [['potato',1],['potato',25],['potato',825],['cabbage',96],['cabbage',2341],['watermelon',1938],['grape',644]]){
 const p=techChoice(id,gap,slots)
 assert(p && p.totalCost<=1.05*p.minimum+.001)
 if(gap===1){assert.equal(p.fill,null);assert.equal(p.cost,15);assert.equal(p.slots.length,1)}
 if(gap===25){assert.equal(p.totalCost,18);assert.equal(p.fill,null)}
 if(gap===825){assert(p.fill);assert.equal(p.jobs.length,6);assert.equal(p.totalCost,162)}
 if(gap===2341){assert.equal(p.strategy,'max');assert.equal(p.slots.length,9)}
 if(gap===644)assert.equal(p.jobs.length,12)
 console.log(id,gap,p.strategy,p.slots.length,p.fill?.crop.name,p.fill?.seq,p.main.seq,p.yieldN,p.totalCost,p.minutes)
}
farm.player.tools[30]=0
assert.equal(techChoice('cabbage',2341,slots).strategy,'single')
farm.player.seniority=2000
assert.equal(techChoice('potato',825,slots),null)
farm.player.seeds.potato=1
assert.equal(techChoice('potato',825,slots).slots.length,1)
farm.player.seniority=11715
cfg.autoBuy=false
assert.equal(techChoice('cabbage',2341,slots),null)
cfg.autoBuy=true
const need={frontier:[{name:'土豆 · 种子批发渠道',gaps:[['potato',25]]}],missing:new Map([['potato',825]])}
farm.plots[0]={slot:0,cropId:'potato',harvestYield:24}
assert.equal(techGap(need,'potato'),1)
farm.plots[0]={slot:0,empty:true}
const groupCells=slots.slice(0,4).map(slot=>({slot,cropId:'potato',isGiant:true,giantRep:0,estimatedYield:20}))
farm.plots.splice(0,4,...groupCells)
assert.equal(techGap(need,'potato'),5,'合并作物只按代表格估产')
farm.plots=slots.map(slot=>({slot,empty:true}))
farm.player.seeds.potato=0
farm.player.seniority=2010;cfg.reserve=0
assert.equal(techTargets(need,false).length,0,'科技预算必须保留 2000')
farm.player.seniority=11715;cfg.reserve=2000
farm.player.seeds.potato=1
log=()=>{}
running=true
const stepNode=(id,name,cropKey,quantity,prereqIds=[])=>({id,name,prereqIds,costs:[{cropKey,quantity}]})
const branches={trees:[{cropKey:'land_transform',revision:1,nodes:[
  stepNode('side','其他','potato',10),
  {...stepNode('land','开花坛','potato',20),effects:[{name:'花坛土地',value:4}]},
  stepNode('garden','园艺','red_rose',100,['land'])
]}],unlockedNodeIds:[]}
const priorityPlan=techPlan(branches,boot.crops,{potato:10})
assert.equal(priorityPlan.route[0].body.nodeId,'land')
assert.equal(priorityPlan.ready.length,0)
assignTech(priorityPlan,true)
assert.equal(techJobs.size,0)
assert(techSummary.includes('土豆'))
assert.equal(techPlan(branches,boot.crops,{potato:30}).ready[0].body.nodeId,'land')
cfg.techFast=false
assert.equal(techPlan(branches,boot.crops,{potato:10}).ready[0].body.nodeId,'side')
cfg.techFast=true
const fast25=techChoice('potato',25,slots,false,{},{factor:1.5,width:2})
assert(fast25.totalCost<=27&&fast25.minutes<45.9)
const flower={cropId:'rose',ornamental:true,stageIndex:2,remainRealMs:600000,canFertilizeBase:true}
const bouquets={fast:true,missing:new Map([['rose',6]])}
farm.player.seeds.rose=1
farm.beds=[100,101].map(slot=>({slot,cropId:'rose',ornamentalKind:'bouquet',estimatedYield:3}))
assert.equal(flowerPlan(bouquets,'rose').slot,null)
farm.player.seeds.rose=0
assert.equal(flowerPlan(bouquets,'rose').slot,100)
assert.equal(flowerPlan(bouquets,'rose').covered,false)
bouquets.missing.set('rose',7)
assert.equal(flowerPlan(bouquets,'rose').slot,100)
farm.beds[0].ornamentalKind='seeds'
assert.equal(flowerPlan(bouquets,'rose').slot,null)
farm.beds=[]
boot.crops.push({id:'rose',ornamental:true,growMinutes:[10,30,60,60,120]})
assert.equal(flowerFertilizer(flower),'28')
assert.equal(flowerFertilizer({...flower,canHarvest:true}),null)
assert.equal(flowerFertilizer({...flower,stageIndex:3}),null)
shopItem('28').effectiveGrowthMinutes=60
assert.equal(flowerFertilizer(flower),null)
shopItem('28').effectiveGrowthMinutes=50
boot.crops.pop()
const routePlan=techPlan({trees:[{cropKey:'test',revision:1,nodes:[
 stepNode('other','普通科技','watermelon',1),
 stepNode('first','开垦','potato',200),
 stepNode('second','产量提升','grape',644,['first'])
]}],unlockedNodeIds:[]},boot.crops,{})
assert.deepEqual(routePlan.route.map(n=>n.body.nodeId),['first','second','other'])
assignTech(routePlan,true)
assert.equal(techJobs.size,0)
assignTech(routePlan)
const allocation=()=>[...techJobs.values()].map(j=>j.main.crop.id)
console.log('parallel',allocation())
assert.equal(techJobs.size,12)
assert.equal(allocation().filter(id=>id==='potato').length,2)
assert(allocation().includes('grape')&&allocation().includes('watermelon'))
const firstJob=techJobs.get(0)
techJobs.delete(5)
assignTech(routePlan)
assert.equal(techJobs.size,12)
assert.equal(techJobs.get(0),firstJob)
techJobs.clear()
farm.player.tools[30]=15
const mixed={frontier:[],missing:new Map([['cabbage',2341],['grape',644]])}
assignTech(mixed)
assert.equal(techTeam.slots.length,9)
assert.equal(techJobs.size,3)
assert([...techJobs.keys()].every(i=>!techTeam.slots.includes(i)))
assignTech(mixed)
assert.equal(techJobs.size,3)
techTeam=null;techJobs.clear();farm.player.tools[30]=0
farm.player.seniority=2003
assignTech({frontier:[],missing:new Map([['cabbage',1],['watermelon',1]])})
assert.equal(techJobs.size,1)
techJobs.clear();farm.player.seniority=11715
const plan={frontier:[],missing:new Map([['potato',825]])}
assignTech(plan,true)
assert(techSummary.includes('沤肥'))
assert.equal(techJobs.size,0)
farm.plots[0].buff=true
farm.plots[0].buffMultiplier=3
const prepared=techChoice('potato',25,slots)
assert.equal(prepared.cost,15)
assert.equal(prepared.fill,null)
assert.equal(prepared.yieldN,73)
farm.plots[0].buff=false
assignTech(plan)
assert.equal(techJobs.size,6)
const job=techJobs.get(0), history=[]
farm.player.seeds[job.fill.crop.id]=10
farm.player.seeds.potato=10
farm.player.tools[28]=10
act=async(slot,action,args={})=>{
 history.push([action,args.cropId||args.itemId])
 const p=farm.plots[slot]
 if(action==='plant')Object.assign(p,{empty:false,cropId:args.cropId})
 if(action==='compost')farm.plots[slot]={slot,empty:true,buff:true}
 if(action==='harvest')farm.plots[slot]={slot,empty:true}
 return true
}
return (async()=>{
 const step=async v=>{Object.assign(farm.plots[0],v);await techPlot(farm.plots[0],plan,false)}
 await step({})
 await step({canCompost:true})
 await step({})
 await step({canFertilizeBase:true,stageIndex:2})
 await step({canHarvest:true})
 assert.deepEqual(history.map(x=>x[0]),['plant','compost','plant','fertilize','harvest'])
 assert.equal(history[2][1],'potato')
 assert(!techJobs.has(0))
 console.log('Budget, stock, gap, compost and production cycle OK')
})()
})();`)
