const assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
assert(!source.includes('/shop/recycle'))
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
return (async()=>{
  log=()=>{}
  let stopped=false
  toggle=async()=>{running=false;stopped=true}
  const durations=[[30,30,30],[30,30,10],[30,30,5],[20,20,20],[60,30,15],[15,60,30],
    [30,30,30],[30,30,30],[30,30,30],[30,30,30]]
  const empty=slot=>({slot,empty:true,buff:false})
  const rates=process.argv.includes('--hourly')
  for(const key of Object.keys(plans)) for(const mode of rates?['hourly']:Object.keys(recipes)){
    let red=key==='red_land', black=key==='black_land', speed=red?1:black?.5:2
    boot={crops:species.map((id,i)=>({id,growMinutes:durations[i]})),shopItems:['28','29','30','50'].map((id,i)=>({id,growthMinutes:[30,60,1000,60][i]*(black?.25:1)}))}
    boot.shopItems.forEach((item,i)=>item.yieldPct=[10,50,300,75][i])
    farm={land:{key,growthSpeedMultiplier:speed,needsWater:!red},player:{buffGolden:Array(12).fill(0),hasGoldenHoe:true,statues:[],gigantamaxStatues:[],seeds:Object.fromEntries(species.map(id=>[id,1000])),tools:{28:1000,29:1000,30:1000,50:1000}},plots:Array.from({length:12},(_,i)=>empty(i))}
    cfg.mode=mode;cfg.goal=1;cfg.useGold=true;activeLand=key;running=true;stopped=false
    const P=farm.plots,B=farm.player.buffGolden, used=[],won=[], touched=new Set()
    if(rates){
      boot=require('./calculate.cjs')()
      Object.assign(SEED_ITEM,boot.seeds);for(const c of boot.crops)farm.player.seeds[c.id]=1000
      farm.land=boot.lands.find(l=>l.key===key)
      for(const item of boot.shopItems)if(item.toolKind==='FERTILIZER')
        item.growthMinutes=item.rawGrowthMinutes*farm.land.fertilizerGrowthMultiplier
      farm.player.nextCompostMultiplier=3
      farm.tax={configured:true,dayRate:99,weekRate:99,day:1000,week:10000}
      cfg.actionGapMs=1000
      selected=optimize(farm.land,true)
      assert.equal(selected.strategy,black?'max':'gold')
      for(const r of Object.values(selected.rows)){
        assert(r.net<=selected.net)
        assert(Math.abs(r.gross-r.cost-r.net)<1e-6)
        const n=r.strategy==='single'?12:r.strategy==='gold'?2:1
        const m=r.strategy==='gold'?4:3
        boot.shopItems.forEach(item=>{
          const i=r.ids.indexOf(item.id)
          if(!item.perUserLimit||i<0)return
          const used=r.use[i]*n*60/r.period+(r.side?r.side.use[i]*m*60/r.side.period:0)
          const grant=red?({'28':5,'29':1,'50':3}[item.id]||0):0
          assert(used<=item.perUserLimit+grant/24+1e-6)
        })
      }
      selected=process.argv.includes('--gold')?selected.rows.gold:selected.rows.max
      assert(!selected.main.seq.includes('30'))
      assert.notEqual(selected.main.crop.id,selected.side.main.crop.id)
      resumeAt.fill(0)
    }
    setupTeams()
    let fails=0, compostBoosts=0, outerBoosts=0, elapsed=0
    function stage(p,work=0){
      if(p.empty||giant(p)||p.stageIndex===3) return
      p.left-=work
      const start=p.stageIndex
      while(p.left<=0 && p.stageIndex<3){
        p.stageIndex++
        p.left+=boot.crops.find(c=>c.id===p.cropId).growMinutes[p.stageIndex]||0
      }
      if(start!==p.stageIndex||work===0){
        p.canWater=!red&&p.stageIndex<3;p.canWeed=p.canWater;p.canFertilizeBase=p.stageIndex<3
      }
      p.remainRealMs=p.left*60000/speed
      p.canHarvest=isFruit(p);p.canCompost=!p.buff&&p.stageIndex>=2
    }
    const simulate=async(slot,a,x={})=>{
      const p=P[slot];touched.add(slot)
      const g=teams.find(g=>g.slots.includes(slot))
      assert(['plant','water','weed','fertilize','compost','harvest'].includes(a))
      if(a==='plant'){
        assert(p.empty)
        Object.assign(p,{empty:false,cropId:x.cropId,stageIndex:0,left:boot.crops.find(c=>c.id===x.cropId).growMinutes[0],fertPct:0,events:[]});stage(p)
      }else if(a==='water') p.canWater=false
      else if(a==='weed') p.canWeed=false
      else if(a==='compost'){assert(p.canCompost);P[slot]={...empty(slot),buff:true};B[slot]=1}
      else if(a==='harvest'){
        assert(p.canHarvest)
        if(giant(p)){
          assert.equal(p.giantRep,slot)
          if(p.isGold||p.isGigantamax){
            const rows=p.isGold?farm.player.statues:farm.player.gigantamaxStatues
            rows.push({key:p.cropId,quantity:1}); won.push([kind,p.cropId])
          }
          for(const i of g.slots){P[i]=empty(i);B[i]=0}
        }else{P[slot]=empty(slot);B[slot]=0}
      }else if(a==='fertilize'){
        const id=x.itemId
        if(rates){
          if(id==='30')assert(g && g.focus===slot && g.slots.every(i=>i===slot||P[i].canHarvest))
          if(p.buff && g && slot===g.focus && kind==='max')assert.equal(id,recipeIds[p.events.length])
          if(!p.buff)assert.equal(id,(g?selected:selected.side).fill.seq[p.stageIndex])
          used.push(id)
        }else if(collectionMode() && g && (!p.buff || slot!==g.focus)){
          assert.notEqual(id,'30')
          assert(red || id!=='50')
          assert(p.canFertilizeBase)
          if(!p.buff){
            assert(!wouldReachFruit(p,id))
            compostBoosts++
          }else{
            if(kind==='max') assert(g.slots.every(i=>P[i].buff&&!P[i].empty&&P[i].cropId===p.cropId))
            outerBoosts++
          }
        }else if(g){
          assert.equal(g.focus,slot)
          if(kind==='max') assert.equal(isFruit(p)?p.gigantamaxNextFertilizerId:recipeIds[p.events.length],id)
          if(id==='30') assert(g.slots.every(i=>i===slot||P[i].canHarvest))
          used.push(id)
        }else assert.notEqual(id,'30')
        p.events.push(id);p.canFertilizeBase=false;p.fertPct+=shopItem(id).yieldPct||10
        stage(p,shopItem(id).growthMinutes)
      }
      if(g && g.slots.every(i=>!P[i].empty&&isFruit(P[i])&&goldSoil(P[i])&&!giant(P[i]))){
        const c=P[g.focus]
        if(kind==='max')c.gigantamaxNextFertilizerId=recipeIds[c.events.length]
        if(c.events.includes('30')){
          const success=++fails!==1
          for(const i of g.slots) Object.assign(P[i],{isGiant:true,giantRep:Math.min(...g.slots),isGold:success&&kind==='gold',isGigantamax:success&&kind==='max'})
        }
      }
      return true
    }
    act=async(slot,a,x={})=>{
      if(preview) { if(!preview.has(slot)) preview.set(slot,{slot,action:a,extra:x});return false }
      return simulate(slot,a,x)
    }
    if(process.argv.includes('--batch')){
      scoped=true
      cfg.actionGapMs=0
      farm.player.ownedToolKinds=Object.values(batchRules).map(r=>r[0])
      api=async(path,b)=>{
        assert.equal(path,'/FSfarm/api/farm/action')
        const a=b.action.replace('_all','')
        const slots=b.slots||P.filter(p=>p[batchRules[a][1]]).map(p=>p.slot)
        assert(slots.length>=2)
        for(const i of slots) await simulate(i,a,{...b,itemId:String(b.itemId)})
        return {farm}
      }
      userId='u';farm.player.id=userId;farm.player.land=key
    }
    for(let step=0;step<10000&&running;step++){
      elapsed++
      if(process.argv.includes('--batch')) await applyBatches()
      await runMode()
      if(!collectionMode()&&won.length>=2)break
      for(const p of P)stage(p,speed*.5)
      for(const g of teams) if(kind==='max' && g.slots.every(i=>!P[i].empty&&isFruit(P[i])&&goldSoil(P[i])&&!giant(P[i])))
        P[g.focus].gigantamaxNextFertilizerId=recipeIds[P[g.focus].events.length]
    }
    assert(won.length>=2,JSON.stringify({key,mode,won,used:used.slice(0,10),teams}))
    if(collectionMode()){
      assert(compostBoosts>0 && outerBoosts>0)
      assert(stopped)
      assert.equal(won.length,mode==='collectBoth'?20:10)
      assert.equal(new Set(won.map(x=>x.join())).size,won.length)
      if(mode!=='collectBoth')assert([...touched].every(i=>teams.some(g=>g.slots.includes(i))))
    }
    if(mode==='giantBest'){
      assert(used.includes(red?'50':black?'29':'28'))
      assert(used.includes('30'))
    }
    console.log(key,mode,won.length,'OK',elapsed,compostBoosts,outerBoosts)
  }
  cfg.mode='collectBoth';cfg.goal=3
  assert(missing('max').length===10)
  farm.player.statues=species.slice(0,4).map(key=>({key,quantity:key==='tomato'?4:1}))
  farm.player.gigantamaxStatues=species.slice(0,4).map(key=>({key,quantity:key==='tomato'?11:1}))
  cfg.goal=1
  setupTeams()
  assert.equal(kind,'max')
  assert.equal(teamTarget(teams[0]),'grape')
  assert.deepEqual(missing('gold'),species.slice(4))
  farm.player.gigantamaxStatues.push(...species.slice(4).map(key=>({key,quantity:1})))
  setupTeams()
  assert.equal(kind,'gold')
  teams[0].id=teamTarget(teams[0])
  assert.equal(teams[0].id,'grape')
  assert.equal(teamTarget(teams[1]),'lemon')
  cfg.mode='collectMax'
  setupTeams()
  cfg.autoBuy=false
  farm.player.tools={28:1,29:1,30:100}
  const spare={slot:0,cropId:'cabbage',buff:true,stageIndex:0,remainRealMs:2400000,canFertilizeBase:true}
  farm.player.buffGolden.fill(1)
  assert.equal(boostChoices(spare,false).length,0)
  assert.equal(boostChoices({...spare,slot:5,buff:false},true).length,0)
  farm.player.tools[29]=2
  assert.equal(boostChoices(spare,false)[0].id,'29')
  assert.equal(boostChoices({...spare,slot:5},false).length,0)
  cfg.mode='collectBoth'
  cfg.goal=3
  assert(!missing('gold').includes('tomato'))
  assert(!missing('max').includes('tomato'))
  cfg.useGold=false
  assert.throws(setupTeams,/金坷垃/)
  cfg.useGold=true
  farm.player.hasGoldenHoe=false
  assert.throws(setupTeams,/锄头/)
  if(!process.argv.includes('--batch'))await assert.rejects(api('/FSfarm/api/shop/recycle',{quantity:1}),/手动/)
  else assert(stats.batches>0)
  console.log('Partial inventory, prerequisites, manual redemption OK')
})()})();`)
