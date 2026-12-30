const assert=require('node:assert/strict')
const src=require('fs').readFileSync('FS农场自动化.user.js','utf8')
const localStorage={getItem:k=>k==='fsfarm_auto_v3'?JSON.stringify({mode:'single',mainCrop:'wheat'}):null,setItem(){}}
const nodes={}
let mockFishing
const PointerEvent=class{}
class Element{
  set id(value){nodes['#'+value]=this}
  style={};options=[];children=[]
  set innerHTML(html){
    for(const [,id] of html.matchAll(/id="([^"]+)"/g)){
      assert(!nodes['#'+id],id)
      nodes['#'+id]=new Element()
    }
  }
  querySelector(k){assert(nodes[k],k);return nodes[k]}
  querySelectorAll(){return []}
  appendChild(x){this.append(x)}
  add(o){this.options.push(o)}
  append(...xs){this.children.push(...xs)}
  addEventListener(){}
}
const document={body:new Element(),createElement:()=>new Element(),addEventListener(){}}
const Option=class{constructor(name,value){this.value=value}}
eval(src.slice(0,src.indexOf('  // 等页面加载完')).replace("import('/FSfarm/js/fishing.js')","mockFishing")+`
return (async()=>{
  assert.equal(cfg.mode,'profit')
  assert.equal(cfg.mainCrop,'wheat')
  buildPanel()
  assert.equal(nodes['#fsa-switches'].children.length,6)
  assert(nodes['#fsa-flower'].options.some(o=>o.value==='向日葵'))
  assert(nodes['#fsa-yardFlower'].options.some(o=>o.value==='红玫瑰花'))
  assert(nodes['#fsa-feed'].options.some(o=>o.value==='小麦'))
  assert.equal(nodes['#fsa-feed'].options[0].value,'')
  assert(!nodes['#fsa-storage'].hidden)
  nodes['#fsa-link-discover'].onclick()
  assert(linkedDiscovery()&&activeExtras().prepareRecipes)
  assert(nodes['#fsa-grow'].hidden)
  cfg.discover=false;cfg.mode='profit';cfg.modules.workshop=false
  panel=statBox=null
  running=true
  const only=k=>{for(const x of Object.keys(cfg.modules))cfg.modules[x]=x===k}
  Object.assign(extra,{eggs:true,traps:true,claim:true,flower:'玫瑰',yardFlower:'向日葵',compostPour:true})
  only('fishing')
  const f={inventory:{r:1,b:1},rods:[{key:'r'}],baits:[{key:'b'}],waterCells:[1,2,3].map(slot=>({slot,available:slot!==2})),traps:[{slot:1,enabled:true}]}
  const args=castChoice(f)
  assert.deepEqual(args,[3,'r','b','qte'])
  f.inventory.b=0
  assert.equal(castChoice(f),undefined)
  Object.assign(extra,{cast:true,deploy:true,cages:true})
  assert(!activeExtras().deploy&&!activeExtras().cages)
  extra.cast=extra.deploy=extra.cages=false
  const sequence=['up','right','down','left','up','right']
  let idx=0
  const ui={
    Modal:{hidden:true,querySelector:s=>({click(){assert(s.includes(sequence[idx++]));if(idx===6)ui.QteConfirm.disabled=false}})},
    Status:{textContent:'咬钩了！'},LootModal:{hidden:true},LootOkBtn:{click(){ui.LootModal.hidden=ui.Modal.hidden=true}},
    Canvas:{dispatchEvent(){ui.Qte.hidden=false}},Qte:{hidden:true},
    QteRow:{querySelector:()=>idx<6?{style:{transform:'rotate('+idx%4*90+'deg)'}}:null},
    QteConfirm:{disabled:true,click(){ui.LootModal.hidden=false}}
  }
  mockFishing={openFishingModal(){ui.Modal.hidden=false}}
  document.getElementById=k=>ui[k.slice(7)]
  const messages=[]
  log=x=>messages.push(x)
  document.hidden=true
  assert.equal(await handFish(args),false)
  document.hidden=false
  assert(await handFish(args))
  assert.equal(idx,6)
  assert(ui.Modal.hidden)
  const y={eggs:{cache:3},fishing:{traps:[{storedCount:1,slot:1}]}}
  assert.deepEqual(yardOrders(y,activeExtras()),[['backyard/fishing/trap',{action:'claim',waterSlot:1}]])
  only('animals')
  assert.deepEqual(yardOrders(y,activeExtras()),[['backyard/action',{action:'collect_eggs'}]])
  farm={plots:[],beds:[{slot:100,empty:true},{slot:104,empty:true}],player:{seeds:{rose:2,sun:2}}}
  boot={shopItems:[],crops:[{name:'玫瑰',id:'rose',ornamental:true},{name:'向日葵',id:'sun',ornamental:true}]}
  const actions=[]
  act=async(slot,action,args)=>{actions.push([slot,action,args.cropId]);return false}
  only('backyard')
  await runExtras()
  assert.deepEqual(actions,[[104,'plant','sun']])
  cfg.modules.garden=true;extra.flower=''
  assert.deepEqual(techBeds().map(p=>p.slot),[100])
  only('workshop')
  const duplicate={workers:{free:1},stations:['pot','machine'].map((stationKey,i)=>({
    stationKey,unlocked:true,discoveredRecipes:[{id:i+1,recipeKey:stationKey+'_ketchup',name:'亨氏番茄酱',
      ingredients:[{cropKey:'tomato',quantity:10}]}]
  }))}
  assert.deepEqual(workshopOrders(duplicate,{recipe:'亨氏番茄酱'}),[])
  const choice=craftOptions(duplicate)[1]
  assert.deepEqual(workshopOrders(duplicate,{recipe:choice.value}),[['workshop/batch/start',
    {stationKey:'machine',mode:'custom',items:[{recipeId:2,count:1}],continuous:false}]])
  duplicate.stations[1].unlocked=false
  assert.deepEqual(workshopOrders(duplicate,{recipe:choice.value}),[])
  cfg.mode='tech'
  assert(!researching())
  let calls=[]
  api=async path=>{calls.push(path);return {stations:[],jobs:[]}}
  toggle=()=>{running=false};log=console.log
  dashboard=refreshPageUI=()=>{}
  nextExtra=0
  await tick(true)
  assert.deepEqual(calls,['/FSfarm/api/workshop'])
  cfg.modules.field=true
  assert(researching())
  await finishField()
  assert(running&&!fieldOn())
  assert.deepEqual(activeExtras(),{claim:true})
  console.log('Modules, migration, UI, isolation and field completion OK')
})()})();`)
