// 三维仿真场景：后端下发样本与判定，前端只负责渲染与交互
// 依赖：three.min.js（r128 UMD）、OrbitControls.js，均为本地文件，离线可用

const ROLE = "engineer";                                   // 演示角色：工程角色可扫码
const $ = (sel) => document.querySelector(sel);            // 选择器简写
const state = {                                            // 页面状态
  cases: [], boxes: [], model: null, running: false,       // 样本、箱子、模型信息、运行锁
  stats: { total: 0, pass: 0, hint: 0, hold: 0, llm: 0, sumMs: 0 },   // 统计
  scanned: {},                                             // biz_id -> 判定结果
  dock: { ok: 0, hold: 0 },                                // 装车口与异常区的落位计数
};

/* ------------------------------------------------------------------ 接口层 */

// 统一请求：自动带 X-Role，解析 {ok,data,error}，把后端错误原文抛给界面
async function api(path, options = {}) {
  const headers = Object.assign({ "X-Role": ROLE }, options.headers || {});   // 角色走请求头
  if (options.body) headers["Content-Type"] = "application/json";            // 有体才设类型
  const resp = await fetch("/v1" + path, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await resp.json().catch(() => ({ ok: false, error: { code: "E_PARSE", msg: "响应不是 JSON" } }));
  if (!payload.ok) {                                                        // 后端统一错误体
    const err = new Error(payload.error?.msg || "请求失败");                 // 保留可读原因
    err.code = payload.error?.code || "E_UNKNOWN";
    throw err;
  }
  return payload.data;
}

/* ------------------------------------------------------------------ 3D 基础设施 */

const scene = new THREE.Scene();                            // 场景
scene.background = new THREE.Color(0x0d1117);               // 与页面底色一致
scene.fog = new THREE.Fog(0x0d1117, 34, 62);                // 远处淡出，避免边缘生硬

const renderer = new THREE.WebGLRenderer({ canvas: $("#scene"), antialias: true });   // 渲染器
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));                          // 限制像素比
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;                          // 开启阴影，箱子落地更有重量感
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(12, 13.5, 19);                          // 初始视角：斜俯视整条产线

const controls = new THREE.OrbitControls(camera, renderer.domElement);   // 轨道控制
controls.target.set(-1.5, 0.7, 0);                          // 看向产线中心
controls.enableDamping = true;                              // 阻尼，拖动更顺
controls.dampingFactor = 0.08;
controls.minDistance = 8;
controls.maxDistance = 46;
controls.maxPolarAngle = Math.PI * 0.49;                    // 禁止穿到地面以下
controls.update();

// 灯光：半球光铺底 + 平行光做主光
scene.add(new THREE.HemisphereLight(0xdff3ff, 0x1b2734, 0.95));
const sun = new THREE.DirectionalLight(0xffffff, 0.85);
sun.position.set(14, 22, 12);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -22; sun.shadow.camera.right = 22;
sun.shadow.camera.top = 22; sun.shadow.camera.bottom = -22;
scene.add(sun);

// 尺寸常量：整条产线沿 X 轴展开，Z 轴是巷道
const LANE_Z = 0;                                           // 输送线中心
const PICK_X = -11.8;                                       // 拣选起点（排队位）
const CHECK_X = 0;                                          // 复核台（扫码位）
const DOCK_X = 6.4;                                         // 装车口
const EXC_Z = -5.4;                                         // 异常区 Z 偏移

// 文本贴图：用 Canvas 画中文，避免额外字体文件
function makeTextSprite(text, opts = {}) {
  const size = opts.size || 44;                             // 字号
  const color = opts.color || "#dfe9f3";                    // 文字颜色
  const pad = 18;                                           // 内边距
  const canvas = document.createElement("canvas");           // 离屏画布
  const ctx = canvas.getContext("2d");
  ctx.font = `600 ${size}px "Microsoft YaHei", sans-serif`;  // 与页面同字体
  const width = Math.ceil(ctx.measureText(text).width) + pad * 2;   // 按文本宽度定画布
  canvas.width = width; canvas.height = size + pad * 2;
  ctx.font = `600 ${size}px "Microsoft YaHei", sans-serif`;  // 重设（改尺寸会重置）
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, pad, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;                   // 避免缩小后糊成一片
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  const scale = opts.scale || 0.011;                         // 世界尺寸系数
  sprite.scale.set(canvas.width * scale, canvas.height * scale, 1);
  return sprite;
}

// 地面 + 网格
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(64, 44),
  new THREE.MeshStandardMaterial({ color: 0x16202b, roughness: 0.95, metalness: 0.05 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(64, 64, 0x2a3a4a, 0x1d2a36);   // 地面网格
grid.position.y = 0.01;
scene.add(grid);

// 货架：两排，每排 4 组，含三层隔板与随机货箱
function buildRacks() {
  const rackMat = new THREE.MeshStandardMaterial({ color: 0x35506b, metalness: 0.6, roughness: 0.4 });
  const shelfMat = new THREE.MeshStandardMaterial({ color: 0x24384d, metalness: 0.3, roughness: 0.7 });
  const cargoColors = [0x3e6b8a, 0x6b5a3e, 0x4a6b4a, 0x6b4a5a];
  [-6.4, 6.4].forEach((z) => {                               // 两排巷道
    for (let i = 0; i < 4; i += 1) {
      const x = -9 + i * 5.4;                                // 沿 X 排布
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      [-1.5, 1.5].forEach((dx) => {                          // 两根立柱
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 3.2, 0.16), rackMat);
        post.position.set(dx, 1.6, 0);
        post.castShadow = true;
        group.add(post);
      });
      [0.5, 1.6, 2.7].forEach((y) => {                       // 三层隔板
        const shelf = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.08, 1.2), shelfMat);
        shelf.position.set(0, y, 0);
        shelf.receiveShadow = true;
        group.add(shelf);
      });
      for (let k = 0; k < 3; k += 1) {                       // 每层随机货箱
        const cargo = new THREE.Mesh(
          new THREE.BoxGeometry(0.7 + Math.random() * 0.3, 0.5, 0.7),
          new THREE.MeshStandardMaterial({ color: cargoColors[(i + k) % 4], roughness: 0.8 })
        );
        cargo.position.set(-0.9 + k * 0.9, 0.5 + 0.75 * (k % 2), 0.1);
        cargo.castShadow = true;
        group.add(cargo);
      }
      scene.add(group);
    }
  });
}
buildRacks();

// 输送线：台面 + 滚筒
function buildConveyor() {
  const bed = new THREE.Mesh(
    new THREE.BoxGeometry(30, 0.22, 1.7),
    new THREE.MeshStandardMaterial({ color: 0x2b3d4f, metalness: 0.55, roughness: 0.45 })
  );
  bed.position.set(-4, 0.5, LANE_Z);
  bed.receiveShadow = true;
  scene.add(bed);

  const rollerMat = new THREE.MeshStandardMaterial({ color: 0x6f879c, metalness: 0.8, roughness: 0.3 });
  for (let x = -18.6; x <= 10.4; x += 0.9) {                 // 滚筒等距
    const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.6, 10), rollerMat);
    roller.rotation.z = Math.PI / 2;
    roller.position.set(x, 0.64, LANE_Z);
    scene.add(roller);
  }
}
buildConveyor();

// 扫码门：两根立柱 + 顶部横梁 + 半透明扫描面
function buildGate() {
  const postMat = new THREE.MeshStandardMaterial({ color: 0x2f4d63, metalness: 0.7, roughness: 0.35 });
  [-1.15, 1.15].forEach((z) => {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.6, 0.18), postMat);
    post.position.set(CHECK_X, 1.3, z);
    post.castShadow = true;
    scene.add(post);
  });
  const beam = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 2.5), postMat);
  beam.position.set(CHECK_X, 2.62, 0);
  scene.add(beam);

  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(2.3, 2.4),
    new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.07, side: THREE.DoubleSide })
  );
  plane.rotation.y = Math.PI / 2;
  plane.position.set(CHECK_X, 1.35, 0);
  scene.add(plane);

  const label = makeTextSprite("复核台", { size: 40, color: "#9fe6b0", scale: 0.009 });
  label.position.set(CHECK_X, 3.15, 0);
  scene.add(label);
}
buildGate();

// 区域标识与地面色带
function buildZones() {
  const zones = [
    { text: "拣选区", x: PICK_X + 2.4, z: 4.2, color: "#8ab4f8" },
    { text: "装车口", x: DOCK_X, z: LANE_Z, y: 2.6, color: "#9fe6b0" },
    { text: "异常待处置", x: 4.2, z: EXC_Z, y: 2.4, color: "#ffb4ac" },
  ];
  zones.forEach((z) => {
    const label = makeTextSprite(z.text, { size: 40, color: z.color, scale: 0.0095 });
    label.position.set(z.x, z.y || 0.9, z.z);
    scene.add(label);
  });

  // 装车口地面色带
  const dockStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 4.2),
    new THREE.MeshBasicMaterial({ color: 0x2ea043, transparent: true, opacity: 0.1 })
  );
  dockStrip.rotation.x = -Math.PI / 2;
  dockStrip.position.set(DOCK_X, 0.02, LANE_Z);
  scene.add(dockStrip);

  // 异常区地面色带
  const excStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(4.2, 2.6),
    new THREE.MeshBasicMaterial({ color: 0xf85149, transparent: true, opacity: 0.1 })
  );
  excStrip.rotation.x = -Math.PI / 2;
  excStrip.position.set(0, 0.02, EXC_Z);
  scene.add(excStrip);
}
buildZones();

/* ------------------------------------------------------------------ 箱子与动画 */

const BOX_SIZE = { w: 1.05, h: 0.95, d: 1.05 };             // 纸箱尺寸
const LEVEL_COLOR = { pass: 0x2ea043, hint: 0xd29922, hold: 0xf85149 };   // 判定配色
const BASE_COLOR = 0xc8a15a;                                 // 纸箱本色

// 创建一只纸箱：本体 + 贴面标签 + 悬浮 SKU 标签
function makeBox(item, index) {
  const group = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: BASE_COLOR, roughness: 0.85, metalness: 0.05 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(BOX_SIZE.w, BOX_SIZE.h, BOX_SIZE.d), material);
  body.position.y = BOX_SIZE.h / 2 + 0.66;                   // 落在输送线上
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // 顶面编号贴纸：用 Canvas 画业务编号，模拟箱唛
  const canvas = document.createElement("canvas");
  canvas.width = 256; canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#f2e6cf"; ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = "#3b2f1c";
  ctx.font = '700 40px "Microsoft YaHei", sans-serif';
  ctx.fillText(String(item.biz_id || "").slice(0, 9), 14, 58);
  ctx.font = '600 30px "Microsoft YaHei", sans-serif';
  ctx.fillText(String(item.sku || ""), 14, 104);
  const texture = new THREE.CanvasTexture(canvas);
  const sticker = new THREE.Mesh(
    new THREE.PlaneGeometry(0.82, 0.41),
    new THREE.MeshBasicMaterial({ map: texture })
  );
  sticker.rotation.x = -Math.PI / 2;
  sticker.position.set(0, 0.66 + BOX_SIZE.h + 0.002, 0);
  group.add(sticker);

  const tag = makeTextSprite(item.zone || "", { size: 34, color: "#cfe0ef", scale: 0.008 });
  tag.position.set(0, 0.66 + BOX_SIZE.h + 0.62, 0);
  group.add(tag);

  group.position.set(PICK_X - index * 1.4, 0, LANE_Z);        // 依次排在上游
  group.userData = { item, body, level: "", home: group.position.clone() };
  scene.add(group);
  return group;
}

// 简易补间：把对象位置在两帧之间线性插值
const tweens = [];
function tweenTo(object3d, target, duration, onDone) {
  return new Promise((resolve) => {
    tweens.push({
      object3d,
      from: object3d.position.clone(),
      to: target.clone(),
      t: 0,
      duration: Math.max(duration, 0.01),
      onDone: () => { onDone && onDone(); resolve(); },
    });
  });
}

// 设置箱子判定颜色与发光
function paintBox(box, level) {
  const body = box.userData.body;
  body.material.color.setHex(LEVEL_COLOR[level] || BASE_COLOR);   // 直接换色，现场一眼可辨
  body.material.emissive = new THREE.Color(LEVEL_COLOR[level] || 0x000000);
  body.material.emissiveIntensity = level ? 0.22 : 0;
}

/* ------------------------------------------------------------------ 业务动作 */

// 把一只箱子送到复核台 → 调后端 → 按结果分流
async function scanCase(box) {
  const item = box.userData.item;
  const bizId = item.biz_id;
  if (state.scanned[bizId]) return state.scanned[bizId];      // 已判定过的不重复调

  await tweenTo(box, new THREE.Vector3(CHECK_X, 0, LANE_Z), 0.85);   // 送到扫码位
  let data;
  try {
    data = await api("/demo/scan", { method: "POST", body: { biz_id: bizId } });   // 后端判定 + 模型解释
  } catch (err) {
    toast(`判定失败：${err.message}`);                          // 保留后端原文，便于排查
    pushLog(bizId, `失败 ${err.code}：${err.message}`);
    return null;
  }
  state.scanned[bizId] = data;
  const level = data.decision.level;                           // pass / hint / hold
  paintBox(box, level);

  if (level === "hold") {                                      // 挂起 → 异常区，按列排开并落到地面
    const slot = state.dock.hold;
    state.dock.hold += 1;
    await tweenTo(box, new THREE.Vector3(-1.8 + slot * 1.9, -0.5, EXC_Z), 0.7);
  } else {                                                     // 放行/提示 → 装车口，两列错位、落地
    const slot = state.dock.ok;
    state.dock.ok += 1;
    const dx = DOCK_X + (slot % 2) * 1.45;
    const dz = LANE_Z + (Math.floor(slot / 2) % 2 === 0 ? -1.25 : 1.25);
    await tweenTo(box, new THREE.Vector3(dx, -0.5, dz), 0.7);
  }

  updateVerdict(data);                                         // 右侧判定卡
  pushLog(bizId, `${level.toUpperCase()} · ${data.explain.source} · ${data.elapsed_ms}ms`);
  updateStats(data);
  markCaseRow(bizId, level);
  return data;
}

// 顺序跑完整条波次
async function runWave() {
  if (state.running) return;                                   // 防重入
  state.running = true;
  $("#btn-run").disabled = true;
  for (const box of state.boxes) {                             // 依次扫码
    await scanCase(box);
    await new Promise((r) => setTimeout(r, 450));               // 节奏间隔，便于观察
  }
  state.running = false;
  $("#btn-run").disabled = false;
}

// 重置：颜色、位置、统计、面板全部回到初始
function resetScene() {
  state.scanned = {};
  state.stats = { total: 0, pass: 0, hint: 0, hold: 0, llm: 0, sumMs: 0 };
  state.dock = { ok: 0, hold: 0 };                             // 落位计数复位
  tweens.length = 0;
  state.boxes.forEach((box) => {
    box.position.copy(box.userData.home);
    box.rotation.y = 0;
    paintBox(box, "");
  });
  updateStats(null);
  document.querySelectorAll(".case").forEach((el) => { el.className = "case"; el.querySelector(".st").textContent = "待检"; });
  $("#verdict").replaceChildren(...verdictPlaceholder());
  $("#log").replaceChildren();
}

/* ------------------------------------------------------------------ 界面更新 */

// 左侧样本列表
function renderCases() {
  const host = $("#cases");
  host.replaceChildren();
  state.cases.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "case";
    row.dataset.biz = item.biz_id;
    row.title = "点击让这只箱子过复核台";
    const zone = document.createElement("span");
    zone.className = "zone";
    zone.textContent = item.zone || "-";
    const sku = document.createElement("span");
    sku.className = "sku";
    sku.textContent = `${item.biz_id} · ${item.sku}`;
    const st = document.createElement("span");
    st.className = "st";
    st.textContent = "待检";
    row.append(zone, sku, st);
    row.addEventListener("click", () => {                      // 点击列表 = 点击箱子
      const box = state.boxes[index];
      if (box) scanCase(box);
    });
    host.appendChild(row);
  });
}

// 标记列表行状态
function markCaseRow(bizId, level) {
  const row = document.querySelector(`.case[data-biz="${bizId}"]`);
  if (!row) return;
  row.classList.add("done-" + (level === "pass" ? "ok" : level === "hint" ? "warn" : "danger"));
  row.querySelector(".st").textContent = { pass: "放行", hint: "提示", hold: "挂起" }[level] || level;
}

// 判定卡占位
function verdictPlaceholder() {
  const wrap = document.createElement("div");
  wrap.className = "lv";
  const badge = document.createElement("span");
  badge.className = "badge pass";
  badge.textContent = "待检";
  const text = document.createElement("span");
  text.textContent = "点击箱子或运行波次";
  wrap.append(badge, text);
  return [wrap];
}

// 判定卡：等级、耗时、来源、解释、规则明细
function updateVerdict(data) {
  const host = $("#verdict");
  host.replaceChildren();
  const level = data.decision.level;
  const head = document.createElement("div");
  head.className = "lv";
  const badge = document.createElement("span");
  badge.className = "badge " + level;
  badge.textContent = { pass: "放行", hint: "提示", hold: "挂起" }[level] || level;
  const title = document.createElement("span");
  title.textContent = `${data.biz_id} · ${data.sku}`;
  head.append(badge, title);

  const meta = document.createElement("div");
  meta.className = "meta";
  const source = { llm: "模型解释", rules: "规则文案", fallback: "降级为规则" }[data.explain.source] || data.explain.source;
  meta.textContent = `规则 ${data.decision.rule_version} · 总耗时 ${data.elapsed_ms}ms · 解释 ${data.explain.latency_ms}ms（${source}）`;

  const explain = document.createElement("div");
  explain.className = "explain";
  explain.textContent = data.explain.text;                     // 用 textContent，避免后端文本被当成标签

  host.append(head, meta, explain);

  if (data.decision.reasons.length) {                          // 规则明细
    const rules = document.createElement("div");
    rules.className = "rules";
    data.decision.reasons.forEach((r) => {
      const line = document.createElement("div");
      line.className = "rule";
      const tag = document.createElement("b");
      tag.textContent = r.rule_id;
      line.append(tag, document.createTextNode(r.message));
      rules.appendChild(line);
    });
    host.appendChild(rules);
  }
  if (data.decision.requires_human) {                          // 人审提示
    const tip = document.createElement("div");
    tip.className = "meta";
    tip.textContent = `需人工处置：${data.decision.human_role || "值班岗"}`;
    host.appendChild(tip);
  }
}

// 日志
function pushLog(bizId, text) {
  const row = document.createElement("div");
  row.className = "row";
  const time = document.createElement("span");
  time.className = "t";
  time.textContent = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const name = document.createElement("span");
  name.className = "n";
  name.textContent = bizId;
  const body = document.createElement("span");
  body.textContent = text;
  row.append(time, name, body);
  $("#log").prepend(row);
}

// 统计
function updateStats(data) {
  const s = state.stats;
  if (data) {
    s.total += 1;
    s[data.decision.level] = (s[data.decision.level] || 0) + 1;
    s.sumMs += data.elapsed_ms;
    if (data.explain.source === "llm") s.llm += 1;
  }
  $("#k-total").textContent = s.total;
  $("#k-pass").textContent = s.pass || 0;
  $("#k-warn").textContent = s.hint || 0;
  $("#k-hold").textContent = s.hold || 0;
  $("#k-avg").textContent = s.total ? Math.round(s.sumMs / s.total) + "ms" : "0ms";
  $("#k-llm").textContent = s.llm;
}

// 顶部提示条
let toastTimer = 0;
function toast(text) {
  const el = $("#toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3600);
}

// 顶栏连接与模型状态
function setChip(dotId, txtId, kind, text) {
  $(dotId).className = "dot " + kind;
  $(txtId).textContent = text;
}

async function refreshHealth() {
  try {
    const health = await api("/demo/llm/health");              // 后端探测本机推理服务
    const provider = health.provider;
    if (provider === "fake") {
      setChip("#dot-llm", "#txt-llm", "warn", "规则模式（未接模型）");
    } else if (health.reachable && health.model_present) {
      setChip("#dot-llm", "#txt-llm", "ok", `${health.model} · ${health.latency_ms}ms`);
    } else if (health.reachable) {
      setChip("#dot-llm", "#txt-llm", "warn", `服务可达，模型未就绪`);
    } else {
      setChip("#dot-llm", "#txt-llm", "err", "模型不可达，已降级");
    }
  } catch (err) {
    setChip("#dot-llm", "#txt-llm", "err", "模型探测失败");
  }
}

/* ------------------------------------------------------------------ 启动 */

async function init() {
  try {
    const data = await api("/demo/scene");                     // 后端下发场景
    state.cases = data.cases || [];
    state.model = data.model || {};
    $("#wh-name").textContent = data.warehouse || "仿真仓";
    setChip("#dot-api", "#txt-api", "ok", "后端已连接");
    state.boxes = state.cases.map((item, index) => makeBox(item, index));   // 建箱子
    renderCases();
    updateStats(null);
    refreshHealth();
    if ((state.model || {}).provider !== "fake") {             // 接真实模型时后台预热，首次扫码不用等加载
      api("/demo/warmup", { method: "POST", body: {} }).catch(() => {});
    }
  } catch (err) {
    setChip("#dot-api", "#txt-api", "err", "后端未连接");
    toast(`场景加载失败：${err.message}`);
    console.error(err);
  }
}

// 渲染循环：补间推进 + 渲染
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = clock.getDelta();
  for (let i = tweens.length - 1; i >= 0; i -= 1) {            // 逆序便于删除
    const t = tweens[i];
    t.t += dt / t.duration;
    const k = Math.min(t.t, 1);
    const ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;   // 缓入缓出
    t.object3d.position.lerpVectors(t.from, t.to, ease);
    if (k >= 1) { tweens.splice(i, 1); t.onDone(); }            // 到点回调
  }
  controls.update();
  renderer.render(scene, camera);
}

// 点击拾取：射线打到箱子就扫码
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
renderer.domElement.addEventListener("pointerdown", (event) => {
  pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(event.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(state.boxes, true);
  if (!hits.length) return;
  let node = hits[0].object;
  while (node && !node.userData.item) node = node.parent;       // 向上找到箱子组
  if (node) scanCase(node);
});

window.addEventListener("resize", () => {                       // 自适应
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

$("#btn-run").addEventListener("click", runWave);
$("#btn-reset").addEventListener("click", resetScene);

// 暴露少量句柄，便于自动化截图与现场调视角；不参与业务逻辑
window.__demo = { state, camera, controls };

animate();                                                      // 先启动渲染
init();                                                         // 再拉数据
