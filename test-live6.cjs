const assert=require('node:assert/strict')
const localStorage={getItem:()=>null,setItem(){}}
let fetch
const code=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
  log=()=>{}
  const strawberryTree={trees:[{cropKey:'strawberry',revision:5,nodes:[
    {id:'one',name:'草莓 · 种子批发渠道',prereqIds:[],costs:[{cropKey:'strawberry',quantity:25}]},
    {id:'two',name:'草莓 · 产量提升指南 Ⅰ',prereqIds:['one'],costs:[{cropKey:'strawberry',quantity:50}]}
  ]}],unlockedNodeIds:[]}
  const strawberryCrop={id:'strawberry',costKey:'strawberry',name:'草莓',growMinutes:[30,60,120],harvestAmount:3}
  let scan=techPlan(strawberryTree,[strawberryCrop],{strawberry:20})
  assert.equal(scan.total,2)
  assert.equal(scan.missing.get('strawberry'),55)
  assert.deepEqual(scan.frontier[0].gaps,[['strawberry',5]])
  strawberryTree.unlockedNodeIds.push('strawberry:one')
  scan=techPlan(strawberryTree,[strawberryCrop],{strawberry:20})
  assert.equal(scan.ready.length,0)
  assert.deepEqual(scan.frontier[0].gaps,[['strawberry',30]])
  strawberryTree.unlockedNodeIds.push('strawberry:two')
  assert.equal(techPlan(strawberryTree,[strawberryCrop],{}).left.length,0)
  console.log('Strawberry technology tree nodes, prerequisites and gaps OK')

  cfg.actionGapMs=0;cfg.autoClaimAid=true;running=true;userId='u'
  const empty=slot=>({slot,empty:true})
  const state={land:{key:'yellow_land',growthSpeedMultiplier:2,harvestMultiplier:1.25},
    player:{id:'u',land:'yellow_land',seniority:1000,farmAidBalance:0,crops:{},seeds:{},tools:{}},
    plots:Array.from({length:12},(_,slot)=>empty(slot)),
    farmAid:{enabled:true,claimedToday:false,amount:2500},
    tax:{configured:true,day:0,week:0,dayRate:0,weekRate:0},
    vatTax:{configured:true,day:0,week:0,dayRate:0,weekRate:0}}
  let claimPosts=0
  let forceAidError=false
  fetch=async(path,init={})=>{
    if(path==='/FSfarm/api/farm/aid/claim'&&init.method==='POST'){
      claimPosts++
      if(forceAidError||state.farmAid.claimedToday) return {ok:false,status:400,json:async()=>({ok:false,error:'今日已领取'})}
      state.farmAid.claimedToday=true
      state.player.farmAidBalance=2500
      state.player.seniority+=2500
      return {ok:true,status:200,json:async()=>({ok:true,message:'领取成功',amount:2500})}
    }
    if(path.startsWith('/FSfarm/api/farm?')) return {ok:true,status:200,json:async()=>structuredClone(state)}
    throw Error('unexpected '+path)
  }
  farm=structuredClone(state);activeLand=null
  assert.equal(await claimFarmAid(),true)
  assert.equal(claimPosts,1)
  assert.equal(farm.farmAid.claimedToday,true)
  assert.equal(farm.player.farmAidBalance,2500)
  assert.equal(await claimFarmAid(),false)
  assert.equal(claimPosts,1)
  state.farmAid.claimedToday=false
  farm.farmAid.claimedToday=false
  forceAidError=true
  assert.equal(await claimFarmAid(),false)
  assert.equal(claimPosts,2)
  assert.equal(await claimFarmAid(),false)
  assert.equal(claimPosts,2)
  console.log('Farm aid claim once, sync and business-error guard OK')

  const seen=[]
  fetch=async(path,init={})=>{
    seen.push([path,init.body?JSON.parse(init.body):null])
    return {ok:true,status:200,json:async()=>({ok:true})}
  }
  await api('/FSfarm/api/farm/aid/claim',{})
  await api('/FSfarm/api/workshop/batch/start',{stationKey:'machine',mode:'custom',items:[{recipeId:1,count:1}],continuous:false})
  assert.deepEqual(seen.map(x=>x[0]),['/FSfarm/api/farm/aid/claim','/FSfarm/api/workshop/batch/start'])
  assert.equal(seen[1][1].items[0].recipeId,1)
  pendingAction=null
  console.log('New farm aid and workshop batch routes are allowed OK')

  boot={crops:[{id:'wheat',name:'小麦'},{id:'tomato',name:'番茄'},{id:'rose',name:'玫瑰',ornamental:true}],shopItems:[
    {category:'FARM_RECYCLE',enabled:true,costText:'小麦 ×10',rewardSeniority:15},
    {category:'FARM_RECYCLE',enabled:true,costText:'番茄 ×10',rewardSeniority:30}]}
  const post=over=>Object.assign({waiting:false,full:false,stage:0,maxStage:5,inputPerStage:500,cropFruits:[
    {key:'wheat',name:'小麦',quantity:1000,cropId:22},
    {key:'tomato',name:'番茄',quantity:300,cropId:24},
    {key:'rose',name:'玫瑰',quantity:900,cropId:60}]},over)
  assert.deepEqual(compostOrders(post(),{compostInput:true,compostCrops:'小麦',compostKeep:100}),
    [['farm/action',{action:'compost_input',items:[{cropId:22,quantity:500}]}]])
  assert.deepEqual(compostOrders(post(),{compostInput:true,compostCrops:'auto'}),
    [['farm/action',{action:'compost_input',items:[{cropId:22,quantity:500}]}]])
  assert.deepEqual(compostOrders(post({cropFruits:[
    {key:'wheat',name:'小麦',quantity:400,cropId:22},{key:'tomato',name:'番茄',quantity:300,cropId:24}]}),
    {compostInput:true,compostCrops:'小麦,番茄',compostKeep:100}),
    [['farm/action',{action:'compost_input',items:[{cropId:22,quantity:300},{cropId:24,quantity:200}]}]])
  assert.deepEqual(compostOrders(post({cropFruits:[
    {key:'wheat',name:'小麦',quantity:300,cropId:22},{key:'tomato',name:'番茄',quantity:300,cropId:24}]}),
    {compostInput:true,compostCrops:'小麦,番茄',compostKeep:100}),[])
  assert.deepEqual(compostOrders(post(),{compostInput:true,compostCrops:'',compostKeep:100}),[])
  assert.deepEqual(compostOrders(post({waiting:true}),{compostInput:true,compostCrops:'小麦',compostKeep:100}),[])
  assert.deepEqual(compostOrders(post({full:true}),{compostPour:true}),[['farm/action',{action:'compost_fertilize'}]])
  assert.deepEqual(compostOrders(post({full:true}),{compostPour:false}),[])
  assert.deepEqual(compostOrders(post({full:true,freeSuperSteals:0,maxFreeSuperSteals:3}),{compostEat:true}),
    [['farm/action',{action:'compost_eat'}]])
  assert.deepEqual(compostOrders(post({full:true,freeSuperSteals:3,maxFreeSuperSteals:3}),{compostEat:true}),[])
  assert.deepEqual(compostOrders(post({full:true}),{compostPour:true,compostEat:true}),
    [['farm/action',{action:'compost_fertilize'}]])
  console.log('Compost exact input, auto selection, keep reserve and pour guard OK')

  extra.compostInput=true;extra.compostCrops='小麦';extra.compostKeep='100';extra.compostPour=false
  nextExtra=0;cfg.actionGapMs=0;running=true;userId='u'
  const posted=[]
  farm={land:{key:'yellow_land'},player:{id:'u',land:'yellow_land',seniority:1000,chickenShit:0,
    crops:{wheat:1000},seeds:{},tools:{}},plots:Array.from({length:12},(_,slot)=>empty(slot)),compost:post()}
  activeLand=null
  api=async(path,body)=>{
    if(path==='/FSfarm/api/farm/action'&&body?.action==='compost_input'){
      posted.push(body)
      farm.compost={...farm.compost,waiting:true,remainingMs:60000}
      return {message:'已投入'}
    }
    if(path.startsWith('/FSfarm/api/farm?')) return structuredClone(farm)
    throw Error(path)
  }
  await runExtras()
  assert.equal(posted.length,1)
  assert.equal(posted[0].items[0].cropId,22)
  assert.equal(farm.compost.waiting,true)
  console.log('Compost input executes once and updates waiting state OK')
})()})();`)
