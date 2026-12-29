const localStorage={getItem:()=>null}
function exampleFarm(){
const crops=[], shopItems=[], seeds={}, lands=[]
for(const [id,name,seed,price,minutes,amount,qty,reward] of [
 ['potato','土豆','demo-potato',30,[20,40,80],15],
 ['strawberry','草莓','demo-berry',30,[30,60,120],3],
 ['wheat','小麦','22',10,[30,30,30],5,10,15],
 ['watermelon','西瓜','23',10,[30,30,10],1,2,20],
 ['tomato','番茄','24',25,[30,30,5],3,8,50],
 ['cabbage','大白菜','25',10,[20,20,20],1,2,20],
 ['grape','葡萄','55',15,[60,30,15],3,10,15],
 ['lemon','柠檬','56',20,[15,60,30],7,10,15]]){
 seeds[id]=seed
 const attributes=id==='potato'?['staple','vegetable']:id==='wheat'?['staple']:id==='cabbage'?['vegetable']:id==='tomato'?['fruit','vegetable']:['fruit']
 crops.push({id,name,growMinutes:minutes,harvestAmount:amount,attributes})
 shopItems.push({id:seed,enabled:true,category:'SEED',originalPrice:price})
 if(['watermelon','cabbage','tomato'].includes(id)) shopItems.push({enabled:true,category:'FARM_RECYCLE',stock:id==='tomato'?0:null,costText:name+' ×'+qty,rewardSeniority:reward})
}
for(const name of ['主粮','水果','蔬菜']) shopItems.push({enabled:true,category:'FARM_RECYCLE',stock:null,costText:name+' ×10',rewardSeniority:15})
for(const [id,rawGrowthMinutes,yieldPct,originalPrice,perUserLimit] of [['28',30,10,5,200],['29',60,50,20,100],['30',1000,300,500,50],['50',60,75,15,50]])
 shopItems.push({id,enabled:true,toolKind:'FERTILIZER',redLandOnly:id==='50',rawGrowthMinutes,yieldPct,originalPrice,perUserLimit,limitResetHours:1})
for(const [key,growthSpeedMultiplier,harvestMultiplier] of [['yellow_land',2,1.25],['red_land',1,1.25],['black_land',.5,1.75]]){
 const red=key==='red_land'
 const land={key,growthSpeedMultiplier,harvestMultiplier,needsWater:!red,autoWeed:red,shopDiscountPct:key==='yellow_land'?50:key==='black_land'?25:0,fertilizerGrowthMultiplier:key==='black_land'?.25:1,dailyFreeNormalFertilizer:red?5:0,dailyFreeAdvancedFertilizer:red?1:0,dailyFreeStanleyFertilizer:red?3:0}
 lands.push(land)
}
return {shopItems,crops,seeds,lands}
}
module.exports=exampleFarm
if(require.main===module){
const source=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(source.slice(0,source.indexOf('  // 等页面加载完'))+`
boot=exampleFarm()
Object.assign(SEED_ITEM,boot.seeds)
farm={tax:{effectiveRate:Number(process.argv[2]||0)},player:{hasGoldenHoe:true,nextCompostMultiplier:3}}
if(process.argv.includes('--cash')){cfg.mode='cash';farm.tax={day:Number(process.argv[2])||0,week:Number(process.argv[3])||0}}
if(process.argv.includes('--yellow')){
 boot.crops.push({id:'upland_rice',name:'旱稻',attributes:['staple'],growMinutes:[20,20,20],harvestAmount:5})
 SEED_ITEM.upland_rice='demo-rice'
 boot.shopItems.push({id:'demo-rice',enabled:true,category:'SEED',originalPrice:20})
 boot.lands=boot.lands.slice(0,1)
 farm.land=boot.lands[0]
 for(const item of boot.shopItems){
   const quote={'28':[3,50,40],'29':[9,80,80],'30':[225,1020,330]}[item.id]
   if(quote) [item.price,item.effectiveGrowthMinutes,item.yieldPct]=quote
   if(item.category==='SEED') item.price=({'22':3,'23':3,'24':9,'25':3,'55':4,'56':5,'demo-rice':10})[item.id]??15
 }
}
for(const land of boot.lands){
 const key=land.key
 if(process.argv.includes('--hourly')||cfg.mode==='cash'){
   const best=optimize(land,true)
   console.log(key,best?rateText(best):'当前没有符合条件的组合')
   continue
 }
 const r=optimize(land)
 console.log(key,r.main.crop.name,r.main.seq,r.fill?.crop.name,r.fill?.seq,r.center?.seq,r.net,r.minutes,r.cycles,r.yield12,r.cost)
}
})();`)
}
