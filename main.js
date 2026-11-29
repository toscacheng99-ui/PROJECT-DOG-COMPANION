import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const STORAGE_KEY_CONFIG = 'dog_companion_config_v3';
const STORAGE_KEY_BG = 'dog_companion_bg_v1';

let defaultConfig = null;
let currentConfig = null;
let os1000Thoughts = [];
let idleShuffleQueue = [];

// Shader uniforms for procedural animation (works on unrigged Meshy GLB)
const animUniforms = {
  uTime: { value: 0 },
  uPantIntensity: { value: 1.0 },
  uHeadYaw: { value: 0 },     // 左右轉頭 (rad)
  uHeadPitch: { value: 0 },   // 低頭／抬頭 (rad, 正值向下)
  uHeadRoll: { value: 0 },    // 微歪頭 (rad)
  uLieFactor: { value: 0 },   // 0 = 坐正, 1 = 前伏趴下休息
  uWiggle: { value: 0 },      // 開心左右搖擺強度
  uTailWagAmp: { value: 0.08 }, // 尾巴擺動幅度
  uTailWagSpeed: { value: 2.5 }, // 尾巴擺動速度
  uMinY: { value: 0 },
  uMaxY: { value: 1 },
  uChestCenterZ: { value: 0 }
};

// 轉頭與互動動作狀態機
const headState = {
  targetYaw: 0,
  targetPitch: 0,
  targetRoll: 0,
  nextSwitchTime: 2.0,
  focusUntil: 0
};

const actionState = {
  elapsed: 0,
  isLying: false,
  spinStart: -1,
  spinDuration: 1.15,
  sniffUntil: 0,
  wiggleUntil: 0,
  happyTailUntil: 0,
  dogModel: null,
  baseModelY: 0
};

// 建立霧面黑色細毛（短毛質感）共用的 GLSL 雜訊函式
const FUR_NOISE_GLSL = `
  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float valueNoise3D(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(
        mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x),
        f.y
      ),
      mix(
        mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x),
        f.y
      ),
      f.z
    );
  }

  float sampleFineFur(vec3 worldPos) {
    // 沿身體上下與前後方向拉長一點，模擬真實拉不拉多短細毛流向
    float coarse = valueNoise3D(worldPos * vec3(170.0, 85.0, 170.0));
    float micro = valueNoise3D(worldPos * vec3(380.0, 210.0, 380.0));
    return (coarse * 0.55 + micro * 0.45) - 0.5;
  }
`;

// 建立自然長度的拉不拉多水獺尾（從臀部後方沿地面延伸並微彎向側面）
function createLongLabradorTailGeometry() {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.0, 0.075, -0.50),
    new THREE.Vector3(0.0, 0.055, -0.65),
    new THREE.Vector3(-0.16, 0.048, -0.74),
    new THREE.Vector3(-0.42, 0.044, -0.68),
    new THREE.Vector3(-0.64, 0.043, -0.50),
    new THREE.Vector3(-0.78, 0.048, -0.28)
  ]);

  const tubularSegments = 32;
  const radialSegments = 16;
  const frames = curve.computeFrenetFrames(tubularSegments, false);

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    const center = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    // 水獺尾輪廓：根部厚實，往尾端平滑變細並在末端收圓
    let radius = 0.066 * (1.0 - 0.68 * Math.pow(t, 1.1));
    if (t > 0.92) {
      const capT = (t - 0.92) / 0.08;
      radius *= Math.sqrt(Math.max(0.0, 1.0 - capT * capT * 0.85));
    }
    radius = Math.max(radius, 0.005);

    for (let j = 0; j <= radialSegments; j++) {
      const v = j / radialSegments;
      const theta = v * Math.PI * 2;
      const sin = Math.sin(theta);
      const cos = -Math.cos(theta);

      const nx = cos * N.x + sin * B.x;
      const ny = cos * N.y + sin * B.y;
      const nz = cos * N.z + sin * B.z;

      positions.push(
        center.x + radius * nx,
        Math.max(0.004, center.y + radius * ny),
        center.z + radius * nz
      );
      normals.push(nx, ny, nz);
      uvs.push(v, t);
    }
  }

  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = (radialSegments + 1) * i + j;
      const b = (radialSegments + 1) * (i + 1) + j;
      const c = (radialSegments + 1) * (i + 1) + (j + 1);
      const d = (radialSegments + 1) * i + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const DEFAULT_BG_PATH = './images/bg-livingroom.jpg';

const BG_SCENE_OS = {
  './images/bg-livingroom.jpg': '（看著熟悉的米色沙發和木地板）回到客廳最放鬆了，想靠在主人腳邊～',
  './images/bg-balcony.jpg': '（吸吸鼻子）陽台陽光好暖和，花盆旁邊的空氣好舒服喔！',
  './images/bg-greenhouse.jpg': '（歪著頭看漂亮的蘭花）花房裡香香的，好適合跟主人一起慢慢逛！',
  './images/bg-walkway.jpg': '（耳朵豎起來、眼睛發亮）這條散步道……是要帶我出去玩了嗎！？',
  'dark': '（靜靜待在主人身邊，哈啊哈啊地喘氣陪伴中～）'
};

// 初始化背景圖片與環境選擇面板
function initBackground() {
  const bgLayer = document.getElementById('bg-layer');
  const popover = document.getElementById('bg-popover');
  const btnPicker = document.getElementById('btn-bg-picker');
  const optionButtons = document.querySelectorAll('.bg-option[data-bg]');

  function applyBackground(value, { save = true, notify = false } = {}) {
    if (value === 'dark') {
      bgLayer.style.backgroundImage = 'radial-gradient(circle at 50% 45%, #3b4252 0%, #181b22 100%)';
    } else {
      bgLayer.style.backgroundImage = `url(${value})`;
    }
    optionButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.bg === value);
    });
    if (save) {
      try {
        localStorage.setItem(STORAGE_KEY_BG, value);
      } catch (err) {
        console.warn('背景圖片太大無法永久快取，僅套用本次瀏覽：', err);
      }
    }
    if (notify && BG_SCENE_OS[value] && currentConfig) {
      showOsBubble(BG_SCENE_OS[value]);
    }
  }

  const savedBg = localStorage.getItem(STORAGE_KEY_BG);
  applyBackground(savedBg || DEFAULT_BG_PATH, { save: false, notify: false });

  btnPicker.addEventListener('click', (e) => {
    e.stopPropagation();
    popover.classList.toggle('hidden');
  });

  document.addEventListener('click', (e) => {
    if (!popover.classList.contains('hidden') && !e.target.closest('.bg-picker-wrap')) {
      popover.classList.add('hidden');
    }
  });

  optionButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      applyBackground(btn.dataset.bg, { save: true, notify: true });
      popover.classList.add('hidden');
    });
  });

  document.getElementById('bg-upload').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        // 壓縮大圖以確保能存進 localStorage
        const canvas = document.createElement('canvas');
        const maxDim = 1600;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        applyBackground(dataUrl, { save: true, notify: false });
        popover.classList.add('hidden');
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// 載入與渲染設定及 1000 條 FILA 內心 OS 庫
async function initConfig() {
  const [cfgRes, osRes] = await Promise.all([
    fetch('./config.json'),
    fetch('./os-1000.json').catch(() => null)
  ]);
  defaultConfig = await cfgRes.json();
  if (osRes && osRes.ok) {
    try {
      const loaded = await osRes.json();
      if (Array.isArray(loaded)) os1000Thoughts = loaded;
    } catch (err) {
      console.warn('載入 os-1000.json 失敗，改用預設台詞庫：', err);
    }
  }
  const saved = localStorage.getItem(STORAGE_KEY_CONFIG);
  currentConfig = saved ? JSON.parse(saved) : structuredClone(defaultConfig);
  syncUIToConfig();
}

function syncUIToConfig() {
  const p = currentConfig.dogProfile;
  document.getElementById('display-dog-name').textContent = p.name;
  document.getElementById('os-speaker-name').textContent = p.name;

  document.getElementById('set-name').value = p.name;
  document.getElementById('set-owner').value = p.ownerCallName;
  document.getElementById('set-personality').value = p.personalityTraits;
  document.getElementById('set-backstory').value = p.backgroundStory || '';
  document.getElementById('set-food').value = p.favoriteFood;
  document.getElementById('set-meal').value = p.nextMealTime;
  document.getElementById('set-activity').value = p.favoriteActivity;
  document.getElementById('set-idle-os').value = currentConfig.idleOsThoughts.join('\n');
  document.getElementById('set-react-os').value = currentConfig.userMessageReactionOs.join('\n');
}

// 動態組裝符合設定欄位的 OS 台詞
function buildDynamicOsPool(isReaction = false) {
  const p = currentConfig.dogProfile;
  const baseList = isReaction
    ? [...currentConfig.userMessageReactionOs]
    : [...currentConfig.idleOsThoughts, ...os1000Thoughts];

  // 依據使用者輸入的個性欄位動態生成專屬 OS 句型混入台詞庫
  const generated = isReaction
    ? [
        `（耳朵豎起來看著${p.ownerCallName}）${p.ownerCallName}說的話裡，有包含「${p.favoriteFood.split('、')[0]}」嗎？`,
        `（尾巴在身後輕輕掃地，想靠在${p.ownerCallName}身上）只要能陪著${p.ownerCallName}就超棒的！`
      ]
    : [
        `（吸吸鼻子）好想吃${p.favoriteFood}喔……不知道${p.ownerCallName}什麼時候會拿出來？`,
        `腦袋裡全都是「${p.nextMealTime}」……現在應該已經算快到了吧？`,
        `好想${p.favoriteActivity}喔！（轉頭偷看${p.ownerCallName}）`,
        `（呼哧呼哧吐氣）${p.personalityTraits.split('、')[0]}就是我的日常寫照～`
      ];

  return [...baseList, ...generated].filter(Boolean);
}

// 洗牌袋隨機抽取（確保 1000+ 條不重複輪播完才重新洗牌）
function pickNextIdleOs() {
  if (idleShuffleQueue.length === 0) {
    idleShuffleQueue = buildDynamicOsPool(false);
    for (let i = idleShuffleQueue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [idleShuffleQueue[i], idleShuffleQueue[j]] = [idleShuffleQueue[j], idleShuffleQueue[i]];
    }
  }
  return idleShuffleQueue.pop();
}

function showOsBubble(text) {
  const bubble = document.getElementById('os-bubble');
  const textEl = document.getElementById('os-text');
  const p = currentConfig.dogProfile;
  // 替換變數名稱
  const formatted = text.replaceAll('主人', p.ownerCallName || '主人');
  textEl.textContent = formatted;
  bubble.classList.remove('pop');
  void bubble.offsetWidth;
  bubble.classList.add('pop');
}

let osTimer = null;
function scheduleNextIdleOs() {
  clearTimeout(osTimer);
  const min = (currentConfig.osIntervalsSeconds?.min || 8) * 1000;
  const max = (currentConfig.osIntervalsSeconds?.max || 16) * 1000;
  const delay = min + Math.random() * (max - min);
  osTimer = setTimeout(() => {
    showOsBubble(pickNextIdleOs());
    scheduleNextIdleOs();
  }, delay);
}

function triggerDogAction(action) {
  const p = currentConfig.dogProfile;
  const favFood = (p.favoriteFood || '零食').split('、')[0];
  const owner = p.ownerCallName || '主人';
  const t = actionState.elapsed;

  if (action === 'spin') {
    actionState.spinStart = t;
    actionState.happyTailUntil = t + 2.5;
    headState.targetYaw = 0;
    headState.targetRoll = 0.08;
    headState.focusUntil = t + 1.5;
    const msgs = [
      `（開心地原地轉了一圈）準備好了！${owner}要帶我出去玩了嗎？`,
      `（轉圈圈＋搖搖身體）只要想到${favFood}，我就電力滿滿！`
    ];
    showOsBubble(msgs[Math.floor(Math.random() * msgs.length)]);
  } else if (action === 'lie') {
    actionState.isLying = !actionState.isLying;
    const btn = document.getElementById('btn-lie-toggle');
    if (btn) {
      btn.classList.toggle('active', actionState.isLying);
      btn.textContent = actionState.isLying ? '🪑 坐好' : '🛌 趴下';
    }
    if (actionState.isLying) {
      showOsBubble(`（把胸口壓低靠在前腳上趴好）先趴著休息一下，等${owner}叫我或開飯～`);
    } else {
      actionState.happyTailUntil = t + 1.8;
      showOsBubble(`（精神抖擻地坐正）坐好囉！這樣是不是可以吃${favFood}了？`);
    }
  } else if (action === 'sniff') {
    actionState.sniffUntil = t + 3.4;
    actionState.happyTailUntil = t + 3.4;
    headState.focusUntil = t + 3.6;
    const msgs = [
      `（把鼻子壓低左右聞聞）這附近是不是藏了${favFood}的味道！？`,
      `（吸吸鼻子到處嗅探）嗯……聞到${owner}的味道，還有點心的香味！`
    ];
    showOsBubble(msgs[Math.floor(Math.random() * msgs.length)]);
  } else if (action === 'wiggle') {
    actionState.wiggleUntil = t + 3.2;
    actionState.happyTailUntil = t + 3.6;
    headState.targetYaw = 0;
    headState.targetRoll = (Math.random() > 0.5 ? 1 : -1) * 0.14;
    headState.focusUntil = t + 3.4;
    const msgs = [
      `（整隻狗開心地左右搖晃靠過來）${owner}摸摸我！我最喜歡貼在${owner}身邊了～`,
      `（興奮吐氣哈啊哈啊）只要待在${owner}旁邊，全身都要晃起來啦！`
    ];
    showOsBubble(msgs[Math.floor(Math.random() * msgs.length)]);
  }
  scheduleNextIdleOs();
}

// 對話框與設定面板事件
function initUIEvents() {
  document.querySelectorAll('.action-btn[data-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      triggerDogAction(btn.dataset.action);
    });
  });

  const drawer = document.getElementById('settings-drawer');
  document.getElementById('btn-open-settings').addEventListener('click', () => drawer.classList.remove('hidden'));
  document.getElementById('btn-close-settings').addEventListener('click', () => drawer.classList.add('hidden'));

  document.getElementById('btn-save-settings').addEventListener('click', () => {
    currentConfig.dogProfile.name = document.getElementById('set-name').value.trim() || 'FILA';
    currentConfig.dogProfile.ownerCallName = document.getElementById('set-owner').value.trim() || '主人';
    currentConfig.dogProfile.personalityTraits = document.getElementById('set-personality').value.trim();
    currentConfig.dogProfile.backgroundStory = document.getElementById('set-backstory').value.trim();
    currentConfig.dogProfile.favoriteFood = document.getElementById('set-food').value.trim();
    currentConfig.dogProfile.nextMealTime = document.getElementById('set-meal').value.trim();
    currentConfig.dogProfile.favoriteActivity = document.getElementById('set-activity').value.trim();
    currentConfig.idleOsThoughts = document.getElementById('set-idle-os').value.split('\n').map(s => s.trim()).filter(Boolean);
    currentConfig.userMessageReactionOs = document.getElementById('set-react-os').value.split('\n').map(s => s.trim()).filter(Boolean);

    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(currentConfig));
    idleShuffleQueue = [];
    syncUIToConfig();
    drawer.classList.add('hidden');
    showOsBubble(`（開心地吐氣）${currentConfig.dogProfile.name}的新設定記住囉！`);
  });

  document.getElementById('btn-reset-config').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEY_CONFIG);
    currentConfig = structuredClone(defaultConfig);
    idleShuffleQueue = [];
    syncUIToConfig();
  });

  // 純打字發送（不呼叫 API，狗狗只會專心看並跳無聲 OS）
  document.getElementById('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('chat-input');
    const msg = input.value.trim();
    if (!msg) return;
    input.value = '';

    // 1. 顯示使用者氣泡並自動淡出
    const container = document.getElementById('user-bubble-container');
    const b = document.createElement('div');
    b.className = 'user-msg-bubble';
    b.textContent = msg;
    container.appendChild(b);
    setTimeout(() => { b.style.opacity = '0'; }, 4500);
    setTimeout(() => { b.remove(); }, 5200);

    // 2. 狗狗立刻轉正看向鏡頭並微歪頭（專心聽）+ 開心搖尾巴
    headState.targetYaw = 0;
    headState.targetRoll = (Math.random() > 0.5 ? 1 : -1) * 0.14; // 約 8 度好奇歪頭
    headState.focusUntil = actionState.elapsed + 4.5;
    actionState.happyTailUntil = actionState.elapsed + 3.5;

    // 3. 跳出一句無聲的反應 OS
    const pool = buildDynamicOsPool(true);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    showOsBubble(pick);
    scheduleNextIdleOs();
  });
}

// 初始化 Three.js 場景與無骨骼程式微動
function initThree() {
  const canvas = document.getElementById('dog-canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.16;
  pmremGenerator.dispose();

  const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 1.32, 3.6);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 1.6;
  controls.maxDistance = 5.5;
  controls.target.set(-0.08, 0.94, 0);

  // 針對霧面黑拉不拉多毛髮的柔和打光（避免塑膠反光，保留立體輪廓）
  const hemiLight = new THREE.HemisphereLight(0xfff5e6, 0x282d38, 1.35);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfffaf0, 1.15);
  keyLight.position.set(2.5, 4, 3);
  scene.add(keyLight);

  // 柔和輪廓光（勾勒黑毛耳朵與身體邊緣，不過曝反光）
  const rimLight = new THREE.DirectionalLight(0xcbd5e1, 0.8);
  rimLight.position.set(-2.5, 3.2, -2.5);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight(0xfde68a, 0.45);
  fillLight.position.set(-2, 1, 2.5);
  scene.add(fillLight);

  // 載入黑拉不拉多 GLB（支援 Draco 壓縮）
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('./draco/gltf/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);
  loader.load(
    './models/dog.glb',
    (gltf) => {
      const model = gltf.scene;

      // 自動縮放與置中，讓腳掌穩穩貼在 Y = 0
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);
      const scale = 1.55 / maxDim;
      model.scale.setScalar(scale);
      model.updateMatrixWorld(true);

      const scaledBox = new THREE.Box3().setFromObject(model);
      const center = scaledBox.getCenter(new THREE.Vector3());
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y -= scaledBox.min.y;
      model.updateMatrixWorld(true);

      const finalBox = new THREE.Box3().setFromObject(model);
      animUniforms.uMinY.value = finalBox.min.y;
      animUniforms.uMaxY.value = finalBox.max.y;
      animUniforms.uChestCenterZ.value = (finalBox.min.z + finalBox.max.z) * 0.5;

      // 注入自訂 Shader：
      // 1) 霧面黑色細毛微粒與去反光處理（保留粉紅舌頭與眼睛自然質感）
      // 2) 世界座標「胸腔不規則哈哈哈喘氣」與「頸部平滑左右轉頭/歪頭」
      model.traverse((child) => {
        if (child.isMesh && child.material) {
          // 關閉金屬度並拉高粗糙度，消除塑膠/油亮反光
          child.material.metalness = 0.0;
          child.material.roughness = 0.96;
          child.material.envMapIntensity = 0.14;
          if (child.material.normalScale) {
            child.material.normalScale.set(0.32, 0.32);
          }

          const toWorld = child.matrixWorld.clone();
          const toLocal = toWorld.clone().invert();

          child.material.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = animUniforms.uTime;
            shader.uniforms.uPantIntensity = animUniforms.uPantIntensity;
            shader.uniforms.uHeadYaw = animUniforms.uHeadYaw;
            shader.uniforms.uHeadPitch = animUniforms.uHeadPitch;
            shader.uniforms.uHeadRoll = animUniforms.uHeadRoll;
            shader.uniforms.uLieFactor = animUniforms.uLieFactor;
            shader.uniforms.uWiggle = animUniforms.uWiggle;
            shader.uniforms.uMinY = animUniforms.uMinY;
            shader.uniforms.uMaxY = animUniforms.uMaxY;
            shader.uniforms.uToWorld = { value: toWorld };
            shader.uniforms.uToLocal = { value: toLocal };

            shader.vertexShader = `
              uniform float uTime;
              uniform float uPantIntensity;
              uniform float uHeadYaw;
              uniform float uHeadPitch;
              uniform float uHeadRoll;
              uniform float uLieFactor;
              uniform float uWiggle;
              uniform float uMinY;
              uniform float uMaxY;
              uniform mat4 uToWorld;
              uniform mat4 uToLocal;
              varying vec3 vFurWorldPos;
            ` + shader.vertexShader;

            shader.vertexShader = shader.vertexShader.replace(
              '#include <begin_vertex>',
              `
              #include <begin_vertex>
              vec3 worldPos = (uToWorld * vec4(transformed, 1.0)).xyz;
              vFurWorldPos = worldPos;
              float hNorm = clamp((worldPos.y - uMinY) / max(uMaxY - uMinY, 0.001), 0.0, 1.0);

              // 1. 溫和自然的雙頻率喘氣呼吸（和緩喘氣節奏＋平順換氣起伏）
              float fastPant = sin(uTime * 9.5) * 0.55 + sin(uTime * 4.8) * 0.25;
              float slowBreath = sin(uTime * 1.6) * 0.45 + sin(uTime * 0.7) * 0.25;
              float breathWave = (fastPant * (0.7 + 0.3 * sin(uTime * 1.1)) + slowBreath) * uPantIntensity;

              // 權重集中在胸腹與肩膀 (hNorm 0.25 ~ 0.78)，腳掌底部 (hNorm < 0.12) 保持貼地不動
              float chestWeight = smoothstep(0.12, 0.45, hNorm) * (1.0 - smoothstep(0.68, 0.92, hNorm));
              float upperLiftWeight = smoothstep(0.10, 0.85, hNorm);

              worldPos.xz *= (1.0 + breathWave * 0.012 * chestWeight);
              worldPos.y += breathWave * 0.007 * upperLiftWeight;

              // 2. 開心撒嬌左右搖擺與微前傾
              if (uWiggle > 0.001) {
                float swayWeight = smoothstep(0.12, 0.78, hNorm);
                worldPos.x += sin(uTime * 11.5) * 0.045 * uWiggle * swayWeight;
                worldPos.z += 0.045 * uWiggle * swayWeight;
              }

              // 3. 近似伏低趴下休息（腳掌貼地不動，上半身順勢壓低微前傾）
              if (uLieFactor > 0.001) {
                float lieBodyWeight = smoothstep(0.08, 0.72, hNorm);
                float lieForwardWeight = smoothstep(0.16, 0.76, hNorm);
                worldPos.y = mix(worldPos.y, worldPos.y * 0.62, uLieFactor * 0.72 * lieBodyWeight);
                worldPos.z += 0.15 * uLieFactor * lieForwardWeight;
              }

              // 4. 頸部與頭部平滑低頭、左右轉頭與微歪頭 (hNorm > 0.56 逐漸過渡到頭部)
              float headWeight = smoothstep(0.56, 0.76, hNorm);
              if (headWeight > 0.001) {
                float neckY = mix(uMinY, uMaxY, 0.62) * (1.0 - 0.24 * uLieFactor);
                float neckZ = 0.05 + 0.11 * uLieFactor;
                vec3 pivot = vec3(0.0, neckY, neckZ);
                vec3 p = worldPos - pivot;

                // X 軸低頭/仰頭 (Pitch)
                float pitch = uHeadPitch * headWeight;
                float cp = cos(pitch);
                float sp = sin(pitch);
                p.yz = mat2(cp, -sp, sp, cp) * p.yz;

                // Z 軸歪頭 (Roll)
                float r = uHeadRoll * headWeight;
                float cr = cos(r);
                float sr = sin(r);
                p.xy = mat2(cr, -sr, sr, cr) * p.xy;

                // Y 軸左右轉頭 (Yaw)
                float yAng = uHeadYaw * headWeight;
                float cy = cos(yAng);
                float sy = sin(yAng);
                p.xz = mat2(cy, sy, -sy, cy) * p.xz;

                worldPos = p + pivot;
              }

              transformed = (uToLocal * vec4(worldPos, 1.0)).xyz;
              `
            );

            shader.fragmentShader = `
              varying vec3 vFurWorldPos;
              ${FUR_NOISE_GLSL}
            ` + shader.fragmentShader;

            shader.fragmentShader = shader.fragmentShader.replace(
              '#include <map_fragment>',
              `
              #include <map_fragment>
              float furGrain = sampleFineFur(vFurWorldPos);
              // 區分粉紅舌頭與毛髮，讓黑色短細毛呈霧面柔和質感
              float isTongue = smoothstep(0.06, 0.16, diffuseColor.r - max(diffuseColor.g, diffuseColor.b));
              float isBrightWhisker = smoothstep(0.14, 0.30, dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)));
              float furShade = 0.80 + furGrain * 0.24;
              diffuseColor.rgb *= mix(furShade, 1.0, max(isTongue, isBrightWhisker * 0.45));
              `
            );

            shader.fragmentShader = shader.fragmentShader.replace(
              '#include <roughnessmap_fragment>',
              `
              #include <roughnessmap_fragment>
              float isTongueR = smoothstep(0.06, 0.16, diffuseColor.r - max(diffuseColor.g, diffuseColor.b));
              float furRough = clamp(0.93 + sampleFineFur(vFurWorldPos) * 0.06, 0.88, 0.99);
              roughnessFactor = mix(furRough, 0.42, isTongueR);
              `
            );
          };
        }
      });

      // 建立長長的黑色細毛拉不拉多水獺尾（會隨心情自然擺動）
      const tailGeom = createLongLabradorTailGeometry();
      const tailMat = new THREE.MeshStandardMaterial({
        color: 0x16181d,
        roughness: 0.95,
        metalness: 0.0,
        envMapIntensity: 0.14
      });
      tailMat.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = animUniforms.uTime;
        shader.uniforms.uTailWagAmp = animUniforms.uTailWagAmp;
        shader.uniforms.uTailWagSpeed = animUniforms.uTailWagSpeed;
        shader.vertexShader = `
          uniform float uTime;
          uniform float uTailWagAmp;
          uniform float uTailWagSpeed;
          varying vec3 vTailWorldPos;
        ` + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          vTailWorldPos = transformed;
          float wagWeight = smoothstep(0.06, 0.95, uv.y);
          float wagAngle = sin(uTime * uTailWagSpeed - uv.y * 2.1) * uTailWagAmp * wagWeight;
          vec3 tailPivot = vec3(0.0, 0.075, -0.50);
          vec3 tp = transformed - tailPivot;
          float cw = cos(wagAngle);
          float sw = sin(wagAngle);
          tp.xz = mat2(cw, sw, -sw, cw) * tp.xz;
          tp.y += abs(sin(uTime * uTailWagSpeed)) * 0.018 * wagWeight * (uTailWagAmp / 0.25);
          transformed = tp + tailPivot;
          transformed.y = max(transformed.y, 0.004);
          `
        );
        shader.fragmentShader = `
          varying vec3 vTailWorldPos;
          ${FUR_NOISE_GLSL}
        ` + shader.fragmentShader;
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <color_fragment>',
          `
          #include <color_fragment>
          float tg = sampleFineFur(vTailWorldPos);
          diffuseColor.rgb *= (0.92 + tg * 0.28);
          `
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          `
          #include <roughnessmap_fragment>
          roughnessFactor = clamp(0.94 + sampleFineFur(vTailWorldPos) * 0.05, 0.89, 0.99);
          `
        );
      };
      const tailMesh = new THREE.Mesh(tailGeom, tailMat);

      const dogRoot = new THREE.Group();
      dogRoot.add(model);
      dogRoot.add(tailMesh);

      actionState.dogModel = dogRoot;
      actionState.baseModelY = dogRoot.position.y;
      scene.add(dogRoot);
      showOsBubble(`（搖晃著長尾巴，開心地哈啊哈啊吐氣）${currentConfig.dogProfile.ownerCallName}來陪我了！`);
    },
    undefined,
    (err) => {
      console.error('載入 dog.glb 失敗，請確認 public/models/dog.glb 存在：', err);
      showOsBubble('⚠️ 找不到 public/models/dog.glb，請將黑拉不拉多模型放入該資料夾！');
    }
  );

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  const clock = new THREE.Clock();
  function animate() {
    requestAnimationFrame(animate);
    const t = clock.getElapsedTime();
    actionState.elapsed = t;
    animUniforms.uTime.value = t;

    // 聞聞（低頭嗅探）與隨機轉頭排程
    if (t < actionState.sniffUntil) {
      headState.targetPitch = 0.28 + Math.sin(t * 14.0) * 0.06;
      headState.targetYaw = Math.sin(t * 4.5) * 0.26;
      headState.targetRoll = Math.sin(t * 3.0) * 0.05;
    } else {
      headState.targetPitch = actionState.isLying ? 0.14 : 0.0;
      if (t > headState.focusUntil && t > headState.nextSwitchTime) {
        const r = Math.random();
        if (r < 0.35) {
          // 左轉頭 (+12° ~ +24°)
          headState.targetYaw = (12 + Math.random() * 12) * (Math.PI / 180);
          headState.targetRoll = (Math.random() - 0.5) * 0.1;
        } else if (r < 0.70) {
          // 右轉頭 (-12° ~ -24°)
          headState.targetYaw = -(12 + Math.random() * 12) * (Math.PI / 180);
          headState.targetRoll = (Math.random() - 0.5) * 0.1;
        } else {
          // 看向正面 + 好奇微歪頭
          headState.targetYaw = (Math.random() - 0.5) * 0.08;
          headState.targetRoll = (Math.random() > 0.5 ? 1 : -1) * (0.06 + Math.random() * 0.07);
        }
        headState.nextSwitchTime = t + 2.8 + Math.random() * 3.8;
      }
    }

    // 轉一圈動畫（整體旋轉 + 輕微彈跳）
    if (actionState.dogModel && actionState.spinStart >= 0) {
      const p = (t - actionState.spinStart) / actionState.spinDuration;
      if (p >= 1) {
        actionState.spinStart = -1;
        actionState.dogModel.rotation.y = 0;
        actionState.dogModel.position.y = actionState.baseModelY;
      } else {
        const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
        actionState.dogModel.rotation.y = eased * Math.PI * 2;
        actionState.dogModel.position.y = actionState.baseModelY + Math.sin(p * Math.PI) * 0.065;
      }
    }

    // 撒嬌、趴下、喘氣與尾巴擺動頻率過渡
    const targetLie = actionState.isLying ? 1.0 : 0.0;
    const targetWiggle = t < actionState.wiggleUntil ? 1.0 : 0.0;
    const isExcited = t < actionState.wiggleUntil || actionState.spinStart >= 0 || t < actionState.happyTailUntil;
    const targetPant = (t < actionState.wiggleUntil || actionState.spinStart >= 0) ? 1.45 : (actionState.isLying ? 0.55 : 1.0);
    const targetTailAmp = isExcited ? 0.24 : (actionState.isLying ? 0.04 : 0.09);
    const targetTailSpeed = isExcited ? 8.5 : (actionState.isLying ? 1.6 : 2.6);

    // 平滑阻尼插值
    animUniforms.uHeadYaw.value = THREE.MathUtils.lerp(animUniforms.uHeadYaw.value, headState.targetYaw, 0.06);
    animUniforms.uHeadPitch.value = THREE.MathUtils.lerp(animUniforms.uHeadPitch.value, headState.targetPitch, 0.07);
    animUniforms.uHeadRoll.value = THREE.MathUtils.lerp(animUniforms.uHeadRoll.value, headState.targetRoll, 0.06);
    animUniforms.uLieFactor.value = THREE.MathUtils.lerp(animUniforms.uLieFactor.value, targetLie, 0.055);
    animUniforms.uWiggle.value = THREE.MathUtils.lerp(animUniforms.uWiggle.value, targetWiggle, 0.08);
    animUniforms.uPantIntensity.value = THREE.MathUtils.lerp(animUniforms.uPantIntensity.value, targetPant, 0.06);
    animUniforms.uTailWagAmp.value = THREE.MathUtils.lerp(animUniforms.uTailWagAmp.value, targetTailAmp, 0.06);
    animUniforms.uTailWagSpeed.value = THREE.MathUtils.lerp(animUniforms.uTailWagSpeed.value, targetTailSpeed, 0.06);

    controls.update();
    renderer.render(scene, camera);
  }
  animate();
}

(async () => {
  initBackground();
  await initConfig();
  initUIEvents();
  initThree();
  scheduleNextIdleOs();
})();
