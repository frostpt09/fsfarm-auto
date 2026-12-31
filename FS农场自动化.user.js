// ==UserScript==
// @name         FS农场 自动极巨化
// @namespace    fsfarm-auto
// @version      6.3.8
// @author       yvesooi09
// @homepageURL  https://github.com/frostpt09/fsfarm-auto
// @supportURL   https://github.com/frostpt09/fsfarm-auto/issues
// @downloadURL  https://raw.githubusercontent.com/frostpt09/fsfarm-auto/main/FS%E5%86%9C%E5%9C%BA%E8%87%AA%E5%8A%A8%E5%8C%96.user.js
// @updateURL    https://raw.githubusercontent.com/frostpt09/fsfarm-auto/main/FS%E5%86%9C%E5%9C%BA%E8%87%AA%E5%8A%A8%E5%8C%96.user.js
// @description  FS生产大队网页版：适配新版商店订单、助农资金、堆肥桶、配方书批量开工与主/后院花坛；支持科技树补种、种植规划、后院和作坊管理，手动回收。
// @match        https://fs.achenyan.xyz/FSfarm/*
// @exclude      https://fs.achenyan.xyz/FSfarm/doudizhu*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if(typeof location!=='undefined'&&/^\/FSfarm\/doudizhu(?:\/|$)/.test(location.pathname))return;

  // ===================== 设置（可在面板里改，会记住） =====================
  const DEFAULTS = {
    mode: 'profit',
    goal: 1,                 // 每类每种雕像的目标库存
    mainCrop: 'auto',      // 主作物
    fillerCrop: 'auto',      // 垫底作物（沤肥用）：auto = 自动选最便宜的
    tickMs: 15000,            // 操作后短复查间隔，空闲按生长进度调度
    idleSec: 300,
    actionGapMs: 1000,
    autoBuy: false,           // 种子/肥料不够时自动购买
    autoClaimAid: true,       // 每日自动领取农场专用助农资金
    buyBatch: 20,            // 每次补货数量
    reserve: 2000,           // 资历低于这个数就不再自动购买
    techFast: true,
    sunflowerSeedsOnly:false,
    useGold: true,           // 极巨化中心格允许使用金坷垃
  };
  const CFG_KEY = 'fsfarm_auto_v3';
  const cfg = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(CFG_KEY) || '{}'));
  if (!(cfg.actionGapMs>=800)) cfg.actionGapMs=1000;
  if (!(cfg.tickMs>=5000)) cfg.tickMs=15000;
  const saveCfg = () => localStorage.setItem(CFG_KEY, JSON.stringify(cfg));

  // 3×4 地图：slot = 行 × 4 + 列
  const GMAX_BLOCK = [0, 1, 2, 4, 5, 6, 8, 9, 10];
  const GMAX_CENTER = 5;

  // 物品 ID（来自 /api/bootstrap）
  const ITEM = { normal: '28', high: '29', gold: '30', stanley: '50' };
  const SEED_ITEM = {};
  const plans = {
    yellow_land: '黄土地 · 先养护，普通肥催花',
    red_land: '红土地 · 优先库存史丹利，免水草',
    black_land: '黑土地 · 逐阶段养护，优先高级肥'
  };
  let activeLand, merging;
  function acceptFarm(data) {
    if (Array.isArray(data?.plots)) {
      const beds=data.plots.filter(p=>p?.slot>=100 && p.slot<=107 && Number.isInteger(p.slot));
      if (new Set(beds.map(p=>p.slot)).size!==beds.length) throw Error('花坛编号重复');
      if(beds.length) data={...data,beds,plots:data.plots.filter(p=>!beds.includes(p))};
    }
    const key = data?.land?.key;
    if (!Object.hasOwn(plans,key) || data.player?.id !== userId ||
        data.player.land !== key || !Array.isArray(data.plots) || data.plots.length<12 || data.plots.length>16 ||
        !Array.from(data.plots).every((p,i)=>p?.slot === i))
      throw Error('请确认账号、已认领土地和地块格式');
    if (activeLand && activeLand !== key) throw Error('土地已更换，请重新开始');
    activeLand = key;
    if (running && hourly() && selected && farm && activeLand===farm.land.key)
      accountCycles(farm.plots,data.plots);
    const replaced=farm && GMAX_BLOCK.some(i=>{
      const old=farm.plots[i], next=data.plots[i];
      return old.empty!==next.empty || old.cropId!==next.cropId ||
        next.stageIndex<old.stageIndex || next.longTermCount>old.longTermCount;
    });
    recordChange(farm,data);
    farm = data;
    addOwnedStatueSpecies();
    const mid=data.plots[GMAX_CENTER];
    if (recipeState.land!==key || replaced || !sameRecipeGroup(mid) || mid.cropId!==recipeState.crop)
      resetRecipe(mid.cropId);
    observedAt = Date.now();
    merging = storageMode() ? !!selected?.center : cfg.mode === 'gmax' && cfg.useGold && !!farm.player.hasGoldenHoe;
    if (farm.player.offlineMode) throw Error('请先关闭离线模式');
  }

  // ===================== 状态 =====================
  let running = false;
  let busy = false;
  let userId = null;
  let boot = null;
  let farm = null;
  const exhausted = {};     // itemId -> 时间戳：这一小时买不到了
  const stats = { actions: 0, harvests: 0, gmaxOk: 0, buys: 0, errors: 0, batches:0, requests:0 };
  let observedAt=0, preview=null, failures=0, pauseMs=0, scoped=false;
  let stockRequests=null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const newRequestId = () => globalThis.crypto?.randomUUID?.() ||
    `fsfarm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  async function api(path, body) {
    if(body && path==='/FSfarm/api/tech-tree/unlock' && (!running || !researching() || !techData))
      throw Error('仅科技模式可解锁节点');
    if (body && !['farm/action','farm/aid/claim','shop/buy','tech-tree/unlock','backyard/action','backyard/fishing/trap',
      'workshop/claim','workshop/claim-all','workshop/dismantle-fish','workshop/dismantle-animal','workshop/start','workshop/batch/start']
      .some(route=>path==='/FSfarm/api/'+route))
      throw Error('未授权的操作，粮食回收请手动进行');
    const init = { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' } };
    if (body) init.body = JSON.stringify(body);
    if (preview) throw Error('测算阶段禁止请求');
    stats.requests++;
    let res;
    try { res=await fetch(path,{...init,signal:AbortSignal.timeout(30000)}); }
    catch(e) {
      if (body) throw Error('提交结果未知，已暂停，请刷新核对后再开始');
      throw Object.assign(new Error('读取超时或网络中断'),{retry:true});
    }
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok || (data && data.ok === false)) {
      const err = new Error((data && (data.error || data.message)) || `HTTP ${res.status}`);
      err.status = res.status;
      err.readOnly = !body;
      err.retry = res.status===429 || (!body && res.status>=500);
      const hint=res.headers?.get('Retry-After');
      if (hint) err.after=Number.isFinite(+hint)?Number(hint)*1000:Date.parse(hint)-Date.now();
      throw err;
    }
    if (!data) throw Error('响应为空，停止以免重复操作');
    if(body) pendingAction={path,body};
    return data;
  }

  async function loadBoot(expected=null) {
    const fresh=await api('/FSfarm/api/bootstrap');
    if(expected && expected!==fresh.currentUserId) throw Error('账号已变化，已暂停');
    boot=fresh;
    userId = boot.currentUserId;
    if (!userId) throw Error('请登录');
    for (const k of Object.keys(SEED_ITEM)) delete SEED_ITEM[k];
    for (const item of boot.shopItems)
      if (item.category === 'SEED' && item.enabled && !item.landLocked)
        SEED_ITEM[item.cropId] = String(item.id);
    species=collectibleSpecies();
    if (panel) for (const crop of boot.crops) {
      if (!SEED_ITEM[crop.id] || crop.ornamental || shopItem(SEED_ITEM[crop.id])?.techLocked === true) continue;
      for (const sel of panel.querySelectorAll('#fsa-main')) {
        if (![...sel.options].some(o=>o.value===crop.id)) sel.add(new Option(crop.name,crop.id));
        sel.value=cfg.mainCrop;
      }
    }
  }
  async function loadFarm() {
    acceptFarm(await api(`/FSfarm/api/farm?userId=${encodeURIComponent(userId)}`));
    return farm;
  }

  let aidBlockedUntil=0;
  async function claimFarmAid(){
    if(!running || cfg.autoClaimAid===false || !farm?.farmAid?.enabled ||
       farm.farmAid.claimedToday===true || Date.now()<aidBlockedUntil) return false;
    try {
      const res=await api('/FSfarm/api/farm/aid/claim',{});
      log('领取助农资金：'+stripEmoji(res.message||('+'+Number(res.amount||0))));
      await sleep(cfg.actionGapMs);
      if(running) await loadFarm();
      return true;
    } catch(e) {
      // 跨日刷新延迟或当天已经领过：不要因为这份免费补贴停下整个脚本。
      if([400,409,422].includes(e.status)){
        aidBlockedUntil=Date.now()+3600000;
        log('助农资金暂不可领取：'+e.message,true);
        return false;
      }
      throw e;
    }
  }

  // 执行一次地块操作；成功后用返回的 farm 更新状态
  async function act(slot, action, extra = {}) {
    if (!running) return false;
    if (preview) {
      if (!preview.has(slot)) preview.set(slot,{slot,action,extra});
      return false;
    }
    try {
      const res = await api('/FSfarm/api/farm/action', { userId, slot, action, ...extra });
      stats.actions++;
      if (res.farm) acceptFarm(res.farm); else await loadFarm();
      log(`${slot + 1}号地 ${actionName(action, extra)}：${stripEmoji(res.message || 'OK')}`);
      await sleep(cfg.actionGapMs);
      return true;
    } catch (e) {
      if (e.readOnly || e.status !== 400) throw e;
      stats.errors++;
      log(`${slot + 1}号地 ${actionName(action, extra)} 失败：${e.message}`, true);
      await sleep(cfg.actionGapMs);
      return false;
    }
  }

  function actionName(a, extra) {
    const m = { plant: '播种', water: '浇水', weed: '除草', fertilize: '施肥', compost: '沤肥', harvest: '采收', clear: '清理' };
    let s = m[a] || a;
    if (a === 'fertilize') s += `(${itemName(extra.itemId)})`;
    if (a === 'plant') s += `(${cropName(extra.cropId)})`;
    return s;
  }
  const itemName = (id) => boot?.shopItems?.find((i) => String(i.id) === String(id))?.name || id;
  const cropName = (id) => boot?.crops?.find((c) => c.id === id)?.name || id;
  const stripEmoji = (s) => String(s).replace(/<:[^>]+>/g, '').trim();

  // ===================== 商店 =====================
  function shopItem(id) { return boot.shopItems.find((i) => String(i.id) === String(id)); }
  function toolQty(id) { return Number(farm?.player?.tools?.[id] ?? 0); }
  function seedQty(crop) { return Number(farm?.player?.seeds?.[crop] ?? 0); }

  function isExhausted(id) {
    const t = exhausted[id];
    if (!t) return false;
    if (Date.now() - t > 10 * 60 * 1000) { delete exhausted[id]; return false; } // 10 分钟后再试
    return true;
  }

  const youngNames={chicken:'小鸡幼崽',pig:'猪仔'};
  const shopIngredients=new Set(['盒装牛奶','黄油','酱料','糖','饮用水','可可脂块','大料包']);
  // 每个账号独立保存尚未核实的购买，重启后先核对库存。
  const receiptKey=()=> 'fsfarm_pending_v1:'+userId;
  let receipts=new Map();
  function restoreReceipts(){
    receipts=new Map(JSON.parse(localStorage.getItem(receiptKey())||'[]'));
  }
  function receipt(key,value){
    if(value)receipts.set(key,value);
    else if(!receipts.delete(key))return;
    localStorage.setItem(receiptKey(),JSON.stringify([...receipts]));
  }
  function checkIngredients(w,stock,fresh=false){
    if(!Array.isArray(w.materialInventory))return;
    for(const [key,r] of receipts){
      if(!key.startsWith('food:'))continue;
      if((stock.get(key)||0)>=r.expected){receipt(key,null);continue;}
      // 只对服务器已确认成功的订单，在十分钟后用两次独立库存读取核对缺口。
      if(!fresh||!r.confirmed||Date.now()-r.at<600000)continue;
      if(!r.checked)receipt(key,{...r,checked:Date.now()});
      else if(Date.now()-r.checked>=60000){
        receipt(key,null);
        log('食材库存已重新核对，将按当前缺口计算采购');
      }
    }
  }
  const cageItem=i=>i?.enabled&&(i.toolKind==='FISH_CAGE'||i.name==='捕鱼笼')&&i.price>0&&i.price<=500;
  const isIngredient=i=>i?.category==='FARM_FOOD'&&shopIngredients.has(i.name)&&
    i.enabled&&!i.landLocked&&!i.techLocked&&i.stock!==0&&Number(i.price)>0&&!Number(i.jishiPrice);
  async function buy(itemId, qty, purpose=null, stockBefore=0) {
    if (!running || !itemId || !cfg.autoBuy || isExhausted(itemId)) return false;
    const item = shopItem(itemId);
    const key=purpose==='ingredient'?'food:'+itemId:youngNames[purpose]?purpose:null;
    if(key&&receipts.has(key))return false;
    if(purpose==='cage'){
      if(preview||qty!==1||!activeExtras().cages||!cageItem(item))return false;
    }else if(purpose==='ingredient'){
      if(preview||!isIngredient(item)||!(linkedCraft()||linkedDiscovery())||
         !Number.isSafeInteger(qty)||qty<1)return false;
    }else if(purpose){
      const opt=activeExtras();
      if(!(purpose==='chicken'?opt.buyChick:purpose==='pig'&&opt.buyPig) ||
         item?.name!==youngNames[purpose] || item.category!=='SEED' || qty!==1 ||
         !(Number(item.price)>0) || preview) return false;
    }else if((researching()||recipeGrowing()) && !(item?.category==='SEED' && boot.crops.some(c=>SEED_ITEM[c.id]===String(itemId)) ||
       item?.toolKind==='FERTILIZER' && [ITEM.normal,ITEM.high].includes(String(itemId)))) return false;
    if (!item?.enabled || item.landLocked || item.techLocked === true || item.stock === 0 ||
        !(Number(item.price)>0 || Number(item.jishiPrice)>0 || techFree(item))) return false;
    if (preview) {
      if (stockRequests && itemId!==ITEM.gold && preview.size===0 && !stockRequests.size)
        stockRequests.set(itemId,qty);
      return false;
    }
    const price = Number(item.price) || 0;
    const money = Number(farm?.player?.seniority ?? 0);
    const reserve=(purpose||researching()||recipeGrowing())?techReserve():cfg.reserve;
    if(!Number.isFinite(money) || !Number.isFinite(reserve)) return false;
    // 服务器按「先鸡屎、后资历」结算，不能因为鸡屎够一份就拒绝购买。
    const shitPrice=Number(item.jishiPrice)||0;
    const shit=Number(farm?.player?.chickenShit??0);
    const shitUnits=shitPrice>0 && Number.isFinite(shit)?Math.floor((shit+1e-9)/shitPrice):0;
    const cashUnits=price>0?Math.max(0,Math.floor((money-reserve)/price)):0;
    const maxAfford=techFree(item)?Infinity:shitUnits+cashUnits;
    const n = Math.min(qty, maxAfford, item.stock==null?Infinity:Number(item.stock));
    if (n < 1) { exhausted[itemId] = Date.now(); log(`资历或鸡屎不足（资历保留 ${reserve}），不再购买 ${item.name}`, true); return false; }
    // 指定数量必须全部买到，否则整笔失败：买不到就减半再试（限购剩得不多时也能买到一部分）
    let lastErr = '';
    for (let q = n; running && q >= 1; q = q > 1 ? Math.floor(q / 2) : 0) {
      const requestId=newRequestId();
      const pending={at:Date.now(),expected:Number(stockBefore)+q,requestId};
      if(key)receipt(key,pending);
      let res;
      try{
        res=await api('/FSfarm/api/shop/buy',{userId,itemId:String(itemId),quantity:q,requestId,checkOnly:false});
      }catch(e){
        if(key&&[400,422,429].includes(e.status))receipt(key,null);
        if(e.status!==400)throw e;
        lastErr=e.message;
        await sleep(cfg.actionGapMs);
        continue;
      }
      // 只有下单本身被拒绝才减量。后续读取失败不能重发订单。
      if(key)receipt(key,{...pending,confirmed:true});
      stats.buys++;
      log('购买 '+item.name+' ×'+q+'：'+stripEmoji(res.message||'OK'));
      if(res.farm)acceptFarm(res.farm);else await loadFarm();
      await sleep(cfg.actionGapMs);
      return true;
    }
    // 连 1 个都买不到：限购满了 / 不是本土地能买的商品，过一阵再试
    exhausted[itemId] = Date.now();
    log(`购买 ${item.name} 失败：${lastErr}`, true);
    return false;
  }

  function reserveForCenter(id,slot) {
    // 两组巨大化按小时运行时，触发格还要按主方案吃普通肥/高级肥。
    // 外围批量施肥不能把最后几份用光；触发格自己可使用预留的份额。
    if(usesTeams() && kind==='gold' && hourly()){
      if(![ITEM.normal,ITEM.high].includes(String(id))) return 0;
      if(teams.some(g=>g.focus===slot)) return 0;
      return Math.max(1,teams.filter(g=>!g.drain).length);
    }
    if (!(merging || (usesTeams() && kind==='max'))) return 0;
    if (slot===GMAX_CENTER && (!collectionMode() || farm.plots[slot]?.buff)) return 0;
    return [ITEM.normal,ITEM.high].includes(String(id))?1:0;
  }
  async function ensureTool(id,slot=GMAX_CENTER) {
    const keep=reserveForCenter(id,slot);
    if (toolQty(id) > keep) return true;
    await buy(id, researching() || recipeGrowing() || id === ITEM.gold ? 1 : cfg.buyBatch);
    return toolQty(id) > keep;
  }
  async function ensureSeed(crop) {
    if (seedQty(crop) >= 1) return true;
    await buy(SEED_ITEM[crop], researching()||recipeGrowing()?1:cfg.buyBatch);
    return seedQty(crop) >= 1;
  }

  function fillerCrop() {
    if (cfg.fillerCrop !== 'auto') return cfg.fillerCrop;
    // 选种子最便宜的；同价优先小麦：阶段 30 分钟，普通肥料(30)刚好推一个阶段，不会溢出到结果期
    const cands = Object.keys(SEED_ITEM).filter(c=>!boot.crops.find(x=>x.id===c)?.ornamental &&
      shopItem(SEED_ITEM[c])?.techLocked !== true).map((c) => ({ c, p: Number(shopItem(SEED_ITEM[c])?.price ?? 999) }));
    cands.sort((a, b) => a.p - b.p);
    return cands[0].c;
  }

  // 主作物用的肥料优先级（按产量加成高低）；红土地优先史丹利
  function yieldFertOrder() {
    const red = farm?.land?.key === 'red_land';
    return red && toolQty(ITEM.stanley) ? [ITEM.stanley, ITEM.high, ITEM.normal] : [ITEM.high, ITEM.normal];
  }
  // 垫底作物只需要尽快到花期：先用便宜的
  function pushFertOrder() {
    const red = farm?.land?.key === 'red_land';
    return red && toolQty(ITEM.stanley) ? [ITEM.normal, ITEM.stanley, ITEM.high] : [ITEM.normal, ITEM.high];
  }

  // 这一下施肥会不会把「下一个阶段」整段跳过（跳过的阶段不能浇水除草，要浇水的土地还会 ×0.8）
  function wouldSkipStage(p, itemId) {
    const crop = boot.crops.find((c) => c.id === p.cropId);
    const item = shopItem(itemId);
    if (!crop || !item || p.stageIndex >= 2) return false;           // 花期施肥直接进结果期，不算跳阶段
    const speed = Number(farm.land.growthSpeedMultiplier || 1) * (p.dry ? 0.5 : 1);
    const remainBase = (Number(p.remainRealMs) / 60000) * speed;     // 本阶段还差多少「作物分钟」
    const acc = Number(item.effectiveGrowthMinutes??item.growthMinutes??0);
    const nextLen = Number(crop.growMinutes[p.stageIndex + 1] || 0);
    return acc - remainBase >= nextLen - 0.01;
  }

  // 这一下施肥会不会直接把作物推进结果期（垫底作物进了结果期可能凑成 2×2 巨大化，沤肥就白做了）
  function wouldReachFruit(p, itemId) {
    const crop = boot.crops.find((c) => c.id === p.cropId);
    const item = shopItem(itemId);
    if (!crop || !item) return false;
    const speed = Number(farm.land.growthSpeedMultiplier || 1) * (p.dry ? 0.5 : 1);
    let left = Number(item.effectiveGrowthMinutes??item.growthMinutes??0) - (Number(p.remainRealMs) / 60000) * speed;
    for (let s = p.stageIndex + 1; s < 3; s++) { if (left < Number(crop.growMinutes[s]) - 0.01) return false; left -= Number(crop.growMinutes[s]); }
    return true;
  }

  // 按顺序挑第一个可用的肥料；avoidSkip 时跳过会整段跳阶段的肥料；avoidFruit 时跳过会直接进结果期的肥料
  async function fertilizeWithOrder(p, order, avoidSkip = false, avoidFruit = false) {
    for (const id of order) {
      if (avoidSkip && wouldSkipStage(p, id)) continue;
      if (avoidFruit && wouldReachFruit(p, id)) continue;
      // 给九格配方预留最后一份普通肥和高级肥
      if (merging && [ITEM.normal, ITEM.high].includes(id) && toolQty(id) <= 1) {
        if (!cfg.autoBuy || isExhausted(id)) continue;
        await buy(id, cfg.buyBatch);
        if (toolQty(id) <= 1) continue;
      }
      if (toolQty(id) < 1 && !(await ensureTool(id))) continue;
      return act(p.slot, 'fertilize', { itemId: id });
    }
    return false; // 都没有：让它自然长
  }
  const needsWater = () => !!farm?.land?.needsWater;

  // 单一作物可独立兑换的资历。双属性库存只能扣一次。
  function saleValue(crop, shop) {
    const names = { staple:'主粮', fruit:'水果', vegetable:'蔬菜' };
    const allowed = new Set([crop.name, ...(crop.attributes || []).map(k=>names[k])]);
    let best = 0;
    for (const row of shop) {
      // 持续轮种只按不限库存、不限次数的资历回收估值。
      if (row.category !== 'FARM_RECYCLE' || !(row.rewardSeniority > 0) ||
          row.enabled === false || row.stock != null || row.perUserLimit > 0) continue;
      let count = 0;
      for (const term of String(row.costText).split(/\s*\+\s*/)) {
        const m = term.match(/^(.+?)\s*×\s*(\d+)$/);
        if (!m || !allowed.has(m[1]) || !(+m[2])) { count = 0; break; }
        count += +m[2];
      }
      if (count) best = Math.max(best, row.rewardSeniority / count);
    }
    return best;
  }

  // 只读提示，不参与播种或采收决策。
  function expectedTax(t,[p,win,loss],rounds,base){
    if(!(rounds>0)) return farmTax(+t.day,+t.week,base);
    // 端点单独处理，避免 (1-p)^rounds 与 p/(1-p) 产生 0×Infinity。
    if(!(p>0)) return farmTax(+t.day,+t.week,base+loss*rounds);
    if(p>=1) return farmTax(+t.day,+t.week,base+win*rounds);
    let probability=(1-p)**rounds, sum=0;
    for(let k=0;k<=rounds;k++){
      sum+=probability*farmTax(+t.day,+t.week,base+win*k+loss*(rounds-k));
      probability*=((rounds-k)/(k+1))*(p/(1-p));
    }
    return sum;
  }
  function farmTax(day,week,gross,industrial=false){
    function portion(used,brackets){
      let tax=0, prev=0;
      for(const [end,rate] of brackets){
        tax+=Math.max(0,Math.min(used+gross,end)-Math.max(prev,used))*rate;
        prev=end;
      }
      return tax;
    }
    if(industrial) return Math.round(Math.max(
      portion(day,[[1500,0],[3000,.2],[6000,.35],[Infinity,.99]]),
      portion(week,[[6000,0],[10500,.3],[15000,.5],[30000,.7],[Infinity,.99]])));
    return Math.round(Math.max(
      portion(day,[[3000,0],[6000,.3],[15000,.7],[Infinity,.99]]),
      portion(week,[[15000,0],[22500,.3],[30000,.5],[60000,.7],[Infinity,.99]])));
  }
  function taxBudget(t=farm.tax) {
    if (!t || t.configured===false) return null;
    const remaining=(used,limit,rate)=> {
      if (Number(rate)>=99) return 0;
      if (used==null || used==='' || !Number.isFinite(+used) || +used<0) return null;
      return Math.max(0,limit-Number(used));
    };
    const day=remaining(t.day,15000,t.dayRate);
    const week=remaining(t.week,60000,t.weekRate);
    if (day===null || week===null) return null;
    return {day,week,room:Math.min(day,week)};
  }
  function manualBatches(qty,units,reward,room) {
    if (!(units>0 && reward>0)) return 0;
    // 门槛本身仍在前一段，只有超出部分进入 99% 档。
    return Math.min(Math.floor(qty/units),Math.floor(room/reward));
  }
  function warehouseValue(keep=new Map()) {
    let total=0;
    for (const crop of boot.crops) {
      const qty=Math.max(0,Number(farm.player.crops?.[crop.id]||0)-(keep.get(crop.id)||0));
      if (!qty) continue;
      let best=0;
      for (const row of boot.shopItems) {
        if (!saleValue(crop,[row])) continue;
        const units=String(row.costText).split('+').reduce((n,s)=>n+Number(s.split('×')[1]),0);
        best=Math.max(best,Math.floor(qty/units)*row.rewardSeniority);
      }
      total+=best;
    }
    return total;
  }
  function showManualGuide() {
    if (!panel || !boot || !farm) return;
    const budget=taxBudget(), t=farm.tax;
    const gross=warehouseValue();
    const lines=['手动回收 · 库存约 '+gross+' 资历'];
    const rate=v=>v!=null && v!=='' && Number.isFinite(+v)?Number(v)+'%':'未知';
    if (budget) lines.push('下一元边际税率 · 日 '+rate(t.dayRate)+' / 周 '+rate(t.weekRate),
      '距 99% 档 · 日余 '+budget.day+' / 周余 '+budget.week+' 资历',
      '日、周分别分段计税，取较高税额，不叠加。');
    if (budget) lines.push('免税剩余 '+Math.max(0,Math.min(3000-t.day,15000-t.week))+
      ' · 若一次全兑预计到账 '+(gross-farmTax(+t.day,+t.week,gross))+' 资历');
    if (budget && gross>budget.room) lines.push('若全兑，进入 99% 档的部分 · 日 '+
      Math.max(0,gross-budget.day)+' / 周 '+Math.max(0,gross-budget.week)+' 资历（勿相加）');
    if (!budget) lines.push(t?.configured===false?'农税未启用':'税档数据不全，请核对游戏回收预览。');
    else if (!budget.room) lines.push('下一元进入 99% 档，建议暂存。种植和采收继续。');
    else {
      lines.push('以下各项单独估算，可避开 99% 档，仍可能缴税。勿相加。');
      for (const crop of boot.crops) {
        const qty=Number(farm.player.crops?.[crop.id]||0);
        if (!qty) continue;
        const row=boot.shopItems.filter(i=>saleValue(crop,[i])>0)
          .sort((a,b)=>saleValue(crop,[b])-saleValue(crop,[a]))[0];
        if (!row) continue;
        const units=String(row.costText).split('+').reduce((n,s)=>n+Number(s.split('×')[1]),0);
        const batches=manualBatches(qty,units,row.rewardSeniority,budget.room);
        lines.push(crop.name+' ×'+qty+' · '+row.name+' 最多 '+batches+' 组（ '+batches*row.rewardSeniority+'）');
      }
    }
    panel.querySelector('#fsa-guide').textContent=lines.join('\n');
  }
  const techFree=i=>i.techFree===true && i.price===0 && !(i.jishiPrice>0);
  function materialQuote(i,land) {
    const current=farm?.land;
    const local=current?.key===land.key;
    const raw=Number(i.originalPrice??i.price);
    const price=techFree(i)?0:local && i.price>0?Number(i.price):
      raw>0?Math.ceil(raw*(100-(land.shopDiscountPct||0))/100):null;
    // v2.1 的 rawGrowthMinutes 不含科技，effectiveGrowthMinutes 已计入科技和当前土地。
    const effective=Number(i.effectiveGrowthMinutes);
    const base=effective>0 && current?.fertilizerGrowthMultiplier>0?
      effective/current.fertilizerGrowthMultiplier:Number(i.rawGrowthMinutes);
    const minutes=local && effective>0?effective:Math.round(base*land.fertilizerGrowthMultiplier*10000)/10000;
    return {price,minutes};
  }
  const fieldCount=()=>farm?.plots?.length||12;
  function optimize(land,byHour=false,tech=null) {
    // 以统一货值比较生产成本，允许跨日存粮。
    const target=1000;
    const shop = boot.shopItems.filter(i=>i.enabled && i.stock !== 0 && i.techLocked !== true &&
      (!i.redLandOnly || land.key === 'red_land'));
    const prices = {}, caps = {}, free = {
      28:land.dailyFreeNormalFertilizer || 0, 29:land.dailyFreeAdvancedFertilizer || 0,
      50:land.dailyFreeStanleyFertilizer || 0
    };
    const fert = [];
    const seedIds=new Set(Object.values(SEED_ITEM));
    for (const i of shop) {
      const id = String(i.id);
      if(!seedIds.has(id) && i.toolKind!=='FERTILIZER') continue;
      const {price,minutes}=materialQuote(i,land);
      if (price===null) continue;
      prices[id] = price;
      caps[id] = i.perUserLimit > 0 && i.limitResetHours > 0
        ? 24 * i.perUserLimit / i.limitResetHours : Infinity;
      if (i.toolKind !== 'FERTILIZER' || (id === ITEM.gold && !cfg.useGold)) continue;
      if(tech && !recipeIds.includes(id)) continue;
      if (Number.isFinite(minutes)) fert.push({id,minutes,pct:Number(i.yieldPct)||0});
    }
    const recipe = ['28','29','30'].map(id=>fert.find(f=>f.id===id));
    const canMerge = farm.player.hasGoldenHoe && recipe.every(f=>f?.minutes > 0);
    const delay = (cfg.tickMs + fieldCount()*cfg.actionGapMs)/60000;
    const speed = land.growthSpeedMultiplier;
    const fills = [null], mains = [];
    for (const crop of boot.crops) {
      if (crop.ornamental) continue;
      const seed = SEED_ITEM[crop.id];
      if (!(seed in prices) || crop.growMinutes?.length !== 3 || !crop.growMinutes.every(n=>n>0)) continue;
      const value = tech ? Number(crop.id===tech.id) : saleValue(crop,shop);
      // 逐阶段枚举，进度可溢出，需浇水时避免越过完整阶段。
      function visit(end, stage, carry, time, pct, seq) {
        if (stage >= end) {
          if (byHour && end===2 && carry>=crop.growMinutes[2]) return;
          const plan = {crop,seed,seq,time:time+2*delay,pct,value};
          if (end===2) fills.push(plan);
          else if (value>0 && (tech || byHour || !storageMode() || cfg.mainCrop==='auto' || crop.id===cfg.mainCrop)) mains.push(plan);
          return;
        }
        const left = crop.growMinutes[stage]-carry;
        if (left <= 0) {
          if (!land.needsWater) visit(end,stage+1,-left,time,pct,[...seq,null]);
          return;
        }
        for (const f of [null,...fert]) {
          if(tech && end===2 && f?.id===ITEM.gold) continue;
          const work = left - (f?.minutes || 0);
          if (end===2 && stage===1 && -work >= crop.growMinutes[2]) continue;
          const turns = (land.needsWater?1:0)+(end===3 && !land.autoWeed?1:0)+(f?1:0);
          visit(end,stage+1,Math.max(0,-work),time+Math.max(turns*delay,work/speed),
            pct+(f?.pct||0),[...seq,f?.id||null]);
        }
      }
      visit(2,0,0,0,0,[]);
      if (value>0) visit(3,0,0,0,0,[]);
    }
    if (byHour) return rateCompare({land,prices,caps,free,recipe,canMerge,delay,mains,fills,tech});
    let best = null;
    // 单种或九格极巨化加三格同品种单种，按同一周期折算。
    const count=fieldCount();
    function score(main,fill,center) {
      const usage = {};
      const add = (id,n)=>{ if(id) usage[id]=(usage[id]||0)+n; };
      add(main.seed,count);
      if (fill) { add(fill.seed,count); for(const id of fill.seq) add(id,count); }
      for (const id of main.seq) add(id,center?count-1:count);
      if (center) for(const f of recipe) add(f.id,1);
      const base = main.crop.harvestAmount * land.harvestMultiplier;
      const harvest = pct=>Math.max(1,Math.floor(base*(1+3*0.1+pct/100)*
        (fill ? farm.player.nextCompostMultiplier : 1)));
      const ordinary = harvest(main.pct);
      let yield12 = ordinary*count;
      if (center) {
        const middle = harvest(recipe.reduce((n,f)=>n+f.pct,0));
        yield12 = (count-9)*ordinary + .75*18*middle + .25*(8*ordinary+middle);
      }
      const minutes = (fill?.time||0)+Math.max(main.time,center?.time||0)+(center?3*delay:0);
      let cycles = Math.min(1440/minutes,target/(yield12*main.value));
      for (const id in usage) cycles = Math.min(cycles,(caps[id]+(free[id]||0))/usage[id]);
      const plots=Math.ceil(cycles*count-1e-9);
      if (center && plots<count) return;
      let cost = 0;
      for (const id in usage) cost += prices[id]*Math.max(0,Math.ceil(usage[id]*plots/count-1e-9)-(free[id]||0));
      const net = yield12*main.value*cycles-cost;
      if (Number.isFinite(net) && (!best || net>best.net || (net===best.net && minutes<best.minutes)))
        best={main,fill,center,net,minutes,cycles,cost,yield12,plots};
    }
    const centers = new Map();
    for (const m of mains) {
      const ids=m.seq.filter(Boolean);
      if (ids.length>2 || ids.some((id,i)=>id!==['28','29'][i])) continue;
      if (!centers.has(m.crop.id) || centers.get(m.crop.id).time>m.time) centers.set(m.crop.id,m);
    }
    for (const main of mains) for (const fill of fills) {
      score(main,fill,null);
      if (fill && canMerge && centers.has(main.crop.id)) score(main,fill,centers.get(main.crop.id));
    }
    return best;
  }

  // 单位时间模式按持续生产比较。组与侧格独立轮作，合用同一份限购和每日赠肥。
  const layoutsText={single:'全田单种',gold:'两组巨大化 + 侧格',max:'极巨化 + 侧格'};
  const hourly=()=>cfg.mode==='hourly'||cashMode();
  const usesTeams=()=>Object.hasOwn(recipes,cfg.mode) || (hourly() && !!selected && selected.strategy!=='single');
  function rateCompare({land,prices,caps,free,recipe,canMerge,delay,mains,fills,tech}) {
    const cash=cashMode() && farm.tax?.configured!==false;
    if(cash && !taxBudget()) throw Error('缺少累计税额，无法测算收益');
    const rows={single:null,gold:null,max:null}, options={single:[],gold:[],max:[]};
    const ids=Object.keys(prices);
    const limits=ids.map(id=>(caps[id]+(free[id]||0))/24);
    const crops=new Map();
    const yieldOf=(plan,pct,buff)=>Math.max(1,Math.floor(plan.crop.harvestAmount *
      land.harvestMultiplier*(1+3*0.1+pct/100)*(buff?farm.player.nextCompostMultiplier:1)));
    const used=(p)=>[p.seed,...p.seq.filter(Boolean)];
    for (const m of mains) {
      const c=m.crop.id;
      if (!crops.has(c)) crops.set(c,{gold:[],max:null});
      const key=crops.get(c);
      const applied=m.seq.filter(Boolean);
      if (applied.at(-1)===ITEM.gold && applied.filter(id=>id===ITEM.gold).length===1)
        key.gold.push(m);
      if (applied.length<=2 && applied.every((id,i)=>id===recipeIds[i])) {
        const span=m.time+(3-applied.length)*delay;
        if (!key.max || span<key.max.span) key.max={m,span};
      }
    }
    // 每个候选按一次完整轮作建账，保留同品种中没有被全面超越的组合。
    function offer(strategy,main,fill,center,minutes,yieldN,items,outcomes=null,yieldOutcomes=null) {
      if(tech){
        tech.offer({strategy,main,fill,center,minutes,yieldN,items,outcomes,yieldOutcomes},prices);
        return;
      }
      const use=ids.map(()=>0);
      for (const [list,n] of items) for (const id of list) use[ids.indexOf(id)]+=n;
      const gross=yieldN*main.value;
      const margin=gross-use.reduce((v,n,i)=>v+n*prices[ids[i]],0);
      const bestCase=margin+use.reduce((v,n,i)=>v+(free[ids[i]]?n*prices[ids[i]]:0),0);
      if (!(bestCase>0 && minutes>0)) return;
      const list=options[strategy];
      // 只移除在相同受限物资消耗下更慢且利润更低的方案。
      const group=main.crop.id+'|'+use.map((n,i)=>Number.isFinite(limits[i])||free[ids[i]]?n:0).join(',');
      const candidate={bestCase,group,strategy,main,fill,center,minutes,yieldN,gross,margin,use,ids,outcomes,yieldOutcomes};
      for(let i=list.length-1;i>=0;i--){
        const old=list[i];
        if (group!==old.group) continue;
        if (old.margin>=margin && old.minutes<=minutes && (!cash || old.gross<=gross)) return;
        if (margin>=old.margin && minutes<=old.minutes && (!cash || gross<=old.gross)) list.splice(i,1);
      }
      list.push(candidate);
    }
    const chance=boot.config?.giantProbabilityPct;
    const normalChance=Number.isFinite(chance) && chance>=0 && chance<=100?chance/100:0.05, extremeChance=0.75;
    for(const main of mains) for(const fill of fills) {
      const buff=!!fill, prep=fill?.time||0, outer=yieldOf(main,main.pct,buff);
      const materials=[...used(main),...(fill?used(fill):[])];
      if (main.seq.includes(ITEM.gold)) continue;
      const harvest=tech?.existingBuff?Math.max(1,Math.floor(main.crop.harvestAmount*
        land.harvestMultiplier*(1.3+main.pct/100)*tech.existingBuff)):outer;
      offer('single',main,fill,null,prep+main.time,harvest,[[materials,1]]);
      if (!canMerge || !buff) continue;
      const {max,gold}=crops.get(main.crop.id);
      const base=[main.seed,...used(fill)];
      if (max) {
        const middle=yieldOf(main,recipe.reduce((s,f)=>s+f.pct,0),true);
        // 失败按九格分收，不计后续偶然合并。
        const winYield=18*middle, lossYield=middle+8*outer;
        const expected=extremeChance*winYield+(1-extremeChance)*lossYield;
        const minutes=prep+Math.max(main.time,max.m.time)+(3-max.m.seq.filter(Boolean).length+2)*delay;
        offer('max',main,fill,max.m,minutes,expected,[[materials,8],[base,1],[recipeIds,1]],
          [extremeChance,winYield*main.value,lossYield*main.value],
          [extremeChance,winYield,lossYield]);
      }
      for (const trigger of gold) {
        // 三格先熟再种触发格。已有成熟格各有一次提前合并的机会。
        const reach=(1-normalChance)**3;
        const winYield=6*yieldOf(main,trigger.pct,true), lossYield=6*outer;
        const expected=reach*winYield+(1-reach)*lossYield;
        const minutes=prep+main.time+2*delay+reach*trigger.time+(1-reach)*delay;
        offer('gold',main,fill,trigger,minutes,expected,[[materials,3],[base,1],[trigger.seq.filter(Boolean),tech?1:reach]],
          [reach,winYield*main.value,lossYield*main.value],
          [reach,winYield,lossYield]);
      }
    }
    if(tech) return tech.best();
    // x、y 为主区与副区每小时轮数。线性约束与赠肥折点的交点中取净值最高者。
    const relevant=ids.map((id,i)=>i).filter(i=>Number.isFinite(limits[i])||free[ids[i]]);
    function compare(a,b,n,m) {
      const k=a.strategy;
      const xMax=60/a.minutes, yMax=b?60/b.minutes:0;
      if(rows[k] && a.bestCase*xMax*n+(b?b.bestCase*yMax*m:0)<=rows[k].net) return;
      const u=a.use.map(v=>v*n), v=b?b.use.map(t=>t*m):ids.map(()=>0);
      // 共享限购按占地预留最低配额，避免把低收益区域无限期闲置。
      let xMin=xMax,yMin=yMax;
      for(const i of relevant){
        if(u[i]) xMin=Math.min(xMin,limits[i]*(k==='single'?1:(k==='gold'?8:9)/fieldCount())/u[i]);
        if(v[i]) yMin=Math.min(yMin,limits[i]*(1-(k==='gold'?8:9)/fieldCount())/v[i]);
      }
      if(cashMode()){
        // 只计算能在整小时内完成的轮次。可降低频率，避免高税档下的亏损轮次。
        const xmax=Math.floor(xMax+1e-8), ymax=Math.floor(yMax+1e-8);
        if(!xmax || (b && !ymax)) return;
        for(let x=xmax;x>=1;x--){
          if(rows[k] && a.bestCase*x*n+(b?b.bestCase*ymax*m:0)<=rows[k].net) break;
          let cap=ymax;
          for(const z of relevant) if(v[z]) cap=Math.min(cap,Math.floor((limits[z]-u[z]*x+1e-7)/v[z]));
          for(let y=cap;y>=(b?1:0);y--){
            if(rows[k] && a.bestCase*x*n+(b?b.bestCase*y*m:0)<=rows[k].net) break;
            const sideGross=b?b.gross*y*m:0;
            const gross=a.gross*x*n+sideGross;
            let cost=gross-a.margin*x*n-(b?b.margin*y*m:0);
            for(const z of relevant){
              const qty=u[z]*x+v[z]*y;
              if(qty>limits[z]+1e-7){cost=Infinity;break;}
              cost-=Math.min(qty,(free[ids[z]]||0)/24)*prices[ids[z]];
            }
            if(!Number.isFinite(cost)) continue;
            let tax=cash?farmTax(+farm.tax.day,+farm.tax.week,gross):0;
            if(rows[k] && gross-cost-tax+1<=rows[k].net) continue;
            if(cash && a.outcomes) tax=expectedTax(farm.tax,a.outcomes,x*n,sideGross);
            const net=gross-cost-tax;
            if(!rows[k] || net>rows[k].net+1e-7)
              rows[k]={...a,net,gross,cost,tax,period:60/x,rounds:x,side:b?{...b,period:60/y,rounds:y}:null};
          }
        }
        return;
      }
      const lines=[[1,0,xMax],[0,1,yMax]];
      if(xMin<xMax) lines.push([1,0,xMin]);
      if(yMin<yMax) lines.push([0,1,yMin]);
      for(const i of relevant){
        if (!u[i]&&!v[i]) continue;
        if (Number.isFinite(limits[i])) lines.push([u[i],v[i],limits[i]]);
        if (free[ids[i]]) lines.push([u[i],v[i],free[ids[i]]/24]);
      }
      for(let i=0;i<lines.length;i++)for(let j=i+1;j<lines.length;j++){
        const [p,q,r]=lines[i], [s,t,w]=lines[j], det=p*t-q*s;
        if (!det) continue;
        const x=(r*t-w*q)/det, y=(p*w-s*r)/det;
        if (x<=0 || x<xMin-1e-8 || x>xMax+1e-8 || y<yMin-1e-8 || y>yMax+1e-8 || (b && y===0)) continue;
        let net=a.margin*x*n+(b?b.margin*y*m:0);
        for(const z of relevant) {
          const qty=u[z]*x+v[z]*y;
          if(qty>limits[z]+1e-7) { net=-Infinity; break; }
          net+=Math.min(qty,(free[ids[z]]||0)/24)*prices[ids[z]];
        }
        if (!Number.isFinite(net) || rows[k] && net<=rows[k].net+1e-7) continue;
        const gross=a.gross*x*n+(b?b.gross*y*m:0);
        const cost=gross-net, tax=cash?farmTax(+farm.tax.day,+farm.tax.week,gross):0;
        net-=tax;
        if(rows[k] && net<=rows[k].net+1e-7) continue;
        rows[k]={...a,net,gross,cost,tax,period:60/x,
          side:b?{...b,period:60/y}:null};
      }
    }
    for(const list of Object.values(options)) list.sort((a,b)=>b.margin/b.minutes-a.margin/a.minutes);
    for(const a of options.single) compare(a,null,fieldCount(),0);
    for(const k of ['gold','max']) for(const a of options[k]) for(const b of options.single){
      if (a.main.crop.id===b.main.crop.id) continue;
      compare(a,b,k==='gold'?2:1,fieldCount()-(k==='gold'?8:9));
    }
    const best=Object.values(rows).filter(Boolean).sort((a,b)=>b.net-a.net)[0];
    return best?{...best,rows}:null;
  }

  function rateText(result) {
    const detail=p=>(p.fill?p.fill.crop.name+'沤肥 '+seqText(p.fill)+'，':'直接种植，')+
      p.main.crop.name+' '+seqText(p.main);
    return Object.entries(result.rows).map(([k,v])=>layoutsText[k]+' '+(v?v.net.toFixed(1):'不可用')).join(' ｜ ')+
      '\n推荐 '+layoutsText[result.strategy]+' · '+detail(result)+
      (result.center?'\n触发格 '+seqText(result.center)+(result.strategy==='max'?'，按提示补齐配方':''):'')+
      (result.side?'\n侧格 '+detail(result.side):'')+
      (result.rounds?'\n整轮估算 · 主区 '+result.rounds+(result.side?' · 侧格 '+result.side.rounds:''):'')+
      '\n每小时货值 '+result.gross.toFixed(1)+' − 成本 '+result.cost.toFixed(1)+(cashMode()?' − 期望农税 '+result.tax.toFixed(1):'')+' = '+result.net.toFixed(1)+' 资历';
  }
  let selected = null;
  const resumeAt=Array(16).fill(0);
  function accountCycles(oldPlots,newPlots) {
    for(const p of oldPlots) {
      if(rottenTomato(p) || !p.canHarvest || !newPlots[p.slot].empty || newPlots[p.slot].buff) continue;
      const group=selected.side && teams.find(g=>g.slots.includes(p.slot));
      const plan=group?selected:(selected.side||selected);
      const rest=Math.round((plan.period-plan.minutes)*60000);
      if(rest>0) for(const i of group?.slots||[p.slot]) resumeAt[i]=Date.now()+rest;
    }
  }
  function resting(p) {
    return hourly() && p.empty && resumeAt[p.slot]>Date.now();
  }
  const seqText = plan=>plan.seq.map(id=>id?itemName(id):'无').join('→');
  function calculatePlans() {
    selected = null;
    const box=panel.querySelector('#fsa-results');
    showManualGuide();
    box.textContent=cashMode()?'按当前累计额估算下一小时一次全兑 · 税档变化后自动评估':hourly()?'每小时净货值 · 扣除种子和肥料，不计农税，不自动兑换':'按货值 1000 比较种植成本，实际到账以手动回收为准';
    box.textContent+='\n常规回收单价（资历/个） '+boot.crops.map(c=>c.name+' '+saleValue(c,boot.shopItems)).join(' · ');
    for (const row of boot.shopItems) {
      if (row.enabled && row.category==='FARM_RECYCLE' && row.rewardSeniority>0 &&
          (row.stock!=null || row.perUserLimit>0))
        box.textContent+='\n'+row.name+'（库存 '+(row.stock??'不限')+'）未计入日收益';
    }
    let winner=null;
    for (const land of boot.lands) {
      const result = optimize(land,hourly());
      const row=document.createElement('div');
      row.style.cssText='padding:5px 0;border-bottom:1px solid #555';
      row.textContent=land.name+' · ';
      if (!result) row.textContent+='缺少回收或生长数据';
      else if(hourly()) row.textContent+=rateText(result);
      else {
        const {main,fill,center,net}=result;
        row.textContent+=main.crop.name+' · '+(center?'9+'+(fieldCount()-9):'单种')+' · 差额约 '+Math.round(net)+' 资历\n'
          +(fill?'沤肥用'+fill.crop.name+' '+seqText(fill):'直接种植')+'\n主作物 '+seqText(main)
          +(center?'\n中心 '+seqText(center)+'，结果后按提示补齐配方':'')
          +'\n每轮约 '+result.minutes.toFixed(1)+' 分钟 · 共约 '+result.plots+' 格次 · 成本 '+Math.round(result.cost);
      }
      if(result && (!winner || result.net>winner.net)) winner={name:land.name,net:result.net,crop:result.main.crop.name};
      box.append(row);
      if (land.key===activeLand) selected=result;
    }
    if(winner) box.prepend((cashMode()?"预计时薪最高":hourly()?"时薪最高":"目标货值成本最低")+" · "+winner.name+" · "+winner.crop+"\n");
    return selected;
  }

  async function optimizedPlot(p,role,selection=selected) {
    if(resting(p)) return;
    const {main,fill,center}=selection;
    const filler = !!fill && !p.buff;
    const plan = filler ? fill : main;
    if (p.empty) {
      if (role==='outer' && p.buff && !isMain(farm.plots[GMAX_CENTER])) return;
      if (!await ensureSeed(plan.crop.id)) { log('缺少'+plan.crop.name+'种子，等待补货',true); return; }
      return act(p.slot,'plant',{cropId:plan.crop.id});
    }
    const matching = p.cropId===plan.crop.id;
    if (matching && filler && p.canCompost) return act(p.slot,'compost');
    if (p.canWater) return act(p.slot,'water');
    if (p.canWeed && !(matching && filler)) return act(p.slot,'weed');
    if (center && role==='center' && isMain(p) && recipeHint(p)) return followRecipe(p);
    if (p.canHarvest) {
      if (center && isMain(p) && role!=='single' && farm.player.buffGolden?.[p.slot]!==0) {
        const block=gmaxBlockState();
        if (block.recipePending) return;
        if (!block.allFruit && (role==='center' || isMain(block.center))) return;
      }
      if (await act(p.slot,'harvest')) stats.harvests++;
      return;
    }
    if (!matching || !p.canFertilizeBase) return;
    const mid=role==='center' && !filler;
    const id=(mid?center:plan).seq[p.stageIndex];
    if (mid) return advanceCenter(p,center);
    if (!id) return;
    if (needsWater() && wouldSkipStage(p,id) || filler && wouldReachFruit(p,id)) return;
    if (await ensureTool(id,p.slot)) {
      const current=farm.plots[p.slot];
      if (current.cropId!==p.cropId || current.stageIndex!==p.stageIndex || !current.canFertilizeBase) return;
      return act(p.slot,'fertilize',{itemId:id});
    }
    if (!preview && !isExhausted(id)) { log('缺少'+itemName(id)+'，本阶段暂按自然生长',true); exhausted[id]=Date.now(); }
  }

  // ===================== 每块地的决策 =====================
  const isMain = (p) => !p.empty && !p.mutated && p.cropId === (storageMode()?selected?.main.crop.id:cfg.mainCrop) && p.buff;
  // 道具化番茄的 canCompost 和 canHarvest 可同时为真。先收道具，不进入普通轮作。
  function rottenTomato(p) {
    return !!p && !p.empty && !!p.mutated && (p.mutationPropName==='烂番茄' ||
      p.cropId==='tomato' && (!p.mutationPropName || p.mutationPropName==='变异道具'));
  }
  async function finishTomato(p) {
    if(!running || p.locked || p.potatoMine || (giant(p) && p.giantRep!==p.slot)) return;
    if(p.blocked){
      if(p.canClear && !giant(p)) return act(p.slot,'clear');
      return;
    }
    if(p.canHarvest){
      if(await act(p.slot,'harvest')) stats.harvests++;
      return;
    }
    // 枯萎/摧毁后即使 blocked 标记缺失，只要服务器允许清理就必须清掉，
    // 否则烂番茄会一直占着格子。
    if(!giant(p) && p.canClear) return act(p.slot,'clear');
    if(!giant(p) && p.canWater) return act(p.slot,'water');
    if(!giant(p) && p.canWeed) return act(p.slot,'weed');
  }
  const isFruit = (p) => p.stageIndex >= 3;

  function gmaxBlockState() {
    const cells = GMAX_BLOCK.map((s) => farm.plots[s]);
    const allMain = cells.every(isMain);
    const allFruit = allMain && cells.every(isFruit);
    const center = farm.plots[GMAX_CENTER];
    const recipePending = !!recipeHint(center) || (allFruit && recipeState.missing<3);
    return { allMain, allFruit, center, recipePending };
  }

  async function handlePlot(p, role) {
    if(rottenTomato(p)) return finishTomato(p);
    // role: 'single' | 'outer' | 'center'
    if (p.potatoMine || (p.blocked && !p.canClear)) return;
    if (p.canClear) return act(p.slot, 'clear');
    if (p.isGigantamax || p.isGiant) {
      if (p.canHarvest && p.giantRep === p.slot) {
        const ok = await act(p.slot, 'harvest');
        if (ok && p.isGigantamax) stats.gmaxOk++;
        if (ok && !p.isGigantamax) stats.giant = (stats.giant || 0) + 1;
        if (ok) stats.harvests++;
      }
      return;
    }
    if (regrowing(p)) return tendRegrowth(p);
    if (storageMode() || hourly()) return optimizedPlot(p,role,hourly() && selected.side || selected);
    if (p.empty) {
      // 外围格：中心格还没种上沤过肥的主作物时先别种主作物，免得外围先熟、在九格「合格」之前被 2×2 巨大化拆掉
      if (role === 'outer' && p.buff && !isMain(farm.plots[GMAX_CENTER])) return;
      const crop = p.buff ? cfg.mainCrop : fillerCrop();
      if (!(await ensureSeed(crop))) { log(`没有${cropName(crop)}种子，跳过 ${p.slot + 1}号地`, true); return; }
      return act(p.slot, 'plant', { cropId: crop });
    }

    // —— 作物在地里 ——
    // 垫底作物：到花期就沤肥；否则浇水（不浇水自然生长减半）+ 用便宜肥料推进，但不推进结果期；不除草
    if (!p.buff) {
      if (p.canCompost) return act(p.slot, 'compost');
      if (isFruit(p) && p.canHarvest) return act(p.slot, 'harvest'); // 万一错过（例如没金锄头），直接收
      if (p.canWater) return act(p.slot, 'water');
      if (p.canFertilizeBase) return fertilizeWithOrder(p, pushFertOrder(), false, true);
      return;
    }

    if (p.canWater) return act(p.slot, 'water');
    if (p.canWeed) return act(p.slot, 'weed');
    if (!isMain(p) || farm.player.buffGolden?.[p.slot] === 0) role = 'single';

    // 主作物
    if (role === 'single') {
      if (p.canHarvest) { if (await act(p.slot, 'harvest')) stats.harvests++; return; }
      if (p.canFertilizeBase) return fertilizeWithOrder(p, yieldFertOrder(), needsWater());
      return;
    }

    const blk = gmaxBlockState();
    if (role === 'center') {
      if (recipeHint(p)) return followRecipe(p);
      if (!isFruit(p)) return advanceCenter(p);
      // 九格都结果了却没有配方 → 视为失败/不合格，正常采收
      if (blk.allFruit && !blk.recipePending && p.canHarvest) { if (await act(p.slot, 'harvest')) stats.harvests++; }
      return;
    }

    // 外围格
    if (isFruit(p)) {
      // 等中心格判定；判定失败（九格都结果、中心没有配方）或九格不全是主作物 → 采收
      const centerDone = blk.allFruit && !blk.recipePending && !blk.center.isGigantamax;
      // 中心格已经不是这一批的主作物（判定失败后被合并/收走）→ 外围不用再等，直接收
      const centerGone = !isMain(blk.center) && !blk.center.isGigantamax;
      if ((centerDone || centerGone) && p.canHarvest) {
        if (await act(p.slot, 'harvest')) stats.harvests++;
      }
      return;
    }
    // 外围格的产量只在极巨化失败时才有用：用最便宜的普通肥料把它推到结果期，尽量不跳阶段
    if (p.canFertilizeBase) return fertilizeWithOrder(p, [ITEM.normal, ...yieldFertOrder()], needsWater());
  }

  // 错开两组四格，避免中间出现第三个同种 2×2。
  const recipes = {
    collectGold: '收集金巨大化',
    collectMax: '收集极巨化', collectBoth: '两类雕像补齐'
  };
  const collectionMode = () => ['collectGold','collectMax','collectBoth'].includes(cfg.mode);
  // 只有实际有雕像的作物才参与收集。向日葵等新作物不是雕像目标，
  // 不能因为商店里有种子就追加进来，否则收集模式会永远差一座。
  const COLLECTIBLE_SPECIES = ['wheat','watermelon','tomato','cabbage','grape','lemon','pumpkin','upland_rice','potato','strawberry'];
  let species = [...COLLECTIBLE_SPECIES];
  function collectibleSpecies() {
    const present = new Set((boot?.crops || []).map(c => c.id));
    const list = COLLECTIBLE_SPECIES.filter(id => present.has(id));
    for (const rows of [farm?.player?.statues, farm?.player?.gigantamaxStatues])
      for (const row of Array.isArray(rows) ? rows : [])
        if (row?.key && present.has(String(row.key)) && !list.includes(String(row.key))) list.push(String(row.key));
    return list;
  }
  function addOwnedStatueSpecies() {
    if (!boot) return;
    const present = new Set(boot.crops.map(c => c.id));
    for (const rows of [farm?.player?.statues, farm?.player?.gigantamaxStatues])
      for (const row of Array.isArray(rows) ? rows : [])
        if (row?.key && present.has(String(row.key)) && !species.includes(String(row.key))) species.push(String(row.key));
  }
  const recipeIds = [ITEM.normal,ITEM.high,ITEM.gold];
  // 只按真实轮次计数，批量预演和同轮其他格的响应不能推进等待。
  let recipeState={crop:null,last:null,missing:0,repeats:0};
  function resetRecipe(crop) {
    recipeState={land:activeLand,crop,last:null,missing:0,repeats:0};
  }
  function recipeHint(p) {
    const id=p.gigantamaxNextFertilizerId;
    return id && id!=='0'?String(id):null;
  }
  function observeRecipe() {
    if (preview) return;
    const p=farm.plots[GMAX_CENTER];
    if (p.empty || !p.buff || giant(p) || p.cropId!==recipeState.crop) resetRecipe(p.cropId);
    const id=recipeHint(p);
    const ready=GMAX_BLOCK.every(i=>{
      const q=farm.plots[i];
      return q.cropId===p.cropId && q.buff && !giant(q) && isFruit(q);
    });
    recipeState.missing=ready && !id?recipeState.missing+1:0;
    recipeState.repeats=id && id===recipeState.last?recipeState.repeats+1:0;
  }
  function sameRecipeGroup(p) {
    return p.slot===GMAX_CENTER && GMAX_BLOCK.every(i=>{
        const q=farm.plots[i];
        return !q.empty && q.cropId===p.cropId && q.buff && !q.blocked && !q.mutated &&
          !q.potatoMine && !giant(q) && !q.stolenBy && !q.destroyed && !q.dryWithered &&
          (!farm.player.buffGolden || Number(farm.player.buffGolden[i])===1) &&
          (q.buffPct==null || q.buffPct>=200);
      });
  }
  function recipeEligible(p,id) {
    return !p.canWater && !p.canWeed && recipeIds.includes(id) && recipeHint(p)===id &&
      sameRecipeGroup(p) && (id!==ITEM.gold || GMAX_BLOCK.every(i=>isFruit(farm.plots[i])));
  }
  async function followRecipe(p) {
    const id=recipeHint(p);
    if (!recipeIds.includes(id)) return warnOnce('未知极巨化配方，暂停中心格并等待新提示');
    if (!recipeEligible(p,id)) return;
    if (recipeIds.indexOf(id)<=recipeIds.indexOf(recipeState.last))
      return warnOnce('配方尚未推进，等待刷新，不重复施肥');
    if (await feed(p,id,true) && !preview && !giant(farm.plots[GMAX_CENTER])) {
      recipeState.last=id;
      recipeState.missing=0;
    }
  }
  let teams=[], kind='', waiting=new Set();
  function statues(type,id) {
    const rows=type==='max'?farm.player.gigantamaxStatues:farm.player.statues;
    if (!Array.isArray(rows)) throw Error('无法读取雕像库存，已暂停收集');
    return Number(rows.find(r=>r.key===id)?.quantity||0);
  }
  function missing(type) {
    return species.filter(id=>statues(type,id)<cfg.goal);
  }
  function progressText() {
    return species.map(id=>cropName(id)+' '+statues('gold',id)+'/'+statues('max',id)).join(' · ');
  }
  function chooseKind() {
    if (hourly()) return selected.strategy;
    if (cfg.mode==='collectBoth') return missing('max').length?'max':'gold';
    return cfg.mode==='collectMax'?'max':'gold';
  }
  function setupTeams() {
    if (!farm.player.hasGoldenHoe || !Array.isArray(farm.player.buffGolden))
      throw Error('需要金锄头或钻石锄头及金色沤肥记录');
    if (!cfg.useGold) throw Error('此模式需要允许使用金坷垃');
    kind=chooseKind();
    const layouts=kind==='max'?[[GMAX_BLOCK,5]]:[[[0,1,4,5],0],[[6,7,10,11],11]];
    teams=layouts.map(([slots,focus])=>({slots,focus,id:null,drain:false,settle:0}));
    waiting.clear();
  }
  function teamTarget(team) {
    if (hourly()) return selected.main.crop.id;
    const todo=missing(kind);
    const taken=teams.filter(g=>g!==team).map(g=>g.id);
    return todo.find(id=>!taken.includes(id)) || null;
  }
  function showRecipe() {
    if (preview) return;
    const box=panel?.querySelector('#fsa-plan');
    if (!box) return;
    box.textContent=farm.land.name+' · '+(hourly()?'无税时薪':recipes[cfg.mode])+' · '+(kind==='max'?'3×3':'2×2')+'\n'+
      teams.map(g=>(g.focus+1)+'号'+(kind==='max'?'中心':'触发')+' · '+(g.id?cropName(g.id):'待命')+(g.drain?' 收尾':'')).join(' ｜ ')+
      (collectionMode()?'\n金 / 极 · 每种目标 '+cfg.goal+'\n'+progressText():'');
  }
  function warnOnce(msg) {
    if (preview) return;
    if (!waiting.has(msg)) { waiting.add(msg); log(msg,true); }
  }
  const goldSoil=p=>!!p.buff && Number(farm.player.buffGolden[p.slot])===1;
  const giant=p=>p.isGiant || p.isGigantamax;
  async function sow(p,id) {
    if (!await ensureSeed(id)) return warnOnce('缺少'+cropName(id)+'种子，等待补货');
    const now=farm.plots[p.slot];
    if (now.empty && now.buff===p.buff && !now.potatoMine)
      return act(p.slot,'plant',{cropId:id});
  }
  // 成熟前只有常规施肥权限，成熟后只接受服务器明确给出的下一步。
  function centerStep(p,plan) {
    if (!sameRecipeGroup(p)) return null;
    if (p.slot!==GMAX_CENTER || !p.buff || !cfg.useGold || !p.canFertilizeBase ||
        isFruit(p) || p.canWater || p.canWeed || p.blocked || p.mutated || giant(p) ||
        farm.player.buffGolden?.[p.slot]===0) return null;
    const pct=Number(p.fertPct);
    const first=Number(shopItem(ITEM.normal)?.yieldPct);
    if (!(first>0) || !Number.isFinite(pct)) return null;
    const id=pct===0?ITEM.normal:pct===first && recipeState.normalApplied?ITEM.high:null;
    if (!id || (plan && plan.seq[p.stageIndex]!==id)) return null;
    if (needsWater() && wouldSkipStage(p,id)) return null;
    return id;
  }
  async function advanceCenter(p,plan) {
    if (recipeState.last || recipeHint(p)) return;
    const id=centerStep(p,plan);
    if (id && await feed(p,id,false,true) && !preview && id===ITEM.normal &&
        sameRecipeGroup(farm.plots[GMAX_CENTER])) recipeState.normalApplied=true;
  }
  async function feed(p,id,requireHint=false,centerBase=false) {
    if (!id || !running || (id===ITEM.gold && !cfg.useGold)) return;
    if (!await ensureTool(id,p.slot)) return warnOnce('缺少'+itemName(id)+'，等待补货');
    const now=farm.plots[p.slot];
    if (centerBase && centerStep(now)!==id) return;
    if (now.empty || giant(now) || now.blocked || now.cropId!==p.cropId ||
        now.stageIndex!==p.stageIndex || now.fertPct!==p.fertPct) return;
    if (requireHint ? !recipeEligible(now,id) : !now.canFertilizeBase || recipeHint(now)) return;
    return act(p.slot,'fertilize',{itemId:id});
  }
  async function reap(p) {
    if (giant(p)) return handlePlot(p,'single');
    if (p.canHarvest && await act(p.slot,'harvest')) stats.harvests++;
  }
  const regrowing=p=>p.longTerm && p.longTermCount>0 && !p.empty && !giant(p) && !p.mutated;
  async function tendRegrowth(p) {
    if (p.blocked || p.potatoMine) return;
    if (await tend(p)) return;
    if (recipeHint(p) && (merging || (usesTeams() && kind==='max')) && p.slot===GMAX_CENTER)
      return followRecipe(p);
    if (p.canHarvest) return reap(p);
  }
  async function tend(p,weed=true) {
    if (p.canWater) { await act(p.slot,'water'); return true; }
    if (weed && p.canWeed) { await act(p.slot,'weed'); return true; }
    return false;
  }
  // 收集模式按实际进度选择最快的安全催熟方案。商店已折算黑土地倍率。
  function collectionFiller() {
    if (cfg.fillerCrop!=='auto') return cfg.fillerCrop;
    const preferred=activeLand==='black_land'?'cabbage':'wheat';
    const alternatives=[preferred,'cabbage','wheat','watermelon'];
    return alternatives.find(id=>seedQty(id)>0 || (cfg.autoBuy && SEED_ITEM[id] &&
      !isExhausted(SEED_ITEM[id]) && shopItem(SEED_ITEM[id])?.stock!==0)) || preferred;
  }
  function boostChoices(p,filler) {
    if (!collectionMode() || !p.canFertilizeBase || p.empty || p.blocked || p.potatoMine ||
        p.mutated || giant(p) || p.canWater || isFruit(p) || p.gigantamaxNextFertilizerId ||
        (filler && (p.buff || p.canCompost || p.stageIndex>=2)) ||
        (!filler && (p.canWeed || !goldSoil(p) || teams.some(g=>g.focus===p.slot)))) return [];
    const crop=boot.crops.find(c=>c.id===p.cropId);
    const remain=Number(p.remainRealMs)/60000*Number(farm.land.growthSpeedMultiplier);
    if (!crop || !(remain>0)) return [];
    const goal=remain+crop.growMinutes.slice(p.stageIndex+1,filler?2:3).reduce((a,b)=>a+Number(b),0);
    const options=[];
    for (const id of [ITEM.normal,ITEM.stanley,ITEM.high]) {
      if (id===ITEM.stanley && activeLand!=='red_land') continue;
      const item=shopItem(id);
      const minutes=Number(item?.effectiveGrowthMinutes??item?.growthMinutes);
      if (!(minutes>0) || item.landLocked || (filler && wouldReachFruit(p,id)) ||
          (needsWater() && wouldSkipStage(p,id))) continue;
      const owned=toolQty(id)>reserveForCenter(id,p.slot);
      if (!owned && (!cfg.autoBuy || isExhausted(id) || !item.enabled || item.stock===0)) continue;
      options.push({id,save:Math.min(minutes,goal),owned,price:Number(item.price)||0});
    }
    return options.sort((a,b)=>b.save-a.save || Number(b.owned)-Number(a.owned) || a.price-b.price);
  }
  async function boostCollection(p,filler) {
    for (const {id} of boostChoices(p,filler)) {
      if (!running) return;
      if (!await ensureTool(id,p.slot)) {
        if (preview && stockRequests?.has(id)) return;
        continue;
      }
      const now=farm.plots[p.slot];
      if (now.cropId!==p.cropId || now.stageIndex!==p.stageIndex ||
          !boostChoices(now,filler).some(q=>q.id===id)) return;
      return feed(now,id);
    }
  }
  // 新组先备齐金色沤肥。已有非目标作物继续养护至采收，绝不铲掉。
  async function prepare(p,team) {
    if(rottenTomato(p)) return finishTomato(p);
    if(resting(p)) return;
    const production=team.production || (hourly()?selected:null);
    const filler=production?production.fill.crop.id:collectionMode()?
      collectionFiller():(cfg.fillerCrop==='auto'?'cabbage':cfg.fillerCrop);
    if (p.potatoMine) return warnOnce('组内有土豆地雷，相关格暂停');
    if (p.canClear) return act(p.slot,'clear');
    if (p.blocked) return;
    if (giant(p)) return reap(p);
    if (regrowing(p)) return tendRegrowth(p);
    if (p.empty) {
      if (team.drain || goldSoil(p)) return;
      if (p.buff) return sow(p,team.id); // 消耗旧的普通沤肥
      return sow(p,filler);
    }
    const isFiller=!p.buff && !team.drain && (p.cropId===filler ||
      (collectionMode() && cfg.fillerCrop==='auto' && ['wheat','cabbage','watermelon'].includes(p.cropId)));
    if (isFiller && p.canCompost) return act(p.slot,'compost');
    if (await tend(p,!!p.buff)) return;
    if (collectionMode() && isFiller && !isFruit(p)) return boostCollection(p,true);
    if (production && !team.drain && !p.buff && p.cropId===filler && p.canFertilizeBase) {
      const id=production.fill.seq[p.stageIndex];
      if(id && !wouldReachFruit(p,id) && !(needsWater() && wouldSkipStage(p,id))) return feed(p,id);
    }
    if (team.drain || p.cropId!==team.id || !goldSoil(p) || p.mutated) return reap(p);
  }
  function triggerFert(p,othersReady) {
    if (!p.canFertilizeBase || isFruit(p)) return null;
    if (collectionMode()) return othersReady?ITEM.gold:null;
    if (activeLand==='yellow_land' && p.stageIndex===1 && !wouldReachFruit(p,ITEM.normal))
      return ITEM.normal;
    if (activeLand==='red_land' && p.stageIndex===0 && !wouldReachFruit(p,ITEM.stanley))
      return ITEM.stanley;
    if (activeLand==='black_land' && p.stageIndex<2 && !wouldSkipStage(p,ITEM.high))
      return ITEM.high;
    return othersReady && p.stageIndex===2?ITEM.gold:null;
  }
  async function runTeam(g) {
    const production=g.production || (hourly()?selected:null);
    if (!g.id) {
      g.id=teamTarget(g);
      if (!g.id) return;
      log((kind==='max'?'极巨化':'金巨大化')+' · '+cropName(g.id)+' · '+(g.focus+1)+'号格');
    }
    const cells=()=>g.slots.map(i=>farm.plots[i]);
    const belongs=p=>!p.empty && !p.blocked && !p.mutated && !giant(p) && goldSoil(p) && p.cropId===g.id;
    if (cells().some(p=>giant(p) || regrowing(p))) g.drain=true;
    else if (kind==='max' && recipeHint(farm.plots[g.focus]) && cells().every(belongs)) g.drain=false;
    if (g.drain) {
      for (const i of g.slots) if (running) await prepare(farm.plots[i],g);
      if (cells().every(p=>p.empty && !p.blocked)) {
        g.id=null; g.drain=false; g.settle=0;
        if (!preview && kind==='max') resetRecipe(null);
      }
      return;
    }
    for (const i of g.slots) {
      if (!running) return;
      const p=farm.plots[i];
      if (giant(p)) { g.drain=true; return; }
      if (!belongs(p)) await prepare(p,g);
      else if (!await tend(p) && p.canFertilizeBase && !isFruit(p)) {
        const mid=i===g.focus;
        if (mid && kind==='max') {
          if (!recipeHint(p)) await advanceCenter(p,production?.center);
          continue;
        }
        if (collectionMode() && !mid) {
          // 九格同种且沤肥就绪后再催熟，避免外围先被拆成 2×2。
          if (kind==='gold' || cells().every(belongs)) await boostCollection(p,false);
          continue;
        }
        if (!production) continue;
        const id=(mid?production.center:production.main).seq[p.stageIndex];
        if (!id || (needsWater() && wouldSkipStage(p,id))) continue;
        if (id===ITEM.gold && !cells().every(q=>belongs(q) && (q.slot===g.focus || isFruit(q)))) continue;
        await feed(p,id);
      }
    }
    if (!running || cells().some(p=>p.potatoMine || p.blocked ||
        !(belongs(p) || (p.empty && goldSoil(p))))) return;
    const outside=()=>cells().filter(p=>p.slot!==g.focus);
    for (const i of g.slots) {
      if (!running) return;
      const p=farm.plots[i];
      if (giant(p)) { g.drain=true; return; }
      if (!p.empty) continue;
      // 四格最后播触发格，给金坷垃留出生长阶段。
      const waitStage=3;
      if (kind==='gold' && i===g.focus && !outside().every(q=>belongs(q) && q.stageIndex>=waitStage)) continue;
      await sow(p,g.id);
    }
    if (!running || !cells().every(belongs)) return;
    const focus=farm.plots[g.focus];
    if (!production && kind==='gold' && !focus.canWater && !focus.canWeed && !isFruit(focus)) {
      const id=triggerFert(focus,outside().every(isFruit));
      if (id) {
        if (id===ITEM.gold && !cells().every(belongs)) return;
        await feed(focus,id);
        return;
      }
    }
    if (kind==='max' && recipeHint(focus)) {
      g.settle=0;
      return followRecipe(focus);
    }
    if (!cells().every(isFruit)) { g.settle=0; return; }
    // 等一次独立刷新，让服务器完成合并或失败后的二次判定。
    if (++g.settle>=(kind==='max'?3:2)) { g.drain=true; log(cropName(g.id)+'本轮未合并，采收后重试'); }
  }
  async function sidePlot(p) {
    if(rottenTomato(p)) return finishTomato(p);
    if(hourly()) return handlePlot(p,'single');
    if (p.potatoMine || p.blocked || giant(p)) return handlePlot(p,'single');
    if (regrowing(p)) return tendRegrowth(p);
    // 侧格采用不同品种，防止跨组形成 2×2。
    const id=teams.some(g=>g.id==='cabbage')?'watermelon':'cabbage';
    if (p.empty) return sow(p,p.buff?id:'cabbage');
    if (!p.buff && p.canCompost) return act(p.slot,'compost');
    if (await tend(p,!!p.buff)) return;
    if (p.canHarvest) return reap(p);
    if (p.buff && p.canFertilizeBase) {
      if (activeLand==='yellow_land' && p.stageIndex===1) return feed(p,ITEM.normal);
      if (activeLand==='red_land' && p.stageIndex===0) return feed(p,ITEM.stanley);
    }
  }
  async function recipeTick() {
    if (collectionMode() && !missing(kind).length && !teams.some(g=>g.drain)) {
      if (cfg.mode==='collectBoth' && kind==='max' && missing('gold').length) setupTeams();
      else { showRecipe(); log('目标雕像已集齐，停止种植'); if (running && !preview) await finishField(); return; }
    }
    for (const g of teams) if (running) await runTeam(g);
    if (!collectionMode()) {
      for (let i=0;i<farm.plots.length && running;i++)
        if (!teams.some(g=>g.slots.includes(i))) await sidePlot(farm.plots[i]);
    }
    showRecipe();
  }

  // 使用原模式的决策逻辑做无网络预演。每格只取第一步，提交后重新规划。
  const batchRules = {
    water:['GOLDEN_WATERING_CAN','canWater'], weed:['GOLDEN_GLOVES','canWeed'],
    clear:['GOLDEN_SHOVEL','canClear'], compost:['DIAMOND_HOE','canCompost'],
    plant:['SEED_BAG','empty'], fertilize:['BASIN','canFertilizeBase'], harvest:['MOWER','canHarvest']
  };
  const disabledBatch=new Set();
  async function plannedActions(shortages=null) {
    const before={teams,kind,waiting};
    teams=teams.map(g=>({...g}));
    waiting=new Set(waiting);
    preview=new Map();
    stockRequests=shortages;
    try {
      await runMode();
      return [...preview.values()];
    } finally {
      preview=null;
      stockRequests=null;
      teams=before.teams; kind=before.kind; waiting=before.waiting;
    }
  }

  function nextBatch(requests) {
    const owned=new Set(farm.player.ownedToolKinds||[]);
    const groups=new Map();
    for (const {slot,action,extra} of requests) {
      const p=farm.plots[slot];
      if (!Object.hasOwn(batchRules,action) || disabledBatch.has(action) ||
          !owned.has(batchRules[action][0]) || !p[batchRules[action][1]] ||
          p.potatoMine || giant(p) || p.mutated || p.blocked && action!=='clear') continue;
      // 合并判定、金坷垃及配方格始终逐格检查。
      if (action==='fertilize' && (String(extra.itemId)===ITEM.gold || p.gigantamaxNextFertilizerId ||
          merging && slot===GMAX_CENTER ||
          usesTeams() && teams.some(g=>g.focus===slot))) continue;
      if (action==='harvest' && (p.gigantamaxNextFertilizerId ||
          merging && GMAX_BLOCK.includes(slot) ||
          usesTeams() && teams.some(g=>g.slots.includes(slot)))) continue;
      const key=[action,extra.cropId,extra.itemId].join('/');
      if (!groups.has(key)) groups.set(key,{action,extra,slots:[]});
      groups.get(key).slots.push(slot);
    }
    for (const action of Object.keys(batchRules)) for (const g of groups.values()) {
      if (g.action!==action || g.slots.length<2) continue;
      const whole=action==='water'||action==='weed';
      const field=batchRules[action][1];
      const eligible=farm.plots.filter(p=>p[field]);
      const available=action==='plant'?seedQty(g.extra.cropId):
        action==='fertilize'?toolQty(g.extra.itemId)-reserveForCenter(g.extra.itemId,g.slots[0]):Infinity;
      if (available<2) continue;
      const slots=g.slots.sort((a,b)=>a-b).slice(0,available);
      if (farm.beds?.length && (whole || !scoped)) continue;
      if (whole || !scoped) {
        if (eligible.length!==slots.length || eligible.some(p=>!slots.includes(p.slot))) continue;
        // 旧版无法限定范围。对于可能因天气或成熟变化而误收的操作不做全田提交。
        if (!scoped && !whole && !['plant','clear'].includes(action)) continue;
      }
      const body={action:action+'_all',...g.extra};
      if (!whole) body.slots=slots;
      if (action==='compost') body.confirm=true;
      if (action==='fertilize') body.itemId=Number(body.itemId);
      return {body,slots,action,field};
    }
    return null;
  }

  async function applyBatches() {
    if (!farm.player.ownedToolKinds?.length) return;
    // 限制每次唤醒的连续提交量，避免快速催熟导致无限连作。
    const done=new Set();
    for(let n=0;running && n<7;n++) {
      const shortages=new Map();
      const batch=nextBatch(await plannedActions(shortages));
      if (!batch && running && shortages.size) {
        const [id,qty]=shortages.entries().next().value;
        if (!done.has('buy'+id)) {
          done.add('buy'+id);
          if (await buy(id,qty)) continue;
        }
      }
      if (!batch || !running) return;
      const {body,slots,action,field}=batch;
      const key=body.action+'-'+slots.join(',');
      if (done.has(key)) return;
      done.add(key);
      const before=farm.plots;
      let res;
      try { res=await api('/FSfarm/api/farm/action',body); }
      catch(e) {
        if (e.status!==400 && e.status!==422) throw e;
        disabledBatch.add(action);
        log('批量'+actionName(action,body)+'未生效，本次运行改用逐格',true);
        await sleep(cfg.actionGapMs);
        if (running) await loadFarm();
        return;
      }
      if (res.farm) acceptFarm(res.farm); else await loadFarm();
      const changed=slots.filter(i=>{
        const p=farm.plots[i];
        if (action==='fertilize') return !p.canFertilizeBase || p.fertPct!==before[i].fertPct || p.stageIndex!==before[i].stageIndex;
        return !p[field];
      });
      stats.batches++; stats.actions+=changed.length;
      if (action==='harvest') stats.harvests+=changed.length;
      log('批量'+actionName(action,body)+' · '+changed.length+'/'+slots.length+' 格');
      await sleep(cfg.actionGapMs);
      if (!changed.length) { disabledBatch.add(action); return; }
    }
  }

  async function runMode() {
    if (merging || (usesTeams() && kind==='max')) observeRecipe();
    if (usesTeams()) return recipeTick();
    const order=[];
    if (merging) {
      order.push([GMAX_CENTER,'center']);
      for (const s of GMAX_BLOCK) if (s!==GMAX_CENTER) order.push([s,'outer']);
    }
    for (let s=0;s<farm.plots.length;s++) if (!merging || !GMAX_BLOCK.includes(s)) order.push([s,'single']);
    for (const [slot,role] of order) {
      if (!running) break;
      await handlePlot(farm.plots[slot],role);
    }
  }

  function nextDelay(changed,now=Date.now()) {
    if (pauseMs) return pauseMs;
    let delay=cfg.idleSec*1000;
    if(researching()||recipeGrowing()){
      delay=Math.min(delay,60000);
      for(const p of techBeds())if(!p.empty&&!p.blocked&&p.remainRealMs>0)
        delay=Math.min(delay,Math.max(5000,p.remainRealMs-Math.max(0,now-observedAt)+1500));
    }

    if(Object.values(activeExtras()).some(Boolean)) delay=Math.min(delay,Math.max(5000,nextExtra-now));
    if(plannedAt) delay=Math.min(delay,60000,Math.max(5000,plannedAt+600000-now));
    if(recipeMode() && recipeNextAt) delay=Math.min(delay,Math.max(5000,recipeNextAt-now));
    const elapsed=Math.max(0,now-observedAt);
    if(fieldOn()) for (const p of farm.plots) {
      if (hourly() && p.empty && resumeAt[p.slot]>now)
        delay=Math.min(delay,Math.max(5000,resumeAt[p.slot]-now));
      if (collectionMode() && !teams.some(g=>g.slots.includes(p.slot))) continue;
      if (p.empty || p.blocked || giant(p) || p.stageIndex>=3 || !(p.remainRealMs>0)) continue;
      delay=Math.min(delay,Math.max(5000,p.remainRealMs-elapsed+1500));
    }
    const settling=usesTeams() && teams.some(g=>g.drain||g.settle>0) ||
      (merging || (usesTeams() && kind==='max')) &&
      (recipeState.missing>0 && recipeState.missing<3 || recipeState.repeats>0 && recipeState.repeats<3);
    if (changed || (fieldOn() && settling)) delay=Math.min(delay,cfg.tickMs);
    return Math.ceil(delay);
  }

  // 本次运行的库存差额仅在已确认的田间请求后记账。
  let ledger=null, pendingAction=null, plannedAt=0, planTax='', queued=null;
  const modeNow=()=>cfg.mode;
  const cashMode=()=>modeNow()==='cash';
  const storageMode=()=>modeNow()==='profit';
  const recipeMode=()=>cfg.modules.workshop && !!cfg.discover;
  const taxKey=()=>[farm.tax?.day,farm.tax?.week,farm.tax?.configured,farm.plots.length].join('/');
  function beginLedger(){
    pendingAction=null;
    ledger={since:Date.now(),balance:Number(farm.player.seniority),gross:0,seed:0,fert:0,spent:0,redeemed:0,units:0,eggs:0,orders:0};
  }
  function recordChange(prev,next){
    const op=pendingAction;
    pendingAction=null;
    if(!ledger || !running || !prev || prev.player.id!==next.player.id) return;
    const before=prev.player, after=next.player;
    const change=Number(after.seniority)-Number(before.seniority);
    if(op?.path.endsWith('/shop/buy') && change<0){
      ledger.spent-=change;
      // 花种可自繁，只在实际购入时计费，播种自产种子不重复扣成本。
      if(boot.crops.some(c=>c.ornamental&&SEED_ITEM[c.id]===String(op.body.itemId)))ledger.seed-=change;
    }
    if(!op && change>0 && (next.tax?.day>prev.tax?.day || next.vatTax?.day>prev.vatTax?.day))
      ledger.redeemed+=change;
    if(!op?.path.endsWith('/farm/action')) return;
    const action=op.body.action.replace(/_all$/,'');
    const delta=(key,id)=>Number(after[key]?.[id]||0)-Number(before[key]?.[id]||0);
    for(const c of boot.crops){
      if(action==='plant'&&!c.ornamental) ledger.seed+=Math.max(0,-delta('seeds',c.id))*Number(shopItem(SEED_ITEM[c.id])?.price||0);
      if(action==='harvest'){
        const n=Math.max(0,delta('crops',c.id));
        ledger.units+=n; ledger.gross+=n*saleValue(c,boot.shopItems);
      }
    }
    if(action==='fertilize') for(const i of boot.shopItems)
      if(i.toolKind==='FERTILIZER') ledger.fert+=Math.max(0,-delta('tools',i.id))*Number(i.price||0);
  }
  function dashboard(){
    const el=panel?.querySelector('#fsa-live');
    if(!el || !farm) return;
    const room=(t,d,w)=>t?.configured===false?'不限':taxBudget(t)?Math.max(0,Math.min(d-t.day,w-t.week)):'未知';
    const aid=Number(farm.player?.farmAidBalance)||0;
    const lines=['免税余额　农业 '+room(farm.tax,3000,15000)+'　工业 '+room(farm.vatTax,1500,6000)+(aid?'　｜　助农资金 '+aid:'')];
    if(ledger){
      const l=ledger, minutes=(Date.now()-l.since)/60000;
      const margin=l.gross-l.seed-l.fert;
      lines.push('本次 '+Math.floor(minutes)+' 分钟 · 采收 '+l.units+' 份 · 货值 '+l.gross.toFixed(1),
        '耗种 '+l.seed+' · 耗肥 '+l.fert+' · 差额 '+margin.toFixed(1),
        '实际采购 '+l.spent+' · 疑似手动回收到账 '+l.redeemed+' · 余额变化 '+(farm.player.seniority-l.balance),
        '收蛋 '+l.eggs+' · 开工 '+l.orders+' 单');
      if(minutes>=30 && l.units) lines.push('观测时薪 '+(margin*60/minutes).toFixed(1)+'（含启动时在田作物）');
      if(queued) lines.push('收完当前作物后切换到 '+queued.result.main.crop.name);
      else if(plannedAt) lines.push('最近评估 '+new Date(plannedAt).toLocaleTimeString()+' · '+'存粮');
    }
    el.textContent=lines.join('\n');
  }
  function planId(r,mode){
    const task=p=>p && [p.crop.id,p.seq];
    return JSON.stringify([mode,r.strategy,task(r.main),task(r.fill),task(r.center),task(r.side?.main),task(r.side?.fill)]);
  }
  function installPlan({mode,result}){
    selected=result; queued=null;
    teams=[]; resumeAt.fill(0); resetRecipe(null);
    merging=storageMode() && !!result.center;
    if(hourly() && result.side) setupTeams();
    const text=farm.land.name+' · '+'存粮'+' · '+result.main.crop.name;
    panel.querySelector('#fsa-plan').textContent=text;
    panel.querySelector('#fsa-results').textContent=hourly()?rateText(result):text+' · 目标差额 '+Math.round(result.net);
    log('重新规划 · '+text);
  }
  async function reconsider(){
    if(!plannedAt || !selected || !(hourly()||storageMode())) return;
    const now=Date.now();
    if(now-plannedAt>=600000 || taxKey()!==planTax ||
       Math.floor(plannedAt/3600000)!==Math.floor(now/3600000)){
      await loadBoot(userId);
      if(!running) return;
      for(const k of Object.keys(exhausted)) delete exhausted[k];
      const mode=cfg.mode;
      const land=boot.lands.find(l=>l.key===activeLand);
      if(!land) throw Error('土地资料已变化，请重新测算');
      const result=optimize(land,hourly());
      if(!(result?.net>0)){log('重算后无正收益方案，大农田暂停',true);return finishField();}
      plannedAt=now; planTax=taxKey();
      if(planId(selected,modeNow())===planId(result,mode)){
        selected=result; queued=null;
        if(hourly()) panel.querySelector('#fsa-results').textContent=rateText(result);
      } else queued={mode,result};
    }
    if(queued && !waitingForLand()) installPlan(queued);
  }
  async function finishOldCrops(){
    for(const p of farm.plots){
      if(!running) break;
      const q=farm.plots[p.slot];
      if(!q) continue;
      if(rottenTomato(q)){await finishTomato(q);continue;}
      if(q.locked || q.potatoMine) continue;
      if(q.canClear && !q.empty){await act(q.slot,'clear');continue;}
      if(q.blocked || q.empty) continue;
      // 其他变异作物不能当成普通科技材料，但成熟后仍应收割腾地；
      // 之前一刀切跳过 mutated 会让切换方案永久停在它们上面。
      if(giant(q) && q.giantRep!==q.slot) continue;
      if(q.canHarvest) await act(q.slot,'harvest');
      else if(q.canWater) await act(q.slot,'water');
      else if(q.canWeed) await act(q.slot,'weed');
    }
  }
  // 已经不可能再由脚本腾出的格子（地雷、锁定、不可清理的异常状态）不能阻塞新方案。
  const waitingForLand=()=>farm.plots.some(p=>!p.empty && !p.potatoMine && !p.locked &&
    !(p.blocked && !p.canClear));

  const extrasKey='fsfarm_extra_51';
  const extra=JSON.parse(localStorage.getItem(extrasKey)||'{}'), titles={
    cast:'自动手钓 QTE（前台运行，使用首个可用竿和饵，暂停新布笼）',
    breed:'培养中分鸡（优先放回中分鸡，补苗需开启喂鸡并选主粮，保留最后一只成年鸡）',
    buyChick:'自动购买鸡苗（需培养中分鸡和自动购买，养满 4 只即停）',
    buyPig:'自动购买猪仔（需空位放幼崽和自动购买，仅补空位）',
    eggs:'收鸡蛋', traps:'领取笼内鱼获', deploy:'用库存捕鱼笼铺满空水域（占用手钓位）',
    cages:'缺笼时购买（需开启自动购买和部署）', place:'空位放库存鸡猪幼崽', take:'成年猪移入背包',
    chicken:'喂到期小鸡', pig:'补猪槽', fish:'拆普通鱼虾（保留锦鲤）',
    chickenMeat:'拆背包普通成年鸡（仅拆产肉 4 份的鸡，保留中分鸡和幼鸡）',
    meat:'拆背包成年猪', claim:'领取全部作坊成品', inspect:'显示雇工与配方',
    compostInput:'堆肥桶自动投料（消耗库存果实，按下方名单）',
    compostPour:'堆肥桶满时自动倒出施肥（会影响全部正常作物）',
    compostEat:'堆肥桶满时自动吃了（获得 1 次免费超级偷菜，需自行使用）'
  };
  let nextExtra=0;
  function editExtra(key,value){
    extra[key]=value;
    localStorage.setItem(extrasKey,JSON.stringify(extra));
    nextExtra=0;
  }
  const groups={
    field:['compostInput','compostPour','compostEat','compostCrops','compostKeep'],
    garden:['flower'], backyard:['yardFlower'],
    fishing:['cast','traps','deploy','cages'],
    animals:['breed','buyChick','buyPig','eggs','place','take','chicken','pig','feed'],
    workshop:['fish','chickenMeat','meat','claim','inspect','recipe','gain']
  };
  const moduleNames={field:'大农田',garden:'花圃',fishing:'钓鱼',backyard:'后院种植',animals:'养殖',workshop:'工坊'};
  if(!cfg.modules){
    const old=cfg.mode;
    const hasTask=k=>groups[k].some(key=>!!extra[key] && !['feed','cages'].includes(key));
    cfg.modules={field:true,garden:!!extra.flower||old==='tech',backyard:!!extra.flower||old==='tech',
      fishing:old!=='tech'&&hasTask('fishing'),animals:old!=='tech'&&hasTask('animals'),
      workshop:old==='recipes'||old!=='tech'&&hasTask('workshop')};
    cfg.discover=old==='recipes';
    cfg.mainCrop=['single','gmax','giantPick'].includes(old)?cfg.mainCrop:'auto';
    if(!['tech','collectGold','collectMax','collectBoth'].includes(old))cfg.mode='profit';
    cfg.fillerCrop='auto';
    delete cfg.smartKeep;
    if(extra.flower && extra.yardFlower===undefined)editExtra('yardFlower',extra.flower);
  }
  let fieldDone=false;
  const fieldOn=()=>cfg.modules.field&&!fieldDone;
  const bedGroup=p=>p.slot>=104?'backyard':'garden';
  const bedName=k=>extra[groups[k][0]];
  const techBeds=()=> (farm.beds||[]).filter(p=>cfg.modules[bedGroup(p)]&&!bedName(bedGroup(p)));
  function activeExtras(){
    const opt={};
    if(linkedDiscovery())opt.prepareRecipes=true;
    for(const [k,keys] of Object.entries(groups)){
      if(k==='field'? !fieldOn():!cfg.modules[k])continue;
      for(const key of keys)if(extra[key])opt[key]=extra[key];
    }
    if(opt.cast)delete opt.deploy;
    if(!opt.deploy||!cfg.autoBuy)delete opt.cages;
    if(!opt.breed||!cfg.autoBuy)delete opt.buyChick;
    if(!opt.place||!cfg.autoBuy)delete opt.buyPig;
    if(!opt.chicken&&!opt.pig)delete opt.feed;
    if(!opt.compostInput){delete opt.compostKeep;delete opt.compostCrops;}
    return opt;
  }
  async function finishField(){
    fieldDone=true;queued=null;merging=false;
    plannedAt=0;
    techTeam=null;
    if(panel)panel.querySelector('#fsa-plan').textContent='大农田已停止';
    if(running&&!recipeMode()&&!Object.values(activeExtras()).some(Boolean))await toggle();
  }
  function mountExtras(box,group){
    const keys=groups[group];
    for(const [key,name] of Object.entries(titles)){
      if(!keys.includes(key))continue;
      const label=document.createElement('label'), input=document.createElement('input');
      input.type='checkbox';
      input.checked=!!extra[key]; input.onchange=()=>editExtra(key,input.checked);
      label.style.display='block'; label.append(input,' '+name); box.append(label);
    }
    for(const [key,hint] of Object.entries({
      gain:'新增雇工每小时净收益估值',
      compostCrops:'堆肥可用作物名，逗号分隔；填 auto 则自动选低价作物',
      compostKeep:'堆肥时每种作物保留份数（默认 100）'
    })){
      if(!keys.includes(key))continue;
      const input=document.createElement('input');
      input.placeholder=hint; input.title=hint; input.style.cssText='width:95%;margin:3px';
      input.value=extra[key]||''; input.onchange=()=>editExtra(key,input.value.trim());
      box.append(input);
    }

  }
  function castChoice(f){
    const owned=x=>Number(f?.inventory?.[x.key])>0;
    const rod=f?.rods?.find(owned),bait=f?.baits?.find(owned);
    const cell=f?.waterCells?.find(c=>c.available===true && Number(c.slot)>=1 && Number(c.slot)<=8 &&
      !f.traps?.some(t=>t.enabled && Number(t.slot)===Number(c.slot)));
    if(rod && bait && cell)return [Number(cell.slot),rod.key,bait.key,'qte'];
  }
  function qteDirection(transform){
    const angle=/^rotate\((0|90|180|270)deg\)$/.exec(transform)?.[1];
    return ['up','right','down','left'][Number(angle)/90];
  }
  async function handFish(args){
    const get=id=>document.getElementById('fishing'+id);
    const modal=get('Modal'), loot=get('LootModal');
    if(document.hidden || !modal?.hidden || !loot?.hidden || !get('Canvas') ||
       !get('QteConfirm') || !get('LootOkBtn'))return false;
    const {openFishingModal}=await import('/FSfarm/js/fishing.js');
    if(!running || document.hidden || !modal.hidden || !loot.hidden)return false;
    await openFishingModal(...args);
    const until=Date.now()+90000;
    while(running && !document.hidden && Date.now()<until){
      if(!loot.hidden){
        log('手钓 · '+get('Status').textContent);
        get('LootOkBtn').click();
        return true;
      }
      if(modal.hidden)break;
      if(!get('Qte')?.hidden && get('Qte')){
        const confirm=get('QteConfirm');
        const arrow=get('QteRow')?.querySelector('.is-cur svg');
        const dir=qteDirection(arrow?.style.transform);
        if(dir)modal.querySelector('[data-qte-dir="'+dir+'"]')?.click();
        else if(!confirm.disabled)confirm.click();
      }else if(get('Status')?.textContent.includes('咬钩了')){
        get('Canvas').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      }
      await sleep(160);
    }
    return false;
  }
  const chickenSlots=[1,2,5,6];
  const adultChicken=a=>a.adult===true||a.adult===1;
  const feedFor=(y,opt)=>opt.feed&&y.feedOptions?.find(o=>o.name===opt.feed&&o.quantity>10&&o.source==='crop');
  const chickFeed=f=>!!f?.staple&&Number(f.cropId)>0;
  function feedNeeded(animals){
    return animals.reduce((n,a)=>n+(adultChicken(a)?0:
      Math.max(1,(Number(a.feedsRequired)||3)-(Number(a.feedCount)||0))),0);
  }
  function chickenSwap(y,opt){
    const variant=a=>a.isMidpart===true||a.isMidpart===1||a.speciesName==='中分鸡';
    const chickens=y.animals.filter(a=>chickenSlots.includes(+a.slot));
    const vacant=chickenSlots.find(n=>!chickens.some(a=>+a.slot===n));
    const plain=chickens.find(a=>adultChicken(a)&&!variant(a)&&
      (a.isMidpart===false||a.isMidpart===0));
    const stored=(y.animalBag||[]).find(a=>a.species==='chicken'&&variant(a)&&Number(a.id)>0);
    const count=chickens.filter(variant).length;
    if(count===4)return {status:'中分鸡已满 4 只'};
    if(!vacant&&!plain)return {status:'等待小鸡成年或确认鸡种'};
    if(!stored){
      if(!opt.chicken)return {status:'自动喂鸡未开启，暂停补苗'};
      const food=feedFor(y,opt),required=10+feedNeeded(chickens)+3;
      if(!chickFeed(food)||food.quantity<required)return {status:'暂停补苗 · 需主粮至少 '+required+' 份（含保留 10 份）'};
      if(!vacant&&chickens.filter(adultChicken).length<=1)return {status:'保留最后一只成年鸡，等待幼鸡长大'};
    }
    if(!stored&&receipts.has('chicken')&&!y.inventory?.chicken)return {status:'鸡苗等待到账'};
    if(opt.buyChick&&!stored&&Array.isArray(y.animalBag)&&y.inventory?.chicken===0)
      return {buy:true,status:'待补 1 只鸡苗 · 到账后再换鸡'};
    if(!stored&&!(y.inventory?.chicken>0))return {status:'圈内中分鸡 '+count+'/4 · 成长中 '+chickens.filter(a=>a.adult===false||a.adult===0).length+' 只 · '+(Array.isArray(y.animalBag)?'背包无中分鸡':'未读到动物背包')+(y.inventory?.chicken==null?' · 鸡苗库存未知':' · 鸡苗 0')};
    const action=!vacant?{action:'take_out',slot:+plain.slot}:
      stored?{action:'put_back',slot:vacant,bagId:Number(stored.id)}:
      {action:'place',slot:vacant,species:'chicken'};
    return {action,status:stored?'优先放回背包中分鸡':'用库存鸡苗培养'};
  }
  function yardOrders(y,opt){
    const list=[], add=(action,params={})=>list.push(['backyard/action',{action,...params}]);
    if(opt.eggs && y.eggs?.cache>0) add('collect_eggs');
    const traps=y.fishing?.traps;
    if(Array.isArray(traps)){
      if(opt.traps) for(const t of traps) if(t.storedCount>0)
        list.push(['backyard/fishing/trap',{action:'claim',waterSlot:Number(t.slot)}]);
      if(opt.deploy && y.fishing.inventory?.FISH_CAGE>0){
        const waterSlot=[1,2,3,4,5,6,7,8].find(n=>!traps.some(t=>Number(t.slot)===n));
        if(waterSlot) list.push(['backyard/fishing/trap',{action:'deploy',waterSlot}]);
      }
      if(opt.deploy && opt.cages && traps.length<8 && Number(y.fishing.inventory?.FISH_CAGE)===0)
        list.push(['cage',{}]);
    }
    if(Array.isArray(y.animals)){
      if(opt.breed){
        const swap=chickenSwap(y,opt);
        if(swap.buy)list.push(['young',{species:'chicken'}]);
        if(swap.action)list.push(['backyard/action',swap.action]);
      }
      if(opt.take) for(const a of y.animals)
        if([7,8,11,12].includes(+a.slot) && a.adult===true) add('take_out',{slot:+a.slot});
      if(opt.place) for(const [species,slots] of Object.entries({chicken:chickenSlots,pig:[7,8,11,12]})){
        if(species==='chicken'&&opt.breed)continue;
        const slot=slots.find(n=>!y.animals.some(a=>+a.slot===n));
        if(slot && y.inventory?.[species]>0) add('place',{slot,species});
        else if(slot&&species==='pig'&&opt.buyPig&&!receipts.has('pig')&&y.inventory?.pig===0)
          list.push(['young',{species:'pig'}]);
      }
    }
    const food=feedFor(y,opt);
    if(food){
      const surplus=Math.floor(food.quantity)-10;
      const chicks=opt.chicken&&chickFeed(food)
        ?(y.animals||[]).filter(a=>chickenSlots.includes(+a.slot)&&!adultChicken(a)):[];
      const due=chicks.filter(a=>a.due);
      for(const a of due.slice(0,surplus))add('feed',{slot:+a.slot,cropId:+food.cropId});
      const addingChick=list.some(([,b])=>b.species==='chicken'||(b.action==='take_out'&&chickenSlots.includes(b.slot)));
      const reserved=opt.breed&&opt.chicken&&chickFeed(food)
        ?feedNeeded(chicks)+(addingChick?3:0):due.length;
      const quantity=Math.min(10,surplus-reserved,y.trough?.capacity-y.trough?.used);
      if(opt.pig && food.key && quantity>0) add('trough_deposit',{key:food.key,quantity});
    }
    return list;
  }
  // 与游戏配方书共用账号下的勾选记录。无记录表示使用游戏默认品质。
  function qualityStore(){
    try{
      const saved=JSON.parse(localStorage.getItem('ff_workshop_quality_filters_v1:'+String(userId||'me'))||'{}');
      if(saved&&typeof saved==='object'&&!Array.isArray(saved))return saved;
    }catch{}
    return null;
  }
  function recipeQuality(s,r,store){
    const book=s.recipeBook?.recipes?.find(b=>r.recipeKey?b.recipeKey===r.recipeKey:Number(b.id)===Number(r.id));
    const key=book?.recipeKey||r.recipeKey,id=Number(book?.id??r.id);
    const saved=store?.[key],slots={},limits=new Map(),labels=[];
    const stop=reason=>({invalid:true,blocked:true,summary:r.name+' · '+reason});
    if(!store)return stop('品质设置读取失败，暂停制作');
    if(saved!==undefined&&(!saved||typeof saved!=='object'||Array.isArray(saved)))return stop('品质设置异常');
    if(saved&&(!book?.unlocked||!Number.isSafeInteger(id)||id<1||
      (r.id&&Number(r.id)!==id)))return stop('无法核实配方书品质设置');
    let blocked=false,bookOnly=false;
    for(const ing of book?.ingredients||[]){
      const allowed=saved?.[ing.slotKey],options=ing.qualityOptions;
      const effective=ing.cropKey==='@attr:effective_food';
      if(allowed===undefined&&!effective)continue;
      const name=ing.cropName||ing.cropKey;
      if(!Array.isArray(options)||!options.length)return stop(name+' 缺少品质数据');
      if(allowed!==undefined){
        if(!Array.isArray(allowed)||!allowed.length)return stop(name+' 未勾选任何品质');
        if(!allowed.every(k=>options.some(o=>o.key===k)))return stop(name+' 品质选项已变化，请重新勾选');
        slots[ing.slotKey]=[...new Set(allowed)];
      }
      const selected=allowed?options.filter(o=>allowed.includes(o.key)):options;
      const qty=selected.reduce((n,o)=>n+Math.max(0,Number(o.stock)||0),0);
      limits.set(ing.cropKey,{qty,allowNormal:!!allowed?.includes('normal')});
      const names=allowed?selected.map(o=>o.colorName||o.name||o.key).join('、'):'全部品质';
      labels.push(name+' · '+names+' · 可用 '+qty+'/'+ing.quantity);
      if(qty<Number(ing.quantity))blocked=true;
      bookOnly=true;
    }
    if(saved&&Object.keys(saved).some(k=>!Object.hasOwn(slots,k)))return stop('品质槽已变化，请重新核对配方书');
    if(bookOnly&&(!Number.isSafeInteger(id)||id<1))return stop('配方编号缺失');
    const filters=Object.keys(slots).length?{[String(id)]:slots}:null;
    return {id,inBook:!!book?.unlocked,blocked,filters,limits,bookOnly,summary:labels.join('；')+(blocked?' · 等待符合品质的原料':'')};
  }
  // 只用现货并行，不用预计收成或在制品扩大采购。中间品最多加工实际缺口。
  function bookOrder(w,item,max=Infinity,strict=false){
    const {s,r,quality:q}=item;
    let count=Math.min(Math.floor(Number(w.workers.free)),max);
    if(strict||count>1){
      const stock=productionStock(w),needs=new Map();
      for(const i of r.ingredients)needs.set(i.cropKey,(needs.get(i.cropKey)||0)+Number(i.quantity));
      const attrs=r.ingredients.filter(i=>i.cropKey.startsWith('@')&&!q.limits.has(i.cropKey));
      if(attrs.length){
        // 用不同原料验证属性槽可以同时满足，最终配料交给游戏配方书。
        while(count>(strict?0:1)&&!selectIngredients(r.ingredients.map(i=>({...i,quantity:i.quantity*count})),w))count--;
      }
      for(const [k,n] of needs){
        let qty=q.limits.get(k)?.qty??stock.get(k);
        if(k.startsWith('seed:')){
          const c=boot.crops.find(c=>c.ornamental&&(c.costKey||c.id)===k.slice(5));
          if(c)qty=Math.min(qty,stock.get(k)??0)-flowerReserve(c.id);
        }
        if(k.startsWith('@')&&qty==null)continue;
        // 旧版库存字段可能不全，保留单份服务器校验。
        count=Math.min(count,Math.max(strict?0:1,Math.floor(qty/n)||0));
      }
    }
    if(!(count>0))return null;
    const body={stationKey:s.stationKey,mode:'custom',items:[{recipeId:q.id,count}],continuous:false};
    if(q.filters)body.filters=q.filters;
    return ['workshop/batch/start',body];
  }
  function unlockedCrafts(s){
    const rows=[...(s.discoveredRecipes||[])];
    for(const r of s.recipeBook?.recipes||[]){
      if(!r.unlocked||!r.ingredients?.length)continue;
      const i=rows.findIndex(x=>r.recipeKey&&x.recipeKey===r.recipeKey||r.id&&Number(r.id)===Number(x.id));
      if(i<0)rows.push(r);
      else if(!rows[i].ingredients?.length||!rows[i].id)rows[i]={...rows[i],...r};
    }
    return rows;
  }
  function craftOptions(w){
    const store=qualityStore();
    return (w.stations||[]).filter(s=>s.unlocked).flatMap(s=>
      unlockedCrafts(s).filter(r=>r.ingredients?.length).map(r=>{
        const outputs=(r.outputs||[]).map(o=>(o.productName||o.productKey)+'×'+(o.quantity||1)+
          (o.probabilityPct!=null&&o.probabilityPct<100?' ('+o.probabilityPct+'%)':'')).join(' / ');
        const quality=recipeQuality(s,r,store);
        return {s,r,quality,value:'craft:'+s.stationKey+':'+(r.recipeKey||r.id||r.name),
          label:r.name+(outputs?' → '+outputs:''),materials:[r.ingredients.map(i=>(i.cropName||i.cropKey)+'×'+i.quantity).join(' + '),quality.summary].filter(Boolean).join('\n')};
      }));
  }
  function selectedCraft(options,value){
    const matches=options.filter(o=>o.value===value||o.r.name===value);
    return matches.length===1?matches[0]:null;
  }
  const linkedCraft=()=>recipeGrowing()&&cfg.modules.workshop&&!cfg.discover&&!!extra.recipe;
  const linkedDiscovery=()=>recipeGrowing()&&recipeMode();
  function productionStock(w){
    const stock=new Map();
    for(const c of boot.crops){
      const k=c.costKey||c.id;
      stock.set(k,Number(farm?.player?.crops?.[c.id]||0));
      stock.set('seed:'+k,seedQty(c.id));
    }
    for(const m of w.materialInventory||[])if(m.usableAsInput&&m.productKey){
      if(m.productKey.startsWith('seed:')){
        // 同一批种子可能同时出现在农场和工坊，按较小可用量保护留种。
        const key=m.productKey;
        stock.set(key,Math.min(stock.get(key)??Infinity,Number(m.quantity)||0));
      }
      else stock.set(m.productKey,(stock.get(m.productKey)||0)+(Number(m.quantity)||0));
    }
    return stock;
  }
  function matchCraftJob(j,options,crops){
    function sameInputs(actual,expected){
      if(!actual?.length||actual.length!==expected.length)return false;
      const left=actual.slice();
      for(const i of [...expected].sort((a,b)=>Number(a.cropKey.startsWith('@'))-Number(b.cropKey.startsWith('@')))){
        const idx=left.findIndex(x=>Number(x.quantity)===Number(i.quantity)&&(x.cropKey===i.cropKey||
          (i.cropKey.startsWith('@attr:')&&crops.get(x.cropKey)?.attributes?.includes(i.cropKey.slice(6)))));
        if(idx<0)return false;
        left.splice(idx,1);
      }
      return true;
    }
    const matches=options.filter(({s,r})=>s.stationKey===j.stationKey&&
      (j.recipeKey?r.recipeKey===j.recipeKey:j.recipeId?Number(r.id)===Number(j.recipeId):
        sameInputs(j.inputs,r.ingredients)));
    return matches.length===1?matches[0]:null;
  }
  // 现货、在制品和计划产出分开计算。未解锁菜品只备料，交给试做流程提交。
  function productionPlan(w){
    const options=craftOptions(w),target=selectedCraft(options,extra.recipe);
    const missing=new Map(),notes=new Set(),orders=[],claims=[],purchases=new Map();
    const plan={missing,seedGoals:new Set(),seedNeeds:new Map(),frontier:[],ready:[],fast:false,orders,summary:'指定物品不可用，请刷新工坊'};
    const discover=linkedDiscovery();
    if(!target&&!discover)return plan;
    const crops=new Map(boot.crops.map(c=>[c.costKey||c.id,c]));
    const stock=productionStock(w),makers=new Map(),pending=new Map(),jobs=new Map();
    checkIngredients(w,stock);
    const add=(map,k,n)=>map.set(k,(map.get(k)||0)+n);
    for(const item of options){
      const outputs=item.r.outputs||[],o=outputs[0];
      if(outputs.length!==1||Number(o.probabilityPct)!==100)continue;
      const units=Number(o.quantity??1);
      const key=RECIPE_PRODUCT_ALIASES[o.productName]||o.productKey;
      if(key&&Number.isSafeInteger(units)&&units>0&&!item.r.ingredients.some(i=>i.cropKey===key))
        makers.set(key,{item,yield:units});
    }
    for(const j of w.jobs||[]){
      if(!['running','ready'].includes(j.status))continue;
      if(discover&&recipeBatch.some(c=>c.jobId===Number(j.id)))continue;
      const item=matchCraftJob(j,options,crops);
      if(!item)continue;
      if(!jobs.has(item))jobs.set(item,[]);
      jobs.get(item).push(j);
      for(const [k,m] of makers)if(m.item===item)add(pending,k,m.yield);
    }
    const supply=new Map(stock);
    for(const [k,n] of pending)add(supply,k,n);
    const recipePath=new Set();
    function expand(item,count){
      const {s,r}=item;
      for(const j of jobs.get(item)||[])if(j.status==='ready'&&Number(j.id)>0)
        claims.push(['workshop/claim',{jobId:Number(j.id)}]);
      if(count<=0||recipePath.has(item))return;
      const quality=item.quality;
      if(quality?.summary)notes.add(quality.summary);
      if(quality?.invalid)return;
      recipePath.add(item);
      const used=new Set(r.ingredients.map(i=>i.cropKey)),inputs=[];
      let canStart=!quality?.blocked&&(!quality?.bookOnly||safeFlowerInputs(r.ingredients,w));
      for(const i of r.ingredients){
        let k=i.cropKey;
        const qty=Number(i.quantity),total=qty*count;
        if(!k||!Number.isSafeInteger(qty)||qty<1){canStart=false;continue;}
        const limit=quality?.limits.get(k);
        if(limit){
          // 属性槽由服务器按品质配料。普通品质未获允许时，不为该槽采购白色食材。
          if(k.startsWith('@'))continue;
          const available=Math.min(supply.get(k)??limit.qty,limit.qty);
          supply.set(k,available);
          if(!limit.allowNormal){
            supply.set(k,Math.max(0,available-total));
            continue;
          }
        }
        if(k.startsWith('@')){
          const attr=i.attribute||k.slice(6);
          const eligible=[...crops].filter(([id,c])=>!used.has(id)&&c.attributes?.includes(attr)&&
            ((supply.get(id)||0)>=qty||techHasSeed(c.id)));
          const score=([id])=>((supply.get(id)||0)>=qty?1e6:0)+(id==='white_strawberry'?1e5:0)+Math.min(total,supply.get(id)||0);
          k=eligible.sort((a,b)=>score(b)-score(a))[0]?.[0];
          if(!k){
            const group=ingredientGroups[i.cropName]||(['aquatic','land'].includes(attr)?i.cropKey:null);
            k=group&&selectIngredients([{cropKey:group,quantity:qty}],w)?.[0]?.cropKey;
          }
          if(!k){notes.add('缺 '+(i.cropName||Object.keys(ingredientGroups).find(n=>ingredientGroups[n]===i.cropKey)||attr));canStart=false;continue;}
          used.add(k);
        }
        inputs.push({cropKey:k,quantity:qty});
        const flower=k.startsWith('seed:')&&crops.get(k.slice(5));
        if(flower?.ornamental){
          add(plan.seedNeeds,flower.id,total);
          const reserve=flowerReserve(flower.id);
          if((stock.get(k)||0)<qty+reserve)canStart=false;
          const shortage=total+reserve-(supply.get(k)||0);
          if(shortage>0){
            plan.seedGoals.add(flower.id);
            add(missing,flower.id,shortage);
            notes.add(flower.name+'需繁种 ×'+shortage);
          }
          supply.set(k,Math.max(0,(supply.get(k)||0)-total));
          continue;
        }
        if((limit?.qty??stock.get(k)??0)<qty)canStart=false;
        const gap=Math.max(0,total-(supply.get(k)||0));
        supply.set(k,Math.max(0,(supply.get(k)||0)-total));
        if(crops.has(k)){
          if(gap)add(missing,crops.get(k).id,gap);
          continue;
        }
        const maker=makers.get(k);
        if(maker&&!recipePath.has(maker.item)){
          const batches=Math.ceil(gap/maker.yield);
          if(batches)notes.add('加工 '+maker.item.r.name+' ×'+batches+' 批');
          if(pending.get(k))notes.add(maker.item.r.name+' 在制或待领取 '+pending.get(k));
          add(supply,k,batches*maker.yield-gap);
          expand(maker.item,batches);
        }else if(gap){
          const food=boot.shopItems.find(x=>'food:'+x.id===k);
          if(cfg.autoBuy&&isIngredient(food)&&Array.isArray(w.materialInventory))
            add(purchases,String(food.id),gap);
          else notes.add((food?.name==='鸡蛋'?'等待自产 ':'待补 ')+(i.cropName||
            Object.keys(RECIPE_PRODUCT_ALIASES).find(n=>RECIPE_PRODUCT_ALIASES[n]===k)||food?.name||k)+' ×'+gap);
        }
      }
      recipePath.delete(item);
      if(item.trial)return; // 未解锁配方只由带试做记录的 runRecipes 提交。
      const active=w.continuousByStation?.[s.stationKey]?.active||
        (!w.continuousByStation&&w.continuous?.active&&(!w.continuous.stationKey||w.continuous.stationKey===s.stationKey));
      if(canStart&&!active&&w.workers?.free>0){
        const batch={big_pot:w.batchCook,brew_barrel:w.batchBrew,universal_machine:w.batchMachine}[s.stationKey];
        const legacy=!quality.inBook&&!quality.bookOnly&&(batch?.unlocked===false||r.ingredients.some(i=>i.cropKey.startsWith('@'))||!Number(r.id));
        const order=legacy?['workshop/start',{stationKey:s.stationKey,inputs}]:bookOrder(w,item,item===target&&!discover?Infinity:count);
        if(order){
          if(item===target)plan.targetOrder=order;
          orders.unshift(order);
        }
      }
    }
    const size=Math.min(99,Math.max(1,Math.trunc(Number(cfg.growCount)||1)));
    let title;
    if(discover){
      const scan=recipeBookSummary(w,customRecipeFormulas()),failed=recipeHistory().failed;
      let count=0;
      for(const c of scan.locked){
        if(!c.inputs||failed.includes(recipeSignature(c))||recipeBlocked.get(recipeSignature(c))>Date.now()||
          recipeBatch.some(b=>b.stationKey===c.stationKey&&b.recipeKey===c.recipeKey))continue;
        expand({trial:true,s:{stationKey:c.stationKey},r:{ingredients:c.inputs}},1);
        count++;
      }
      title='联动 · 补齐配方 · 待备料 '+count+' 项 · 试做中 '+recipeBatch.length+' 项';
      if(scan.unknown||scan.lockedStation)notes.add('缺配比 '+scan.unknown+' · 工作站未解锁 '+scan.lockedStation);
    }else{
      expand(target,size);
      title='联动 · '+target.r.name+' · 滚动备料 '+size+' 批';
    }
    if(claims.length)orders.splice(0,orders.length,claims[0]);
    else orders.splice(1);
    let budget=Math.max(0,Number(farm.player.seniority)-techReserve());
    for(const [id,quantity] of purchases){
      const item=shopItem(id);
      if(receipts.has('food:'+id)){
        notes.add(item.name+' 等待入库确认，暂停重复采购');
        continue;
      }
      if(blockedUntil.get(orderKey(['ingredient',{key:id}]))>Date.now()){
        notes.add(item.name+' 采购暂缓');
        continue;
      }
      const affordable=Math.floor(budget/Number(item.price));
      const n=Math.min(quantity,affordable,Number(item.stock??Infinity));
      if(n>0&&!isExhausted(id)){
        budget-=n*Number(item.price);
        orders.push(['ingredient',{key:id,quantity:n}]);
        notes.add('待采购 '+item.name+' ×'+n);
      }else notes.add(item.name+' 缺 '+quantity+' · 检查资历保留及限购');
    }
    for(const [id,n] of plan.seedNeeds){
      if(!isSunflower(boot.crops.find(c=>c.id===id)))continue;
      const oil=sunflowerBudget(id,n);
      notes.add('榨油需 '+n+' 粒 · 库存 '+seedQty(id)+' · 预计返种 '+oil.future+' · 含留种净缺 '+oil.gap);
    }
    for(const [id] of missing)if(!techHasSeed(id))
      notes.add(cropName(id)+'缺种子 · '+(cfg.autoBuy?'检查科技、供销社库存及保留资历':'自动购买已关闭'));
    plan.summary=[title,
      [...missing].map(([id,n])=>cropName(id)+' ×'+n).join('、')||'暂无作物缺口',...notes].join('\n');
    return plan;
  }
  function queueValues(first){
    return first?[...new Set([first,...(Array.isArray(cfg.craftQueue)?cfg.craftQueue:[])])]:[];
  }
  // 每次只发一个配方的批量单，刷新库存和空闲人数后再分配下一组。
  function queueOrder(w,values,linked,notes=[]){
    const options=craftOptions(w),ready=[],free=Number(w.workers?.free)||0;
    const crops=new Map(boot.crops.map(c=>[c.costKey||c.id,c]));
    const matched=(w.jobs||[]).map(j=>[j,matchCraftJob(j,options,crops)]);
    for(const value of values){
      const item=selectedCraft(options,value);
      if(!item){notes.push('待核对 · '+value);continue;}
      const {s,r,quality:q}=item,key=s.stationKey;
      const jobs=matched.filter(([,owner])=>owner===item).map(([j])=>j);
      const done=jobs.find(j=>j.status==='ready'&&Number(j.id)>0);
      if(linked&&done)return ['workshop/claim',{jobId:Number(done.id)}];
      const active=s=>s?.active&&(!s.stationKey||s.stationKey===key);
      let reason;
      if(!Number.isSafeInteger(q.id)||q.id<1)reason='无配方编号';
      else if(q.blocked)reason=q.summary;
      else if(active(w.continuousByStation?.[key])||active(w.continuous))reason='连续制作中';
      else if(!free)reason='等待雇工';
      else if(!safeFlowerInputs(r.ingredients,w))reason='保留花种';
      else{
        const order=bookOrder(w,item,free,true);
        if(!order)reason='材料不足';
        else if(blockedUntil.get(orderKey(order))>Date.now())reason='暂缓';
        else{
          const busy=jobs.filter(j=>j.status==='running').length;
          ready.push({order,busy,left:order[1].items[0].count,n:0});
          reason='可做 '+order[1].items[0].count+' 份';
        }
      }
      notes.push(r.name+' · '+reason);
    }
    // 顺序模式每轮先填满可做的第一项，刷新现货后再分配剩余雇工。
    if(cfg.craftPolicy==='priority')return ready[0]?.order;
    // 按在制份数均分空闲雇工，同等条件下优先队首，缺料的份额顺延。
    for(let i=0;i<free;i++){
      let best;
      for(const a of ready)if(a.n<a.left&&(!best||a.busy+a.n<best.busy+best.n))best=a;
      if(!best)break;
      best.n++;
    }
    const next=ready.find(a=>a.n);
    if(next)next.order[1].items[0].count=next.n;
    return next?.order;
  }
  function workshopOrders(w,opt,linkedPlan,notes){
    if(recipeMode())opt={...opt,claim:false,recipe:false};
    const list=[];
    if(opt.claim && w.jobs?.some(j=>j.status==='ready')) list.push(['workshop/claim-all',{}]);
    if(opt.fish) for(const f of w.fishBag||[])
      if(f.id && f.fishKey!=='koi' && ['草鱼','鲇鱼','鲶鱼','鲈鱼','鲤鱼','对虾'].includes(f.fishName) && f.meatYield>0)
        list.push(['workshop/dismantle-fish',{fishId:f.id}]);
    if(opt.meat||opt.chickenMeat) for(const a of w.animalBag||[]){
      if(!Number.isSafeInteger(+a.id)||+a.id<=0||!(a.meatYield>0))continue;
      if(a.adult!=null&&a.adult!==true&&a.adult!==1)continue;
      if(a.stageLabel? a.stageLabel!=='成年' : !a.adult)continue;
      // 案板旧版不一定返回变异标记，普通成年鸡产 4 份，中分鸡产 10 份。
      const chicken=a.species==='chicken'||['鸡','小鸡','成年鸡','普通鸡','普通成年鸡'].includes(a.speciesName)||a.meatName==='生鸡肉';
      const pig=a.species==='pig' || ['猪','猪仔','仔猪'].includes(a.speciesName) || a.meatName==='生猪排';
      if(chicken===pig||/中分/.test(a.speciesName||'')||a.isMidpart)continue;
      if(chicken&&(!opt.chickenMeat||Number(a.meatYield)!==4))continue;
      if(pig&&!opt.meat)continue;
      list.push(['workshop/dismantle-animal',{bagId:+a.id}]);
    }
    const values=queueValues(opt.recipe);
    if(values.length>1){
      if(list.some(([route])=>route==='workshop/claim-all'))return list;
      const linked=linkedCraft(),plan=linked?(linkedPlan||productionPlan(w)):null;
      const next=queueOrder(w,values,linked,notes);
      const prep=plan?.orders.filter(o=>o!==plan.targetOrder)||[];
      if(prep.some(([route])=>route==='workshop/claim'))return [...list,...prep];
      if(next?.[0]==='workshop/claim')return [...list,next];
      if(next)list.push(next);
      return [...list,...prep];
    }
    if((opt.prepareRecipes&&linkedDiscovery())||(opt.recipe&&linkedCraft())){
      if(list.some(([route])=>route==='workshop/claim-all'))return list;
      return [...list,...(linkedPlan||productionPlan(w)).orders];
    }
    const target=opt.recipe&&selectedCraft(craftOptions(w),opt.recipe);
    if(target && w.workers?.free>0) for(const s of [target.s]){
      if(!s.unlocked) continue;
      const chain=w.continuousByStation?.[s.stationKey];
      const legacy=w.continuous;
      const hasMap=!!w.continuousByStation && typeof w.continuousByStation==='object';
      const active=!!chain?.active || !!(legacy?.active && (!hasMap ||
        legacy.stationKey != null && String(legacy.stationKey)===String(s.stationKey)));
      if(active) continue;
      const r=target.r;
      if(!r?.ingredients?.length) continue;
      if(target.quality.blocked||!safeFlowerInputs(r.ingredients,w))continue;
      if(target.quality.bookOnly||target.quality.inBook){
        list.push(bookOrder(w,target));
        continue;
      }
      if(r.ingredients.some(i=>i.cropKey==='@attr:fruit'||i.attribute==='fruit')){
        const picked=selectIngredients(r.ingredients,w);
        if(picked?.some(i=>i.cropKey==='white_strawberry')){
          list.push(['workshop/start',{stationKey:s.stationKey,inputs:picked}]);
          continue;
        }
      }
      const recipeId=Number(r.id);
      if(Number.isSafeInteger(recipeId) && recipeId>0){
        // 新版配方书按 recipeId 自动投料，支持属性槽、品质和种子原料；
        // 不再用旧的 cropKey 预检拦住服务端本可完成的配方。
        list.push(bookOrder(w,target));
        continue;
      }
      const inputs=[], need=new Map();
      let valid=true;
      for(const i of r.ingredients){
        const quantity=Number(i.quantity);
        if(!i.cropKey || !Number.isInteger(quantity) || quantity<=0){valid=false;break;}
        inputs.push({cropKey:i.cropKey,quantity});
        need.set(i.cropKey,(need.get(i.cropKey)||0)+quantity);
      }
      // 农田仓库与作坊原料栏是两份库存，同一配方可能合起来才够。
      const have=key=>{
        const crop=boot.crops.find(c=>(c.costKey||c.id)===key);
        const farmQty=crop?Number(farm.player.crops?.[crop.id]||0):0;
        const workQty=(w.materialInventory||[]).filter(m=>m.usableAsInput && m.productKey===key)
          .reduce((sum,m)=>sum+Number(m.quantity||0),0);
        return farmQty+workQty;
      };
      if(valid && inputs.length && [...need].every(([key,qty])=>have(key)>=qty))
        list.push(['workshop/start',{stationKey:s.stationKey,inputs}]);
    }
    return list;
  }
  // 只翻脚本在该花坛播下的垫种。每个在途垫种预留一粒目标花种。
  const bedPrep=new Map();
  const bedPrepKey=()=> 'fsfarm_flower_prep_v1:'+userId+':'+farm.land?.key;
  function savePrep(){localStorage.setItem(bedPrepKey(),JSON.stringify([...bedPrep]));}
  function restorePrep(){
    bedPrep.clear();
    for(const [slot,job] of JSON.parse(localStorage.getItem(bedPrepKey())||'[]')){
      const p=farm.beds?.find(b=>b.slot===slot);
      if(p&&matchesPrep(p,job))bedPrep.set(slot,job);
    }
    savePrep();
  }
  function matchesPrep(p,j){
    if(j?.ready)return !!(p.empty&&p.buff);
    return j&&!p.empty&&!p.buff&&!p.ornamental&&p.cropId===j.cropId&&
      (!j.plantedAt||j.plantedAt===p.plantedAt);
  }
  function reservedSeeds(id,fields=farm.beds||[]){
    return fields.filter(p=>{
      const j=bedPrep.get(p.slot);
      return matchesPrep(p,j)&&j.flowerId===id&&cfg.modules[bedGroup(p)];
    }).length;
  }
  function flowerPlant(p,id,used=new Map()){
    if(!p.buff)for(const cropId of ['upland_rice','cabbage']){
      const n=used.get(cropId)||0;
      if(seedQty(cropId)<=n||!boot.crops.some(c=>c.id===cropId&&!c.ornamental))continue;
      used.set(cropId,n+1);
      return {slot:p.slot,action:'plant',cropId,flowerId:id};
    }
    return {slot:p.slot,action:'plant',cropId:id};
  }
  function prepAction(p,selected){
    const job=bedPrep.get(p.slot);
    if(!matchesPrep(p,job)||!usableBed(p))return null;
    if(job.ready){
      const cropId=selected||job.flowerId;
      return seedQty(cropId)>0?{slot:p.slot,action:'plant',cropId}:null;
    }
    if(p.canCompost)return {slot:p.slot,action:'compost',tier:farm.player.hasGoldenHoe?'gold':'normal'};
    if(p.canWater)return {slot:p.slot,action:'water'};
    if(p.canHarvest)return {slot:p.slot,action:'harvest'};
    return null;
  }
  async function runBed({slot,action,flowerId,...args}){
    if(!await act(slot,action,args))return false;
    const p=farm.beds?.find(b=>b.slot===slot);
    const job=bedPrep.get(slot);
    if(action==='compost'&&job&&p?.empty&&p.buff){
      bedPrep.set(slot,{flowerId:job.flowerId,ready:true});
      savePrep();
    }else if(flowerId&&p&&!p.empty&&p.cropId===args.cropId){
      bedPrep.set(slot,{flowerId,cropId:p.cropId,plantedAt:p.plantedAt});
      savePrep();
    }else if(bedPrep.has(slot)&&(!p||!matchesPrep(p,bedPrep.get(slot)))){
      bedPrep.delete(slot);savePrep();
    }
    return true;
  }
  const usableBed=p=>!p.locked&&!p.blocked&&!p.potatoMine&&!p.mutated&&!p.canClear;
  const livingFlower=(p,id)=>usableBed(p)&&!p.empty&&p.cropId===id&&p.ornamentalKind!=='rotten';
  function hasFlowerSource(id){
    return (farm.beds||[]).some(p=>livingFlower(p,id)&&cfg.modules[bedGroup(p)]&&
      (bedName(bedGroup(p))||researching()||recipeGrowing()));
  }
  const flowerReserve=id=>Math.max(reservedSeeds(id),hasFlowerSource(id)?0:1);
  function safeFlowerInputs(inputs,w){
    const seeds=inputs.filter(i=>i.cropKey?.startsWith('seed:'));
    if(!seeds.length)return true;
    const stock=productionStock(w);
    for(const {cropKey:k,quantity} of seeds){
      const c=boot.crops.find(c=>c.ornamental&&(c.costKey||c.id)===k.slice(5));
      if(!c)continue;
      const left=(stock.get(k)||0)-Number(quantity);
      if(!(left>=flowerReserve(c.id)))return false;
      stock.set(k,left);
    }
    return true;
  }
  function bedOrders(opt,fields=farm.beds||[],notes){
    const crop=boot.crops.find(c=>c.ornamental && c.name===opt.flower);
    if(!crop) return [];
    const list=[];
    const keep=new Set();
    const ids=new Set([crop.id,...fields.filter(p=>!p.empty&&p.cropId!==crop.id&&
      boot.crops.some(c=>c.id===p.cropId&&c.ornamental)).map(p=>p.cropId)]);
    for(const id of ids){
      const current=id===crop.id;
      const f=flowerPlan(null,id,fields,current?opt.seedNeed||0:0,!current);
      for(const slot of f.keep)keep.add(slot);
      if(current)notes?.push(crop.name+' · 库存种子 '+seedQty(id)+' · 留种 '+f.keep.size+' 格 · 预计收种 '+f.expected);
    }
    const used=new Map(),reserved=reservedSeeds(crop.id);
    let seeds=Math.max(0,seedQty(crop.id)-reserved);
    if(reserved)notes?.push(crop.name+' · 垫种沤肥中 '+reserved+' 格');
    const starter=SEED_ITEM[crop.id];
    const oil=isSunflower(crop)&&opt.seedNeed?sunflowerBudget(crop.id,opt.seedNeed):null;
    const empty=fields.some(p=>usableBed(p)&&p.empty&&!bedPrep.get(p.slot)?.ready);
    const replenish=oil?oil.gap>0&&!oil.ripe:!hasFlowerSource(crop.id);
    if(!seeds&&!reserved&&empty&&replenish&&starter&&techCanBuy(starter)){
      list.push(['flowerSeed',{key:starter,cropId:crop.id}]);
      if(oil)notes?.push('向日葵 · 在田返种不足，补购 1 粒后重算');
    }
    let gap=Infinity;
    if(oil){
      seeds=oil.available;
      if(oil.gap>0)gap=oil.gap;
      else if(oil.held<opt.seedNeed||oil.ripe)gap=0;
      notes?.push('向日葵种子 · 加工预留 '+oil.held+' · 在途预计 '+oil.future+' · 净缺 '+oil.gap);
    }else if(opt.seedNeed&&seedQty(crop.id)>=opt.seedNeed+flowerReserve(crop.id))seeds-=opt.seedNeed;
    for(const p of [...fields].sort((a,b)=>Number(!!b.buff)-Number(!!a.buff))){
      if(p.locked||p.blocked||p.potatoMine) continue;
      const prep=prepAction(p,crop.id);
      if(prep){list.push(['bed',prep]);continue;}
      if(p.empty&&seeds>0&&gap>0){
        const order=flowerPlant(p,crop.id,used);
        list.push(['bed',order]);
        gap-=netFlowerSeeds(p,order);
        seeds--;
      }
      if(p.empty || !ids.has(p.cropId)) continue;
      const harvest=p.canHarvest&&!keep.has(p.slot)&&['bouquet','seeds','rotten'].includes(p.ornamentalKind);
      const action=harvest?'harvest':p.canWater?'water':p.canWeed?'weed':null;
      if(action) list.push(['bed',{slot:p.slot,action}]);
    }
    return list;
  }
  // 新版网页的堆肥桶：每阶段一次投入正好 inputPerStage 份作物果实。
  // 投料与倒出都必须显式勾选；投料名单为空时绝不自动消耗库存。
  function compostOrders(post,opt){
    if(!post) return [];
    const list=[];
    const stage=Number(post.stage)||0, maxStage=Number(post.maxStage)||5;
    const full=post.full===true || stage>=maxStage;
    if(full){
      if(opt.compostPour && !post.waiting) list.push(['farm/action',{action:'compost_fertilize'}]);
      else if(opt.compostEat && !post.waiting &&
        Number(post.freeSuperSteals||0)<Math.max(1,Number(post.maxFreeSuperSteals)||3))
        list.push(['farm/action',{action:'compost_eat'}]);
      return list;
    }
    if(!opt.compostInput || post.waiting) return list;
    const need=Math.max(1,Math.trunc(Number(post.inputPerStage)||500));
    const raw=String(opt.compostCrops||'').trim();
    if(!raw) return list;
    const fruits=(Array.isArray(post.cropFruits)?post.cropFruits:[]).filter(f=>Number(f?.quantity)>0);
    const keepText=String(opt.compostKeep??'').trim();
    const keepRaw=keepText===''?100:Number(keepText);
    const keep=Number.isFinite(keepRaw)&&keepRaw>=0?Math.floor(keepRaw):100;
    let chosen=[];
    if(raw.toLowerCase()==='auto'){
      chosen=fruits.filter(f=>Number(f.quantity)>keep).map(f=>{
        const crop=boot.crops.find(c=>String(c.id)===String(f.key));
        return {f,crop,value:crop?saleValue(crop,boot.shopItems):0};
      }).filter(x=>x.crop && !x.crop.ornamental)
        .sort((a,b)=>a.value-b.value || Number(b.f.quantity)-Number(a.f.quantity))
        .map(x=>x.f);
    }else{
      const seen=new Set();
      for(const name of raw.split(/[,，、;；\s]+/).filter(Boolean)){
        const f=fruits.find(q=>String(q.name||'')===name || String(q.key||'')===name || String(q.cropId||'')===name);
        if(f && !seen.has(f)){seen.add(f);chosen.push(f);}
      }
    }
    const items=[];let left=need;
    for(const f of chosen){
      if(left<=0) break;
      const cropId=Number(f.cropId);
      if(!(cropId>0)) continue;
      const can=Math.max(0,Math.floor(Number(f.quantity)||0)-keep);
      const q=Math.min(can,left);
      if(q>0){items.push({cropId,quantity:q});left-=q;}
    }
    if(left<=0 && items.length) list.push(['farm/action',{action:'compost_input',items}]);
    return list;
  }
  // 作坊比较按原料直接回收的机会成本核算，不把未知副产品计入收入。
  function productionReport(w){
    const vat=farm.vatTax, lines=[], rows=[];
    const known=vat?.configured===false || !!taxBudget(vat);
    const products=boot.shopItems.filter(i=>i.enabled && i.category==='FARM_RECYCLE' &&
      i.rewardSeniority>0 && i.stock!==0);
    const recipes=(w.stations||[]).filter(s=>s.unlocked).flatMap(s=>s.discoveredRecipes||[]);
    function material(key,seen=new Set()){
      if(seen.has(key)) return null;
      const c=boot.crops.find(c=>(c.costKey||c.id)===key);
      if(c){
        const value=saleValue(c,boot.shopItems);
        return value>0?{value,seconds:0}:null;
      }
      const r=recipes.find(r=>r.outputs?.length===1 && r.outputs[0].productKey===key && +r.outputs[0].probabilityPct===100);
      if(!r) return null;
      const basis=ingredients(r,new Set([...seen,key]));
      const n=Number(r.outputs[0].quantity||1);
      return basis && {value:basis.value/n,seconds:basis.seconds/n};
    }
    function ingredients(r,seen){
      let value=0,seconds=Number(r.durationSeconds||r.durationMinutes*60);
      if(!r.ingredients?.length || !(seconds>0)) return null;
      for(const i of r.ingredients){
        const cost=material(i.cropKey,seen);
        if(!cost || !(i.quantity>0)) return null;
        value+=cost.value*i.quantity; seconds+=cost.seconds*i.quantity;
      }
      return {value,seconds};
    }
    for(const r of recipes){
      let expected=0, limited=false, matched=false;
      for(const o of r.outputs||[]){
        const row=products.find(i=>String(i.costText).replace(/\s/g,'')==='生产制品「'+o.productName+'」×1');
        if(!row || !(o.probabilityPct>0)) continue;
        matched=true; limited ||= row.stock!=null || row.perUserLimit>0;
        const gross=row.rewardSeniority*Number(o.quantity||1);
        const tax=known && vat.configured!==false?farmTax(+vat.day,+vat.week,gross,true):0;
        expected+=(gross-tax)*o.probabilityPct/100;
      }
      if(!matched) continue;
      const cost=ingredients(r,new Set());
      if(!cost || !known){
        lines.push(r.name+' · '+(!known?'缺工业税资料':'部分原料无回收价')+'，不排名');
        continue;
      }
      const profit=expected-cost.value;
      rows.push({name:r.name,expected,profit,limited,rate:profit*3600/cost.seconds});
    }
    rows.sort((a,b)=>b.rate-a.rate);
    for(const x of rows) lines.push(x.name+' · 单次期望到账 '+x.expected.toFixed(1)+' · 加工增值 '+x.profit.toFixed(1)+
      ' · 理论每工时 '+x.rate.toFixed(0)+(x.limited?'（限兑）':''));
    return lines.length?lines.join('\n'):'尚无可核价的已发现配方';
  }
  function workshopSummary(w){
    const h=w.workers||{}, gain=Number(extra.gain);
    const use=h.count>0?Math.round(100*(h.count-h.free)/h.count)+'%':'未知';
    return '雇工 '+h.count+'/'+h.max+' · 忙碌 '+use+(h.canHire?' · 增聘 '+h.hireCost+' 资历'+
      (gain>0?' · 约 '+(h.hireCost/gain).toFixed(1)+' 小时回本':''):'')+'\n'+productionReport(w);
  }
  const lastDone=new Map(), blockedUntil=new Map();
  // 同一 action 的不同鱼/动物/饲料也必须分开记时，否则一条失败会连坐整类，
  // 而且它们会共享 lastDone，无法按条轮转。
  const orderKey=([route,b])=>[route,b.action,b.species,b.slot,b.waterSlot,b.stationKey,b.fishId,b.bagId,b.cropId,b.key,b.jobId,b.items?.[0]?.recipeId,b.inputs&&JSON.stringify(b.inputs)].join('/');
  function pickExtra(groups,now,breed=false){
    // 同类任务轮流执行，防止频繁收蛋覆盖投料或领取。
    const orders=groups.flat().filter(o=>(blockedUntil.get(orderKey(o))||0)<=now);
    const oiled=orders.find(([route,b])=>route==='bed'&&b.action==='plant'&&
      farm.beds?.some(p=>p.slot===b.slot&&p.empty&&p.buff));
    if(oiled)return oiled;
    const prepared=orders.find(([route,b])=>route==='bed'&&b.action==='plant'&&bedPrep.get(b.slot)?.ready);
    if(prepared)return prepared;
    // 换鸡分两次请求，空位先补齐，避免被其他模块挤出本轮操作额度。
    if(breed){
      const fill=orders.find(([route,b])=>route==='backyard/action'&&[1,2,5,6].includes(+b.slot)&&
        (b.action==='put_back'||(b.action==='place'&&b.species==='chicken')));
      if(fill)return fill;
    }
    return orders.sort((a,b)=>(lastDone.get(orderKey(a))||0)-(lastDone.get(orderKey(b))||0))[0];
  }
  function nextService(y,w){
    const extra=activeExtras();
    const waits=[120000];
    const add=ms=>{if(ms>0) waits.push(ms+1200);};
    if(extra.eggs && y?.eggs?.hourlyRate>0) add(3600000*Math.max(1,y.eggs.cap-y.eggs.cache-1)/y.eggs.hourlyRate);
    if(extra.chicken || extra.pig || extra.take)
      for(const a of y?.animals||[]) if(!a.adult) add(a.remainingMs);
    if(extra.traps) for(const t of y?.fishing?.traps||[]) if(t.enabled) add(t.nextCaptureInMs);
    if(extra.cast)for(const c of y?.fishing?.waterCells||[])add(c.remainingMs);
    if(extra.claim || extra.recipe || extra.prepareRecipes) for(const j of w?.jobs||[]) add(j.remainingSeconds*1000);
    for(const p of farm.beds||[])if(extra[groups[bedGroup(p)][0]])add(p.remainRealMs);
    if((extra.compostInput||extra.compostPour) && farm.compost?.waiting) add(farm.compost.remainingMs);
    return Math.max(5000,Math.min(...waits));
  }
  // 购买与刷新分开。购买失败只暂缓这一项，库存读取失败交给主循环。
  async function purchaseExtra(route,b,w){
    const key=orderKey([route,b]);
    const ingredient=route==='ingredient',young=route==='young';
    const purpose=young?b.species:route==='flowerSeed'?null:route;
    const item=young?boot.shopItems.find(i=>i.category==='SEED'&&i.name===youngNames[b.species]&&i.enabled):
      route==='cage'?boot.shopItems.find(cageItem):shopItem(b.key);
    if(route==='flowerSeed'&&seedQty(b.cropId))return false;
    const before=ingredient?productionStock(w).get('food:'+b.key)||0:0;
    blockedUntil.set(key,Date.now()+300000);
    if(!item||!await buy(String(item.id),ingredient?b.quantity:1,purpose,before)){
      if(young)log(youngNames[b.species]+'未购入 · 检查供销社和保留资历 '+techReserve(),true);
      return false;
    }
    if(route!=='flowerSeed'||seedQty(b.cropId))blockedUntil.delete(key);
    return true;
  }
  async function runExtras(){
    const extra=activeExtras();
    if(!Object.values(extra).some(Boolean) || Date.now()<nextExtra) return;
    nextExtra=Date.now()+60000;
    const yard=extra.cast||extra.eggs||extra.traps||extra.deploy||extra.pig||extra.chicken||extra.place||extra.take||extra.breed;
    const shop=extra.prepareRecipes||extra.inspect||extra.gain||extra.claim||extra.fish||extra.meat||extra.chickenMeat||extra.recipe;
    let y,w;
    if(yard && farm.backyardUnlocked) y=await api('/FSfarm/api/backyard');
    if(shop && running){
      w=await api('/FSfarm/api/workshop');
      if(running)showWorkshop?.(w);
      if(receipts.size)checkIngredients(w,productionStock(w),true);
    }
    for(let count=0;running && count<5;count++){
      const notes=[];
      if(yard && !farm.backyardUnlocked) notes.push('后院未开放 · 需土地扩展 Ⅱ');
      if(y) notes.push('蛋 '+(y.eggs?.cache??0)+' · 每小时 '+(y.eggs?.hourlyRate??'?')+' · 猪槽 '+(y.trough?.used??0)+'/'+(y.trough?.capacity??'?'));
      for(const species of Object.keys(youngNames)){
        if(y?.inventory?.[species]>0)receipt(species,null);
        else if(receipts.has(species))notes.push(youngNames[species]+'等待到账 · 暂停重复购买');
      }
      if(y&&extra.breed&&Array.isArray(y.animals)){
        notes.push('中分鸡 · '+chickenSwap(y,extra).status);
      }
      if((extra.compostInput||extra.compostPour) && farm.compost){
        const c=farm.compost;
        notes.push('堆肥桶 '+(Number(c.stage)||0)+'/'+(Number(c.maxStage)||5)+(c.full?' · 已满':c.waiting?' · 发酵中':' · 可投料'));
      }
      let directSeedNeed=0;
      if(w){
        if(extra.recipe&&!recipeMode()){
          const target=selectedCraft(craftOptions(w),extra.recipe);
          if(target&&!target.quality.invalid)
            directSeedNeed=Number(target.r.ingredients.find(i=>i.cropKey==='seed:sunflower')?.quantity)||0;
          notes.push(target?'指定制作 · '+target.s.name+' · '+target.label:'指定物品不可用或重名，请停止后刷新并重新选择');
          if(target?.quality.summary)notes.push(target.quality.summary);
        }
        notes.push(workshopSummary(w));
        if(extra.inspect) for(const s of w.stations||[]) for(const r of s.discoveredRecipes||[])
          notes.push(r.name+' ← '+(r.ingredients||[]).map(i=>(i.cropName||i.cropKey)+'×'+i.quantity).join('+')+' → '+(r.outputs||[]).map(o=>o.productName+' '+o.probabilityPct+'%').join(' / '));
      }
      const linkedPlan=w&&(linkedCraft()||linkedDiscovery())?productionPlan(w):null;
      const flowers=[...new Set([extra.flower,extra.yardFlower].filter(Boolean))].map(flower=>{
        const crop=boot.crops.find(c=>c.ornamental&&c.name===flower);
        const seedNeed=linkedPlan?.seedNeeds.get(crop?.id)??(isSunflower(crop)?directSeedNeed:0);
        return bedOrders({flower,seedNeed},(farm.beds||[]).filter(p=>extra[groups[bedGroup(p)][0]]===flower),notes);
      });
      const info=panel?.querySelector('#fsa-extra-info');
      const work=w?workshopOrders(w,extra,linkedPlan,notes):[];
      if(info) info.textContent=notes.join('\n');
      const order=pickExtra([...flowers,y?yardOrders(y,extra):[],work,
        compostOrders(farm.compost,extra)],Date.now(),extra.breed);
      if(!order){
        nextExtra=Date.now()+nextService(y,w);
        const cast=extra.cast && castChoice(y?.fishing);
        if(extra.cast && info)info.textContent+='\n手钓 · '+(!cast?'等待空闲水位或库存竿饵':document.hidden?'等待切回前台':'水位 '+cast[0]);
        if(cast && !document.hidden){
          let caught=false;
          try{caught=await handFish(cast);}
          catch(e){log('手钓暂停 · '+e.message,true);}
          if(running && caught){
            stats.actions++;
            nextExtra=Date.now()+5000;
            await loadFarm();
          }else if(running && info) info.textContent+=' · 检查钓鱼窗口，未完成请手动处理';
        }
        return;
      }
      const [route,body]=order, key=orderKey(order);
      lastDone.set(key,Date.now());
      nextExtra=Date.now()+5000;
      try{
        if(['ingredient','young','cage','flowerSeed'].includes(route)){
          if(!await purchaseExtra(route,body,w)||!running)continue;
          if(route==='ingredient'){
            w=await api('/FSfarm/api/workshop');
            checkIngredients(w,productionStock(w));
            if(!receipts.has('food:'+body.key))recipeNextAt=0;
            else log(shopItem(body.key).name+' 未确认入库 · 暂停重复采购',true);
          }else if(route!=='flowerSeed'){
            y=await api('/FSfarm/api/backyard');
            if(route==='young'&&y.inventory?.[body.species]>0)receipt(body.species,null);
            if(route==='cage'&&!y.fishing?.inventory?.FISH_CAGE)blockedUntil.set(key,Date.now()+300000);
          }
          continue;
        }else if(route==='bed'){
          const {action}=body;
          if(!await runBed(body)) blockedUntil.set(key,Date.now()+120000);
          else if(action==='harvest'&&linkedDiscovery())recipeNextAt=0;
          continue;
        }else if(route==='farm/action'){
          const res=await api('/FSfarm/api/farm/action',body);
          stats.actions++;
          log('堆肥桶 · '+(res.message||body.action));
          await sleep(cfg.actionGapMs);
          await loadFarm();
        }else{
          const res=await api('/FSfarm/api/'+route,body);
          if(recipeMode()&&(route==='workshop/claim'||route==='workshop/dismantle-animal'))recipeNextAt=0;
          stats.actions++;
          if(ledger && body.action==='collect_eggs') ledger.eggs+=Math.floor(Number(y.eggs.cache));
          if(ledger && (route==='workshop/start'||route==='workshop/batch/start')) ledger.orders+=body.items?.[0]?.count||1;
          log('后院与作坊 · '+(res.message||body.action||route));
          await sleep(cfg.actionGapMs);
          await loadFarm();
        }
        if(!running) return;
        if(route.startsWith('workshop/')) w=await api('/FSfarm/api/workshop');
        else if(route.startsWith('backyard/')){
          y=await api('/FSfarm/api/backyard');
          if(body.action==='take_out'&&(extra.meat||extra.chickenMeat))w=await api('/FSfarm/api/workshop');
        }
        else if(route==='farm/action'){
          if(yard) y=await api('/FSfarm/api/backyard');
          if(shop) w=await api('/FSfarm/api/workshop');
        }
      }catch(e){
        if(e.readOnly||![400,422].includes(e.status)) throw e;
        blockedUntil.set(key,Date.now()+300000);
        log('暂缓此项五分钟 · '+e.message,true);
        await sleep(cfg.actionGapMs);
      }
    }
  }

  // ===================== 配方收集 =====================
  // 新版配方书对未解锁菜品只返回名称、图标和分类，服务端隐藏原料。
  // 这里只收录有确切配方数据的锁定配方；其余可通过面板里的自定义配方数据补充。
  const RECIPE_FORMULAS = {
    special_potato_three_wines:[['土豆',10]],
    special_potato_upland_rice_sweet_potato:[['土豆',9],['旱稻',1]],
    special_potato_wheat_vodka:[['土豆',9],['小麦',1]],
    // 酿酒桶：公开迁移中的确定配方
    grape_wine:[['葡萄',10]],
    wheat_beer:[['小麦',10]],
    special_grape_lemon_lafite:[['葡萄',9],['柠檬',1]],
    special_grape_rose_manshanhong:[['葡萄',9],['红玫瑰花',1]],
    special_wheat_lemon_qingniao:[['小麦',9],['柠檬',1]],
    special_wheat_hyacinth_yongchuang:[['小麦',9],['天蓝色风信子',1]],
    special_wheat_grape_wusu:[['小麦',9],['葡萄',1]],
    special_riceball_hydrangea_japanese_sake:[['稻叶白饭团',9],['粉绣球花',1]],
    brew_rice_sake:[['稻叶白饭团',10]],
    brew_koujiao_sake:[['小麦',1],['西瓜',1],['番茄',1],['大白菜',1],['葡萄',1],['柠檬',1],['南瓜',1],['红玫瑰花',1],['天蓝色风信子',1],['粉绣球花',1]],
    // 大锅：公开迁移中的确定配方
    bigpot_rice_ball:[['旱稻',10]],
    bigpot_ketchup:[['番茄',10]],
    bigpot_stir_fried_cabbage:[['大白菜',10]],
    bigpot_egg_fried_rice:[['鸡蛋',3],['稻叶白饭团',7]],
    bigpot_pumpkin_pancake:[['南瓜',7],['粗制面粉',2],['鸡蛋',1]],
    bigpot_milk_wheat_porridge:[['小麦',8],['盒装牛奶',1],['糖',1]],
    bigpot_fried_pork_bento:[['稻叶白饭团',5],['生猪排',3],['大白菜',1],['亨氏番茄酱',1]],
    bigpot_big_stew:[['生鸡肉',2],['土豆',2],['生猪排',2],['大白菜',2],['酱料',1],['饮用水',1]],
    bigpot_cabbage_rib_soup:[['大白菜',6],['生猪排',1],['大料包',1],['粗制面粉',2]],
    bigpot_tomato_soup:[['番茄',7],['盒装牛奶',1],['亨氏番茄酱',2]],
    bigpot_braised_carp:[['水产肉',5],['酱料',1],['菜籽油',2],['粗制面粉',2]],
    bigpot_cabbage_egg_dumplings:[['粗制面粉',5],['大白菜',3],['鸡蛋',2]],
    bigpot_veg_fruit_pancake:[['粗制面粉',5],['蔬菜',3],['水果',2]],
    bigpot_fruit_veg_salad:[['蔬菜',5],['水果',5]],
    bigpot_lemon_fish_steak:[['水产肉',7],['柠檬',3]],
    bigpot_farmhouse_pork_stir_fry:[['地上动物肉',6],['蔬菜',4]],
    bigpot_shrimp_steamed_egg:[['鸡蛋',6],['去壳对虾',4]],
    bigpot_fresh_meat_bun:[['粗制面粉',6],['生猪排',4]],
    bigpot_kendeji_bucket:[['生鸡肉',6],['土豆',3],['亨氏番茄酱',1]],
    bigpot_sashimi_feast:[['草鱼生肉',2],['鲇鱼生肉',2],['鲈鱼生肉',2],['鲤鱼生肉',2],['去壳对虾',2]],
    bigpot_flower_pie:[['红玫瑰花',2],['天蓝色风信子',2],['粉绣球花',2],['粗制面粉',4]],
    bigpot_mashed_potato:[['土豆',8],['黄油',1],['酱料',1]],
    bigpot_caramel_pudding:[['鸡蛋',8],['糖',1],['饮用水',1]],
    bigpot_watermelon_smoothie:[['西瓜',8],['饮用水',1],['糖',1]],
    bigpot_grape_smoothie:[['葡萄',8],['饮用水',1],['糖',1]],
    bigpot_lemon_smoothie:[['柠檬',8],['饮用水',1],['糖',1]],
    bigpot_sour_cabbage:[['大白菜',9],['饮用水',1]],
    bigpot_potato_rib_soup:[['土豆',4],['生猪排',4],['饮用水',1],['酱料',1]],
    bigpot_pumpkin_soup:[['南瓜',8],['盒装牛奶',1],['黄油',1]],
    bigpot_stir_fried_pumpkin:[['南瓜',8],['菜籽油',1],['大料包',1]],
    bigpot_potato_egg_pancake:[['土豆',7],['粗制面粉',2],['鸡蛋',1]],
    bigpot_tomato_egg:[['鸡蛋',5],['番茄',5]],
    bigpot_scrambled_egg:[['鸡蛋',10]],
    // 万能农机：公开帮助和迁移中的确定配方
    machine_crude_flour:[['小麦',10]],
    machine_rapeseed_oil:[['向日葵种子',10]],
    machine_ketchup:[['亨氏番茄酱',10]],
    machine_poop_fertilizer:[['粑粑',10]],
    machine_rotten_flower:[['花朵',10]],
  };
  const RECIPE_PRODUCT_ALIASES={'稻叶白饭团':'rice_ball','粗制面粉':'crude_flour','亨氏番茄酱':'heinz_ketchup','菜籽油':'rapeseed_oil'};
  const RECIPE_FORMULA_KEY='fsfarm_recipe_formulas_v1';
  let recipeBatch=[], recipeBlocked=new Map(), recipeNextAt=0, recipeLastScan=null;
  function customRecipeFormulas(){
    let text='';
    try{ text=localStorage.getItem(RECIPE_FORMULA_KEY)||''; }catch{}
    const out=Object.create(null);
    for(const line of String(text).split(/\r?\n/)){
      const row=line.trim(); if(!row||row.startsWith('#'))continue;
      const m=row.match(/^([^=＝]+)[=＝](.*)$/); if(!m)continue;
      const terms=[]; let ok=true;
      for(const part of m[2].split(/\s*[+＋]\s*/)){
        const mm=part.match(/^(.+?)\s*[×xX*]\s*(\d+)$/);
        const n=mm?Number(mm[2]):0;
        if(!mm||!Number.isSafeInteger(n)||n<1){ok=false;break}
        terms.push([mm[1].trim(),n]);
      }
      out[m[1].trim()]=ok&&terms.length?terms:null;
    }
    return out;
  }
  function resolveRecipeInputKey(token){
    const t=String(token??'').trim(); if(!t||t.startsWith('@'))return null;
    if(['向日葵籽','向日葵子','向日葵种子'].includes(t)&&boot.crops.some(isSunflower))return 'seed:sunflower';
    if(/^food:\d+$/.test(t)||t.startsWith('seed:'))return t;
    let crop=boot.crops.find(c=>c.id===t||(c.costKey||c.id)===t);
    if(!crop)crop=boot.crops.find(c=>c.name===t);
    if(crop)return crop.costKey||crop.id;
    const aliases={'玫瑰花束':'red_rose','风信子花束':'blue_hyacinth','绣球花束':'pink_hydrangea','向日葵花束':'sunflower'};
    if(aliases[t])return aliases[t];
    if(Object.values(RECIPE_PRODUCT_ALIASES).includes(t))return t;
    const product=RECIPE_PRODUCT_ALIASES[t]; if(product)return product;
    const food=boot.shopItems.find(i=>i.category==='FARM_FOOD'&&i.name===t);
    if(food)return 'food:'+food.id;
    const seed=boot.shopItems.find(i=>i.category==='SEED'&&(i.name===t||i.name===t+'种子'));
    if(seed){
      const seedCrop=boot.crops.find(c=>c.id===seed.cropId);
      return 'seed:'+(seedCrop?.costKey||seedCrop?.id||seed.cropId);
    }
    return null;
  }
  const ingredientGroups={
    '花朵':'@attr:flower',
    '水果':'@attr:fruit','蔬菜':'@attr:vegetable','水产肉':'@attr:aquatic','地上动物肉':'@attr:land'
  };
  function selectIngredients(inputs,w){
    const available=new Map();
    for(const c of boot.crops)available.set(c.costKey||c.id,Number(farm?.player?.crops?.[c.id]||0));
    for(const m of w?.materialInventory||[])if(m.usableAsInput)
      available.set(m.productKey,(available.get(m.productKey)||0)+Number(m.quantity||0));
    const chosen=inputs.filter(i=>!i.cropKey.startsWith('@')).map(({cropKey,quantity})=>({cropKey,quantity}));
    const slots=inputs.filter(i=>i.cropKey.startsWith('@')).sort((a,b)=>Number(b.cropKey==='@attr:fruit')-Number(a.cropKey==='@attr:fruit'));
    function fill(n){
      if(n===slots.length)return chosen;
      const {cropKey,quantity}=slots[n],attr=cropKey.slice(6);
      const meats={aquatic:['草鱼生肉','鲇鱼生肉','鲈鱼生肉','鲤鱼生肉','去壳对虾'],land:['生鸡肉','生猪排']};
      const keys=meats[attr]?.map(resolveRecipeInputKey)||
        boot.crops.filter(c=>c.attributes?.includes(attr)).map(c=>c.costKey||c.id);
      keys.sort((a,b)=>Number(b==='white_strawberry')-Number(a==='white_strawberry')||
        (available.get(b)||0)-(available.get(a)||0));
      for(const key of keys){
        if(!key||!(available.get(key)>=quantity)||chosen.some(i=>i.cropKey===key))continue;
        chosen.push({cropKey:key,quantity});
        if(fill(n+1))return chosen;
        chosen.pop();
      }
      return null;
    }
    return fill(0);
  }
  function recipeInputs(recipe,custom,unique=true){
    let raw;
    if(Object.hasOwn(custom,recipe.recipeKey))raw=custom[recipe.recipeKey];
    else if(Object.hasOwn(custom,recipe.name))raw=unique?custom[recipe.name]:null;
    else if(Array.isArray(recipe.ingredients)&&recipe.ingredients.length)
      raw=recipe.ingredients.map(i=>[i.cropKey,Number(i.quantity)]);
    else raw=RECIPE_FORMULAS[recipe.recipeKey];
    if(!raw||!raw.length)return null;
    const inputs=[]; let total=0;
    for(const [token,qtyRaw] of raw){
      const key=ingredientGroups[token]||resolveRecipeInputKey(token), qty=Number(qtyRaw);
      if(!key||!Number.isSafeInteger(qty)||qty<1)return null;
      const existing=inputs.find(i=>i.cropKey===key);
      if(existing)existing.quantity+=qty;
      else inputs.push({cropKey:key,quantity:qty});
      total+=qty;
      if(!Number.isSafeInteger(total))return null;
    }
    return total>0?inputs:null;
  }
  function recipeBookSummary(w,custom){
    const stations=Array.isArray(w?.stations)?w.stations:[];
    const names=new Map();
    for(const s of stations)for(const r of s.recipeBook?.recipes||[])names.set(r.name,(names.get(r.name)||0)+1);
    const locked=[],unknownNames=[]; let total=0,unlocked=0,known=0,unknown=0,lockedStation=0;
    for(const s of stations){
      for(const r of s.recipeBook?.recipes||[]){
        total++;
        if(r.unlocked){unlocked++;continue}
        const inputs=recipeInputs(r,custom,names.get(r.name)===1);
        const usable=!!(s.unlocked&&inputs&&inputs.reduce((n,i)=>n+i.quantity,0)<=Number(w.maxInputItems??10));
        if(usable)known++;
        else if(!s.unlocked)lockedStation++;
        else{unknown++;unknownNames.push(r.name)}
        locked.push({stationKey:s.stationKey,stationName:s.name,recipeKey:r.recipeKey,name:r.name,
          inputs:usable?inputs:null,stationUnlocked:!!s.unlocked});
      }
    }
    return {total,unlocked,known,unknown,lockedStation,locked,unknownNames};
  }
  function showRecipeProgress(extra=''){
    const el=panel?.querySelector('#fsa-recipe'); if(!el)return;
    if(!recipeLastScan){el.textContent='配方收集 · 启动后读取配方书';return}
    const s=recipeLastScan;
    el.textContent=[
      '配方收集 · 已解锁 '+s.unlocked+' / '+s.total+' · 有配方数据 '+s.known+
      (s.unknown||s.lockedStation?' · 缺数据 '+s.unknown+' · 工作站未解锁 '+s.lockedStation:''),
      s.unknownNames?.length?'缺配方数据的菜品：'+s.unknownNames.slice(0,8).join('、')+
        (s.unknownNames.length>8?' 等 '+s.unknownNames.length+' 个':''):'',
      extra
    ].filter(Boolean).join('\n');
  }
  const historyKey=()=> 'fsfarm_recipe_history_v1:'+userId;
  const recipeSignature=c=>c.formulaSignature||JSON.stringify([c.stationKey,c.recipeKey,
    c.inputs.map(i=>[i.cropKey,i.quantity]).sort(([a],[b])=>a.localeCompare(b))]);
  function recipeHistory(){
    const h=JSON.parse(localStorage.getItem(historyKey())||'{"failed":[],"batch":[]}');
    if(!Array.isArray(h.failed)||!Array.isArray(h.batch))throw Error('试做记录异常，暂停投料');
    return h;
  }
  function saveHistory(h){localStorage.setItem(historyKey(),JSON.stringify(h))}
  function resetRecipeCollector(){
    recipeBatch=[];recipeBlocked.clear();recipeNextAt=0;recipeLastScan=null;
  }
  function recipeScheduleForJobs(w,fallback=60000){
    const now=Date.now();
    const times=(w.jobs||[]).filter(j=>j.status==='running').map(j=>{
      const t=Number(j.finishAt);
      if(t>0)return t<1e11?t*1000:t;
      return now+(Number(j.remainingSeconds)*1000||fallback);
    });
    return times.length?Math.max(now+2000,Math.max(...times)+1500):now+fallback;
  }
  function ownJobs(w){
    return (w.jobs||[]).filter(j=>recipeBatch.some(c=>c.jobId&&c.jobId===Number(j.id)));
  }
  async function runRecipes(){
    if(!recipeMode()||!running||Date.now()<recipeNextAt)return;
    const custom=customRecipeFormulas(),h=recipeHistory();
    recipeBatch=h.batch;
    let w=await api('/FSfarm/api/workshop');
    recipeLastScan=recipeBookSummary(w,custom);
    if(recipeBatch.length){
      const jobs=ownJobs(w);
      if(jobs.some(j=>j.status==='running')){
        recipeNextAt=recipeScheduleForJobs({jobs});
        showRecipeProgress('等待本批完成，约 '+Math.ceil((recipeNextAt-Date.now())/1000)+' 秒');
        return;
      }
      for(const j of jobs.filter(j=>j.status==='ready')){
        if(!running)return;
        try{
          await api('/FSfarm/api/workshop/claim',{jobId:Number(j.id)});
          await sleep(cfg.actionGapMs);
        }catch(e){
          if(![400,422].includes(e.status))throw e;
          log('领取失败，稍后核对：'+e.message,true);
          recipeNextAt=Date.now()+60000;return;
        }
      }
      if(jobs.length){
        await loadFarm();
        w=await api('/FSfarm/api/workshop');
        if(ownJobs(w).some(j=>['running','ready'].includes(j.status))){
          recipeNextAt=Date.now()+30000;return;
        }
      }
      for(const c of recipeBatch){
        const r=w.stations?.find(s=>s.stationKey===c.stationKey)?.recipeBook?.recipes?.find(r=>r.recipeKey===c.recipeKey);
        if(r?.unlocked)log('配方已解锁 · '+c.name);
        else{
          h.failed.push(recipeSignature(c));
          log('未确认解锁，已暂停此配比 · '+c.name+'，请核对作坊任务',true);
        }
      }
      h.batch=recipeBatch=[];
      saveHistory(h);
    }
    const scan=recipeLastScan=recipeBookSummary(w,custom);
    if(!scan.locked.length){
      showRecipeProgress(scan.total?'全部配方已解锁，继续种植':'暂未读取到配方书');
      recipeNextAt=Date.now()+(scan.total?3600000:60000);return;
    }
    const free=Number(w.workers?.free)||0;
    if(free<1){showRecipeProgress('等待空闲雇工');recipeNextAt=Date.now()+60000;return}
    let refreshStock=false;
    for(const c of scan.locked){
      if(!running||recipeBatch.length>=free)break;
      if(!c.inputs||w.continuousByStation?.[c.stationKey]?.active||
        (w.continuous?.active&&(!w.continuous.stationKey||w.continuous.stationKey===c.stationKey)))continue;
      if(refreshStock&&linkedDiscovery()){await loadFarm();refreshStock=false;}
      if(!running)break;
      if(c.inputs.some(i=>i.cropKey.startsWith('@'))){
        c.formulaSignature=recipeSignature(c);
        if(recipeBatch.length&&!linkedDiscovery())await loadFarm();
        if(!running)break;
        c.inputs=selectIngredients(c.inputs,w);
        if(!c.inputs)continue;
      }
      if(!safeFlowerInputs(c.inputs,w))continue;
      if(linkedDiscovery()){
        const stock=productionStock(w);
        if(c.inputs.some(i=>(stock.get(i.cropKey)||0)<i.quantity))continue;
      }
      const key=recipeSignature(c);
      if(h.failed.includes(key)||recipeBlocked.get(key)>Date.now()||
        recipeBatch.some(x=>recipeSignature(x)===key))continue;
      const prior=new Set((w.jobs||[]).map(j=>Number(j.id)));
      // 先记账再投料。提交结果未知时保留记录，避免重启后重复扣料。
      recipeBatch.push(c);
      saveHistory(h);
      let res;
      try{
        res=await api('/FSfarm/api/workshop/start',{stationKey:c.stationKey,inputs:c.inputs});
      }catch(e){
        if(![400,422,429].includes(e.status))throw e;
        recipeBatch.pop();saveHistory(h);
        if(e.status===429)throw e;
        recipeBlocked.set(key,Date.now()+300000);
        log('配方暂缓 · '+c.name+'：'+e.message,true);
        if(/雇工/.test(e.message))break;
        continue;
      }
      await sleep(cfg.actionGapMs);
      w=await api('/FSfarm/api/workshop');
      const id=Number(res?.jobId??res?.job?.id);
      const added=(w.jobs||[]).filter(j=>!prior.has(Number(j.id))&&j.stationKey===c.stationKey);
      const match=id?added.find(j=>Number(j.id)===id):added.length===1?added[0]:null;
      if(!Number.isSafeInteger(Number(match?.id))||Number(match.id)<=0){
        log('无法确认试做任务编号，需手动核对 · '+c.name,true);break;
      }
      c.jobId=Number(match.id);saveHistory(h);refreshStock=true;
    }
    if(recipeBatch.length){
      await loadFarm();
      recipeNextAt=recipeScheduleForJobs({jobs:ownJobs(w)},5000);
      showRecipeProgress('本批试做 '+recipeBatch.length+' 项');
    }else{
      recipeNextAt=Date.now()+300000;
      showRecipeProgress('等待原料或补充配方，已暂停配比 '+h.failed.length+' 项');
    }
  }

  // 科技模式只处理本人科技树和自家地块。所有成本均来自当前服务器版本。
  const researching=()=>fieldOn() && cfg.mode==='tech';
  const recipeGrowing=()=>fieldOn() && cfg.mode==='recipeGrow';
  function recipeCropPlan(w){
    if(linkedCraft()||linkedDiscovery())return productionPlan(w);
    const target=(cfg.growDish||'').trim(), custom=customRecipeFormulas();
    const book=(w.stations||[]).flatMap(s=>s.recipeBook?.recipes||[]);
    const rows=book.filter(r=>target?r.recipeKey===target||r.name===target||String(r.id)===target:!r.unlocked);
    const needs=new Map(),stock=new Map(),unresolved=[];
    const add=(map,k,n)=>map.set(k,(map.get(k)||0)+n);
    for(const c of boot.crops)stock.set(c.costKey||c.id,Number(farm.player.crops?.[c.id]||0));
    for(const m of w.materialInventory||[])if(m.usableAsInput)add(stock,m.productKey,Number(m.quantity)||0);
    const batches=Math.min(99,Math.max(1,Math.trunc(Number(cfg.growCount)||1)));
    const groups=[];
    for(const r of rows){
      const inputs=recipeInputs(r,custom,book.filter(x=>x.name===r.name).length===1);
      if(!inputs){unresolved.push(r.name);continue;}
      const used=new Set(inputs.map(i=>i.cropKey));
      for(const {cropKey:k,quantity:q} of inputs){
        if(['@attr:fruit','@attr:vegetable','@attr:flower'].includes(k))groups.push([k.slice(6),q*batches,used]);
        else add(needs,k,q*batches);
      }
    }
    const process={rice_ball:'旱稻',crude_flour:'小麦',heinz_ketchup:'番茄'};
    for(const [k,name] of Object.entries(process)){
      const c=boot.crops.find(x=>x.name===name),gap=(needs.get(k)||0)-(stock.get(k)||0);
      if(c&&gap>0)add(needs,c.costKey||c.id,10*gap);
    }
    for(const [attr,n,used] of groups){
      const score=c=>{
        const k=c.costKey||c.id,free=(stock.get(k)||0)-(needs.get(k)||0);
        return (free>=n?1e6:0)+(k==='white_strawberry'?1e5:0)+Math.min(free,n);
      };
      const c=boot.crops.filter(c=>c.attributes?.includes(attr)&&!used.has(c.costKey||c.id)&&
        (techHasSeed(c.id)||(stock.get(c.costKey||c.id)||0)-(needs.get(c.costKey||c.id)||0)>=n))
        .sort((a,b)=>score(b)-score(a))[0];
      if(c){used.add(c.costKey||c.id);add(needs,c.costKey||c.id,n);}
      else unresolved.push(attr);
    }
    const missing=new Map();
    for(const c of boot.crops){
      const k=c.costKey||c.id,gap=(needs.get(k)||0)-(stock.get(k)||0);
      if(gap>0)missing.set(c.id,gap);
    }
    const title=target||'未解锁配方';
    const status=!rows.length?(target?'未找到配方':'没有待解锁配方'):
      [...missing].map(([id,n])=>cropName(id)+'×'+n).join('、')||'暂无可补种缺口';
    return {missing,frontier:[],ready:[],fast:false,summary:title+' · '+status+
      (unresolved.length?' · 缺配比或无可用种子 '+unresolved.length+' 项':'')};
  }
  const techReserve=()=>Math.max(2000,cfg.reserve);
  function techCanBuy(id,item=shopItem(id)){
    if(!id||!cfg.autoBuy||isExhausted(id))return false;
    return !!item?.enabled&&!item.landLocked&&!item.techLocked&&item.stock!==0&&
      (techFree(item)||Number(item.price)>0&&farm.player.seniority-item.price>=techReserve()||
       Number(item.jishiPrice)>0&&farm.player.chickenShit>=Number(item.jishiPrice));
  }
  const techHasSeed=id=>seedQty(id)>0||techCanBuy(SEED_ITEM[id]);
  // 科技种植按材料数量估值，库存也按重购成本计。购买预算只扣缺货部分。
  const techJobs=new Map();
  let techTeam=null, techSummary='';
  function techChoice(id,gap,freeSlots,allowTeams=true,held={},rush=null){
    if(!(gap>0 && freeSlots.length)) return null;
    const land=boot.lands?.find(l=>l.key===farm.land.key)||farm.land;
    if(!(land.harvestMultiplier>0 && land.growthSpeedMultiplier>0)) return null;
    const soil=i=>farm.plots[i].buff?Number(farm.plots[i].buffMultiplier)||
      (goldSoil(farm.plots[i])?3:2):0;
    const existingBuff=soil(freeSlots[0]);
    freeSlots=freeSlots.filter(i=>soil(i)===existingBuff);
    const slots=new Set(freeSlots), options=new Map(), groups=[], fast=new Map();
    const inventory={}, available={};
    let budget=Math.max(0,farm.player.seniority-techReserve());
    for(const i of boot.shopItems){
      const key=String(i.id);
      inventory[key]=i.category==='SEED'?seedQty(i.cropId||Object.keys(SEED_ITEM).find(c=>SEED_ITEM[c]===key)):toolQty(key);
      available[key]=key!==ITEM.gold&&techCanBuy(key,i)?Number(i.stock??Infinity):0;
      const reserved=held[key]||0, buyNeed=Math.max(0,reserved-inventory[key]);
      inventory[key]=Math.max(0,inventory[key]-reserved);
      available[key]=Math.max(0,available[key]-buyNeed);
      budget=Math.max(0,budget-buyNeed*(Number(i.price)||0));
    }
    const layouts={gold:[[0,1,4,5],[6,7,10,11]],max:[GMAX_BLOCK]};
    const canTeam=allowTeams && cfg.useGold && toolQty(ITEM.gold)>0 && Array.isArray(farm.player.buffGolden);
    const chosen={};
    if(canTeam) for(const [key,sets] of Object.entries(layouts))
      chosen[key]=sets.find(set=>set.every(i=>slots.has(i) && !farm.plots[i].buff));
    const candidates={
      id,existingBuff,
      offer(p,prices){
        if(existingBuff && p.fill) return;
        const group=p.strategy!=='single';
        if(group && !chosen[p.strategy]) return;
        if(!(p.minutes>0 && p.yieldN>0) || p.fill && !(farm.player.nextCompostMultiplier>1)) return;
        const use={};
        for(const [items,n] of p.items) for(const key of items) use[key]=(use[key]||0)+n;
        let cost=0, cash=0, count=group?1:Math.min(freeSlots.length,Math.ceil(gap/p.yieldN));
        for(const key in use){
          cost+=prices[key]*use[key];
          cash+=prices[key]*Math.max(0,use[key]-inventory[key]);
          count=Math.min(count,Math.floor((inventory[key]+available[key])/use[key]));
        }
        if(!(count>=1 && cash<=budget && Number.isFinite(cost))) return;
        while(count>1 && Object.keys(use).reduce((s,k)=>s+prices[k]*Math.max(0,use[k]*count-inventory[k]),0)>budget) count--;
        const entry={...p,cost,count,use,prices,slots:group?chosen[p.strategy]:freeSlots.slice(0,count)};
        if(group){groups.push(entry);return;}
        const key=Math.min(p.yieldN,gap);
        if(rush){
          const tag=key+':'+cost;
          if(!fast.has(tag)||fast.get(tag).minutes>p.minutes)fast.set(tag,entry);
        }
        const old=options.get(key);
        if(!old || cost<old.cost || cost===old.cost && p.minutes/count<old.minutes/old.count) options.set(key,entry);
      },
      best(){
        const singles=[...options.values()];
        if(!singles.length) return null;
        // 对最后一批允许混用不同施肥顺序，超出目标的产量没有额外价值。
        const cap=Math.ceil(Math.min(10000,gap)), dp=[{cost:0,time:0}], first=[];
        for(let n=1;n<=cap;n++){
          let best;
          for(const p of singles){
            const prev=dp[Math.max(0,n-p.yieldN)];
            const cost=p.cost+prev.cost, time=p.minutes/p.count+prev.time;
            if(!best || cost<best.cost || cost===best.cost && time<best.time){
              best={cost,time};first[n]=p;
            }
          }
          dp.push(best);
        }
        const compare=(a,b)=>a.cost-b.cost||a.time-b.time;
        const once=p=>{
          // 这里的 win/loss 必须是「还能补多少缺口」的产量。
          // 不能拿资历货值当数量，否则巨大的金额会把剩余缺口误当成 0。
          const [chance,win,loss]=p.yieldOutcomes;
          const a=dp[Math.max(0,cap-win)], b=dp[Math.max(0,cap-loss)];
          return {cost:p.cost+chance*a.cost+(1-chance)*b.cost,time:p.minutes+chance*a.time+(1-chance)*b.time,p};
        };
        const picks=groups.map(once);
        for(const p of singles){
          const rest=dp[Math.max(0,cap-p.yieldN)];
          picks.push({cost:p.cost+rest.cost,time:p.minutes/p.count+rest.time,p});
        }
        const cheapest=picks.sort(compare)[0];
        // 与最低成本方案比较同一缺口的整轮完工时间，末轮按整批向上取整。
        if(rush){
          const width=Math.max(1,Math.min(rush.width,freeSlots.length));
          const ceiling=cheapest.cost*rush.factor;
          let winner=null;
          for(const j of fast.values()){
            const rounds=Math.ceil(cap/j.yieldN);
            const cost=rounds*j.cost;
            if(cost>ceiling+1e-8)continue;
            const count=Math.min(width,j.count,rounds);
            const time=Math.ceil(rounds/count)*j.minutes;
            const work=rounds*j.minutes;
            const score=time+work/freeSlots.length;
            if(!winner||score<winner.score||score===winner.score&&cost<winner.cost)
              winner={j,count,cost,score};
          }
          // 组队需占用多格，只有折算并行地块后仍更快才采用。
          for(const g of groups){
            const batches=Math.ceil(cap/g.yieldN);
            const cost=batches*g.cost;
            if(cost>ceiling||g.slots.length>width||batches>1)continue;
            const score=g.minutes*(1+g.slots.length/freeSlots.length);
            if(!winner||score<winner.score)winner={j:g,count:1,cost,score};
          }
          if(winner){
            const {j,count,cost}=winner;
            if(j.strategy!=='single')return {...j,totalCost:cost,minimum:cheapest.cost,gap:cap};
            return {...j,slots:freeSlots.slice(0,count),jobs:Array(count).fill(j),
              totalCost:cost,minimum:cheapest.cost,gap:cap};
          }
        }
        // 允许最多多花 5%，优先缩短工期。
        const best=picks.filter(x=>x.cost<=cheapest.cost*1.05+1e-9)
          .sort((a,b)=>a.time-b.time||a.cost-b.cost)[0];
        const p=best.p;
        if(p.strategy==='single'){
          const jobs=[], used={};
          let n=cap, next=p;
          while(n>0 && jobs.length<freeSlots.length){
            const required={...used};
            for(const k in next.use) required[k]=(required[k]||0)+next.use[k];
            const keys=Object.keys(required);
            if(keys.some(k=>required[k]>inventory[k]+available[k]) ||
               keys.reduce((s,k)=>s+p.prices[k]*Math.max(0,required[k]-inventory[k]),0)>budget) break;
            Object.assign(used,required);
            jobs.push(next);
            n=Math.max(0,n-next.yieldN);
            next=first[n];
          }
          return {...p,slots:freeSlots.slice(0,jobs.length),jobs,totalCost:best.cost,minimum:cheapest.cost,gap:cap};
        }
        return {...p,totalCost:best.cost,minimum:cheapest.cost,gap:cap};
      }
    };
    return optimize(land,true,candidates);
  }
  function techGap(plan,id,full=false){
    let demand=plan.missing.get(id)||0;
    if(!full)for(const n of plan.frontier){
      const gap=n.gaps.find(([key])=>key===id);
      if(gap && /种子|产量|生长|肥力/.test(n.name)){demand=Math.min(demand,gap[1]);break;}
    }
    if(techTeam?.id===id) demand-=Math.floor(techTeam.production.yieldN);
    for(const p of farm.plots){
      if(techTeam?.slots.includes(p.slot)||p.blocked||p.mutated||p.canClear||p.potatoMine||
        giant(p)&&p.giantRep!==p.slot)continue;
      const job=techJobs.get(p.slot);
      if(job&&!giant(p)){if(job.main.crop.id===id)demand-=job.yieldN}
      else if(!p.empty&&p.cropId===id)
        demand-=Number(p.estimatedYield||p.harvestYield)||Number(boot.crops.find(c=>c.id===id)?.harvestAmount)||1;
    }
    return Math.max(0,demand);
  }
  let speedCacheKey='',speedProfiles=new Map();
  function speedProfile(id){
    // 仅缓存当期商店和生长参数下的单种效率。实际下单仍逐格校验库存及余额。
    if(!speedProfiles.has(id)){
      let price=Infinity,work=Infinity;
      const land=boot.lands?.find(l=>l.key===farm.land.key)||farm.land;
      if(land.harvestMultiplier>0&&land.growthSpeedMultiplier>0)optimize(land,true,{
        id,offer(p,prices){
          if(p.strategy!=='single'||!(p.yieldN>0)||p.fill&&!(farm.player.nextCompostMultiplier>1))return;
          let cost=0;
          for(const [items,n] of p.items)for(const k of items)cost+=n*prices[k];
          price=Math.min(price,cost/p.yieldN);
          work=Math.min(work,p.minutes/p.yieldN);
        },best(){return null}
      });
      speedProfiles.set(id,{price,work});
    }
    return speedProfiles.get(id);
  }
  function assignTech(plan,previewOnly=false){
    let slots=farm.plots.filter(p=>p.empty&&!p.locked&&!p.blocked&&!p.potatoMine&&!p.canClear&&
      !techJobs.has(p.slot)&&!techTeam?.slots.includes(p.slot))
      .sort((a,b)=>Number(!!b.buff)-Number(!!a.buff)).map(p=>p.slot);
    const held={},pending=new Map(),counts=new Map(),summary=[];
    let teamBusy=!!techTeam;
    function hold(key,n=1){if(key)held[key]=(held[key]||0)+n}
    function count(id,n){counts.set(id,(counts.get(id)||0)+n)}
    function reserveSlot(slot,job,center=false){
      const p=farm.plots[slot];
      const filler=job.fill&&!p.buff&&!job.planted;
      const main=center&&job.center||job.main;
      if(filler){
        if(p.empty)hold(SEED_ITEM[job.fill.crop.id]);
        for(const k of job.fill.seq.slice(p.empty?0:p.stageIndex||0))hold(k);
      }
      if(filler||p.empty)hold(SEED_ITEM[main.crop.id]);
      for(const k of main.seq.slice(filler||p.empty?0:p.stageIndex||0))hold(k);
    }
    if(techTeam){
      count(techTeam.id,techTeam.slots.length);
      for(const slot of techTeam.slots)reserveSlot(slot,techTeam.production,slot===techTeam.focus);
    }
    for(const [slot,j] of techJobs){count(j.main.crop.id,1);reserveSlot(slot,j)}
    const targets=slots.length?techTargets(plan,false):[];
    for(const {id} of targets){
      // 用总需求计算在田量，后续节点与当前节点共用同一份库存。
      pending.set(id,techGap(plan,id,true));
    }
    const cumulative=new Map(), goals=new Map();
    for(const node of plan.route||[])for(const [id,n] of node.costs){
      const need=(cumulative.get(id)||0)+n;
      cumulative.set(id,need);
      const gap=need-Number(farm.player.crops?.[id]||0)-
        ((plan.missing.get(id)||0)-(pending.get(id)||0));
      if(gap>0&&pending.get(id)>0&&!goals.has(id))goals.set(id,gap);
    }
    for(const {id} of targets)if(!goals.has(id)&&pending.get(id)>0)goals.set(id,techGap(plan,id));
    let factor=1;
    const weights=new Map();
    if(plan.fast&&slots.length&&goals.size){
      const stamp=JSON.stringify([farm.land,boot.lands,boot.crops,boot.shopItems.map(i=>[i.id,i.enabled,i.price,i.stock,
        i.techLocked,i.effectiveGrowthMinutes,i.yieldPct]),farm.player.nextCompostMultiplier,cfg.tickMs,cfg.actionGapMs]);
      if(stamp!==speedCacheKey){speedProfiles.clear();speedCacheKey=stamp}
      let minimum=0;
      for(const [id,n] of plan.missing){
        const c=boot.crops.find(c=>c.id===id);
        if(c?.ornamental||!c?.growMinutes)continue;
        const profile=speedProfile(id);
        if(Number.isFinite(profile.price))minimum+=profile.price*(pending.get(id)??n);
        if(goals.has(id)){
          const work=Number.isFinite(profile.work)?profile.work:plan.units.get(id);
          const priority=plan.route[0]?.costs.has(id)?8:1;
          weights.set(id,priority*Math.sqrt(Math.max(0.01,work*goals.get(id))));
        }
      }
      const committed=Object.entries(held).reduce((sum,[k,n])=>sum+n*(Number(shopItem(k)?.price)||0),0);
      const cash=Math.max(0,farm.player.seniority-techReserve()-committed);
      // 留出估价误差；工期优先时也限制单个缺口的溢价。
      factor=Math.max(1,Math.min(2,cash/Math.max(1,minimum)*0.9));
    }
    function allocate(id,amount,share){
      let gap=Math.min(amount,pending.get(id)||0);
      while(slots.length&&gap>0){
        const p=techChoice(id,gap,slots,!teamBusy,held,plan.fast?{width:share,factor}:null);
        if(!p||!p.slots.length)break;
        const single=p.strategy==='single';
        const taken=single?p.slots.slice(0,share):p.slots;
        const jobs=single?p.jobs.slice(0,taken.length):[p];
        let produced=0,cost=0;
        for(const j of jobs){
          for(const [k,n] of Object.entries(j.use))hold(k,n);
          produced+=Math.floor(j.yieldN);cost+=j.cost;
        }
        if(single){
          if(!previewOnly)taken.forEach((slot,i)=>techJobs.set(slot,jobs[i]));
        }else{
          teamBusy=true;
          if(!previewOnly){
            kind=p.strategy;
            techTeam={production:p,slots:taken,focus:kind==='max'?5:taken[0]===0?0:11,id,drain:false,settle:0};
            if(kind==='max')resetRecipe(null);
          }
        }
        slots=slots.filter(i=>!taken.includes(i));
        count(id,taken.length);
        pending.set(id,Math.max(0,pending.get(id)-produced));
        const layout=single?taken.length+' 格单种':p.strategy==='max'?'极巨化':'巨大化';
        const method=[...new Set(jobs.map(j=>j.fill?j.fill.crop.name+'沤肥':'直种'))].join('/');
        summary.push(cropName(id)+' · '+layout+' · '+method+' · 约 '+produced+' 份 / '+cost.toFixed(1)+' 资历');
        gap-=produced;share-=taken.length;
        if(share<=0||!single)break;
      }
    }
    // 第一轮为不同材料分配空格，第二轮用余地提前补后续节点。
    let remaining=goals.size,weightLeft=[...weights.values()].reduce((a,b)=>a+b,0);
    for(const [id,gap] of goals){
      if(!slots.length)break;
      const weight=weights.get(id)||0;
      const share=weightLeft>0&&weight?Math.max(1,Math.round(slots.length*weight/weightLeft)):Math.ceil(slots.length/remaining);
      allocate(id,gap,share);
      remaining--;weightLeft-=weight;
    }
    for(const id of goals.keys()){
      if(!slots.length)break;
      allocate(id,pending.get(id),slots.length);
    }
    techSummary=[counts.size?'主田排程 · '+[...counts].map(([id,n])=>cropName(id)+' '+n+' 格').join('、'):'',
      ...summary,slots.length?'可用空地 '+slots.length+' 格':''].filter(Boolean).join('\n');
    if(!previewOnly&&summary.length)log(techSummary);
  }

  let techData=null, techReadAt=0;
  function techPlan(data, crops, stock){
    if(!Array.isArray(data?.trees)||!Array.isArray(data.unlockedNodeIds)) throw Error('无法识别科技树');
    const done=new Set(data.unlockedNodeIds), seen=new Set(), left=[], need=new Map();
    const byKey=new Map(crops.map(c=>[String(c.costKey||c.id),c]));
    for(const tree of data.trees){
      if(!tree.cropKey || !Array.isArray(tree.nodes)) throw Error('科技树分支缺失');
      for(const node of tree.nodes){
        const key=tree.cropKey+':'+node.id;
        if(!node.id || seen.has(key)) throw Error('科技编号异常');
        seen.add(key);
        if(done.has(key)) continue;
        if(!Number.isSafeInteger(tree.revision) || tree.revision<0 || !Array.isArray(node.costs)||!Array.isArray(node.prereqIds))
          throw Error('缺少科技版本或消耗信息，暂停解锁');
        const costs=new Map();
        for(const i of node.costs){
          const n=Number(i.quantity);
          if(!i.cropKey || !Number.isSafeInteger(n)||n<1) throw Error('无法核对科技成本');
          const c=byKey.get(String(i.cropKey));
          const id=c?.id||i.cropKey;
          costs.set(id,(costs.get(id)||0)+n);
          need.set(id,(need.get(id)||0)+n);
        }
        const eligible=node.prereqIds.every(id=>done.has(tree.cropKey+':'+id));
        const gaps=[...costs].map(([id,n])=>[id,n-Math.max(0,Number(stock[id])||0)]).filter(([,n])=>n>0);
        const score=/肥力加强|种子批发|产量提升|生长提升|种植指南王/.test(node.name)?0:/小偷|偷窃/.test(node.name)?2:1;
        const parents=node.prereqIds.map(id=>tree.cropKey+':'+id).filter(k=>!done.has(k));
        left.push({key,name:node.name,score,eligible,gaps,costs,parents,effects:node.effects||[],
          body:{cropKey:tree.cropKey,nodeId:node.id,revision:tree.revision}});
      }
    }
    if(!seen.size) throw Error('科技树为空，无法确认进度');
    // 将增产、降本节点的优先级传递给前置，再按依赖顺序排出建议路线。
    const pending=new Map(left.map(n=>[n.key,n]));
    for(const n of left)n.rank=n.score;
    for(let pass=0;pass<left.length;pass++){
      let changed=false;
      for(const n of left)for(const k of n.parents){
        const parent=pending.get(k);
        if(parent&&parent.rank>n.rank){parent.rank=n.rank;changed=true}
      }
      if(!changed)break;
    }
    const units=new Map(), missing=new Map();
    for(const [id,n] of need){
      const c=crops.find(c=>c.id===id);
      const gap=n-Math.max(0,Number(stock[id])||0);
      if(gap>0)missing.set(id,gap);
      // 单位材料占用的自然生长格分钟，用于比较分支，不当作实际倒计时。
      units.set(id,(c?.growMinutes?.reduce((sum,v)=>sum+Number(v),0)||60)/Math.max(1,Number(c?.harvestAmount)||1));
    }
    const workload=entries=>[...entries].reduce((a,[id,n])=>a+n*(units.get(id)||1),0);
    const totalWork=workload(missing);
    const fast=cfg.techFast&&left.some(n=>n.effects.length);
    if(fast){
      const flowerWork=workload([...missing].filter(([id])=>crops.find(c=>c.id===id)?.ornamental||
        /rose|hyacinth|hydrangea/.test(id)));
      for(const n of left){
        const cropId=byKey.get(n.body.cropKey)?.id||n.body.cropKey;
        const own=Math.max(0,(missing.get(cropId)||0)-(n.costs.get(cropId)||0))*(units.get(cropId)||1);
        let gain=0;
        for(const e of n.effects){
          const v=Math.abs(Number(e.value)||0);
          if(/花坛土地|解锁.*种子/.test(e.name)&&flowerWork>0)gain+=flowerWork+totalWork;
          else if(/可用土地/.test(e.name))gain+=totalWork*v/(12+v);
          else if(/土地收获倍率|肥料肥力|肥料加速/.test(e.name))gain+=totalWork*v/(100+v)*(/肥料/.test(e.name)?0.5:1);
          else if(/生长速度|产量提升/.test(e.name))gain+=own*v/(100+v);
        }
        // 合并分支的共同前置只计一次，向所有前置传播整条路径的回报。
        if(gain>0){
          const chain=new Set([n]), inputs=new Map();
          for(const x of chain){
            for(const k of x.parents)if(pending.has(k))chain.add(pending.get(k));
            for(const [id,v] of x.costs)inputs.set(id,(inputs.get(id)||0)+v);
          }
          const work=workload([...inputs].map(([id,v])=>[id,Math.max(0,v-Number(stock[id]||0))]));
          for(const x of chain)x.priority=Math.max(x.priority||0,gain/(60+work));
        }
      }
    }
    const route=[],planned=new Set(),balance=new Map();
    const stockLeft=id=>balance.get(id)??Number(stock[id]||0);
    const compare=(a,b)=>(b.priority||0)-(a.priority||0)||a.rank-b.rank||a.shortage-b.shortage||a.score-b.score;
    while(pending.size){
      let next=null;
      for(const n of pending.values()){
        if(!n.parents.every(k=>planned.has(k)))continue;
        n.shortage=0;
        for(const [id,num] of n.costs)n.shortage+=Math.max(0,num-stockLeft(id));
        if(!next||compare(n,next)<0)next=n;
      }
      if(!next)throw Error('科技树前置缺失或循环，暂停规划');
      for(const [id,num] of next.costs)balance.set(id,Math.max(0,stockLeft(id)-num));
      pending.delete(next.key);planned.add(next.key);route.push(next);
    }
    const frontier=route.filter(n=>n.eligible);
    // 不让低收益分支抢走路线首项的材料。首项缺料若暂不可生产，仍允许其他解锁。
    const first=route[0];
    const protect=fast&&first?.priority&&first.gaps.length&&first.gaps.every(([id])=>{
      const c=crops.find(c=>c.id===id);
      return c&&!c.ornamental&&techHasSeed(id);
    });
    const ready=frontier.filter(n=>!n.gaps.length&&(!protect||
      [...n.costs].every(([id,q])=>Number(stock[id]||0)-q>=(first.costs.get(id)||0))));
    return {total:seen.size,unlocked:seen.size-left.length,left,frontier,ready,missing,route,fast,units};
  }
  async function readTech(force=false){
    if(force || !techData || Date.now()-techReadAt>=60000){
      techData=await api('/FSfarm/api/tech-tree');
      techReadAt=Date.now();
    }
    return techPlan(techData,boot.crops,farm.player.crops||{});
  }
  function showTech(plan){
    const el=panel?.querySelector('#fsa-tech');
    if(!el) return;
    const name=id=>boot.crops.find(c=>c.id===id)?.fruitName||cropName(id);
    const format=entries=>[...entries].map(([id,n])=>name(id)+' ×'+n).join('、');
    const goal=plan.ready[0]||plan.frontier[0];
    el.textContent=['科技 '+plan.unlocked+' / '+plan.total+' · 待解锁 '+plan.ready.length+
      (plan.fast?' · 工期优先':' · 成本优先'),
      goal?goal.name+' · '+(goal.gaps.length?'还缺 '+format(goal.gaps):'可解锁'):plan.left.length?'前置未满足':'已点满',
      plan.route?.length?'建议路线 · '+plan.route.slice(0,5).map(n=>n.name).join(' → '):'',
      plan.missing.size?'全部剩余缺口 · '+format(plan.missing):'',
      techSummary,
      plan.left.length&&!cfg.autoBuy?'补货关闭，仅用库存种子和肥料':''].filter(Boolean).join('\n');
  }
  async function unlockOne(goal){
    if(!running || !researching() || !goal.eligible || goal.gaps.length) return;
    const res=await api('/FSfarm/api/tech-tree/unlock',goal.body);
    stats.actions++;
    await sleep(cfg.actionGapMs);
    if(!running) return;
    const check=await api('/FSfarm/api/tech-tree');
    if(!check.unlockedNodeIds?.includes(goal.key)) throw Error('未确认解锁 '+goal.name+'，已停止，避免重复提交');
    techData=check; techReadAt=Date.now();
    await loadBoot(userId);
    await loadFarm();
    log('已解锁 '+goal.name+' · '+stripEmoji(res.message||'已核验'));
  }
  const isSunflower=c=>c?.ornamental&&((c.costKey||c.id)==='sunflower'||c.name==='向日葵');
  const seedReturn=p=>Number(p.ornamentalSeedYield)>0?Number(p.ornamentalSeedYield):2*flowerYield(p);
  // 在田植株播种成本已付，垫种格还需扣一粒。整批油料和繁种来源不能重复安排。
  function sunflowerBudget(id,need){
    const live=(farm.beds||[]).filter(p=>livingFlower(p,id)&&cfg.modules[bedGroup(p)]&&
      (bedName(bedGroup(p))||researching()||recipeGrowing()));
    const reserved=reservedSeeds(id);
    const free=Math.max(0,seedQty(id)-reserved);
    const batches=Math.min(Math.floor(need/10),Math.floor(Math.max(0,free-(live.length||reserved?0:1))/10));
    const mult=Number(farm.player.nextCompostMultiplier)||(farm.player.hasGoldenHoe?3:2);
    const future=live.reduce((n,p)=>n+seedReturn(p),0)+reserved*2*Math.max(1,Math.floor(mult));
    const ripe=live.some(p=>p.ornamentalKind==='seeds'&&p.canHarvest);
    return {available:free-batches*10,held:batches*10,gap:Math.max(0,need+1-free-future),future,ripe};
  }
  function netFlowerSeeds(p,order){
    const mult=order.flowerId?Number(farm.player.nextCompostMultiplier)||(farm.player.hasGoldenHoe?3:2):
      p.buff?Number(p.buffMultiplier)||2:1;
    return Math.max(1,2*Math.floor(mult)-1);
  }
  const flowerYield=p=>Math.max(1,Number(p.estimatedYield||p.harvestYield)||1);
  function flowerPlan(plan,id,fields=techBeds(),seedNeed=0,retiring=false){
    const beds=fields.filter(p=>livingFlower(p,id));
    const seeds=Math.max(0,seedQty(id)-reservedSeeds(id)),keep=new Set();
    const preparing=reservedSeeds(id,fields);
    const capacity=fields.filter(usableBed).length;
    const seedGoal=plan?.seedGoals?.has(id);
    const sunflower=isSunflower(boot.crops.find(c=>c.id===id));
    const onlySeeds=sunflower&&!retiring&&(!plan||seedGoal)&&cfg.sunflowerSeedsOnly;
    const need=plan?.missing.get(id)||0;
    const flowers=beds.filter(p=>p.ornamentalKind!=='seeds');
    const ripe=flowers.filter(p=>p.ornamentalKind==='bouquet')
      .sort((a,b)=>seedReturn(b)-seedReturn(a)||a.slot-b.slot);
    let expected=beds.filter(p=>p.ornamentalKind==='seeds').reduce((n,p)=>n+seedReturn(p),0);
    let bouquets=flowers.reduce((n,p)=>n+flowerYield(p),0);
    // 指定花坛为下一轮和工坊备种；切换品种后只保留繁殖来源。
    // 科技和配方按剩余花束缺口估算还要播多少格。
    const target=()=>retiring?1:!plan?capacity+seedNeed:
      seedGoal?seeds+need:Math.max(1,Math.min(capacity,need-bouquets));
    for(const p of ripe){
      if(!onlySeeds&&seeds+expected>=target())break;
      keep.add(p.slot);
      bouquets-=flowerYield(p);
      expected+=seedReturn(p);
    }
    return {keep,slot:keep.values().next().value??null,expected,
      covered:seedGoal?expected+2*(bouquets+preparing)>=need:need<=bouquets+preparing,
      waiting:!seeds&&beds.length>0};
  }
  function techTargets(plan,beds){
    const ids=new Set([...plan.frontier.flatMap(x=>x.gaps.map(g=>g[0])),...plan.missing.keys()]);
    const targets=[];
    for(const id of ids){
      const crop=boot.crops.find(c=>c.id===id);
      if(!crop||!!crop.ornamental!==beds||!plan.missing.has(id)||!techHasSeed(id))continue;
      if(beds){
        const f=flowerPlan(plan,id);
        const reserved=reservedSeeds(id);
        if(isSunflower(crop)&&plan.seedGoals?.has(id)&&plan.seedNeeds?.get(id)){
          const oil=sunflowerBudget(id,plan.seedNeeds.get(id));
          if(!oil.gap||(!oil.available&&(seedQty(id)||reserved||oil.ripe)))continue;
        }else if(f.covered||f.waiting||(reserved&&seedQty(id)<=reserved)||(!seedQty(id)&&hasFlowerSource(id)))continue;
      }
      targets.push({id,seed:SEED_ITEM[id]});
    }
    return targets;
  }
  function flowerFertilizer(p){
    if(!p.ornamental||!p.canFertilizeBase||p.canHarvest||!(p.remainRealMs>0)||
      ![0,1,2].includes(p.stageIndex)||p.dry||p.canWater||p.canWeed)return null;
    const stages=boot.crops.find(c=>c.id===p.cropId)?.growMinutes;
    if(stages?.length!==5||!stages.slice(0,4).every(n=>n>0))return null;
    // 不依赖当前阶段的剩余时间，按下一阶段起算也不能越过花期。
    const safe=stages.slice(p.stageIndex+1,4).reduce((s,n)=>s+Number(n),0);
    for(const id of [ITEM.normal,ITEM.high]){
      const item=shopItem(id),minutes=Number(item?.effectiveGrowthMinutes??item?.growthMinutes);
      if(minutes>0&&minutes<safe&&(toolQty(id)>0||techCanBuy(id)))return id;
    }
    return null;
  }
  async function techPlot(p,plan,bed){
    if(p.locked || p.potatoMine || p.mutated || p.blocked || p.canClear) techJobs.delete(p.slot);
    if(rottenTomato(p)) return finishTomato(p);
    if(!running || p.locked || p.potatoMine) return;
    if(p.canClear && !p.empty) return act(p.slot,'clear');
    if(p.blocked) return;
    if(bed&&bedPrep.get(p.slot)?.ready&&!seedQty(bedPrep.get(p.slot).flowerId)){
      bedPrep.delete(p.slot);savePrep();
    }
    if(bed&&matchesPrep(p,bedPrep.get(p.slot))){
      const prep=prepAction(p);
      if(prep)return runBed(prep);
      return;
    }
    const job=!bed && techJobs.get(p.slot);
    if(job){
      if(giant(p) || regrowing(p) || !p.empty && p.cropId!==job.main.crop.id && p.cropId!==job.fill?.crop.id){
        techJobs.delete(p.slot);
      }else{
        if(p.empty && !plan.missing.has(job.main.crop.id)){techJobs.delete(p.slot);return;}
        const harvesting=p.canHarvest && !(job.fill && !p.buff && p.canCompost);
        const plantingMain=p.empty && (!job.fill || p.buff);
        await optimizedPlot(p,'single',job);
        const now=farm.plots[p.slot];
        if(plantingMain && !now.empty && now.cropId===job.main.crop.id) techJobs.set(p.slot,{...job,fill:null,planted:true});
        if(p.empty && now.empty || harvesting && (now.empty||regrowing(now))) techJobs.delete(p.slot);
        return;
      }
    }
    if(p.empty){
      const target=techTargets(plan,bed).find(t=>bed ||
        boot.crops.find(c=>c.id===t.id)?.growMinutes?.length!==3&&techGap(plan,t.id)>0);
      if(!target) return;
      if(!seedQty(target.id)) await buy(target.seed,1);
      if(!running || !seedQty(target.id)) return;
      const fresh=(bed?farm.beds:farm.plots)?.find(q=>q.slot===p.slot);
      if(fresh?.empty && !fresh.locked && !fresh.blocked)
        return bed?runBed(flowerPlant(fresh,target.id)):act(p.slot,'plant',{cropId:target.id});
      return;
    }
    if(giant(p) && p.giantRep!==p.slot) return;
    if(bed&&p.ornamentalKind==='bouquet'&&flowerPlan(plan,p.cropId).keep.has(p.slot))return;
    if(p.canHarvest && (!p.ornamental || ['bouquet','seeds','rotten'].includes(p.ornamentalKind)))
      return act(p.slot,'harvest');
    if(p.canWater) return act(p.slot,'water');
    if(p.canWeed) return act(p.slot,'weed');
    if(bed&&plan.fast&&plan.missing.has(p.cropId)){
      const id=flowerFertilizer(p);
      if(!id)return;
      if(!toolQty(id))await buy(id,1);
      const q=farm.beds.find(b=>b.slot===p.slot);
      if(running&&toolQty(id)>0&&q?.cropId===p.cropId&&q.stageIndex===p.stageIndex&&
        !q.blocked&&flowerFertilizer(q)===id)return act(p.slot,'fertilize',{itemId:id});
    }
  }
  async function techTick(){
    let plan=await readTech();
    showTech(plan);
    if(!plan.left.length){
      log('全部 '+plan.total+' 项科技已完成，大农田已停止');
      if(running) await finishField();
      return false;
    }
    if(plan.ready.length){
      await unlockOne(plan.ready[0]);
      if(!running) return false;
      plan=await readTech();
      showTech(plan);
      if(!plan.left.length){log('科技树已点满');await finishField();return false;}
      return true;
    }
    return growMaterials(plan);
  }
  async function growMaterials(plan,workshop=null){
    const before=stats.actions;
    for(const [slot,job] of techJobs) if(farm.plots[slot]?.empty&&(job.planted||!plan.missing.has(job.main.crop.id))) techJobs.delete(slot);
    assignTech(plan);
    if(techTeam){
      if(kind==='max') observeRecipe();
      await runTeam(techTeam);
      if(!techTeam.id){techTeam=null;techSummary='';}
      plan=workshop?recipeCropPlan(workshop):await readTech();
      if(plan.ready.length) return true;
    }
    const plots=[...techBeds(),...farm.plots].sort((a,b)=>Number(!!b.canHarvest)-Number(!!a.canHarvest)||Number(!!b.buff)-Number(!!a.buff));
    for(const old of plots){
      if(!running || stats.actions-before>=16) break;
      if(techTeam?.slots.includes(old.slot)) continue;
      const bed=old.slot>=100;
      const p=(bed?farm.beds:farm.plots)?.find(p=>p.slot===old.slot);
      if(!p) continue;
      const actions=stats.actions;
      await techPlot(p,plan,bed);
      if(workshop&&p.canHarvest&&stats.actions!==actions){
        nextExtra=0;
        if(linkedDiscovery())recipeNextAt=0;
      }
      if(stats.actions!==actions&&(p.canHarvest||!workshop&&Date.now()-techReadAt>=60000)){
        plan=workshop?recipeCropPlan(workshop):await readTech();
        if(plan.ready.length) break;
      }
    }
    if(running&&!plan.ready.length&&stats.actions>before&&farm.plots.some(p=>p.empty&&!techJobs.has(p.slot)&&!techTeam?.slots.includes(p.slot)))
      assignTech(plan);
    if(workshop){
      if(![...plan.missing.keys()].some(id=>boot.crops.some(c=>c.id===id&&!c.ornamental)))
        plan.summary+='\n大农田暂无可补种缺口，等待加工消耗库存';
      panel.querySelector('#fsa-plan').textContent=[plan.summary,techSummary].filter(Boolean).join('\n');
      return stats.actions>before;
    }
    showTech(plan);
    if(stats.actions===before && !farm.plots.some(p=>!p.empty) && !techBeds().some(p=>!p.empty))
      warnOnce('科技缺料 · 检查种子、花坛、补货开关与保留资历');
    return stats.actions>before;
  }

  async function tick(reuse=false) {
    if (busy || !running) return;
    busy=true;
    pauseMs=0;
    const start=stats.actions;
    let quick=false;
    try {
      if (!reuse) await loadFarm();
      if(running && fieldOn()) await claimFarmAid();
      if(running && recipeMode()) await runRecipes();
      if(running)await runExtras();
      if(!fieldOn()||researching()||recipeGrowing()){
        if(running&&recipeGrowing()){
          const w=await api('/FSfarm/api/workshop');
          if(running)quick=await growMaterials(recipeCropPlan(w),w);
        }
        if(running&&researching())quick=await techTick();

        dashboard();
        await refreshPageUI();
        failures=0;
        return nextDelay(quick);
      }
      if (running) await reconsider();
      if(!fieldOn())return nextDelay(false);

      if(queued) await finishOldCrops();
      else if(running){
        await applyBatches();
        if (running) await runMode();
      }
      if (running && fieldOn() && !queued && stats.actions!==start) {
        quick=(await plannedActions()).length>0 ||
          (usesTeams() && teams.some(g=>!g.id && teamTarget(g))) ||
          (collectionMode() && !missing(kind).length);
      }
      showManualGuide();
      dashboard();
      await refreshPageUI();
      failures=0;
    } catch (e) {
      stats.errors++;
      if (e.retry && running) {
        failures++;
        pauseMs=Math.max(e.after||0,Math.min(900000,30000*2**Math.min(failures-1,5)));
        log('限流或读取失败，'+Math.ceil(pauseMs/1000)+' 秒后先刷新农场',true);
      } else {
        if (running) await toggle();
        log('本轮出错：'+e.message,true);
      }
    } finally {
      busy=false;
      if (!running) releaseRunner();
      renderStats();
    }
    return nextDelay(quick);
  }

  const pageFarm=f=>f.beds?.length?{...f,plots:[...f.plots,...f.beds]}:f;
  async function refreshPageUI() {
    try {
      const {applyFarmData} = await import('/FSfarm/js/sync.js');
      applyFarmData(pageFarm(farm));
    } catch {
      if (stats.actions !== lastRendered) document.getElementById('refreshFarmBtn')?.click();
    }
    lastRendered = stats.actions;
  }
  let lastRendered = 0;

  // ===================== 面板 =====================
  let panel, logBox, statBox, showWorkshop;
  function log(msg, warn = false) {
    if (preview) return;
    const line = document.createElement('div');
    line.textContent = `${new Date().toLocaleTimeString()} ${msg}`;
    if (warn) line.style.color = '#ff9b7a';
    logBox.prepend(line);
    while (logBox.childNodes.length > 200) logBox.lastChild.remove();
  }
  function renderStats() {
    if (!statBox) return;
    const hint=panel.querySelector('#fsa-center');
    hint.textContent='';
    if (running && fieldOn() && farm && (merging || (usesTeams() && kind==='max'))) {
      const p=farm.plots[GMAX_CENTER];
      const ripe=GMAX_BLOCK.filter(i=>isFruit(farm.plots[i]) && farm.plots[i].cropId===p.cropId).length;
      const plan=hourly() || storageMode()?selected?.center:null;
      const requested=recipeHint(p);
      const next=requested || centerStep(p,plan);
      const reason=giant(p)?'已合并':p.empty || !p.buff?'准备沤肥或播种':
        requested && !recipeIds.includes(requested)?'未知配方，等新提示':
        requested && recipeIds.indexOf(requested)<=recipeIds.indexOf(recipeState.last)?'已施肥，等配方推进':
        requested===ITEM.gold && ripe<9?'等九格结果再用金坷垃':
        requested && !recipeEligible(p,requested)?'等九格同种、沤肥及照料完成':
        next?(toolQty(next)?'下一步 ':'缺少 ')+itemName(String(next)):
        isFruit(p)?(ripe<9?'等外围结果':'等合并判定'):
        p.canWater || p.canWeed?'先浇水除草':!p.canFertilizeBase?'本阶段已施肥':'等下一阶段或配方提示';
      hint.textContent='6 号中心 · '+reason+' · 同种结果 '+ripe+'/9 · 施肥加成 '+(p.fertPct||0)+'%';
    }
    const pl = farm?.player;
    statBox.textContent = `${running ? '运行中' : '已停止'} ｜ 资历 ${pl?.seniority ?? '-'} ｜ 操作 ${stats.actions} ｜ 采收 ${stats.harvests} ｜ 极巨化 ${stats.gmaxOk} ｜ 巨大化 ${stats.giant || 0} ｜ 购买 ${stats.buys} ｜ 错误 ${stats.errors}`;
    const repeat=farm?.plots.filter(regrowing) || [];
    if (repeat.length) statBox.textContent+=' ｜ 复收中 '+repeat.map(p=>(p.slot+1)+'号余'+p.longTermRemaining+'次').join('、');
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'fsa-panel';
    panel.style.cssText = 'position:fixed;right:12px;bottom:12px;width:min(380px,96vw);max-height:90vh;overflow:auto;z-index:99999;background:#1e1f24;color:#eee;border:1px solid #555;border-radius:10px;font:12px/1.5 system-ui,sans-serif;box-shadow:0 4px 20px rgba(0,0,0,.4)';
    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid #444;cursor:move" id="fsa-head">
        <b>FS农场 · 手动回收 v6.3.8</b>
        <span><button id="fsa-toggle">开始</button> <button id="fsa-min">–</button></span>
      </div>
      <div id="fsa-body" style="padding:8px 10px">
        <div id="fsa-live" style="white-space:pre-line;background:#153b35;color:#dcfff2;padding:8px;border-radius:6px;margin-bottom:5px">启动后统计本次生产</div>
        <details><summary>库存及手动回收</summary>
        <div id="fsa-guide" style="white-space:pre-line;color:#ffdb93">自动采收入库 · 请到供销社手动回收</div>
        </details>
        <div id="fsa-switches" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin:10px 0"></div>
        <small>勾选要运行的模块，展开设置任务。停止后可调整组合。</small>
        <details open><summary>大农田</summary>
          <select id="fsa-mode">
            <option value="tech">科技点满 · 自动补种与解锁</option>
            <option value="profit">自动存粮 · 手动回收</option>
            <option value="recipeGrow">配方种植 · 按缺料补种</option>
            <option value="collectGold">全作物金巨大化 · 补缺</option>
            <option value="collectMax">全作物极巨化 · 补缺</option>
            <option value="collectBoth">两类雕像 · 先极巨化后补金</option>
            </select>
          <div id="fsa-grow">
            <input id="fsa-dish" placeholder="菜名或编号，留空补未解锁配方">
            备料 <input type="number" min="1" max="99" id="fsa-count" style="width:46px"> 批
          </div>
          <div id="fsa-storage">存粮作物
          <select id="fsa-main"><option value="auto">自动选作物</option><option value="tomato">番茄</option><option value="wheat">小麦</option><option value="cabbage">大白菜</option><option value="watermelon">西瓜</option></select>
        <button id="fsa-calc">刷新库存与三地测算</button>
        <div style="white-space:pre-line;color:#bdebd4" id="fsa-results"></div>
        <small>顺序为幼苗、生长、花期。按资历重购价、常态天气和极巨化 75% ×18 估算。限购按日折算，产量按长期平均，不自动回收。</small>
          </div>
          <div id="fsa-research">
        <button id="fsa-scan">读取科技树</button>
        <label><input type="checkbox" id="fsa-fast"> 科技优先缩短工期（可能多用肥料，取消则优先省资历）</label>
        <div id="fsa-tech" style="white-space:pre-line;color:#b8e1ff;padding:5px 0">读取只查看进度。选科技模式并开始后才会消耗材料。</div>
          </div>
          <div id="fsa-collection">
          <label>收集目标</label>
          <span>每类每种 <input type="number" id="fsa-goal" min="1" max="99" style="width:52px"> 座，已有计入，集齐停止</span>
          </div>
          <small id="fsa-tip" style="color:#ffdb93"></small>
        <div id="fsa-plan" style="white-space:pre-line;color:#bdebd4">开始后自动识别土地 · 仅用资历补货</div>
          <details><summary>堆肥桶</summary><div id="fsa-field"></div></details>
        </details>
        <label><input type="checkbox" id="fsa-sun-seeds"> 向日葵只收种子（指定花坛和榨油补种）</label>
        <button id="fsa-refresh-options" type="button">刷新花卉和饲料库存</button>
        <small id="fsa-options-status"></small>
        <details><summary>花圃 · 主场四格</summary><select id="fsa-flower"></select><div id="fsa-garden"></div>
          <small>同品种跨花坛动态留种。无沤肥时优先垫种库存旱稻、其次大白菜，缺货直接种花。榨油缺种且在田返种不足时，自动购买逐粒补种，至少保留 2,000 资历。</small></details>
        <details><summary>钓鱼 · 手钓与捕鱼笼</summary><div id="fsa-fishing"></div></details>
        <details><summary>后院种植 · 后院四格</summary><select id="fsa-yardFlower"></select><div id="fsa-backyard"></div></details>
        <details><summary>养殖</summary><div id="fsa-animals"></div>
          <label>饲料 <select id="fsa-feed"></select></label>
          <small>保留 10 份，鸡只吃主粮。</small>
        </details>
        <details id="fsa-workshop-section"><summary>工坊 · 点选配方</summary>
          <div id="fsa-craft-lock" hidden>运行中可查看配方，停止后可调整队列。</div>
          <style>
            #fsa-picker{margin:0 0 6px;padding:0;border:0;min-width:0}
            #fsa-picker .bar,#fsa-queue>div{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin:5px 0}
            #fsa-picker button,#fsa-find{box-sizing:border-box;min-width:0;border:1px solid #525862;border-radius:6px;background:#2a2d35;color:#edf1fa;font:inherit;line-height:1.4;min-height:30px;padding:5px 8px;cursor:pointer}
            #fsa-picker button:hover{border-color:#9deacc}
            #fsa-picker button[aria-pressed=true]{background:#174639;color:#c1ffe5;border-color:#62cfaa}
            #fsa-picker button:disabled{cursor:default;opacity:.65}
            #fsa-picker #fsa-find{width:100%;cursor:text}
            #fsa-picker #fsa-find::placeholder{color:#b2bac8}
            #fsa-book{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;max-height:235px;overflow:auto;overscroll-behavior:contain}
            #fsa-book button{text-align:left;overflow-wrap:anywhere}
            #fsa-book small{display:block;color:#c4cedc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
            #fsa-queue{max-height:126px;overflow:auto}
            #fsa-queue span,#fsa-craft-count{flex:1;overflow-wrap:anywhere}
          </style>
          <fieldset id="fsa-picker">
            <div class="bar"><strong id="fsa-craft-count"></strong><button id="fsa-clear-craft" type="button">清空选择</button><button id="fsa-craft-refresh" type="button">刷新配方</button></div>
            <div class="bar"><button id="fsa-even" type="button">并行均分</button><button id="fsa-priority" type="button">顺序优先</button><small id="fsa-policy-tip"></small></div>
            <div id="fsa-queue"></div>
            <input id="fsa-find" type="search" aria-label="搜索配方或材料" placeholder="搜索菜名、产物或材料">
            <div class="bar" id="fsa-stations"></div>
            <div id="fsa-book"></div>
            <div id="fsa-craft-info" role="status" style="color:#ffdb93;white-space:pre-line;margin:5px 0"></div>
          </fieldset>
          <small>点配方加入，再点取消。仅首项联动补种和采购。沿用游戏配方书的品质勾选，未勾选任何品质时暂停该项。</small>
          <button type="button" id="fsa-link-craft">联动大农田补种和加工</button>
          <button type="button" id="fsa-link-discover">补齐配方 · 联动大农田</button>
          <small>配方种植联动补齐配方或指定制作时，开启通用自动购买即可按缺口采购供销社食材。鸡蛋只用自产，采购至少保留 2,000 资历。</small>
          <small>单独运行工坊时，领取成品需另勾选。指定制作与配方收集二选一。</small>
          <label><input type="checkbox" id="fsa-discover">配方收集（消耗库存试做，接管成品领取并暂停循环制作）</label>
          <div id="fsa-workshop"></div>
        <button id="fsa-retry" type="button">清除本账号失败试做记录</button>
        <div id="fsa-recipe" style="white-space:pre-line;color:#ffd28a;padding:4px 0"></div>
        <details><summary>自定义配方数据（锁定配方缺原料时使用）</summary>
          <textarea id="fsa-recipe-text" rows="3" style="width:100%;box-sizing:border-box;margin-top:4px" placeholder="每行一条：菜名=材料名×数量+材料名×数量&#10;例如：鲜肉包子=粗制面粉×6+生猪排×4"></textarea>
          <small style="color:#b8e1ff">材料写中文名；服务端不会下发未解锁配方的原料，这里只补充你有把握的配比。同名配方建议写 recipeKey。</small>
        </details>
          <div id="fsa-production" style="white-space:pre-line;color:#ffdb93"></div>
          <small>按已发现配方、当前工业税及原料直接回收价估算。工时仅含加工时间，不含待料、限兑和派工延迟。</small>
        </details>
        <details><summary>通用设置</summary>
        <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 8px;align-items:center">
          <label>自动购买</label>
          <span><input type="checkbox" id="fsa-buy"> 每次 <input id="fsa-batch" type="number" min="1" style="width:50px"> 个，保留资历 <input id="fsa-reserve" type="number" min="0" style="width:70px"></span>
          <label>助农资金</label>
          <span><input type="checkbox" id="fsa-aid"> 每日自动领取一次（仅农场可用）</span>
          <label>金坷垃</label>
          <span><input type="checkbox" id="fsa-gold"> 允许使用（自动模式含单格）</span>

          <label>动态休眠</label>
          <span>最长 <input id="fsa-idle" type="number" min="60" max="900" step="30" style="width:50px"> 秒，阶段变化提前唤醒</span>
          <label>间隔</label>
          <span>短复查 <input id="fsa-tick" type="number" min="5000" step="500" style="width:60px"> ms，操作间 <input id="fsa-gap" type="number" min="800" step="50" style="width:55px"> ms</span>
        </div>
        </details>
          <div style="white-space:pre-wrap;color:#bdebd4" id="fsa-extra-info"></div>

        <div id="fsa-schedule" style="color:#bdebd4">空闲时按生长时间唤醒 · 仅手动回收</div>
        <div id="fsa-center" style="color:#ffdb93"></div>
        <div id="fsa-stat" style="margin:6px 0;color:#9fd">已停止</div>
        <div id="fsa-log" style="height:180px;overflow:auto;background:#111;border-radius:6px;padding:4px 6px;font-family:monospace;font-size:11px"></div>
      </div>`;
    document.body.appendChild(panel);
    logBox = panel.querySelector('#fsa-log');
    statBox = panel.querySelector('#fsa-stat');
    const $ = (s) => panel.querySelector(s);
    for(const el of panel.querySelectorAll('summary'))el.style.cssText='padding:6px 0;cursor:pointer;color:#bdebd4;font-weight:bold';
    for(const [k,name] of Object.entries(moduleNames)){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox'; input.checked=cfg.modules[k];input.id='fsa-enable-'+k;
      input.onchange=()=>{cfg.modules[k]=input.checked;saveCfg();modeTip();};
      label.append(input,' '+name);$('#fsa-switches').append(label);
      mountExtras($('#fsa-'+k),k);
    }
    function populateChoices(key,rows){
      const sel=$('#fsa-'+key),value=extra[key]||'';
      sel.options.length=0;
      sel.add(new Option(key==='feed'?'不自动喂食':'不指定 · 跟随科技或配方补种',''));
      for(const [name,label] of rows)sel.add(new Option(label,name));
      if(value&&!rows.has(value))sel.add(new Option(value+'（当前不可用）',value));
      sel.value=value;
      sel.onchange=()=>editExtra(key,sel.value);
    }
    function fillChoices(crops,player,yard){
      const flowers=new Map(),feeds=new Map();
      for(const c of crops){
        if(c.ornamental)flowers.set(c.name,c.name+(player?' · 种子 '+(player.seeds?.[c.id]||0):''));
        else feeds.set(c.name,c.name+(c.attributes?.includes('staple')?' · 鸡猪':' · 猪')+
          (player?' ×'+(player.crops?.[c.id]||0):''));
      }
      for(const f of yard?.feedOptions||[])if(f.source==='crop')
        feeds.set(f.name,f.name+(f.staple?' · 鸡猪':' · 猪')+' ×'+f.quantity);
      for(const key of ['flower','yardFlower'])populateChoices(key,flowers);
      populateChoices('feed',feeds);
    }
    fillChoices([
      ...['红玫瑰花','天蓝色风信子','粉绣球花','向日葵'].map(name=>({name,ornamental:true})),
      ...['小麦','旱稻','土豆'].map(name=>({name,attributes:['staple']})),
      ...['大白菜','西瓜','番茄','葡萄','柠檬','南瓜','草莓','白草莓'].map(name=>({name}))
    ]);
    $('#fsa-refresh-options').onclick=async()=>{
      if(running||busy)return;
      busy=true;
      const status=$('#fsa-options-status');
      try{
        const b=await api('/FSfarm/api/bootstrap');
        if(!b.currentUserId)throw Error('请登录');
        const f=await api('/FSfarm/api/farm?userId='+encodeURIComponent(b.currentUserId));
        if(f.player?.id!==b.currentUserId)throw Error('请重新登录');
        fillChoices(b.crops,f.player);
        if(f.backyardUnlocked)fillChoices(b.crops,f.player,await api('/FSfarm/api/backyard'));
        status.textContent='库存已刷新';
      }catch(e){status.textContent=e.message;}
      finally{busy=false;}
    };
    $('#fsa-discover').checked=!!cfg.discover;
    const craftInfo=$('#fsa-craft-info'),book=$('#fsa-book'),queue=$('#fsa-queue'),section=$('#fsa-workshop-section');
    let choices=[],station='',loaded=false;
    function button(text,action,pressed){
      const b=document.createElement('button');
      b.type='button';b.textContent=text;b.onclick=action;
      if(pressed!==undefined)b.setAttribute('aria-pressed',String(pressed));
      return b;
    }
    function policyButtons(){
      const priority=cfg.craftPolicy==='priority';
      $('#fsa-even').setAttribute('aria-pressed',String(!priority));
      $('#fsa-priority').setAttribute('aria-pressed',String(priority));
      $('#fsa-policy-tip').textContent=priority?'先做前面，缺料顺延':'按在制份数分配雇工';
    }
    for(const [id,policy] of [['#fsa-even','even'],['#fsa-priority','priority']]){
      $(id).onclick=()=>{
        if(running)return;
        cfg.craftPolicy=policy;saveCfg();policyButtons();
      };
    }
    policyButtons();
    function chosen(){
      return [...new Set(queueValues(extra.recipe).map(v=>selectedCraft(choices,v)?.value||v))];
    }
    function setQueue(next){
      if(running)return;
      const item=selectedCraft(choices,next[0]);
      cfg.craftQueue=next.slice(1);
      cfg.craftLabel=item?item.s.name+' · '+item.r.name:next[0]||'';
      if(next.length){
        cfg.discover=$('#fsa-discover').checked=false;
        cfg.modules.workshop=$('#fsa-enable-workshop').checked=true;
      }
      editExtra('recipe',next[0]||'');
      saveCfg();modeTip();drawPicks();
    }
    function drawPicks(){
      const values=chosen(),head=selectedCraft(choices,values[0]);
      $('#fsa-craft-count').textContent='已选 '+values.length+' 项'+(loaded?' / 共 '+choices.length+' 项':'');
      $('#fsa-clear-craft').disabled=!values.length;
      $('#fsa-link-craft').disabled=!head;
      queue.replaceChildren();
      values.forEach((v,i)=>{
        const row=document.createElement('div'),label=document.createElement('span');
        const item=selectedCraft(choices,v);
        label.textContent=(i+1)+'. '+(item?.r.name||(loaded?'待核对 · '+v:(!i&&cfg.craftLabel)||'等待读取配方'));
        row.append(label);
        if(i)row.append(button('上移',()=>{
          const next=values.slice();[next[i-1],next[i]]=[next[i],next[i-1]];setQueue(next);
        }));
        row.append(button('移除',()=>setQueue(values.filter(x=>x!==v))));
        queue.append(row);
      });
      for(const card of book.children){
        const index=values.indexOf(card.value);
        card.setAttribute('aria-pressed',String(index>=0));
        card.children[0].textContent=(index<0?'＋ ':'✓ '+(index+1)+' · ')+card.title.split('\n')[0];
      }
      craftInfo.textContent=head?'首项 · '+head.r.name+'\n'+head.materials:
        values.length&&loaded?'首项暂不可用，请刷新或移除。':loaded?'点选配方，按选择顺序排队。':'展开工坊自动读取已解锁配方。';
    }
    function drawBook(){
      const filter=$('#fsa-find').value.trim().toLowerCase(),tabs=$('#fsa-stations');
      const stations=new Map(choices.map(o=>[o.s.stationKey,o.s.name]));
      if(!stations.has(station))station='';
      tabs.replaceChildren();book.replaceChildren();
      for(const [key,name] of [['','全部'],...stations]){
        tabs.append(button(name,()=>{station=key;drawBook();},key===station));
      }
      for(const item of choices){
        if(station&&item.s.stationKey!==station)continue;
        if(filter&&!(item.label+item.materials+item.s.name).toLowerCase().includes(filter))continue;
        const card=button('',()=>{
          const values=chosen(),v=item.value;
          setQueue(values.includes(v)?values.filter(x=>x!==v):[...values,v]);
        });
        card.value=item.value;
        card.title=item.r.name+'\n'+item.label+'\n'+item.materials;
        const name=document.createElement('strong'),desc=document.createElement('small');
        desc.textContent=(item.quality.blocked?'待补 · ':'')+(item.s.name||'')+' · '+item.materials.split('\n')[0];
        card.append(name,desc);book.append(card);
      }
      drawPicks();
      if(!book.children.length&&loaded)craftInfo.textContent=choices.length?'没有匹配的配方，试试清空搜索或切换到全部。':'暂未读到已解锁配方，请刷新。';
    }
    $('#fsa-find').oninput=drawBook;
    $('#fsa-clear-craft').onclick=()=>setQueue([]);
    // 启动后首次展开时复用工坊数据。不要为显示名称重载账号或改动正在执行的配置。
    showWorkshop=w=>{
      if(loaded)return;
      choices=craftOptions(w);
      loaded=true;drawBook();
    };
    async function refreshCraft(){
      if(running){
        if(!loaded)craftInfo.textContent='等待工坊同步，停止后也可以手动刷新。';
        return;
      }
      if(busy){craftInfo.textContent='正在处理其他任务，请稍后刷新配方。';return;}
      busy=true;
      craftInfo.textContent='正在读取配方书…';
      try{
        await loadBoot();
        const w=await api('/FSfarm/api/workshop');
        loaded=false;showWorkshop(w);
      }catch(e){craftInfo.textContent='读取失败 · '+e.message+'，请点击刷新配方。';}
      finally{busy=false;}
    }
    drawPicks();
    $('#fsa-craft-refresh').onclick=refreshCraft;
    section.ontoggle=()=>{if(section.open&&!loaded)return refreshCraft();};
    $('#fsa-discover').addEventListener('change',e=>{
      if(e.target.checked)setQueue([]);
    });
    function linkField(){
      for(const k of ['field','workshop'])$('#fsa-enable-'+k).checked=cfg.modules[k]=true;
      $('#fsa-mode').value=cfg.mode='recipeGrow';
      saveCfg();modeTip();
    }
    $('#fsa-link-discover').onclick=()=>{
      if(running||busy)return;
      setQueue([]);
      cfg.discover=$('#fsa-discover').checked=true;
      linkField();
      craftInfo.textContent='已联动补齐配方 · 开始后自动补种、加工和试做';
    };
    $('#fsa-link-craft').onclick=()=>{
      if(running||busy)return;
      if(!selectedCraft(choices,extra.recipe)){craftInfo.textContent='请先刷新并选择已解锁物品';return;}
      linkField();
      craftInfo.textContent+=' · 已联动，点击开始后执行';
    };
    for (const sel of [$('#fsa-main')]) {
      sel.add(new Option('葡萄','grape'));
      sel.add(new Option('柠檬','lemon'));
      for(const [id,name] of Object.entries({potato:'土豆',pumpkin:'南瓜',upland_rice:'旱稻',strawberry:'草莓'}))sel.add(new Option(name,id));
    }
    $('#fsa-mode').value = cfg.mode;
    try{ $('#fsa-recipe-text').value=localStorage.getItem(RECIPE_FORMULA_KEY)||''; }catch{}
    $('#fsa-recipe-text').addEventListener('input',e=>{
      try{ localStorage.setItem(RECIPE_FORMULA_KEY,e.target.value); }catch{}
    });

    $('#fsa-retry').onclick=()=>{
      if(running||busy||!userId){log('请在读取账号后停止脚本再清除记录',true);return}
      if(!confirm('清除失败记录？下次启动会再次消耗材料。'))return;
      const history=recipeHistory();
      history.failed=[];
      saveHistory(history);
      log('已清除失败记录');
    };
    $('#fsa-goal').value = cfg.goal;
    if(![...$('#fsa-main').options].some(o=>o.value===cfg.mainCrop))
      $('#fsa-main').add(new Option(cfg.mainCrop,cfg.mainCrop));
    $('#fsa-main').value=cfg.mainCrop;

    $('#fsa-buy').checked = cfg.autoBuy;
    $('#fsa-aid').checked = cfg.autoClaimAid !== false;
    $('#fsa-sun-seeds').checked=!!cfg.sunflowerSeedsOnly;
    $('#fsa-batch').value = cfg.buyBatch;
    $('#fsa-reserve').value = cfg.reserve;
    $('#fsa-gold').checked = cfg.useGold;
    $('#fsa-fast').checked=cfg.techFast;
    $('#fsa-tick').value = cfg.tickMs;
    $('#fsa-idle').value = cfg.idleSec;
    bindIdle();
    function bindIdle() {
      $('#fsa-idle').addEventListener('change',e=>{
        cfg.idleSec=Math.max(60,Math.min(900,Number(e.target.value)||300));
        e.target.value=cfg.idleSec; saveCfg();
      });
    }
    $('#fsa-gap').value = cfg.actionGapMs;
    const bind = (sel, key, conv = (v) => v, ev = 'change') => $(sel).addEventListener(ev, (e) => {
      cfg[key] = conv(e.target.type === 'checkbox' ? e.target.checked : e.target.value); saveCfg();
    });
    bind('#fsa-mode', 'mode'); bind('#fsa-main', 'mainCrop'); bind('#fsa-discover','discover');
    $('#fsa-dish').value=cfg.growDish||'';
    $('#fsa-count').value=cfg.growCount||1;
    bind('#fsa-dish','growDish');bind('#fsa-count','growCount',Number);
    bind('#fsa-goal','goal',v=>Math.max(1,Math.min(99,Math.trunc(Number(v)||1))));
    function modeTip() {
      $('#fsa-storage').hidden=cfg.mode!=='profit';
      $('#fsa-grow').hidden=cfg.mode!=='recipeGrow';
      $('#fsa-research').hidden=cfg.mode!=='tech';
      $('#fsa-collection').hidden=!collectionMode();
      const linked=cfg.modules.field&&cfg.modules.workshop&&cfg.mode==='recipeGrow'&&extra.recipe&&!cfg.discover;
      const collecting=cfg.modules.field&&cfg.mode==='recipeGrow'&&recipeMode();
      $('#fsa-dish').hidden=!!linked||collecting;
      $('#fsa-grow').hidden=cfg.mode!=='recipeGrow'||collecting;
      $('#fsa-tip').textContent=collecting?'已联动补齐配方 · 每个未解锁配方备一份，自动补种、加工并试做。':
        linked?'已联动工坊 · '+(cfg.craftLabel||extra.recipe)+'。按备料批数补种，现货按空闲雇工并行制作。':
        cfg.mode==='profit'?'刷新测算可更新作物列表。选定主作物后仍自动安排布局与垫种。':
        cfg.mode==='recipeGrow'?'仅种植备料。自动试做请另开工坊 → 配方收集。花名留空的已启用花坛参与补种。':
        cfg.mode==='tech'?'勾选花圃或后院种植并留空花名，即可参与科技补种。':'集齐后停止大农田，其他模块继续。';
    }

    $('#fsa-mode').addEventListener('change',modeTip);
    $('#fsa-discover').addEventListener('change',()=>{
      if(cfg.discover&&cfg.modules.field&&cfg.modules.workshop&&cfg.mode==='profit')linkField();
      else modeTip();
    });
    modeTip();
    bind('#fsa-sun-seeds','sunflowerSeedsOnly');
    bind('#fsa-buy', 'autoBuy'); bind('#fsa-aid', 'autoClaimAid'); bind('#fsa-batch', 'buyBatch', Number); bind('#fsa-reserve', 'reserve', Number);
    bind('#fsa-gold', 'useGold'); bind('#fsa-tick', 'tickMs', Number); bind('#fsa-gap', 'actionGapMs', Number);
    bind('#fsa-fast','techFast');
    $('#fsa-scan').addEventListener('click',async()=>{
      if(running || busy) return;
      busy=true;
      try{
        ledger=null; activeLand=null;
        await loadBoot(); await loadFarm();
        const plan=await readTech(true);
        techJobs.clear(); techTeam=null; techSummary='';
        if(!plan.ready.length) assignTech(plan,true);
        showTech(plan);
        dashboard();
      }catch(e){log(e.message,true);}finally{busy=false;}
    });
    $('#fsa-calc').addEventListener('click', async ()=>{
      if (running || busy) return;
      busy=true;
      try {
        ledger=null; plannedAt=0; queued=null;
        activeLand=null; await loadBoot(); await loadFarm();
        calculatePlans(); dashboard();
        const prod=$('#fsa-production');
        try{prod.textContent=workshopSummary(await api('/FSfarm/api/workshop'));}
        catch(e){prod.textContent='作坊暂不可用 · '+e.message;}
        if (Object.hasOwn(recipes,cfg.mode)) $('#fsa-plan').textContent='现有雕像 · 金 / 极\n'+progressText();
        log('测算完成，未操作农场');
      } catch(e) { log(e.message,true); } finally { busy=false; }
    });
    $('#fsa-toggle').addEventListener('click', toggle);
    $('#fsa-min').addEventListener('click', () => { const b = $('#fsa-body'); b.hidden = !b.hidden; });
    // 拖动
    const head = $('#fsa-head'); let dx = 0, dy = 0, drag = false;
    head.addEventListener('mousedown', (e) => { if (e.target.tagName === 'BUTTON') return; drag = true; const r = panel.getBoundingClientRect(); dx = e.clientX - r.left; dy = e.clientY - r.top; });
    document.addEventListener('mousemove', (e) => { if (!drag) return; panel.style.left = `${e.clientX - dx}px`; panel.style.top = `${e.clientY - dy}px`; panel.style.right = 'auto'; panel.style.bottom = 'auto'; });
    document.addEventListener('mouseup', () => { drag = false; });
  }

  let timer = null, unlock=null;
  function releaseRunner() {
    if (unlock) { unlock(); unlock=null; }
  }
  async function acquireRunner() {
    if (!navigator.locks?.request) {
      log('浏览器不支持标签页互斥，请仅在一个标签页启动',true);
      return;
    }
    await new Promise((resolve,reject)=>{
      navigator.locks.request('fsfarm-auto-runner',{ifAvailable:true},lock=>{
        if (!lock) { reject(Error('另一个标签页正在运行农场脚本')); return; }
        return new Promise(done=>{ unlock=done; resolve(); });
      }).catch(reject);
    });
  }
  function scheduleStatus(msg) {
    panel.querySelector('#fsa-schedule').textContent=msg+' · 请求 '+stats.requests+' · 批量 '+stats.batches;
  }
  async function toggle() {
    if (!running && busy) return;
    if(!running){
      fieldDone=false;
      if(!fieldOn()&&!recipeMode()&&!Object.values(activeExtras()).some(Boolean)){
        log('请启用模块并选择至少一项任务',true);return;
      }
    }
    running = !running;
    panel.querySelectorAll('input,select,textarea').forEach(el => el.disabled = running);
    panel.querySelector('#fsa-picker').disabled=running;
    panel.querySelector('#fsa-craft-lock').hidden=!running;
    panel.querySelector('#fsa-link-discover').disabled=running;
    panel.querySelector('#fsa-toggle').textContent = running ? '停止' : '开始';
    if (running) {
      try {
        busy = true;
        await acquireRunner();
        if (!running) return;
        failures=0; pauseMs=0; disabledBatch.clear();
        ledger=null; queued=null; plannedAt=0; nextExtra=0; lastDone.clear(); blockedUntil.clear();
        selected=null; teams=[]; resumeAt.fill(0); resetRecipe(null); resetRecipeCollector();
        if(recipeMode()) showRecipeProgress(); else panel.querySelector('#fsa-recipe').textContent='';
        activeLand = null;
        for (const k of Object.keys(exhausted)) delete exhausted[k];
        for (const [k,min] of Object.entries({tickMs:5000,actionGapMs:800,buyBatch:1,reserve:0}))
          cfg[k] = Math.max(min, Math.floor(Number(cfg[k]) || 0));
        cfg.idleSec=Math.min(900,Math.max(60,Number(cfg.idleSec)||300));
        cfg.tickMs=Math.min(cfg.idleSec*1000,cfg.tickMs);
        for (const [name,value] of [['tick',cfg.tickMs],['gap',cfg.actionGapMs],['idle',cfg.idleSec]])
          panel.querySelector('#fsa-'+name).value=value;
        scheduleStatus('正在读取农场');
        await loadBoot();
        restoreReceipts();
        scoped=false;
        if (Object.hasOwn(boot.preferences||{},'boxPlantSelect')) {
          try {
            const rules=await import('/FSfarm/js/batch-rules.js');
            scoped=typeof rules.batchEligibleSlots==='function';
          } catch { /* 老版本仅合并范围完全一致的操作 */ }
        }
        await loadFarm();
        if (!running) return;
        if(fieldOn())await claimFarmAid();
        if (!running) return;
        waiting.clear();
        restorePrep();
        beginLedger();
        if(researching()||recipeGrowing()){
          techJobs.clear(); techTeam=null; techSummary='';
          cfg.reserve=techReserve();
          panel.querySelector('#fsa-reserve').value=cfg.reserve;
          panel.querySelector('#fsa-results').textContent='';
          if(researching())showTech(await readTech(true));
        }
        if (fieldOn() && Object.hasOwn(recipes,cfg.mode)) {
          cfg.goal=Math.min(99,Math.max(1,Math.trunc(Number(cfg.goal)||1)));
          setupTeams();
          panel.querySelector('#fsa-results').textContent='';
          showRecipe();
        }
        if (fieldOn() && storageMode()) {
          calculatePlans();
          plannedAt=Date.now(); planTax=taxKey();
          if (!selected || selected.net<=0) {
            log('无可验证的正收益方案，大农田暂停，不替换所选作物',true);
            await finishField();
            if(!running)return;
          }
          merging=fieldOn() && !!selected?.center;
        }
        if (fieldOn() && (storageMode()||hourly()) && !cfg.autoBuy) log('自动购买已关，库存不足将影响方案执行',true);
        const plan=Object.keys(moduleNames).filter(k=>cfg.modules[k]).map(k=>moduleNames[k]).join('、');
        panel.querySelector('#fsa-plan').textContent=fieldOn()?
          farm.land.name+' · '+(researching()?'科技点满':recipeGrowing()?'配方种植':recipes[cfg.mode]||'存粮 · '+selected.main.crop.name):'大农田关闭';
        log('已启动 '+plan);

      } catch (e) {
        log('启动失败：' + e.message, true);
        if (running) toggle();
        return;
      } finally { busy = false; if (!running) releaseRunner(); }
      const loop = async (first=false) => {
        if (!running) return;
        scheduleStatus('检查中');
        const delay=await tick(first);
        if (!running) return;
        scheduleStatus((pauseMs?'退避至 ':'下次检查 ')+new Date(Date.now()+delay).toLocaleTimeString());
        timer=setTimeout(loop,delay);
      };
      loop(true);
    } else {
      clearTimeout(timer);
      if (!busy) releaseRunner();
      scheduleStatus('已停止');
      log('已停止');
    }
    renderStats();
  }

  // 等页面加载完再挂面板（重复加载时先移除旧面板）
  document.getElementById('fsa-panel')?.remove();
  const ready = () => document.body && document.querySelector('main');
  const wait = setInterval(() => { if (ready()) { clearInterval(wait); buildPanel(); } }, 500);
})();
