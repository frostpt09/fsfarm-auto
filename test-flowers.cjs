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
  console.log('花坛繁种、花束、补货和成本通过')
})();`)
