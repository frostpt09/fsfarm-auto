const assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const code=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
  running=true;cfg.autoBuy=true;cfg.mode='tech';cfg.modules.garden=cfg.modules.backyard=true
  const rose={id:'rose',name:'玫瑰',ornamental:true}
  boot={crops:[rose],shopItems:[{id:'r',category:'SEED',enabled:true,price:25,cropId:'rose'}]}
  SEED_ITEM.rose='r'
  const player={id:'u',seniority:2500,seeds:{rose:0},crops:{}}
  const a={slot:100,cropId:'rose',ornamental:true,estimatedYield:2}
  farm={player,beds:[a,{slot:104,empty:true}]}
  const extraOpts={flower:'玫瑰'}
  for(const fast of [false,true]){
    const plan={fast,frontier:[],missing:new Map([['rose',30]])}
    Object.assign(a,{ornamentalKind:null,canHarvest:false})
    assert.equal(techTargets(plan,true).length,0)
    Object.assign(a,{ornamentalKind:'bouquet',canHarvest:true})
    assert.equal(bedOrders(extraOpts).length,0)
    assert.equal(flowerPlan(plan,'rose').slot,100)
    a.ornamentalKind='seeds'
    assert.equal(techTargets(plan,true).length,0)
    assert.deepEqual(bedOrders(extraOpts),[['bed',{slot:100,action:'harvest'}]])
    a.ornamentalKind='rotten'
    assert.equal(techTargets(plan,true).length,1)
  }
  beginLedger()
  const paid={...player,seniority:2475,seeds:{rose:1}}
  pendingAction={path:'/shop/buy',body:{itemId:'r'}}
  recordChange({player},{player:paid})
  assert.equal(ledger.seed,25)
  for(let i=0;i<6;i++){
    pendingAction={path:'/farm/action',body:{action:'plant'}}
    recordChange({player:paid},{player:{...paid,seeds:{rose:0}}})
  }
  assert.equal(ledger.seed,25)
  assert.equal(ledger.spent,25)
  farm.player=player
  player.seeds.rose=0
  const bloom=slot=>({...a,slot,ornamentalKind:'bouquet',canHarvest:true,estimatedYield:1})
  const beds=farm.beds=Array.from({length:8},(_,i)=>bloom(100+i))
  assert.equal(bedOrders(extraOpts).length,4)
  assert.equal(bedOrders({...extraOpts,seedNeed:10}).length,0)
  player.seeds.rose=4
  assert.equal(bedOrders(extraOpts).length,6)
  player.seeds.rose=0
  beds[7].estimatedYield=3
  assert.deepEqual([...flowerPlan(null,'rose',beds).keep],[107,100])
  beds[7].estimatedYield=1
  for(let i=0;i<4;i++){
    const [,action]=bedOrders(extraOpts)[0]
    assert.equal(action.action,'harvest')
    beds[action.slot-100]={slot:action.slot,empty:true}
  }
  assert.deepEqual(bedOrders(extraOpts),[])
  for(const p of beds)if(!p.empty)p.ornamentalKind='seeds'
  for(let i=0;i<12;i++){
    const [,action]=bedOrders(extraOpts)[0]
    if(action.action==='harvest'){
      player.seeds.rose+=2
      beds[action.slot-100]={slot:action.slot,empty:true}
    }else{
      assert.equal(action.action,'plant')
      player.seeds.rose--
      beds[action.slot-100]={slot:action.slot,cropId:'rose'}
    }
  }
  assert.equal(player.seeds.rose,0)
  assert(beds.every(p=>p.cropId==='rose'))
  farm.beds=[{slot:100,empty:true}]
  assert.deepEqual(bedOrders(extraOpts),[['flowerSeed',{key:'r',cropId:'rose'}]])
  player.seniority=2024
  assert.deepEqual(bedOrders(extraOpts),[])
  player.seniority=2500
  cfg.autoBuy=false
  assert.deepEqual(bedOrders(extraOpts),[])
  cfg.autoBuy=true
  boot.crops.push({id:'sun',costKey:'sunflower',name:'向日葵',ornamental:true})
  farm.beds.push({...bloom(101),cropId:'sun',ornamentalKind:'seeds'})
  assert(bedOrders(extraOpts).some(([,b])=>b.slot===101&&b.action==='harvest'))
  const oil=[{cropKey:'seed:sunflower',quantity:10}]
  player.seeds.sun=10
  assert(safeFlowerInputs(oil,{}))
  farm.beds.pop()
  assert(!safeFlowerInputs(oil,{}))
  player.seeds.sun=11
  assert(safeFlowerInputs(oil,{}))
  console.log('花坛繁种、花束、补货和成本通过')
})();`)
