const assert=require('node:assert/strict')
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
const storage=new Map()
const localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
return (async()=>{
  cfg.modules.workshop=cfg.discover=running=true
  cfg.mode='recipeGrow';cfg.growDish='过期的旧菜名';cfg.actionGapMs=0
  boot=require('./calculate.cjs')()
  Object.assign(SEED_ITEM,boot.seeds)
  boot.shopItems.push({id:'88',name:'生猪排',category:'FARM_FOOD'})
  const plots=Array.from({length:12},(_,slot)=>({slot,empty:true}))
  farm={land:boot.lands[0],plots,player:{seeds:{wheat:12},tools:{},crops:{},seniority:2000}}
  const flour={id:42,name:'粗制面粉',ingredients:[{cropKey:'wheat',quantity:10}],
    outputs:[{productKey:'crude_flour',quantity:3,probabilityPct:100}]}
  const bun={recipeKey:'bigpot_fresh_meat_bun',name:'鲜肉包子',unlocked:false}
  const w={workers:{free:1},jobs:[],stations:[
    {stationKey:'big_pot',unlocked:true,recipeBook:{recipes:[bun]}},
    {stationKey:'universal_machine',unlocked:true,discoveredRecipes:[flour]}],
    materialInventory:[{productKey:'food:88',quantity:4,usableAsInput:true}]}
  const planted=[],posted=[]
  const box={}
  panel={querySelector:()=>box}
  log=()=>{};loadFarm=async()=>farm
  api=async(path,body)=>{
    if(!body)return w
    posted.push(body)
    w.jobs=[{id:123,stationKey:body.stationKey,status:'running',inputs:body.inputs}]
    return {jobId:123}
  }
  act=async(slot,action,args)=>{
    assert.equal(action,'plant')
    planted.push(args.cropId);plots[slot]={slot,empty:false,cropId:args.cropId}
    stats.actions++;return true
  }
  await runRecipes()
  assert.equal(posted.length,0)
  const plan=recipeCropPlan(w)
  assert.equal(plan.missing.get('wheat'),20)
  assert.match(plan.summary,/补齐配方/)
  await growMaterials(plan,w)
  assert(planted.length>0&&planted.every(x=>x==='wheat'))
  farm.player.crops.wheat=20
  assert.equal(workshopOrders(w,activeExtras())[0][1].items[0].recipeId,42)
  w.materialInventory.push({productKey:'crude_flour',quantity:6,usableAsInput:true})
  assert.deepEqual(workshopOrders(w,activeExtras()),[])
  recipeNextAt=0
  await runRecipes()
  assert.equal(posted.length,1)
  assert.equal(posted[0].stationKey,'big_pot')
  w.materialInventory=[]
  assert.equal(recipeCropPlan(w).missing.size,0)
  resetRecipeCollector()
  w.jobs=[]
  w.stations=[{stationKey:'universal_machine',unlocked:true,recipeBook:{recipes:[
    {recipeKey:'machine_rapeseed_oil',name:'菜籽油',unlocked:false}]}}]
  boot.crops=boot.crops.filter(c=>c.name!=='向日葵')
  boot.shopItems=boot.shopItems.filter(i=>i.name!=='向日葵种子')
  boot.crops.push({id:'sun',costKey:'sunflower',name:'向日葵',ornamental:true})
  boot.shopItems.push({id:'137',category:'SEED',name:'向日葵种子',cropId:'sun'})
  farm.player.seeds.sun=10
  assert.equal(recipeCropPlan(w).seedNeeds.get('sun'),10)
  await runRecipes()
  assert.equal(posted.length,1,'不应试做并耗尽最后十粒向日葵种子')
  farm.player.seeds.sun=11
  recipeNextAt=0
  await runRecipes()
  assert.equal(posted.length,2)
  assert.deepEqual(posted[1].inputs,[{cropKey:'seed:sunflower',quantity:10}])
  console.log('Discovery: missing wheat → planting → flour → trial OK')
})()})();`)
