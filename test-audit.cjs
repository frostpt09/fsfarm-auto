const assert=require('node:assert/strict')
const localStorage={getItem:()=>null,setItem(){}}
const code=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
  log=()=>{}
  const t={day:0,week:0,configured:true}
  assert.equal(expectedTax(t,[0,6000,3000],3,0),farmTax(0,0,9000))
  assert.equal(expectedTax(t,[1,6000,3000],3,0),farmTax(0,0,18000))
  assert.ok(Number.isFinite(expectedTax(t,[.75,6000,3000],2,0)))
  console.log('Tax endpoint probabilities OK')

  boot={crops:[...COLLECTIBLE_SPECIES,'sunflower'].map(id=>({id})),shopItems:[]}
  farm={player:{statues:[],gigantamaxStatues:[]}}
  assert.deepEqual(collectibleSpecies(),COLLECTIBLE_SPECIES)
  assert(!collectibleSpecies().includes('sunflower'))
  boot.crops=boot.crops.slice(0,6)
  assert.deepEqual(collectibleSpecies(),COLLECTIBLE_SPECIES.slice(0,6))
  console.log('Collectible species excludes non-statue crops OK')

  assert.notEqual(orderKey(['workshop/dismantle-fish',{fishId:1}]),orderKey(['workshop/dismantle-fish',{fishId:2}]))
  assert.notEqual(orderKey(['workshop/dismantle-animal',{bagId:1}]),orderKey(['workshop/dismantle-animal',{bagId:2}]))
  assert.notEqual(orderKey(['backyard/action',{action:'trough_deposit',key:'wheat'}]),orderKey(['backyard/action',{action:'trough_deposit',key:'cabbage'}]))
  console.log('Task keys distinguish individual fish, animals and feed OK')

  cfg.mode='tech';cfg.idleSec=300;cfg.tickMs=15000;extra.eggs=true;nextExtra=0;plannedAt=0
  farm={plots:[]};observedAt=Date.now()
  assert.equal(nextDelay(false),60000)
  extra.eggs=false
  console.log('Technology mode does not poll paused extras every 5s OK')

  const calls=[]
  running=true
  act=async(slot,action)=>{calls.push([slot,action]);return true}
  farm={plots:[
    {slot:0,empty:false,cropId:'watermelon',mutated:true,mutationPropName:'冰西瓜',canHarvest:true},
    {slot:1,empty:false,cropId:'wheat',blocked:true,canClear:true,canHarvest:false},
    {slot:2,empty:true},
  ]}
  await finishOldCrops()
  assert.deepEqual(calls,[[0,'harvest'],[1,'clear']])
  farm={plots:[
    {slot:0,empty:true},
    {slot:1,empty:false,blocked:true,canClear:false},
    {slot:2,empty:false,potatoMine:true},
  ]}
  assert.equal(waitingForLand(),false)
  farm.plots.push({slot:3,empty:false,cropId:'wheat'})
  assert.equal(waitingForLand(),true)
  console.log('Plan switch clears/harvests blockers without waiting forever OK')

  const recipe={name:'合锅测试',ingredients:[{cropKey:'cabbage',quantity:4}]}
  const station=(stationKey)=>({stationKey,unlocked:true,discoveredRecipes:[recipe]})
  boot={crops:[{id:'a',costKey:'cabbage',name:'大白菜'}],shopItems:[]}
  farm={player:{crops:{a:2}}}
  let w={workers:{free:1},stations:[station('brew')],jobs:[],materialInventory:[{usableAsInput:true,productKey:'cabbage',quantity:2}]}
  let orders=workshopOrders(w,{recipe:recipe.name})
  assert.equal(orders.length,1)
  assert.equal(orders[0][1].stationKey,'brew')
  w={workers:{free:1},stations:[station('brew'),station('grill')],jobs:[],
    continuousByStation:{brew:{active:true}},continuous:{active:true,stationKey:'brew'},
    materialInventory:[{usableAsInput:true,productKey:'cabbage',quantity:4}]}
  orders=workshopOrders(w,{recipe:recipe.name})
  assert.equal(orders.length,0,'同名配方必须指定工作站')
  assert.equal(workshopOrders(w,{recipe:'craft:brew:合锅测试'}).length,0,'连续加工中的工作站不能抢单')
  orders=workshopOrders(w,{recipe:'craft:grill:合锅测试'})
  assert.equal(orders.length,1)
  assert.equal(orders[0][1].stationKey,'grill')
  w={workers:{free:0},stations:[],animalBag:[{id:5,speciesName:'猪',stageLabel:'成年',meatYield:3}]}
  orders=workshopOrders(w,{meat:true})
  assert.equal(orders.length,1)
  assert.equal(orders[0][1].bagId,5)
  console.log('Workshop stock sum, per-station continuous chain and pig shape OK')

  farm=null
  const lockedSeed={id:'60',category:'SEED',enabled:true,cropId:'rose',landLocked:false,techLocked:true,price:10}
  const lockedCropSeed={id:'62',category:'SEED',enabled:true,cropId:'lockedcrop',landLocked:false,techLocked:true,price:1}
  const openSeed={id:'61',category:'SEED',enabled:true,cropId:'wheat',landLocked:false,techLocked:false,price:3}
  api=async(path)=>{assert.equal(path,'/FSfarm/api/bootstrap');return {currentUserId:'u',
    shopItems:[lockedSeed,lockedCropSeed,openSeed],crops:[{id:'rose',ornamental:true},{id:'wheat'},{id:'potato'},{id:'lockedcrop'}]}}
  await loadBoot()
  assert.equal(SEED_ITEM.rose,'60')
  assert.equal(SEED_ITEM.wheat,'61')
  assert.deepEqual(species,['wheat','potato'])
  assert.equal(fillerCrop(),'wheat')
  running=true;cfg.autoBuy=true;cfg.mode='hourly'
  assert.equal(await buy('60',1),false)
  assert.equal(await buy('62',1),false)
  console.log('Tech-locked seeds stay mapped but are excluded from buying and filler planning OK')

  cfg.actionGapMs=0;cfg.autoBuy=true;cfg.mode='hourly';running=true
  const shitFarm={land:{key:'yellow_land'},player:{id:'u',land:'yellow_land',seniority:2000,chickenShit:4,
    tools:{},seeds:{},crops:{},ownedToolKinds:[]},plots:Array.from({length:12},(_,slot)=>({slot,empty:true}))}
  const shitItem={id:'70',name:'鸡屎肥',category:'FARM_TOOL',toolKind:'FERTILIZER',enabled:true,price:10,jishiPrice:2,stock:100}
  boot={crops:[],shopItems:[shitItem]}
  let bought=null
  api=async(path,body)=>{
    if(path.endsWith('/shop/buy')){bought=body;return {message:'OK',farm:structuredClone(shitFarm)}}
    if(path.includes('/farm?'))return structuredClone(shitFarm)
    throw Error(path)
  }
  activeLand=null
  farm=structuredClone(shitFarm)
  assert.equal(await buy('70',5),true)
  assert.equal(bought.quantity,2)
  assert.equal(typeof bought.requestId,'string')
  assert(bought.requestId.length>10)
  assert.equal(bought.checkOnly,false)
  console.log('Purchase affordability combines chicken shit and seniority OK')

  cfg.mode='tech';cfg.autoBuy=true;cfg.useGold=true
  boot=require('./calculate.cjs')()
  Object.assign(SEED_ITEM,boot.seeds)
  for(const i of boot.shopItems){
    const quote={'28':[3,50,40],'29':[9,80,80],'30':[225,1020,330]}[i.id]
    if(quote) [i.price,i.effectiveGrowthMinutes,i.yieldPct]=quote
    if(i.category==='SEED') i.price=({'22':3,'23':3,'24':9,'25':3,'55':4,'56':5})[i.id]??15
  }
  const slots=Array.from({length:12},(_,i)=>i)
  farm={land:boot.lands[0],plots:slots.map(slot=>({slot,empty:true})),
    player:{hasGoldenHoe:true,nextCompostMultiplier:3,buffGolden:slots.map(()=>0),seniority:11715,tools:{30:15},seeds:{}}}
  let found=null
  for(const gap of [2500,3000,4000,5000,6000,8000,10000]){
    const p=techChoice('cabbage',gap,slots)
    if(p && p.strategy==='max' && p.gap>Math.max(p.yieldOutcomes[1],p.yieldOutcomes[2])){
      found={gap,p};break
    }
  }
  assert(found, 'expected a max plan whose remaining gap matters')
  assert(found.p.totalCost>found.p.cost+1e-6)
  console.log('Technology DP residual gap uses yields, not currency OK')

  cfg.mode='hourly';cfg.useGold=true
  boot={crops:[{id:'wheat'}],shopItems:[]}
  farm={player:{hasGoldenHoe:true,buffGolden:Array(12).fill(1)}}
  selected={strategy:'gold',main:{crop:{id:'wheat'}}}
  setupTeams()
  assert.equal(kind,'gold')
  assert.equal(reserveForCenter(ITEM.normal,0),0)
  assert.equal(reserveForCenter(ITEM.normal,1),2)
  assert.equal(reserveForCenter(ITEM.gold,1),0)
  teams[0].drain=true
  assert.equal(reserveForCenter(ITEM.normal,1),1)
  console.log('Gold teams reserve fertilizer for every active trigger OK')
})()})();`)
