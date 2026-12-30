const assert=require('node:assert/strict')
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
const store=new Map(),localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
return (async()=>{
  running=true;userId='A';log=()=>{};cfg.autoBuy=true;cfg.actionGapMs=0;cfg.reserve=2000
  cfg.mode='recipeGrow';cfg.modules={field:true,workshop:true,garden:true,fishing:true,animals:true}
  Object.assign(extra,{deploy:true,cages:true,flower:'向日葵'})
  const sun={id:'sun',name:'向日葵',costKey:'sunflower',ornamental:true}
  boot={crops:[sun,{id:'upland_rice'},{id:'cabbage'}],shopItems:[
    {id:'s',category:'SEED',enabled:true,cropId:'sun',price:10},
    {id:'c',toolKind:'FISH_CAGE',enabled:true,price:25}]}
  SEED_ITEM.sun='s'
  const player={seeds:{sun:0},crops:{},seniority:3000}
  const empty=slot=>({slot,empty:true})
  farm={player,beds:[empty(100),{slot:104,cropId:'sun',ornamentalKind:'seeds',canHarvest:true}],plots:[]}
  const posts=[]
  api=async(path,b)=>{posts.push(b.quantity);return {}}
  loadFarm=async()=>{throw Object.assign(Error('refresh'),{status:400})}
  await assert.rejects(buy('s',4),/refresh/)
  assert.deepEqual(posts,[4])
  loadFarm=async()=>{}
  let reject=true
  api=async(path,b)=>{
    posts.push(b.quantity)
    if(reject){reject=false;throw Object.assign(Error('limit'),{status:400})}
    return {}
  }
  assert(await buy('s',4))
  assert.deepEqual(posts,[4,4,2])
  for(const mode of ['tech','recipeGrow']){
    cfg.mode=mode
    assert(await buy('c',1,'cage'))
    cfg.modules.fishing=false
    assert.equal(await buy('c',1,'cage'),false)
    cfg.modules.fishing=true
  }
  receipt('chicken',{expected:1,confirmed:true})
  userId='B';restoreReceipts();assert(!receipts.has('chicken'))
  userId='A';restoreReceipts();assert(receipts.has('chicken'))
  const now=Date.now()
  receipt('food:1',{expected:3,confirmed:true,at:now-601000})
  const w={materialInventory:[]}
  checkIngredients(w,new Map(),true)
  assert(receipts.has('food:1'))
  checkIngredients(w,new Map(),true)
  assert(receipts.has('food:1'))
  receipts.get('food:1').checked-=61000
  checkIngredients(w,new Map(),true)
  assert(!receipts.has('food:1'))
  const fixed=()=>bedOrders({flower:'向日葵'},farm.beds.filter(p=>p.slot<104)).map(o=>o[1])
  assert.equal(fixed()[0].key,'s')
  cfg.modules.backyard=true
  assert.deepEqual(fixed(),[])
  farm.beds=[empty(100),empty(101),empty(102),{...empty(103),buff:true}]
  const oil=[{cropKey:'seed:sunflower',quantity:10}]
  const materials=n=>({materialInventory:[{productKey:'seed:sunflower',quantity:n,usableAsInput:true}]})
  player.seeds.sun=10
  assert(!safeFlowerInputs(oil,materials(11)))
  player.seeds.sun=11
  assert(!safeFlowerInputs(oil,materials(10)))
  Object.assign(player.seeds,{sun:4,upland_rice:1,cabbage:1})
  assert.deepEqual(fixed().map(b=>b.cropId),['sun','upland_rice','cabbage','sun'])
  farm.beds=[empty(100),empty(101)]
  player.seeds.sun=1
  const actions=[]
  act=async(slot,action,args)=>{
    assert(!('flowerId' in args))
    actions.push([slot,action,args])
    const p=farm.beds.find(b=>b.slot===slot)
    if(action==='plant'){
      assert(player.seeds[args.cropId]-->0)
      Object.assign(p,{empty:false,cropId:args.cropId,plantedAt:123})
    }else if(action==='compost')Object.assign(p,{empty:true,buff:true,canCompost:false})
    return true
  }
  await runBed(fixed()[0])
  assert.equal(reservedSeeds('sun'),1)
  assert.deepEqual(fixed(),[])
  bedPrep.clear();restorePrep()
  Object.assign(farm.beds[0],{canCompost:true,canHarvest:true})
  assert.equal(fixed()[0].tier,'normal')
  player.hasGoldenHoe=true
  await runBed(fixed()[0])
  assert.equal(reservedSeeds('sun'),1)
  bedPrep.clear();restorePrep()
  assert.equal(reservedSeeds('sun'),1)
  assert.equal(fixed()[0].slot,100)
  await runBed(fixed()[0])
  assert.deepEqual(actions,[[100,'plant',{cropId:'upland_rice'}],[100,'compost',{tier:'gold'}],[100,'plant',{cropId:'sun'}]])
  assert.equal(reservedSeeds('sun'),0)
  assert.equal(prepAction({slot:101,cropId:'cabbage',canCompost:true}),null)
  extra.flower=''
  cfg.mode='tech'
  farm.beds=[empty(104)]
  player.seeds.sun=1
  const plan={missing:new Map([['sun',3]]),frontier:[]}
  await techPlot(farm.beds[0],plan,true)
  assert.equal(actions.at(-1)[2].cropId,'cabbage')
  Object.assign(farm.beds[0],{canCompost:true,canHarvest:true})
  await techPlot(farm.beds[0],plan,true)
  assert.equal(actions.at(-1)[1],'compost')
  await techPlot(farm.beds[0],plan,true)
  assert.equal(actions.at(-1)[2].cropId,'sun')
  cfg.mode='recipeGrow'
  extra.flower=extra.yardFlower='向日葵'
  farm.beds=Array.from({length:8},(_,i)=>empty(100+i))
  const sowForOil=(seedNeed=10)=>bedOrders({flower:'向日葵',seedNeed}).map(o=>o[1])
  player.seeds.sun=9
  assert.equal(sowForOil().length,2,'九粒种子，净增两粒后可榨油并留种')
  player.seeds.sun=19
  assert.equal(sowForOil(20).length,2)
  player.seeds.sun=10
  assert.equal(sowForOil().length,1)
  player.seeds.sun=9
  player.seeds.upland_rice=8
  assert.deepEqual(sowForOil(),[{slot:100,action:'plant',cropId:'upland_rice',flowerId:'sun'}])
  await runBed(sowForOil()[0])
  assert.deepEqual(sowForOil(),[])
  Object.assign(farm.beds[0],{canCompost:true,canHarvest:true})
  await runBed(sowForOil()[0])
  assert.deepEqual(sowForOil(),[{slot:100,action:'plant',cropId:'sun'}])
  await runBed(sowForOil()[0])
  assert.equal(player.seeds.sun,8)
  Object.assign(farm.beds[0],{canHarvest:true,ornamentalKind:'bouquet',estimatedYield:1,ornamentalSeedYield:6})
  assert.deepEqual(sowForOil(),[])
  assert.equal(sunflowerBudget('sun',10).future,6)
  cfg.sunflowerSeedsOnly=true
  player.seeds.sun=30
  assert(!fixed().some(b=>b.action==='harvest'))
  farm.beds[0].ornamentalKind='seeds'
  assert(fixed().some(b=>b.action==='harvest'))
  assert.equal(resolveRecipeInputKey('向日葵籽'),'seed:sunflower')
  assert.equal(resolveRecipeInputKey('向日葵'),'sunflower')
  console.log('Purchase isolation, inventory reconciliation and bed rotation OK')
})()})();`)
