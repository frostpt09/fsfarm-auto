const assert=require('node:assert/strict')
const store={}
const localStorage={getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=String(v)}}
const code=require('fs').readFileSync('FS农场自动化.user.js','utf8')
eval(code.slice(0,code.indexOf('  // 等页面加载完'))+`
return (async()=>{
  log=()=>{};cfg.actionGapMs=0;cfg.modules.workshop=cfg.discover=true;cfg.modules.field=false;running=true
  assert.equal(fieldOn(),false);assert.equal(recipeMode(),true)
  assert.equal(hourly(),false)
  boot={crops:[
    {id:'wheat',name:'小麦'},{id:'tomato',name:'番茄'},{id:'cabbage',name:'大白菜'},{id:'potato',name:'土豆'},
    {id:'crop_8',costKey:'red_rose',name:'红玫瑰花'},{id:'crop_9',costKey:'blue_hyacinth',name:'天蓝色风信子'},
    {id:'crop_10',costKey:'pink_hydrangea',name:'粉绣球花'},{id:'crop_15',costKey:'sunflower',name:'向日葵'}],
    shopItems:[{id:'65',name:'鸡蛋',category:'FARM_FOOD'},{id:'137',name:'向日葵种子',category:'SEED',cropId:'crop_15'}]}
  assert.equal(resolveRecipeInputKey('鸡蛋'),'food:65')
  assert.deepEqual(recipeInputs({recipeKey:'special_potato_three_wines'},{}),[{cropKey:'potato',quantity:10}])
  assert.equal(resolveRecipeInputKey('红玫瑰花'),'red_rose')
  assert.equal(resolveRecipeInputKey('稻叶白饭团'),'rice_ball')
  assert.equal(resolveRecipeInputKey('向日葵种子'),'seed:sunflower')
  assert.equal(resolveRecipeInputKey('@attr:fruit'),null)
  assert.deepEqual(recipeInputs({recipeKey:'brew_rice_sake'},{}),[{cropKey:'rice_ball',quantity:10}])
  boot.crops.push({id:'upland_rice',name:'旱稻'})
  boot.shopItems.push({id:'149',name:'粑粑',category:'FARM_FOOD'})
  for(const [recipeKey,cropKey] of [['special_potato_wheat_vodka','wheat'],['special_potato_upland_rice_sweet_potato','upland_rice']])
    assert.deepEqual(recipeInputs({recipeKey},{}),[{cropKey:'potato',quantity:9},{cropKey,quantity:1}])
  assert.deepEqual(recipeInputs({recipeKey:'machine_poop_fertilizer'},{}),[{cropKey:'food:149',quantity:10}])
  boot.crops.find(c=>c.id==='crop_8').attributes=['flower']
  const flowers=recipeInputs({recipeKey:'machine_rotten_flower'},{})
  assert.deepEqual(selectIngredients(flowers,{materialInventory:[{productKey:'red_rose',quantity:10,usableAsInput:true}]}),[{cropKey:'red_rose',quantity:10}])
  assert.equal(selectIngredients(flowers,{}),null)
  assert.deepEqual(recipeInputs({recipeKey:'bigpot_scrambled_egg'},{bigpot_scrambled_egg:[['番茄',2],['番茄',3]]}),[{cropKey:'tomato',quantity:5}])
  assert.equal(recipeInputs({recipeKey:'bigpot_scrambled_egg'},{bigpot_scrambled_egg:null}),null)
  assert.deepEqual(workshopOrders({jobs:[{status:'ready'}],workers:{free:2},stations:[]},{claim:true}),[])
  assert.deepEqual(recipeInputs({recipeKey:'bigpot_egg_fried_rice'},{}),
    [{cropKey:'food:65',quantity:3},{cropKey:'rice_ball',quantity:7}])
  assert.equal(recipeInputs({recipeKey:'bigpot_caramel_pudding',name:'焦糖布丁'},{}),null)
  {
    const oldBoot=boot,oldFarm=farm
    boot={crops:['white_strawberry','watermelon','tomato'].map(id=>({id,attributes:id==='tomato'?['fruit','vegetable']:['fruit']})),shopItems:[]}
    farm={player:{crops:{white_strawberry:5,watermelon:100,tomato:200}}}
    const ingredients=recipeInputs({recipeKey:'bigpot_fruit_veg_salad'},{})
    assert.deepEqual(selectIngredients(ingredients,{}),[{cropKey:'white_strawberry',quantity:5},{cropKey:'tomato',quantity:5}])
    const w={workers:{free:1},stations:[{stationKey:'bigpot',unlocked:true,discoveredRecipes:[{name:'蔬果沙拉',id:1,ingredients}]}]}
    cfg.discover=false
    assert.equal(workshopOrders(w,{recipe:'蔬果沙拉'})[0][1].inputs[0].cropKey,'white_strawberry')
    cfg.discover=true
    farm.player.crops.white_strawberry=4
    assert.equal(selectIngredients(ingredients,{})[0].cropKey,'watermelon')
    farm.player.crops.watermelon=0
    assert.equal(selectIngredients(ingredients,{}),null)
    boot=oldBoot;farm=oldFarm
  }
  localStorage.setItem(RECIPE_FORMULA_KEY,'测试菜=鸡蛋×2+番茄×3\\n# comment\\n坏配方=鸡蛋')
  const custom=customRecipeFormulas()
  assert.deepEqual(custom['测试菜'],[['鸡蛋',2],['番茄',3]])
  assert(!custom['坏配方'])
  assert.deepEqual(recipeInputs({recipeKey:'test',name:'测试菜'},custom),
    [{cropKey:'food:65',quantity:2},{cropKey:'tomato',quantity:3}])
  const station={stationKey:'big_pot',name:'大锅',unlocked:true,recipeBook:{recipes:[
    {id:1,recipeKey:'bigpot_scrambled_egg',name:'炒鸡蛋',unlocked:true},
    {id:2,recipeKey:'bigpot_egg_fried_rice',name:'蛋炒饭',unlocked:false},
    {id:3,recipeKey:'bigpot_caramel_pudding',name:'焦糖布丁',unlocked:false},
    {id:4,recipeKey:'bigpot_unknown',name:'未知菜',unlocked:false}
  ]}}
  const summary=recipeBookSummary({maxInputItems:10,stations:[station]},custom)
  assert.equal(summary.total,4)
  assert.equal(summary.unlocked,1)
  assert.equal(summary.known,1)
  assert.equal(summary.unknown,2)
  console.log('Recipe formula resolution, custom parser and progress summary OK')

  const rec={id:2,recipeKey:'bigpot_egg_fried_rice',name:'蛋炒饭',unlocked:false}
  const w={maxInputItems:10,workers:{free:1},jobs:[],stations:[{stationKey:'big_pot',name:'大锅',unlocked:true,
    recipeBook:{recipes:[{id:1,recipeKey:'bigpot_scrambled_egg',name:'炒鸡蛋',unlocked:true},rec]}}]}
  let unlockOnClaim=true, starts=[], claims=0
  loadFarm=async()=>{}
  api=async(path,body)=>{
    if(path==='/FSfarm/api/workshop') return structuredClone(w)
    if(path==='/FSfarm/api/workshop/start'){
      starts.push(body)
      w.jobs=[{id:101,stationKey:body.stationKey,status:'running',finishAt:Date.now()+300000}]
      w.workers.free=0
      return {ok:true}
    }
    if(path==='/FSfarm/api/workshop/claim'){
      assert.equal(body.jobId,101)
      claims++
      w.jobs=[]
      w.workers.free=1
      if(unlockOnClaim) rec.unlocked=true
      return {ok:true}
    }
    throw Error('unexpected '+path)
  }
  resetRecipeCollector()
  await runRecipes()
  assert.equal(starts.length,1)
  assert.deepEqual(starts[0],{stationKey:'big_pot',inputs:[{cropKey:'food:65',quantity:3},{cropKey:'rice_ball',quantity:7}]})
  assert.equal(recipeBatch.length,1)
  recipeNextAt=0; w.jobs=[{id:101,stationKey:'big_pot',status:'ready',finishAt:Date.now()-1000}]
  await runRecipes()
  assert.equal(claims,1)
  assert.equal(rec.unlocked,true)
  assert.equal(recipeBatch.length,0)
  assert.equal(recipeHistory().failed.length,0)
  assert.equal(starts.length,1)
  console.log('Recipe mode starts one known formula, claims and verifies unlock OK')

  const rec2={id:3,recipeKey:'bigpot_scrambled_egg',name:'炒鸡蛋',unlocked:false}
  w.stations[0].recipeBook.recipes=[rec2]
  w.jobs=[];w.workers.free=1;unlockOnClaim=false;claims=0;starts=[]
  resetRecipeCollector()
  await runRecipes()
  assert.equal(starts.length,1)
  recipeNextAt=0;w.jobs=[{id:101,stationKey:'big_pot',status:'ready',finishAt:Date.now()-1000}]
  await runRecipes()
  assert.equal(rec2.unlocked,false)
  assert(recipeHistory().failed.some(key=>JSON.parse(key)[1]==='bigpot_scrambled_egg'))
  assert.equal(starts.length,1)
  await runRecipes()
  assert.equal(starts.length,1)
  console.log('Failed recipe guess is recorded and not repeated in the same run OK')
  resetRecipeCollector()
  await runRecipes()
  assert.equal(starts.length,1)
  const over=recipeBookSummary({...w,maxInputItems:9},{})
  assert.equal(over.locked[0].inputs,null)
  const end=Date.now()+80000
  assert(recipeScheduleForJobs({jobs:[{status:'running',finishAt:end-30000},{status:'running',finishAt:end}]})>=end)

  const generic={recipeKey:'machine_rotten_flower',name:'花朵试做',unlocked:false}
  w.stations[0].recipeBook.recipes=[generic]
  w.materialInventory=[{productKey:'red_rose',quantity:10,usableAsInput:true}]
  starts=[];resetRecipeCollector();await runRecipes()
  assert.equal(starts.length,1)
  w.jobs[0].status='ready';recipeNextAt=0
  await runRecipes()
  const unresolved=recipeBookSummary(w,{}).locked[0]
  assert(recipeHistory().failed.includes(recipeSignature(unresolved)))
  boot.crops.find(c=>c.id==='crop_9').attributes=['flower']
  w.materialInventory[0].productKey='blue_hyacinth'
  recipeNextAt=0;await runRecipes()
  assert.equal(starts.length,1,'更换花种不能绕过失败记录')
  const rec3={id:4,recipeKey:'bigpot_egg_fried_rice',name:'蛋炒饭',unlocked:false}
  w.stations[0].recipeBook.recipes=[rec3]
  w.jobs=[];w.workers.free=1;unlockOnClaim=true;starts=[]
  resetRecipeCollector()
  await runRecipes()
  assert.equal(starts.length,1)
  rec3.unlocked=true;w.jobs=[];w.workers.free=1;recipeNextAt=0
  await runRecipes()
  assert.equal(recipeBatch.length,0)
  assert(!recipeHistory().failed.some(key=>JSON.parse(key)[1]==='bigpot_egg_fried_rice'))
  console.log('Recipe batch still resolves if another process already claimed the job OK')
  userId='second'
  const duplicate={...rec2,recipeKey:'second_egg'}
  w.stations[0].recipeBook.recipes=[rec2,duplicate]
  assert.equal(recipeBookSummary(w,{'炒鸡蛋':[['番茄',2]]}).known,0)
  w.stations[0].recipeBook.recipes=[rec2]
  w.jobs=[{id:999,stationKey:'big_pot',status:'ready'}]
  const previous=api
  let attempts=0
  api=async(path,body)=>{
    if(path.endsWith('/start')){attempts++;throw Error('提交结果未知')}
    if(path.endsWith('/claim'))throw Error('误领他人任务')
    return previous(path,body)
  }
  resetRecipeCollector()
  await assert.rejects(runRecipes(),/未知/)
  resetRecipeCollector()
  await runRecipes()
  assert.equal(attempts,1)
  localStorage.setItem(RECIPE_FORMULA_KEY,'bigpot_scrambled_egg=鸡蛋×11')
  resetRecipeCollector();await runRecipes()
  assert.equal(attempts,1)
  localStorage.setItem(RECIPE_FORMULA_KEY,'bigpot_scrambled_egg=鸡蛋×9')
  resetRecipeCollector();await assert.rejects(runRecipes(),/未知/)
  assert.equal(attempts,2)
})()})();`)
