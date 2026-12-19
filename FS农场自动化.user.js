// ==UserScript==
// @name         FS农场 自动极巨化
// @namespace    fsfarm-auto
// @version      4.4.0
// @homepageURL  https://github.com/yvesooi09/fsfarm-auto
// @supportURL   https://github.com/yvesooi09/fsfarm-auto/issues
// @downloadURL  https://raw.githubusercontent.com/yvesooi09/fsfarm-auto/main/FS%E5%86%9C%E5%9C%BA%E8%87%AA%E5%8A%A8%E5%8C%96.user.js
// @updateURL    https://raw.githubusercontent.com/yvesooi09/fsfarm-auto/main/FS%E5%86%9C%E5%9C%BA%E8%87%AA%E5%8A%A8%E5%8C%96.user.js
// @description  FS生产大队网页版：黄红黑土地自适应 → 沤肥轮种 → 极巨化（3×3）+ 3 格单种循环，自动浇水/除草/施肥/采收/补货
// @match        https://fs.achenyan.xyz/FSfarm/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ===================== 设置（可在面板里改，会记住） =====================
  const DEFAULTS = {
    mode: 'profit',
    goal: 1,                 // 每类每种雕像的目标库存
    mainCrop: 'tomato',      // 主作物
    fillerCrop: 'auto',      // 垫底作物（沤肥用）：auto = 自动选最便宜的
    tickMs: 15000,            // 操作后短复查间隔，空闲按生长进度调度
    idleSec: 300,
    actionGapMs: 1000,
    autoBuy: false,           // 种子/肥料不够时自动购买
    buyBatch: 20,            // 每次补货数量
    reserve: 2000,           // 资历低于这个数就不再自动购买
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
    const key = data?.land?.key;
    if (!Object.hasOwn(plans,key) || data.player?.id !== userId ||
        data.player.land !== key || data.plots?.length !== 12 ||
        !Array.from(data.plots).every((p,i)=>p?.slot === i))
      throw Error('请确认账号、已认领土地和地块格式');
    if (activeLand && activeLand !== key) throw Error('土地已更换，请重新开始');
    activeLand = key;
    if (running && cfg.mode==='hourly' && selected && farm && activeLand===farm.land.key)
      accountCycles(farm.plots,data.plots);
    farm = data;
    const mid=data.plots[GMAX_CENTER];
    if (recipeState.land!==key || mid.empty || !mid.buff || giant(mid) || mid.cropId!==recipeState.crop)
      resetRecipe(mid.cropId);
    observedAt = Date.now();
    merging = cfg.mode==='profit' ? !!selected?.center : cfg.mode === 'gmax' && cfg.useGold && !!farm.player.hasGoldenHoe;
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

  async function api(path, body) {
    if (body && !['/FSfarm/api/farm/action','/FSfarm/api/shop/buy'].includes(path))
      throw Error('仅允许田间操作和补货，粮食回收请手动进行');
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
      err.retry = res.status===429 || (!body && res.status>=500);
      const hint=res.headers?.get('Retry-After');
      if (hint) err.after=Number.isFinite(+hint)?Number(hint)*1000:Date.parse(hint)-Date.now();
      throw err;
    }
    if (!data) throw Error('响应为空，停止以免重复操作');
    return data;
  }

  async function loadBoot() {
    boot = await api('/FSfarm/api/bootstrap');
    userId = boot.currentUserId;
    if (!userId) throw Error('请登录');
    for (const k of Object.keys(SEED_ITEM)) delete SEED_ITEM[k];
    for (const item of boot.shopItems)
      if (item.category === 'SEED' && item.enabled && !item.landLocked) SEED_ITEM[item.cropId] = String(item.id);
    if (panel) for (const crop of boot.crops) {
      if (!SEED_ITEM[crop.id]) continue;
      for (const sel of panel.querySelectorAll('#fsa-main,#fsa-filler')) {
        if (![...sel.options].some(o=>o.value===crop.id)) sel.add(new Option(crop.name,crop.id));
        sel.value=sel.id==='fsa-main'?cfg.mainCrop:cfg.fillerCrop;
      }
    }
  }
  async function loadFarm() {
    acceptFarm(await api(`/FSfarm/api/farm?userId=${encodeURIComponent(userId)}`));
    return farm;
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
      if (e.status !== 400) throw e;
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

  async function buy(itemId, qty) {
    if (!running || !itemId || !cfg.autoBuy || isExhausted(itemId)) return false;
    const item = shopItem(itemId);
    if (!item?.enabled || item.landLocked || item.stock === 0 || (item.jishiPrice > 0 && farm.player.chickenShit >= item.jishiPrice) || !(Number(item.price) > 0)) return false;
    if (preview) {
      if (stockRequests && itemId!==ITEM.gold && preview.size===0 && !stockRequests.size)
        stockRequests.set(itemId,qty);
      return false;
    }
    const price = Number(item.price) || 0;
    const money = Number(farm?.player?.seniority ?? 0);
    const maxAfford = price > 0 ? Math.floor((money - cfg.reserve) / price) : qty;
    const n = Math.min(qty, maxAfford);
    if (n < 1) { exhausted[itemId] = Date.now(); log(`资历不足（保留 ${cfg.reserve}），不再购买 ${item.name}`, true); return false; }
    // 指定数量必须全部买到，否则整笔失败：买不到就减半再试（限购剩得不多时也能买到一部分）
    let lastErr = '';
    for (let q = n; running && q >= 1; q = q > 1 ? Math.floor(q / 2) : 0) {
      try {
        const res = await api('/FSfarm/api/shop/buy', { userId, itemId: String(itemId), quantity: q });
        stats.buys++;
        log(`购买 ${item.name} ×${q}：${stripEmoji(res.message || 'OK')}`);
        if (res.farm) acceptFarm(res.farm); else await loadFarm();
        await sleep(cfg.actionGapMs);
        return true;
      } catch (e) {
        if (e.status !== 400) throw e;
        lastErr = e.message;
        await sleep(cfg.actionGapMs);
      }
    }
    // 连 1 个都买不到：限购满了 / 不是本土地能买的商品，过一阵再试
    exhausted[itemId] = Date.now();
    log(`购买 ${item.name} 失败：${lastErr}`, true);
    return false;
  }

  function reserveForCenter(id,slot) {
    if (!(merging || (usesTeams() && kind==='max'))) return 0;
    if (slot===GMAX_CENTER && (!collectionMode() || farm.plots[slot]?.buff)) return 0;
    return [ITEM.normal,ITEM.high].includes(String(id))?1:0;
  }
  async function ensureTool(id,slot=GMAX_CENTER) {
    const keep=reserveForCenter(id,slot);
    if (toolQty(id) > keep) return true;
    await buy(id, id === ITEM.gold ? 1 : cfg.buyBatch);   // 金坷垃很贵，一次只买 1 个
    return toolQty(id) > keep;
  }
  async function ensureSeed(crop) {
    if (seedQty(crop) >= 1) return true;
    await buy(SEED_ITEM[crop], cfg.buyBatch);
    return seedQty(crop) >= 1;
  }

  function fillerCrop() {
    if (cfg.fillerCrop !== 'auto') return cfg.fillerCrop;
    // 选种子最便宜的；同价优先小麦：阶段 30 分钟，普通肥料(30)刚好推一个阶段，不会溢出到结果期
    const cands = Object.keys(SEED_ITEM).map((c) => ({ c, p: Number(shopItem(SEED_ITEM[c])?.price ?? 999) }));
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
    const acc = Number(item.growthMinutes || 0);
    const nextLen = Number(crop.growMinutes[p.stageIndex + 1] || 0);
    return acc - remainBase >= nextLen - 0.01;
  }

  // 这一下施肥会不会直接把作物推进结果期（垫底作物进了结果期可能凑成 2×2 巨大化，沤肥就白做了）
  function wouldReachFruit(p, itemId) {
    const crop = boot.crops.find((c) => c.id === p.cropId);
    const item = shopItem(itemId);
    if (!crop || !item) return false;
    const speed = Number(farm.land.growthSpeedMultiplier || 1) * (p.dry ? 0.5 : 1);
    let left = Number(item.growthMinutes || 0) - (Number(p.remainRealMs) / 60000) * speed;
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
  function taxBudget(t=farm.tax) {
    if (!t || t.configured===false) return null;
    const remaining=(used,limit,rate)=> {
      if (Number(rate)>=99) return 0;
      if (used==null || used==='' || !Number.isFinite(+used) || +used<0) return null;
      return Math.max(0,limit-Number(used));
    };
    const day=remaining(t.day,1000,t.dayRate);
    const week=remaining(t.week,10000,t.weekRate);
    if (day===null || week===null) return null;
    return {day,week,room:Math.min(day,week)};
  }
  function manualBatches(qty,units,reward,room) {
    if (!(units>0 && reward>0)) return 0;
    // 门槛本身仍在前一段，只有超出部分进入 99% 档。
    return Math.min(Math.floor(qty/units),Math.floor(room/reward));
  }
  function warehouseValue() {
    let total=0;
    for (const crop of boot.crops) {
      const qty=Number(farm.player.crops?.[crop.id]||0);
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
    const lines=['手动回收 · 库存税前约 '+gross+' 资历'];
    const rate=v=>v!=null && v!=='' && Number.isFinite(+v)?Number(v)+'%':'未知';
    if (budget) lines.push('下一元边际税率 · 日 '+rate(t.dayRate)+' / 周 '+rate(t.weekRate),
      '距 99% 档 · 日余 '+budget.day+' / 周余 '+budget.week+' 资历',
      '日、周分别分段计税，取较高税额，不叠加。');
    if (budget && gross>budget.room) lines.push('若全兑，进入 99% 档的税前部分 · 日 '+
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
        lines.push(crop.name+' ×'+qty+' · '+row.name+' 最多 '+batches+' 组（税前 '+batches*row.rewardSeniority+'）');
      }
    }
    panel.querySelector('#fsa-guide').textContent=lines.join('\n');
  }
  function optimize(land,byHour=false) {
    // 以统一税前货值比较生产成本，允许跨日存粮。
    const target=1000;
    const shop = boot.shopItems.filter(i=>i.enabled && i.stock !== 0 &&
      (!i.redLandOnly || land.key === 'red_land'));
    const prices = {}, caps = {}, free = {
      28:land.dailyFreeNormalFertilizer || 0, 29:land.dailyFreeAdvancedFertilizer || 0,
      50:land.dailyFreeStanleyFertilizer || 0
    };
    const fert = [];
    for (const i of shop) {
      const id = String(i.id);
      const raw = Number(i.originalPrice ?? i.price);
      if (!(raw > 0)) continue;
      prices[id] = Math.ceil(raw * (100 - land.shopDiscountPct) / 100);
      caps[id] = i.perUserLimit > 0 && i.limitResetHours > 0
        ? 24 * i.perUserLimit / i.limitResetHours : Infinity;
      if (i.toolKind !== 'FERTILIZER' || (id === ITEM.gold && !cfg.useGold)) continue;
      const minutes = Math.round(i.rawGrowthMinutes * land.fertilizerGrowthMultiplier * 10000)/10000;
      if (Number.isFinite(minutes)) fert.push({id,minutes,pct:Number(i.yieldPct)||0});
    }
    const recipe = ['28','29','30'].map(id=>fert.find(f=>f.id===id));
    const canMerge = farm.player.hasGoldenHoe && recipe.every(f=>f?.minutes > 0);
    const delay = (cfg.tickMs + 12*cfg.actionGapMs)/60000;
    const speed = land.growthSpeedMultiplier;
    const fills = [null], mains = [];
    for (const crop of boot.crops) {
      const seed = SEED_ITEM[crop.id];
      if (!(seed in prices) || crop.growMinutes?.length !== 3 || !crop.growMinutes.every(n=>n>0)) continue;
      const value = saleValue(crop,shop);
      // 逐阶段枚举，进度可溢出，需浇水时避免越过完整阶段。
      function visit(end, stage, carry, time, pct, seq) {
        if (stage >= end) {
          if (byHour && end===2 && carry>=crop.growMinutes[2]) return;
          const plan = {crop,seed,seq,time:time+2*delay,pct,value};
          if (end===2) fills.push(plan);
          else if (value>0) mains.push(plan);
          return;
        }
        const left = crop.growMinutes[stage]-carry;
        if (left <= 0) {
          if (!land.needsWater) visit(end,stage+1,-left,time,pct,[...seq,null]);
          return;
        }
        for (const f of [null,...fert]) {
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
    if (byHour) return rateCompare({land,prices,caps,free,recipe,canMerge,delay,mains,fills});
    let best = null;
    // 单种或九格极巨化加三格同品种单种，按同一周期折算。
    function score(main,fill,center) {
      const usage = {};
      const add = (id,n)=>{ if(id) usage[id]=(usage[id]||0)+n; };
      add(main.seed,12);
      if (fill) { add(fill.seed,12); for(const id of fill.seq) add(id,12); }
      for (const id of main.seq) add(id,center?11:12);
      if (center) for(const f of recipe) add(f.id,1);
      const base = main.crop.harvestAmount * land.harvestMultiplier;
      const harvest = pct=>Math.max(1,Math.floor(base*(1+3*0.1+pct/100)*
        (fill ? farm.player.nextCompostMultiplier : 1)));
      const ordinary = harvest(main.pct);
      let yield12 = ordinary*12;
      if (center) {
        const middle = harvest(recipe.reduce((n,f)=>n+f.pct,0));
        yield12 = 3*ordinary + .5*9*middle + .5*(8*ordinary+middle);
      }
      const minutes = (fill?.time||0)+Math.max(main.time,center?.time||0)+(center?3*delay:0);
      let cycles = Math.min(1440/minutes,target/(yield12*main.value));
      for (const id in usage) cycles = Math.min(cycles,(caps[id]+(free[id]||0))/usage[id]);
      const plots=Math.ceil(cycles*12-1e-9);
      if (center && plots<12) return;
      let cost = 0;
      for (const id in usage) cost += prices[id]*Math.max(0,Math.ceil(usage[id]*plots/12-1e-9)-(free[id]||0));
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
  const layoutsText={single:'12 格单种',gold:'两组巨大化 + 4 单格',max:'极巨化 + 3 单格'};
  const hourly=()=>cfg.mode==='hourly';
  const usesTeams=()=>Object.hasOwn(recipes,cfg.mode) || (hourly() && !!selected && selected.strategy!=='single');
  function rateCompare({land,prices,caps,free,recipe,canMerge,delay,mains,fills}) {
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
    function offer(strategy,main,fill,center,minutes,yieldN,items) {
      const use=ids.map(()=>0);
      for (const [list,n] of items) for (const id of list) use[ids.indexOf(id)]+=n;
      const gross=yieldN*main.value;
      const margin=gross-use.reduce((v,n,i)=>v+n*prices[ids[i]],0);
      const bestCase=margin+use.reduce((v,n,i)=>v+(free[ids[i]]?n*prices[ids[i]]:0),0);
      if (!(bestCase>0 && minutes>0)) return;
      const list=options[strategy];
      // 只移除在相同受限物资消耗下更慢且利润更低的方案。
      const group=main.crop.id+'|'+use.map((n,i)=>Number.isFinite(limits[i])||free[ids[i]]?n:0).join(',');
      const candidate={group,strategy,main,fill,center,minutes,yieldN,gross,margin,use,ids};
      for(let i=list.length-1;i>=0;i--){
        const old=list[i];
        if (group!==old.group) continue;
        if (old.margin>=margin && old.minutes<=minutes) return;
        if (margin>=old.margin && minutes<=old.minutes) list.splice(i,1);
      }
      list.push(candidate);
    }
    const normalChance=0.05, extremeChance=0.5;
    for(const main of mains) for(const fill of fills) {
      const buff=!!fill, prep=fill?.time||0, outer=yieldOf(main,main.pct,buff);
      const materials=[...used(main),...(fill?used(fill):[])];
      if (main.seq.includes(ITEM.gold)) continue;
      offer('single',main,fill,null,prep+main.time,outer,[[materials,1]]);
      if (!canMerge || !buff || !species.includes(main.crop.id)) continue;
      const {max,gold}=crops.get(main.crop.id);
      const base=[main.seed,...used(fill)];
      if (max) {
        const middle=yieldOf(main,recipe.reduce((s,f)=>s+f.pct,0),true);
        // 失败时四格由金坷垃触发格保底合并，剩余五格正常收成。
        const expected=extremeChance*9*middle+(1-extremeChance)*(4*middle+5*outer);
        const minutes=prep+Math.max(main.time,max.m.time)+(3-max.m.seq.filter(Boolean).length+2)*delay;
        offer('max',main,fill,max.m,minutes,expected,[[materials,8],[base,1],[recipeIds,1]]);
      }
      for (const trigger of gold) {
        // 三格先熟再种触发格。已有成熟格各有一次提前合并的机会。
        const reach=(1-normalChance)**3;
        const expected=4*(reach*yieldOf(main,trigger.pct,true)+(1-reach)*outer);
        const minutes=prep+main.time+2*delay+reach*trigger.time+(1-reach)*delay;
        offer('gold',main,fill,trigger,minutes,expected,[[materials,3],[base,1],[trigger.seq.filter(Boolean),reach]]);
      }
    }
    // x、y 为主区与副区每小时轮数。线性约束与赠肥折点的交点中取净值最高者。
    const relevant=ids.map((id,i)=>i).filter(i=>Number.isFinite(limits[i])||free[ids[i]]);
    function compare(a,b,n,m) {
      const k=a.strategy;
      const xMax=60/a.minutes, yMax=b?60/b.minutes:0;
      const u=a.use.map(v=>v*n), v=b?b.use.map(t=>t*m):ids.map(()=>0);
      // 共享限购按占地预留最低配额，避免把低收益区域无限期闲置。
      let xMin=xMax,yMin=yMax;
      for(const i of relevant){
        if(u[i]) xMin=Math.min(xMin,limits[i]*(k==='single'?1:k==='gold'?8/12:9/12)/u[i]);
        if(v[i]) yMin=Math.min(yMin,limits[i]*(k==='gold'?4/12:3/12)/v[i]);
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
        rows[k]={...a,net,gross,cost:gross-net,period:60/x,
          side:b?{...b,period:60/y}:null};
      }
    }
    for(const a of options.single) compare(a,null,12,0);
    for(const k of ['gold','max']) for(const a of options[k]) for(const b of options.single){
      if (a.main.crop.id===b.main.crop.id) continue;
      compare(a,b,k==='gold'?2:1,k==='gold'?4:3);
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
      '\n每小时货值 '+result.gross.toFixed(1)+' − 成本 '+result.cost.toFixed(1)+' = '+result.net.toFixed(1)+' 资历';
  }
  let selected = null;
  const resumeAt=Array(12).fill(0);
  function accountCycles(oldPlots,newPlots) {
    for(const p of oldPlots) {
      if(!p.canHarvest || !newPlots[p.slot].empty || newPlots[p.slot].buff) continue;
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
    box.textContent=hourly()?'每小时税前净货值 · 扣除种子和肥料，不计农税，不自动兑换':'按税前货值 1000 比较种植成本，实际到账以手动回收为准';
    box.textContent+='\n常规回收单价（资历/个） '+boot.crops.map(c=>c.name+' '+saleValue(c,boot.shopItems)).join(' · ');
    for (const row of boot.shopItems) {
      if (row.enabled && row.category==='FARM_RECYCLE' && row.rewardSeniority>0 &&
          (row.stock!=null || row.perUserLimit>0))
        box.textContent+='\n'+row.name+'（库存 '+(row.stock??'不限')+'）未计入日收益';
    }
    for (const land of boot.lands) {
      const result = optimize(land,hourly());
      const row=document.createElement('div');
      row.style.cssText='padding:5px 0;border-bottom:1px solid #555';
      row.textContent=land.name+' · ';
      if (!result) row.textContent+='缺少回收或生长数据';
      else if(hourly()) row.textContent+=rateText(result);
      else {
        const {main,fill,center,net}=result;
        row.textContent+=main.crop.name+' · '+(center?'9+3':'单种')+' · 税前差额约 '+Math.round(net)+' 资历\n'
          +(fill?'沤肥用'+fill.crop.name+' '+seqText(fill):'直接种植')+'\n主作物 '+seqText(main)
          +(center?'\n中心 '+seqText(center)+'，结果后按提示补齐配方':'')
          +'\n每轮约 '+result.minutes.toFixed(1)+' 分钟 · 共约 '+result.plots+' 格次 · 成本 '+Math.round(result.cost);
      }
      box.append(row);
      if (land.key===activeLand) selected=result;
    }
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
  const isMain = (p) => !p.empty && p.cropId === (cfg.mode==='profit'?selected?.main.crop.id:cfg.mainCrop) && p.buff;   // 沤过肥的主作物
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
    if (cfg.mode==='profit' || hourly()) return optimizedPlot(p,role,hourly() && selected.side || selected);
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
    giantBest: '巨大化优选', maxBest: '极巨化优选',
    giantPick: '指定金巨大化', collectGold: '收集金巨大化',
    collectMax: '收集极巨化', collectBoth: '两类雕像补齐'
  };
  const collectionMode = () => ['collectGold','collectMax','collectBoth'].includes(cfg.mode);
  const species = ['wheat','watermelon','tomato','cabbage','grape','lemon'];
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
  function recipeEligible(p,id) {
    return p.slot===GMAX_CENTER && !p.canWater && !p.canWeed && recipeIds.includes(id) &&
      recipeHint(p)===id && GMAX_BLOCK.every(i=>{
        const q=farm.plots[i];
        return !q.empty && q.cropId===p.cropId && q.buff && !q.blocked && !q.mutated &&
          !q.potatoMine && !giant(q) && farm.player.buffGolden?.[i]!==0 &&
          (id!==ITEM.gold || isFruit(q));
      });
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
    return ['maxBest','collectMax'].includes(cfg.mode)?'max':'gold';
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
    if (!collectionMode()) return cfg.mode==='giantPick'?cfg.mainCrop:
      (kind==='gold' && activeLand==='red_land'?'watermelon':'cabbage');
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
    if (p.slot!==GMAX_CENTER || !p.buff || !cfg.useGold || !p.canFertilizeBase ||
        isFruit(p) || p.canWater || p.canWeed || p.blocked || p.mutated || giant(p) ||
        farm.player.buffGolden?.[p.slot]===0) return null;
    const pct=Number(p.fertPct);
    const first=Number(shopItem(ITEM.normal)?.yieldPct);
    if (!(first>0) || !Number.isFinite(pct)) return null;
    const id=pct===0?ITEM.normal:pct===first?ITEM.high:null;
    if (!id || (plan && plan.seq[p.stageIndex]!==id)) return null;
    if (needsWater() && wouldSkipStage(p,id)) return null;
    return id;
  }
  async function advanceCenter(p,plan) {
    if (recipeState.last || recipeHint(p)) return;
    const id=centerStep(p,plan);
    if (id) return feed(p,id);
  }
  async function feed(p,id,requireHint=false) {
    if (!id || !running || (id===ITEM.gold && !cfg.useGold)) return;
    if (!await ensureTool(id,p.slot)) return warnOnce('缺少'+itemName(id)+'，等待补货');
    const now=farm.plots[p.slot];
    if (now.empty || giant(now) || now.blocked || now.cropId!==p.cropId ||
        now.stageIndex!==p.stageIndex || now.fertPct!==p.fertPct) return;
    if (requireHint ? !recipeEligible(now,id) : !now.canFertilizeBase || recipeHint(now)) return;
    return act(p.slot,'fertilize',{itemId:id});
  }
  async function reap(p) {
    if (giant(p)) return handlePlot(p,'single');
    if (p.canHarvest && await act(p.slot,'harvest')) stats.harvests++;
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
    if(resting(p)) return;
    const filler=hourly()?selected.fill.crop.id:collectionMode()?
      collectionFiller():(cfg.fillerCrop==='auto'?'cabbage':cfg.fillerCrop);
    if (p.potatoMine) return warnOnce('组内有土豆地雷，相关格暂停');
    if (p.canClear) return act(p.slot,'clear');
    if (p.blocked) return;
    if (giant(p)) return reap(p);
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
    if (hourly() && !team.drain && !p.buff && p.cropId===filler && p.canFertilizeBase) {
      const id=selected.fill.seq[p.stageIndex];
      if(id && !wouldReachFruit(p,id) && !(needsWater() && wouldSkipStage(p,id))) return feed(p,id);
    }
    if (team.drain || p.cropId!==team.id || !goldSoil(p) || p.mutated) return reap(p);
  }
  function triggerFert(p,othersReady) {
    if (!p.canFertilizeBase || isFruit(p)) return null;
    if (collectionMode() || cfg.mode==='giantPick') return othersReady?ITEM.gold:null;
    if (activeLand==='yellow_land' && p.stageIndex===1 && !wouldReachFruit(p,ITEM.normal))
      return ITEM.normal;
    if (activeLand==='red_land' && p.stageIndex===0 && !wouldReachFruit(p,ITEM.stanley))
      return ITEM.stanley;
    if (activeLand==='black_land' && p.stageIndex<2 && !wouldSkipStage(p,ITEM.high))
      return ITEM.high;
    return othersReady && p.stageIndex===2?ITEM.gold:null;
  }
  async function runTeam(g) {
    if (!g.id) {
      g.id=teamTarget(g);
      if (!g.id) return;
      log((kind==='max'?'极巨化':'金巨大化')+' · '+cropName(g.id)+' · '+(g.focus+1)+'号格');
    }
    const cells=()=>g.slots.map(i=>farm.plots[i]);
    const belongs=p=>!p.empty && !p.blocked && !p.mutated && !giant(p) && goldSoil(p) && p.cropId===g.id;
    if (cells().some(giant)) g.drain=true;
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
          if (!recipeHint(p)) await advanceCenter(p,hourly()?selected.center:null);
          continue;
        }
        if (collectionMode() && !mid) {
          // 九格同种且沤肥就绪后再催熟，避免外围先被拆成 2×2。
          if (kind==='gold' || cells().every(belongs)) await boostCollection(p,false);
          continue;
        }
        if (!hourly()) continue;
        const id=(mid?selected.center:selected.main).seq[p.stageIndex];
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
      const waitStage=activeLand==='red_land' || cfg.mode!=='giantBest'?3:2;
      if (kind==='gold' && i===g.focus && !outside().every(q=>belongs(q) && q.stageIndex>=waitStage)) continue;
      await sow(p,g.id);
    }
    if (!running || !cells().every(belongs)) return;
    const focus=farm.plots[g.focus];
    if (!hourly() && kind==='gold' && !focus.canWater && !focus.canWeed && !isFruit(focus)) {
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
    if(hourly()) return handlePlot(p,'single');
    if (p.potatoMine || p.blocked || giant(p)) return handlePlot(p,'single');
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
      else { showRecipe(); log('目标雕像已集齐，停止种植'); if (running && !preview) await toggle(); return; }
    }
    for (const g of teams) if (running) await runTeam(g);
    if (!collectionMode()) {
      for (let i=0;i<12 && running;i++)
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
    for (let s=0;s<12;s++) if (!merging || !GMAX_BLOCK.includes(s)) order.push([s,'single']);
    for (const [slot,role] of order) {
      if (!running) break;
      await handlePlot(farm.plots[slot],role);
    }
  }

  function nextDelay(changed,now=Date.now()) {
    if (pauseMs) return pauseMs;
    let delay=cfg.idleSec*1000;
    const elapsed=Math.max(0,now-observedAt);
    for (const p of farm.plots) {
      if (hourly() && p.empty && resumeAt[p.slot]>now)
        delay=Math.min(delay,Math.max(5000,resumeAt[p.slot]-now));
      if (collectionMode() && !teams.some(g=>g.slots.includes(p.slot))) continue;
      if (p.empty || p.blocked || giant(p) || p.stageIndex>=3 || !(p.remainRealMs>0)) continue;
      delay=Math.min(delay,Math.max(5000,p.remainRealMs-elapsed+1500));
    }
    const settling=usesTeams() && teams.some(g=>g.drain||g.settle>0) ||
      (merging || (usesTeams() && kind==='max')) &&
      (recipeState.missing>0 && recipeState.missing<3 || recipeState.repeats>0 && recipeState.repeats<3);
    if (changed || settling) delay=Math.min(delay,cfg.tickMs);
    return Math.ceil(delay);
  }

  async function tick(reuse=false) {
    if (busy || !running) return;
    busy=true;
    pauseMs=0;
    const start=stats.actions;
    let quick=false;
    try {
      if (!reuse) await loadFarm();
      await applyBatches();
      if (running) await runMode();
      if (running && stats.actions!==start) {
        quick=(await plannedActions()).length>0 ||
          (usesTeams() && teams.some(g=>!g.id && teamTarget(g))) ||
          (collectionMode() && !missing(kind).length);
      }
      showManualGuide();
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

  async function refreshPageUI() {
    try {
      const {applyFarmData} = await import('/FSfarm/js/sync.js');
      applyFarmData(farm);
    } catch {
      if (stats.actions !== lastRendered) document.getElementById('refreshFarmBtn')?.click();
    }
    lastRendered = stats.actions;
  }
  let lastRendered = 0;

  // ===================== 面板 =====================
  let panel, logBox, statBox;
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
    if (running && farm && (merging || (usesTeams() && kind==='max'))) {
      const p=farm.plots[GMAX_CENTER];
      const ripe=GMAX_BLOCK.filter(i=>isFruit(farm.plots[i]) && farm.plots[i].cropId===p.cropId).length;
      const plan=hourly() || cfg.mode==='profit'?selected?.center:null;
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
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'fsa-panel';
    panel.style.cssText = 'position:fixed;right:12px;bottom:12px;width:min(380px,96vw);max-height:90vh;overflow:auto;z-index:99999;background:#1e1f24;color:#eee;border:1px solid #555;border-radius:10px;font:12px/1.5 system-ui,sans-serif;box-shadow:0 4px 20px rgba(0,0,0,.4)';
    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid #444;cursor:move" id="fsa-head">
        <b>FS农场 · 手动回收 v4.4</b>
        <span><button id="fsa-toggle">开始</button> <button id="fsa-min">–</button></span>
      </div>
      <div id="fsa-body" style="padding:8px 10px">
        <div id="fsa-guide" style="white-space:pre-line;color:#ffdb93">自动采收入库 · 请到供销社手动回收</div>
        <button id="fsa-calc">刷新库存与三地测算</button>
        <div style="white-space:pre-line;color:#bdebd4" id="fsa-results"></div>
        <small>顺序为幼苗、生长、花期。按资历重购价、常态天气和极巨化50%及9倍估算，不自动回收。以单一主作物比较，限购按日折算。</small>
        <div id="fsa-plan" style="white-space:pre-line;color:#bdebd4">开始后自动识别土地 · 仅用资历补货</div>
        <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 8px;align-items:center">
          <label>模式</label>
          <select id="fsa-mode">
            <option value="profit">自动存粮 · 手动回收</option>
            <option value="hourly">无税 · 每小时净利润最高</option>
            <option value="giantBest">巨大化优选 · 两组 2×2 + 4 单格</option>
            <option value="maxBest">极巨化优选 · 3×3 + 3 单格</option>
            <option value="collectGold">六种金巨大化 · 补缺</option>
            <option value="collectMax">六种极巨化 · 补缺</option>
            <option value="collectBoth">两类雕像 · 先极巨化后补金</option>
            <option value="giantPick">指定作物 · 金巨大化</option>
            <option value="gmax">指定作物 · 极巨化</option>
            <option value="single">指定作物 · 12 格单种</option>
          </select>
          <label>收集目标</label>
          <span>每类每种 <input type="number" id="fsa-goal" min="1" max="99" style="width:52px"> 座，已有计入，集齐停止</span>
          <small id="fsa-tip" style="grid-column:1/-1;color:#ffdb93"></small>
          <label>手动主作物</label>
          <select id="fsa-main"><option value="tomato">番茄</option><option value="wheat">小麦</option><option value="cabbage">大白菜</option><option value="watermelon">西瓜</option></select>
          <label>手动垫底作物</label>
          <select id="fsa-filler"><option value="auto">自动（最便宜）</option><option value="cabbage">大白菜</option><option value="wheat">小麦</option><option value="watermelon">西瓜</option></select>
          <label>自动购买</label>
          <span><input type="checkbox" id="fsa-buy"> 每次 <input id="fsa-batch" type="number" min="1" style="width:50px"> 个，保留资历 <input id="fsa-reserve" type="number" min="0" style="width:70px"></span>
          <label>金坷垃</label>
          <span><input type="checkbox" id="fsa-gold"> 允许使用（自动模式含单格）</span>

          <label>动态休眠</label>
          <span>最长 <input id="fsa-idle" type="number" min="60" max="900" step="30" style="width:50px"> 秒，阶段变化提前唤醒</span>
          <label>间隔</label>
          <span>短复查 <input id="fsa-tick" type="number" min="5000" step="500" style="width:60px"> ms，操作间 <input id="fsa-gap" type="number" min="800" step="50" style="width:55px"> ms</span>
        </div>
        <div id="fsa-schedule" style="color:#bdebd4">空闲时按生长时间唤醒 · 仅手动回收</div>
        <div id="fsa-center" style="color:#ffdb93"></div>
        <div id="fsa-stat" style="margin:6px 0;color:#9fd">已停止</div>
        <div id="fsa-log" style="height:180px;overflow:auto;background:#111;border-radius:6px;padding:4px 6px;font-family:monospace;font-size:11px"></div>
      </div>`;
    document.body.appendChild(panel);
    logBox = panel.querySelector('#fsa-log');
    statBox = panel.querySelector('#fsa-stat');
    const $ = (s) => panel.querySelector(s);
    for (const sel of [$('#fsa-main'),$('#fsa-filler')]) {
      sel.add(new Option('葡萄','grape'));
      sel.add(new Option('柠檬','lemon'));
    }
    $('#fsa-mode').value = cfg.mode;
    $('#fsa-goal').value = cfg.goal;
    $('#fsa-main').value = cfg.mainCrop;
    $('#fsa-filler').value = cfg.fillerCrop;
    $('#fsa-buy').checked = cfg.autoBuy;
    $('#fsa-batch').value = cfg.buyBatch;
    $('#fsa-reserve').value = cfg.reserve;
    $('#fsa-gold').checked = cfg.useGold;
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
    bind('#fsa-mode', 'mode'); bind('#fsa-main', 'mainCrop'); bind('#fsa-filler', 'fillerCrop');
    bind('#fsa-goal','goal',v=>Math.max(1,Math.min(99,Math.trunc(Number(v)||1))));
    function modeTip() {
      $('#fsa-tip').textContent=hourly()?'比较单种、巨大化和极巨化。仅估算扣除成本后的税前货值，不自动回收。启用补货会持续消耗资历。':collectionMode()?'收集加速 · 沤肥和外围自动施肥，金坷垃只用于配方。失败重试，开启补货会持续消耗资历。':
        cfg.mode==='giantBest'?'黄黑地种大白菜，红地种西瓜。重点施肥在 1、12 号格。':
        cfg.mode==='maxBest'?'大白菜九宫格，外围不施肥，6 号格按服务器提示完成配方。':
        cfg.mode==='profit'?'按存粮成本选择作物，手动主作物设置不生效。':'使用手动主作物设置。';
    }
    $('#fsa-mode').addEventListener('change',modeTip);
    modeTip();
    bind('#fsa-buy', 'autoBuy'); bind('#fsa-batch', 'buyBatch', Number); bind('#fsa-reserve', 'reserve', Number);
    bind('#fsa-gold', 'useGold'); bind('#fsa-tick', 'tickMs', Number); bind('#fsa-gap', 'actionGapMs', Number);
    $('#fsa-calc').addEventListener('click', async ()=>{
      if (running || busy) return;
      busy=true;
      try {
        activeLand=null; await loadBoot(); await loadFarm();
        calculatePlans();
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
    running = !running;
    panel.querySelectorAll('input,select').forEach(el => el.disabled = running);
    panel.querySelector('#fsa-toggle').textContent = running ? '停止' : '开始';
    if (running) {
      try {
        busy = true;
        await acquireRunner();
        if (!running) return;
        failures=0; pauseMs=0; disabledBatch.clear();
        selected=null; teams=[]; resumeAt.fill(0); resetRecipe(null);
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
        scoped=false;
        if (Object.hasOwn(boot.preferences||{},'boxPlantSelect')) {
          try {
            const rules=await import('/FSfarm/js/batch-rules.js');
            scoped=typeof rules.batchEligibleSlots==='function';
          } catch { /* 老版本仅合并范围完全一致的操作 */ }
        }
        await loadFarm();
        if (!running) return;
        waiting.clear();
        if (Object.hasOwn(recipes,cfg.mode)) {
          cfg.goal=Math.min(99,Math.max(1,Math.trunc(Number(cfg.goal)||1)));
          setupTeams();
          panel.querySelector('#fsa-results').textContent='';
          showRecipe();
        }
        if (cfg.mode==='profit' || hourly()) {
          calculatePlans();
          if (!selected || selected.net<=0) throw Error('无可验证的正净收益方案，未自动种植');
          merging=!hourly() && !!selected.center;
          if(hourly() && selected.side) setupTeams();
        }
        if ((cfg.mode==='profit'||hourly()) && !cfg.autoBuy) log('自动购买已关，库存不足将影响方案执行',true);
        const plan = hourly()?farm.land.name+' · '+layoutsText[selected.strategy]+' · '+selected.main.crop.name+' · 预计 '+selected.net.toFixed(1)+' 资历/小时（税前）':
          Object.hasOwn(recipes,cfg.mode)?farm.land.name+' · '+recipes[cfg.mode]:
          (cfg.mode==='profit'?farm.land.name+' · '+selected.main.crop.name:plans[activeLand]) + (merging ? ' · 九格极巨化' : ' · 全部单种');
        panel.querySelector('#fsa-plan').textContent = plan;
        log(plan);
        if (!merging && cfg.mode === 'gmax') log('极巨化需要金锄头或钻石锄头，并开启金坷垃。已切换单种', true);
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
