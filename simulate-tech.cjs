// 离线对照。可传入另一份科技树 JSON，不会调用游戏接口。
const fs=require('node:fs'),assert=require('node:assert/strict')
const localStorage={getItem:()=>null}
const data=JSON.parse(fs.readFileSync(process.argv[2]||'源码参考/test-tech-tree.json','utf8').trim())
const code=fs.readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+'\n('+simulate.toString()+')();})();')
function simulate(){
  log=()=>{}
  cfg.mode='tech';cfg.useGold=false;cfg.autoBuy=true;cfg.reserve=2000
  const base=require('./calculate.cjs')()
  for(const [id,name,growMinutes,harvestAmount,price] of [
    ['pumpkin','南瓜',[45,45,30],3,10],['upland_rice','旱稻',[20,20,20],5,10]
  ]){
    base.crops.push({id,name,growMinutes,harvestAmount})
    base.seeds[id]='demo-'+id
    base.shopItems.push({id:base.seeds[id],category:'SEED',enabled:true,price,originalPrice:2*price})
  }
  Object.assign(SEED_ITEM,base.seeds)
  for(const i of base.shopItems){
    const f={28:[3,50,40],29:[9,80,80]}[i.id]
    if(f)[i.price,i.effectiveGrowthMinutes,i.yieldPct]=f
    if(i.category==='SEED')i.price=({22:3,23:3,24:9,25:3,55:4,56:5})[i.id]??i.price??15
  }
  for(const fast of [false,true]){
    cfg.techFast=fast;techJobs.clear();techTeam=null
    const tree=structuredClone(data),history=[],runningJobs=new Map()
    const money=Number(process.argv[3]||30000)
    // 可预备花束隔离主田差异。默认花种从零开始，模拟专门留种，不计随机返种。
    const flowers=['red_rose','blue_hyacinth','pink_hydrangea']
    const stock=process.argv.includes('--stock')?{red_rose:199,blue_hyacinth:99,pink_hydrangea:99}:{}
    const beds=new Map()
    farm={plots:[],player:{crops:stock,seniority:money,nextCompostMultiplier:3,seeds:{},tools:{}}}
    if(process.argv.includes('--seeds'))for(const id of flowers)farm.player.seeds[id]=1
    let time=0,spent=0,bedAt=null,flowerEnd=null,flowerSeeds=0
    function updateBeds(){
      farm.beds=[...beds].map(([slot,b])=>({slot,cropId:b.id,estimatedYield:b.amount,
        ornamentalKind:b.saving&&b.end<=time?'seeds':b.saving||b.end<=time?'bouquet':null}))
    }
    function refresh(){
      boot=structuredClone(base);farm.land=boot.lands[0]
      let land=0,plots=12,fert=0,minutes=0,price=100,garden=false
      for(const t of tree.trees){
        let growth=0,yieldPct=0,seed=100
        for(const n of t.nodes)if(tree.unlockedNodeIds.includes(t.cropKey+':'+n.id))
          for(const e of n.effects||[]){
            const v=Number(e.value)
            if(e.name.includes('花坛土地'))bedAt??=time
            if(e.name.includes('解锁')&&e.name.includes('种子'))garden=true
            if(e.name.includes('土地收获倍率'))land=Math.max(land,v)
            if(e.name.includes('可用土地'))plots=Math.max(plots,12+v)
            if(e.name.includes('肥料肥力'))fert=Math.max(fert,v)
            if(e.name.includes('肥料加速'))minutes=Math.max(minutes,v)
            if(e.name.includes('肥料价格'))price=Math.min(price,v)
            if(e.name.includes('产量提升'))yieldPct+=v
            if(e.name.includes('生长速度'))growth+=v
            if(e.name.includes('种子价格'))seed=Math.min(seed,v)
          }
        const c=boot.crops.find(c=>c.id===t.cropKey)
        if(!c)continue
        c.harvestAmount*=1+yieldPct/100
        c.growMinutes=c.growMinutes.map(x=>x/(1+growth/100))
        shopItem(SEED_ITEM[c.id]).price=Math.ceil(shopItem(SEED_ITEM[c.id]).price*seed/100)
      }
      farm.land.harvestMultiplier*=1+land/100
      for(const id of flowers){
        boot.crops.push({id,ornamental:true,growMinutes:[10,30,60,60,120],harvestAmount:1})
        SEED_ITEM[id]='demo-'+id
        boot.shopItems.push({id:SEED_ITEM[id],enabled:true,category:'SEED',cropId:id,price:25,techLocked:!garden&&id!=='red_rose'})
      }
      for(const id of ['28','29']){
        const i=shopItem(id)
        i.price=Math.ceil(i.price*price/100);i.effectiveGrowthMinutes+=minutes;i.yieldPct+=fert
      }
      while(farm.plots.length<plots)farm.plots.push({slot:farm.plots.length,empty:true})
    }
    refresh()
    for(let turn=0;turn<5000;turn++){
      for(const [slot,b] of beds)if(b.end<=time){
        const left=tree.trees.flatMap(t=>t.nodes.filter(n=>!tree.unlockedNodeIds.includes(t.cropKey+':'+n.id)))
          .flatMap(n=>n.costs).reduce((a,c)=>a+(c.cropKey===b.id?c.quantity:0),0)-(stock[b.id]||0)
        updateBeds()
        if(!b.saving&&flowerPlan({fast,missing:new Map([[b.id,left]])},b.id).slot===slot){
          b.end+=b.seedWait;b.saving=true;continue
        }
        if(b.saving)farm.player.seeds[b.id]=seedQty(b.id)+2*b.amount
        else stock[b.id]=(stock[b.id]||0)+b.amount
        beds.delete(slot);flowerEnd=time
      }
      for(const [slot,j] of runningJobs)if(j.end<=time){
        stock[j.id]=(stock[j.id]||0)+j.amount
        runningJobs.delete(slot);techJobs.delete(slot);farm.plots[slot].empty=true
      }
      const p=techPlan(tree,boot.crops,stock)
      if(!p.left.length)break
      if(p.ready.length){
        const n=p.ready[0]
        assert(n.eligible)
        for(const [id,q] of n.costs){assert(stock[id]>=q);stock[id]-=q}
        tree.unlockedNodeIds.push(n.key);history.push(n.name);refresh();continue
      }
      assignTech(p)
      if(bedAt!==null)for(let slot=0;slot<4;slot++){
        if(beds.has(slot))continue
        updateBeds()
        const id=techTargets(p,true)[0]?.id
        if(!id)break
        if(seedQty(id))farm.player.seeds[id]--
        else{
          if(money-spent<cfg.reserve+25)break
          spent+=25;flowerSeeds++
          assert(flowerSeeds<=flowers.length&&!process.argv.includes('--seeds'),'重复购买花种')
        }
        let duration=0,pct=0,carry=0
        for(const [stageIndex,len] of [10,30,60].entries()){
          if(carry>=len){carry-=len;continue}
          const f=fast&&flowerFertilizer({ornamental:true,canFertilizeBase:true,cropId:id,stageIndex,remainRealMs:(len-carry)*30000})
          const item=f&&shopItem(f)
          if(item&&money-spent-item.price>=cfg.reserve){
            spent+=item.price;pct+=item.yieldPct;carry+=item.effectiveGrowthMinutes
          }
          duration+=Math.max(0,len-carry)/2+1
          carry=Math.max(0,carry-len)
        }
        beds.set(slot,{id,end:time+duration,seedWait:Math.max(1,(60-carry)/2),amount:Math.floor(farm.land.harvestMultiplier*(1.3+pct/100))})
      }
      for(const [slot,j] of techJobs)if(!runningJobs.has(slot)){
        farm.plots[slot].empty=false
        runningJobs.set(slot,{end:time+j.minutes,amount:j.yieldN,id:j.main.crop.id})
        spent+=j.cost
      }
      // 成本在排程时扣除，实际种植过程中材料分阶段使用。
      farm.player.seniority=money-spent
      assert(farm.player.seniority>=2000-1e-6)
      if(!runningJobs.size&&!beds.size)break
      time=Math.min(...[...runningJobs.values(),...beds.values()].map(j=>j.end))
    }
    console.log({fast,done:tree.unlockedNodeIds.length,total:tree.trees.reduce((a,t)=>a+t.nodes.length,0),
      minutes:Math.round(time),spent,flowerSeeds,flowerSeedCost:25*flowerSeeds,bedAt:Math.round(bedAt),flowerEnd:Math.round(flowerEnd),first:history.slice(0,5)})
  }
}
