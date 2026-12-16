// 三维仿真场景：后端下发样本与判定，前端只负责渲染与交互
// 依赖：three.min.js（r128 UMD）、OrbitControls.js，均为本地文件，离线可用

const KEY_TOKEN = "fde.token";                             // 与控制台共用的令牌键
const KEY_USER = "fde.user";                               // 与控制台共用的用户键
// 登录门禁：三维页直连后端接口，未登录直接回登录页，避免渲染出空场景
if (!localStorage.getItem(KEY_TOKEN)) {                    // 无令牌
  location.replace("./login.html");                        // 跳登录
  throw new Error("未登录，已跳转登录页");                   // 中止本脚本后续初始化
}
// 角色取自登录账号：令牌角色由服务端判定，这里只用于请求头兜底与按钮态
const USER = (() => {
  try { return JSON.parse(localStorage.getItem(KEY_USER) || "{}"); } catch (e) { return {}; }
})();
const ROLE = USER.role || "engineer";                      // 缺省按工程角色请求，服务端以令牌为准
// 三维页能力矩阵：与 /v1/demo 的服务端限制保持一致，只控制入口呈现
const CAN_SCAN = ["operator", "engineer", "admin"].includes(ROLE);       // 可运行波次/扫码
const CAN_DISPOSE = ["operator", "safety", "engineer", "admin"].includes(ROLE);   // 可登记处置
const ROLE_LABEL = { viewer: "只读参观", operator: "复核员", safety: "班组长", engineer: "工程师", admin: "管理员" }[ROLE] || ROLE;
const EMBED = new URLSearchParams(location.search).get("embed") === "1";   // 嵌入控制台时启用紧凑布局
let sceneReady = false;                                             // 样本与箱子是否已构建完成
const $ = (sel) => document.querySelector(sel);            // 选择器简写
const state = {                                            // 页面状态
  cases: [], boxes: [], model: null, running: false,       // 样本、箱子、模型信息、运行锁
  stats: { total: 0, pass: 0, hint: 0, hold: 0, llm: 0, sumMs: 0 },   // 统计
  scanned: {},                                             // biz_id -> 判定结果
  dock: { ok: 0, hold: 0, disposed: 0 },                   // 装车口 / 异常区 / 已处置区的落位计数
  held: 0, closed: 0,                                      // 挂起数与已闭环数，用于闭环率
  active: null,                                            // 当前待处置的箱子
  replay: { running: false, paused: false, abort: false }, // 回放状态
  camTween: null,                                          // 相机动画
};

/* ------------------------------------------------------------------ 接口层 */

// 统一请求：优先带登录令牌，解析 {ok,data,error}，把后端错误原文抛给界面
async function api(path, options = {}) {
  const headers = Object.assign({ "X-Role": ROLE }, options.headers || {});   // 角色走请求头兜底
  const token = localStorage.getItem(KEY_TOKEN);                            // 取登录令牌
  if (token) headers["Authorization"] = "Bearer " + token;                   // 有令牌则以令牌身份为准
  if (options.body) headers["Content-Type"] = "application/json";            // 有体才设类型
  const resp = await fetch("/v1" + path, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (resp.status === 401) {                                               // 会话过期
    localStorage.removeItem(KEY_TOKEN);                                    // 清令牌
    localStorage.removeItem(KEY_USER);                                     // 清用户
    location.replace("./login.html");                                      // 回登录页
    throw new Error("会话已过期，请重新登录");                                 // 中止当前动作
  }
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
const DISPOSED_X = -7.6;                                    // 已处置区（异常区左侧）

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
    { text: "已处置", x: DISPOSED_X, z: EXC_Z, y: 2.4, color: "#8fd6b4" },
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

  // 已处置区地面色带：与异常区并排，表示该票已经人工处理完毕
  const doneStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 2.6),
    new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.08 })
  );
  doneStrip.rotation.x = -Math.PI / 2;
  doneStrip.position.set(DISPOSED_X, 0.02, EXC_Z);
  scene.add(doneStrip);
}
buildZones();

/* ------------------------------------------------------------------ 箱子与动画 */

const BOX_SIZE = { w: 1.05, h: 0.95, d: 1.05 };             // 纸箱尺寸
const LEVEL_COLOR = { pass: 0x2ea043, hint: 0xd29922, hold: 0xf85149 };   // 判定配色
const DISPOSED_COLOR = 0x3d8b6a;                             // 已处置配色（偏灰的绿）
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

// 三类区域的落位坐标：各自错位摆放，避免多个箱子叠在一起
function dockPosition(slot) {
  const dx = DOCK_X + (slot % 2) * 1.45;                       // 两列
  const dz = LANE_Z + (Math.floor(slot / 2) % 2 === 0 ? -1.25 : 1.25);   // 两排
  return new THREE.Vector3(dx, -0.5, dz);                      // 落地
}
function holdPosition(slot) {
  return new THREE.Vector3(-1.8 + slot * 1.9, -0.5, EXC_Z);    // 异常区按列排开
}
function disposedPosition(slot) {
  const dx = DISPOSED_X - (slot % 2) * 1.3;                    // 已处置区两列
  const dz = EXC_Z + (Math.floor(slot / 2) % 2 === 0 ? -0.3 : 0.8);   // 两排
  return new THREE.Vector3(dx, -0.5, dz);
}

// 按判定等级把箱子送到对应区域
async function placeBox(box, level) {
  if (level === "hold") {                                      // 挂起 → 异常区，等人工
    const slot = state.dock.hold;
    state.dock.hold += 1;
    state.held += 1;
    await tweenTo(box, holdPosition(slot), 0.7);
  } else {                                                     // 放行/提示 → 装车口
    const slot = state.dock.ok;
    state.dock.ok += 1;
    await tweenTo(box, dockPosition(slot), 0.7);
  }
}

// 把一只箱子送到复核台 → 调后端 → 按结果分流
async function scanCase(box) {
  const item = box.userData.item;
  const bizId = item.biz_id;
  if (!CAN_SCAN) {                                             // 只读/班组长不能发起新判定
    toast(`${ROLE_LABEL}无扫码权限，可使用「回放最近波次」查看历史结果`);
    return null;
  }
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
  box.userData.level = level;                                  // 供点击时判断是否需要处置
  box.userData.data = data;                                    // 回看判定与解释
  paintBox(box, level);
  await placeBox(box, level);                                  // 按等级分流落位

  updateVerdict(data);                                         // 右侧判定卡
  const levelCn = { pass: "放行", hint: "提示核对", hold: "挂起待接手" }[level] || level;   // 日志中文化
  pushLog(bizId, `${levelCn} · ${data.explain.source === "llm" ? "模型转译" : "规则原话"} · ${data.elapsed_ms}ms`);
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
  state.dock = { ok: 0, hold: 0, disposed: 0 };                 // 落位计数复位
  state.held = 0;
  state.closed = 0;
  state.active = null;
  tweens.length = 0;
  state.boxes.forEach((box) => {
    box.position.copy(box.userData.home);
    box.rotation.y = 0;
    box.userData.level = "";                                    // 清掉判定，允许重新扫码
    box.userData.data = null;
    box.userData.disposed = false;
    if (box.userData.doneTag) { box.remove(box.userData.doneTag); box.userData.doneTag = null; }
    paintBox(box, "");
  });
  updateStats(null);
  document.querySelectorAll(".case").forEach((el) => { el.className = "case"; el.querySelector(".st").textContent = "待检"; });
  $("#verdict").replaceChildren(...verdictPlaceholder());
  $("#log").replaceChildren();
  $("#dispose").hidden = true;
  $("#k-replay").textContent = "0/0";
}

/* ------------------------------------------------------------------ 处置闭环 */

// 打开处置表单：只对已判定为挂起且尚未处置的票生效
function openDispose(box) {
  const data = box.userData.data;
  if (!CAN_DISPOSE) {                                          // 参观者只读
    toast("当前角色只能查看判定，不能登记处置");
    return;
  }
  if (!data || box.userData.level !== "hold" || box.userData.disposed) return;
  state.active = box;
  updateVerdict(data);                                                             // 判定卡切到待处置这票
  $("#d-target").textContent = `${data.biz_id} · ${data.sku} · 需 ${data.decision.human_role || "值班岗"} 处置`;
  $("#d-reason").value = ((data.decision.reasons || [])[0] || {}).message || "";   // 预填规则原话
  if (!$("#d-operator").value) $("#d-operator").value = "值班组长";                  // 演示默认接手人（岗位，不用真人姓名）
  $("#dispose").hidden = false;
  $("#d-operator").focus();
}

function closeDispose() {                                       // 关闭处置表单
  state.active = null;
  $("#dispose").hidden = true;
}

// 标记已处置：换色 + 加“已处置”标签 + 移到已处置区
async function markDisposed(box, disposition) {
  box.userData.disposed = true;
  const body = box.userData.body;
  body.material.color.setHex(DISPOSED_COLOR);                   // 用偏灰的绿表示已处理
  body.material.emissive = new THREE.Color(DISPOSED_COLOR);
  body.material.emissiveIntensity = 0.15;
  if (!box.userData.doneTag) {                                  // 只加一次标签
    const tag = makeTextSprite("已处置", { size: 32, color: "#9fe6b0", scale: 0.0085 });
    tag.position.set(0, 0.66 + BOX_SIZE.h + 0.62, 0);
    box.add(tag);
    box.userData.doneTag = tag;
  }
  const slot = state.dock.disposed;
  state.dock.disposed += 1;
  await tweenTo(box, disposedPosition(slot), 0.7);
  return disposition;
}

// 在判定卡上追加一条处置结果
function appendDisposedLine(disposition) {
  const tip = document.createElement("div");
  tip.className = "meta done";
  const action = { accept: "采纳提示", override: "覆盖放行", return: "退回拣选" }[disposition.action] || disposition.action;
  tip.textContent = `已处置 · ${action} · ${disposition.operator} · ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
  $("#verdict").appendChild(tip);
}

// 提交处置：走后端 /v1/demo/dispose，挂起单三要素由后端校验
async function submitDispose(event) {
  event.preventDefault();
  const box = state.active;
  if (!box) return;
  const data = box.userData.data;
  const body = {
    biz_id: data.biz_id,
    action: $("#d-action").value,
    operator: $("#d-operator").value.trim(),
    reason: $("#d-reason").value.trim(),
  };
  if (!body.operator || !body.reason) { toast("处置需填写接手人与原因"); return; }
  $("#btn-d-submit").disabled = true;
  try {
    const res = await api("/demo/dispose", { method: "POST", body });
    state.closed += 1;                                          // 闭环计数
    await markDisposed(box, res.disposition);
    pushLog(data.biz_id, `处置 ${body.action} · ${body.operator}`);
    markCaseRow(data.biz_id, "hold", "已处置");
    updateStats(null);
    updateVerdict(data);                                        // 判定卡切到被处置的这票
    appendDisposedLine(res.disposition);
    closeDispose();
    toast("已记录处置，闭环率已更新", "ok");
  } catch (err) {
    toast(`处置失败：${err.message}`);
  } finally {
    $("#btn-d-submit").disabled = false;
  }
}

/* ------------------------------------------------------------------ 波次回放 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitIfPaused() {                                 // 暂停时挂起，停止时立即返回
  while (state.replay.paused && !state.replay.abort) await sleep(120);
}

function setReplayUI(running, paused) {
  $("#btn-replay").textContent = running ? (paused ? "继续回放" : "暂停回放") : "回放最近波次";
  $("#btn-reset").textContent = running ? "停止回放" : "重置场景";
  $("#btn-run").disabled = running;
}

// 按事件流回放最近一票一轮：只重放已记录结果，不再调用判定与模型
async function replayWave() {
  if (state.replay.running) {                                   // 运行中点击 = 暂停/继续
    state.replay.paused = !state.replay.paused;
    setReplayUI(true, state.replay.paused);
    return;
  }
  if (state.running) return;
  let data;
  try {
    data = await api("/demo/events");                           // 后端按票汇总最近判定
  } catch (err) {
    toast(`回放数据读取失败：${err.message}`);
    return;
  }
  const items = (data.items || []).slice(-state.boxes.length);  // 最多回放一整轮
  if (!items.length) { toast("还没有可回放的判定，请先运行一次波次"); return; }
  resetScene();
  state.replay = { running: true, paused: false, abort: false };
  setReplayUI(true, false);
  for (let i = 0; i < items.length; i += 1) {
    if (state.replay.abort) break;
    await waitIfPaused();
    if (state.replay.abort) break;
    const item = items[i];
    const box = state.boxes.find((b) => b.userData.item.biz_id === item.biz_id);
    if (!box) continue;
    $("#k-replay").textContent = `${i + 1}/${items.length}`;
    await tweenTo(box, new THREE.Vector3(CHECK_X, 0, LANE_Z), 0.7);   // 过复核台
    paintBox(box, item.level);                                  // 按历史结果上色
    box.userData.level = item.level;
    markCaseRow(item.biz_id, item.level, `回放 ${item.level}`);
    pushLog(item.biz_id, `回放 ${String(item.level).toUpperCase()} · ${String(item.at).slice(11, 19)}`);
    await placeBox(box, item.level);
    state.stats.total += 1;                                     // 回放同样计数，让统计与画面一致
    state.stats[item.level] = (state.stats[item.level] || 0) + 1;
    if (item.disposition) {
      state.closed += 1;
      await markDisposed(box, item.disposition);                // 历史已处置的票一并还原
      markCaseRow(item.biz_id, "hold", "已处置");
    }
    updateStats(null);
    $("#k-avg").textContent = "—";                              // 历史事件没有耗时，不冒充本轮耗时
    await sleep(320);
  }
  const aborted = state.replay.abort;
  state.replay = { running: false, paused: false, abort: false };
  setReplayUI(false, false);
  if (!aborted) toast("回放结束");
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
      if (!CAN_SCAN) {                                          // 无扫码权限时只展示说明
        toast(`${ROLE_LABEL}仅可查看；历史波次请点「回放最近波次」`);
        return;
      }
      if (box) scanCase(box);
    });
    host.appendChild(row);
  });
}

// 标记列表行状态
function markCaseRow(bizId, level, text) {
  const row = document.querySelector(`.case[data-biz="${bizId}"]`);
  if (!row) return;
  row.classList.add("done-" + (level === "pass" ? "ok" : level === "hint" ? "warn" : "danger"));
  row.querySelector(".st").textContent = text || { pass: "放行", hint: "提示", hold: "挂起" }[level] || level;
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
  badge.textContent = { pass: "可继续装车", hint: "核对后继续", hold: "挂起待接手" }[level] || level;
  const title = document.createElement("span");
  title.textContent = `${data.biz_id} · ${data.sku}`;
  head.append(badge, title);

  const meta = document.createElement("div");
  meta.className = "meta";
  const source = { llm: "模型解释", rules: "规则文案", fallback: "降级为规则" }[data.explain.source] || data.explain.source;
  meta.textContent = `依据 ${data.decision.rule_version} · 本票 ${data.elapsed_ms}ms · ${source}${data.decision.data_asof ? " · 数据截止 " + data.decision.data_asof : ""}`;

  const explain = document.createElement("div");
  explain.className = "explain" + (data.explain.source === "fallback" ? " fallback"
    : data.explain.source === "rules" ? " rules" : "");         // 降级与规则模式在视觉上区分开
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
    tip.textContent = `需人工处置：${data.decision.human_role || "值班岗"} · 点击异常区红箱登记处置`;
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
  $("#k-closed").textContent = state.closed;                    // 已处置票数
  $("#k-rate").textContent = state.held ? Math.round((state.closed / state.held) * 100) + "%" : "—";   // 闭环率
}

// 顶部提示条：kind="ok" 时用绿色成功样式，否则按告警样式显示
let toastTimer = 0;
function toast(text, kind = "") {
  const el = $("#toast");
  el.textContent = text;
  el.classList.toggle("ok", kind === "ok");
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
      setChip("#dot-llm", "#txt-llm", "warn", "规则判定（未接大模型）");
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

// 按角色显示三维页操作：参观者只读，班组长可回放与处置但不能发起新判定
function applyRoleControls() {
  if (EMBED) document.body.classList.add("embed-mode");        // 嵌入态：保留场景与回放，隐藏独立页冗余元素
  $("#btn-run").hidden = EMBED || !CAN_SCAN;                    // 嵌入态不直接发起新判定，只回放已有事件
  $("#dispose").hidden = true;                                 // 初始不显示处置表单
  if (!CAN_DISPOSE) {
    $("#btn-d-submit").hidden = true;                          // 参观者不能提交处置
    $("#btn-d-cancel").hidden = true;
  }
  const hint = document.querySelector(".replay-hint");          // 左下提示行
  if (hint) {
    hint.innerHTML = "当前身份：<b>" + ROLE_LABEL + "</b> · " +
      (CAN_SCAN ? "可扫码与运行波次" : "仅查看与回放历史波次") +
      (CAN_DISPOSE ? " · 可登记处置" : " · 不可处置") +
      " · 回放进度 <b id=\"k-replay\">0/0</b>";                // 保留回放进度节点
  }
}

async function init() {
  try {
    const data = await api("/demo/scene");                     // 后端下发场景
    state.cases = data.cases || [];
    state.model = data.model || {};
    $("#wh-name").textContent = data.warehouse || "仿真仓";
    setChip("#dot-api", "#txt-api", "ok", "业务数据已连接");
    state.boxes = state.cases.map((item, index) => makeBox(item, index));   // 建箱子
    renderCases();
    updateStats(null);
    refreshHealth();
    if (CAN_SCAN && (state.model || {}).provider !== "fake") {  // 只有会发起扫码的角色才预热模型
      api("/demo/warmup", { method: "POST", body: {} }).catch(() => {});
    }
    applyRoleControls();                                        // 按角色裁剪按钮与提示
    sceneReady = true;                                          // 此时才允许外层触发回放
    if (EMBED && window.parent !== window) window.parent.postMessage({ type: "fde:ready" }, location.origin);
  } catch (err) {
    setChip("#dot-api", "#txt-api", "err", "后端未连接");
    toast(`场景加载失败：${err.message}`);
    console.error(err);
  }
}

/* ------------------------------------------------------------------ 视角预设 */

const VIEWS = {                                               // 四个常用机位，键盘 1–4 对应
  all: { pos: [12, 13.5, 19], target: [-1.5, 0.7, 0] },       // 全景
  top: { pos: [0, 26, 0.01], target: [0, 0, 0] },             // 俯视
  line: { pos: [-1.5, 6.2, 15.5], target: [-1.5, 0.9, 0] },   // 产线平视
  check: { pos: [5.2, 4.6, 7.2], target: [0.4, 1.0, -1.6] },  // 复核台特写
};

function setView(name) {                                      // 平滑切换机位
  const cfg = VIEWS[name];
  if (!cfg) return;
  state.camTween = {                                          // 交给渲染循环插值
    fromPos: camera.position.clone(), toPos: new THREE.Vector3(...cfg.pos),
    fromTarget: controls.target.clone(), toTarget: new THREE.Vector3(...cfg.target),
    t: 0, duration: 0.7,
  };
  document.querySelectorAll(".views button").forEach((btn) => {
    btn.classList.toggle("on", btn.dataset.view === name);
  });
}

function togglePanels() {                                     // 隐藏/显示两侧面板，便于看全场景
  const hidden = document.body.classList.toggle("hide-panels");
  $("#btn-panels").textContent = hidden ? "显示面板" : "隐藏面板";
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
  if (state.camTween) {                                        // 机位切换同样走缓动
    const c = state.camTween;
    c.t += dt / c.duration;
    const k = Math.min(c.t, 1);
    const ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    camera.position.lerpVectors(c.fromPos, c.toPos, ease);
    controls.target.lerpVectors(c.fromTarget, c.toTarget, ease);
    if (k >= 1) state.camTween = null;
  }
  controls.update();
  renderer.render(scene, camera);
}

// 点击拾取：未判定的箱子扫码；已挂起的箱子打开处置表单；已判定的回看判定卡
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
  if (!node) return;
  if (node.userData.level === "hold" && !node.userData.disposed) {
    openDispose(node);                                          // 挂起票 → 登记处置
    return;
  }
  if (node.userData.data) {                                     // 已判定 → 回看判定卡
    updateVerdict(node.userData.data);
    return;
  }
  scanCase(node);
});

window.addEventListener("resize", () => {                       // 自适应
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// 停止回放：中断循环并复位场景
function stopReplay() {
  state.replay.abort = true;
  state.replay.paused = false;
  resetScene();
  state.replay = { running: false, paused: false, abort: false };
  setReplayUI(false, false);
}

$("#btn-run").addEventListener("click", runWave);
$("#btn-replay").addEventListener("click", replayWave);
$("#btn-reset").addEventListener("click", () => {
  if (state.replay.running) { stopReplay(); toast("已停止回放"); return; }
  resetScene();
});
$("#dispose").addEventListener("submit", submitDispose);
$("#btn-d-cancel").addEventListener("click", closeDispose);
$("#btn-panels").addEventListener("click", togglePanels);
document.querySelectorAll(".views button").forEach((btn) => {
  btn.addEventListener("click", () => setView(btn.dataset.view));
});
window.addEventListener("keydown", (event) => {
  const tag = (event.target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;   // 输入时不抢快捷键
  const map = { 1: "all", 2: "top", 3: "line", 4: "check" };
  if (map[event.key]) setView(map[event.key]);
  if (event.key === "h" || event.key === "H") togglePanels();
  if (event.key === "Escape") closeDispose();
});

// 暴露少量句柄，便于自动化截图与现场调视角；不参与业务逻辑
window.addEventListener("message", (event) => {                        // 控制台孪生卡只发握手/回放指令
  if (event.origin !== location.origin) return;
  if (event.data?.type === "fde:ping" && EMBED && sceneReady && window.parent !== window) {
    window.parent.postMessage({ type: "fde:ready" }, location.origin);   // 响应外层主动握手
  }
  if (event.data?.type === "fde:replay-wave") replayWave();              // 只读事件回放，不发起新扫码
});

window.__demo = { state, camera, controls, setView, replayWave, openDispose,
                  replay: replayWave, reset: resetScene, embedded: EMBED };   // 供控制台孪生卡调用
animate();                                                      // 先启动渲染
init();                                                         // 再拉数据
