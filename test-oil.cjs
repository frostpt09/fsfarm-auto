const assert=require('node:assert/strict')
const fs=require('fs')
const code=fs.readFileSync('FS农场自动化.user.js','utf8')
const localStorage={getItem:()=>null,setItem(){}}
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
  running=true;cfg.autoBuy=cfg.discover=cfg.sunflowerSeedsOnly=true
  cfg.mode='recipeGrow';cfg.reserve=2000;cfg.actionGapMs=0
  cfg.modules={field:true,workshop:true,garden:true,backyard:true}
  const id='crop_15',name='向日葵'
  extra.flower=extra.yardFlower=name
  const sun={id,name,costKey:'sunflower',ornamental:true}
  boot={crops:[sun],shopItems:[{id:'137',category:'SEED',name:name+'种子',price:15,enabled:true,cropId:id}]}
  SEED_ITEM[id]='137'
  const beds=Array.from({length:8},(_,i)=>i%4<2?
    {slot:100+i,empty:true,buff:true,buffMultiplier:3}:
    {slot:100+i,cropId:id,ornamental:true,ornamentalKind:'bouquet',canHarvest:true,estimatedYield:2})
  const seeds={[id]:0}
  farm={beds,plots:[],player:{seeds,crops:{},seniority:4617}}
  const oil={id:49,recipeKey:'machine_rapeseed_oil',name:'菜籽油',ingredients:[{cropKey:'seed:sunflower',quantity:10}],
    outputs:[{productKey:'rapeseed_oil',productName:'菜籽油',quantity:1,probabilityPct:100}]}
  const dish={recipeKey:'test_oil',name:'待解锁',unlocked:false,ingredients:[{cropKey:'rapeseed_oil',quantity:2}]}
  const w={stations:[{stationKey:'big_pot',unlocked:true,recipeBook:{recipes:[dish]}},
    {stationKey:'universal_machine',unlocked:true,discoveredRecipes:[oil]}],workers:{free:6},jobs:[],materialInventory:[]}
  log=()=>{};loadFarm=async()=>{}
  const trace=[]
  api=async(path,b)=>{
    if(!b)return w
    if(path.endsWith('/buy')){
      assert.equal(b.itemId,'137');assert.equal(b.quantity,1)
      trace.push('buy');seeds[id]++;farm.player.seniority-=15
    }else if(path.endsWith('/batch/start')){
      assert.equal(b.items[0].recipeId,49)
      trace.push('oil');seeds[id]-=10
      w.jobs.push({stationKey:'universal_machine',status:'running',id:w.jobs.length+1,recipeId:49})
    }else if(path.endsWith('/claim')){
      w.jobs=w.jobs.filter(j=>j.id!==b.jobId)
      trace.push('claim')
      w.materialInventory.push({productKey:'rapeseed_oil',usableAsInput:true,quantity:1})
    }else if(path.endsWith('/workshop/start')){
      assert.deepEqual(b.inputs,[{cropKey:'rapeseed_oil',quantity:2}])
      trace.push('trial')
      w.jobs.push({id:99,stationKey:'big_pot',status:'running'})
      return {jobId:99}
    }else throw Error(path)
    return {}
  }
  act=async(slot,action,args)=>{
    const p=beds.find(x=>x.slot===slot)
    trace.push(action)
    if(action==='plant'){
      assert.equal(args.cropId,id);assert(p.empty&&seeds[id]>0)
      if(trace.length===2)assert(p.buff)
      seeds[id]--
      Object.assign(p,{empty:false,cropId:id,ornamental:true,estimatedYield:3})
    }else{
      assert.equal(action,'harvest');assert.equal(p.ornamentalKind,'seeds')
      seeds[id]+=2*p.estimatedYield
      Object.assign(p,{empty:true,buff:false,canHarvest:false,cropId:null})
    }
    return true
  }
  const cycle=async()=>{nextExtra=0;await runExtras()}
  assert.equal(productionPlan(w).seedNeeds.get(id),20)
  cfg.autoBuy=false;await cycle();assert.deepEqual(trace,[])
  cfg.autoBuy=true;farm.player.seniority=2014;await cycle();assert.deepEqual(trace,[])
  farm.player.seniority=4617
  extra.flower=extra.yardFlower=''
  assert.equal(techTargets(productionPlan(w),true)[0].id,id)
  extra.flower=extra.yardFlower=name
  await cycle();await cycle()
  assert.deepEqual(trace,['buy','plant'])
  for(const p of beds)if(!p.empty)Object.assign(p,{ornamentalKind:'seeds',canHarvest:true})
  await cycle();await cycle()
  assert.equal(trace.filter(t=>t==='oil').length,2)
  assert.equal(trace.filter(t=>t==='buy').length,1)
  for(const j of w.jobs)j.status='ready'
  await cycle();await cycle()
  assert.equal(trace.filter(t=>t==='claim').length,2)
  await runRecipes()
  assert.equal(trace.at(-1),'trial')
  console.log('Oil discovery: 0 seeds + 16 pending → one x3 bed → two oil orders → claim → trial OK')
})()})();`)
