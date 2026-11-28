import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const STORAGE_KEY_CONFIG = 'dog_companion_config_v1';
const STORAGE_KEY_BG = 'dog_companion_bg_v1';

let defaultConfig = null;
let currentConfig = null;

// Shader uniforms for procedural animation (works on unrigged Meshy GLB)
const animUniforms = {
  uTime: { value: 0 },
  uPantIntensity: { value: 1.0 },
  uHeadYaw: { value: 0 },   // 左右轉頭 (rad)
  uHeadRoll: { value: 0 },  // 微歪頭 (rad)
  uMinY: { value: 0 },
  uMaxY: { value: 1 },
  uChestCenterZ: { value: 0 }
};

// 轉頭與專心狀態機
const headState = {
  targetYaw: 0,
  targetRoll: 0,
  nextSwitchTime: 2.0,
  focusUntil: 0
};

// 初始化背景圖片
function initBackground() {
  const bgLayer = document.getElementById('bg-layer');
  const savedBg = localStorage.getItem(STORAGE_KEY_BG);
  if (savedBg) {
    bgLayer.style.backgroundImage = `url(${savedBg})`;
  } else {
    // 嘗試載入預設 ./images/bg.jpg，若不存在則保留 CSS 漸層背景
    const testImg = new Image();
    testImg.onload = () => {
      bgLayer.style.backgroundImage = `url(./images/bg.jpg)`;
    };
    testImg.src = './images/bg.jpg';
  }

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
        bgLayer.style.backgroundImage = `url(${dataUrl})`;
        try {
          localStorage.setItem(STORAGE_KEY_BG, dataUrl);
        } catch (err) {
          console.warn('背景圖片太大無法永久快取，僅套用本次瀏覽：', err);
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });

  document.getElementById('btn-reset-bg').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEY_BG);
    bgLayer.style.backgroundImage = 'radial-gradient(circle at 50% 45%, #3b4252 0%, #181b22 100%)';
    const testImg = new Image();
    testImg.onload = () => { bgLayer.style.backgroundImage = `url(./images/bg.jpg)`; };
    testImg.src = './images/bg.jpg';
  });
}

// 載入與渲染設定
async function initConfig() {
  const res = await fetch('./config.json');
  defaultConfig = await res.json();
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
    : [...currentConfig.idleOsThoughts];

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
    const pool = buildDynamicOsPool(false);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    showOsBubble(pick);
    scheduleNextIdleOs();
  }, delay);
}

// 對話框與設定面板事件
function initUIEvents() {
  const drawer = document.getElementById('settings-drawer');
  document.getElementById('btn-open-settings').addEventListener('click', () => drawer.classList.remove('hidden'));
  document.getElementById('btn-close-settings').addEventListener('click', () => drawer.classList.add('hidden'));

  document.getElementById('btn-save-settings').addEventListener('click', () => {
    currentConfig.dogProfile.name = document.getElementById('set-name').value.trim() || '黑糖';
    currentConfig.dogProfile.ownerCallName = document.getElementById('set-owner').value.trim() || '主人';
    currentConfig.dogProfile.personalityTraits = document.getElementById('set-personality').value.trim();
    currentConfig.dogProfile.favoriteFood = document.getElementById('set-food').value.trim();
    currentConfig.dogProfile.nextMealTime = document.getElementById('set-meal').value.trim();
    currentConfig.dogProfile.favoriteActivity = document.getElementById('set-activity').value.trim();
    currentConfig.idleOsThoughts = document.getElementById('set-idle-os').value.split('\n').map(s => s.trim()).filter(Boolean);
    currentConfig.userMessageReactionOs = document.getElementById('set-react-os').value.split('\n').map(s => s.trim()).filter(Boolean);

    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(currentConfig));
    syncUIToConfig();
    drawer.classList.add('hidden');
    showOsBubble(`（開心地吐氣）${currentConfig.dogProfile.name}的新設定記住囉！`);
  });

  document.getElementById('btn-reset-config').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEY_CONFIG);
    currentConfig = structuredClone(defaultConfig);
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

    // 2. 狗狗立刻轉正看向鏡頭並微歪頭（專心聽）
    headState.targetYaw = 0;
    headState.targetRoll = (Math.random() > 0.5 ? 1 : -1) * 0.14; // 約 8 度好奇歪頭
    headState.focusUntil = performance.now() * 0.001 + 4.5;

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
  renderer.toneMappingExposure = 1.25;

  const scene = new THREE.Scene();
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.75;
  pmremGenerator.dispose();

  const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 1.28, 3.45);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 1.6;
  controls.maxDistance = 5.5;
  controls.target.set(0, 0.98, 0);

  // 針對黑拉不拉多毛髮的專屬打光（避免黑成一團）
  const hemiLight = new THREE.HemisphereLight(0xfff5e6, 0x3b4252, 1.4);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
  keyLight.position.set(2.5, 4, 3);
  scene.add(keyLight);

  // 斜後方輪廓光（勾勒黑毛耳朵與身體邊緣）
  const rimLight = new THREE.DirectionalLight(0x93c5fd, 1.5);
  rimLight.position.set(-2.5, 3.2, -2.5);
  scene.add(rimLight);

  const fillLight = new THREE.DirectionalLight(0xfde68a, 0.6);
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

      // 注入自訂 Vertex Shader：於世界座標空間實現「胸腔不規則哈哈哈喘氣」與「頸部平滑左右轉頭/歪頭」
      model.traverse((child) => {
        if (child.isMesh && child.material) {
          // 稍微降低純黑材質的粗糙度以帶出毛髮光澤
          if (child.material.roughness !== undefined) {
            child.material.roughness = Math.min(child.material.roughness, 0.72);
          }

          const toWorld = child.matrixWorld.clone();
          const toLocal = toWorld.clone().invert();

          child.material.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = animUniforms.uTime;
            shader.uniforms.uPantIntensity = animUniforms.uPantIntensity;
            shader.uniforms.uHeadYaw = animUniforms.uHeadYaw;
            shader.uniforms.uHeadRoll = animUniforms.uHeadRoll;
            shader.uniforms.uMinY = animUniforms.uMinY;
            shader.uniforms.uMaxY = animUniforms.uMaxY;
            shader.uniforms.uToWorld = { value: toWorld };
            shader.uniforms.uToLocal = { value: toLocal };

            shader.vertexShader = `
              uniform float uTime;
              uniform float uPantIntensity;
              uniform float uHeadYaw;
              uniform float uHeadRoll;
              uniform float uMinY;
              uniform float uMaxY;
              uniform mat4 uToWorld;
              uniform mat4 uToLocal;
            ` + shader.vertexShader;

            shader.vertexShader = shader.vertexShader.replace(
              '#include <begin_vertex>',
              `
              #include <begin_vertex>
              vec3 worldPos = (uToWorld * vec4(transformed, 1.0)).xyz;
              float hNorm = clamp((worldPos.y - uMinY) / max(uMaxY - uMinY, 0.001), 0.0, 1.0);

              // 1. 「哈哈哈」雙頻率不規則喘氣（高頻快速吐氣 + 低頻換氣起伏）
              float fastPant = sin(uTime * 15.5) * 0.65 + sin(uTime * 31.0) * 0.2;
              float slowBreath = sin(uTime * 2.1) * 0.4 + sin(uTime * 0.85) * 0.25;
              float breathWave = (fastPant * (0.75 + 0.25 * sin(uTime * 1.7)) + slowBreath) * uPantIntensity;

              // 權重集中在胸腹與肩膀 (hNorm 0.25 ~ 0.78)，腳掌底部 (hNorm < 0.12) 保持貼地不動
              float chestWeight = smoothstep(0.12, 0.45, hNorm) * (1.0 - smoothstep(0.68, 0.92, hNorm));
              float upperLiftWeight = smoothstep(0.10, 0.85, hNorm);

              worldPos.xz *= (1.0 + breathWave * 0.024 * chestWeight);
              worldPos.y += breathWave * 0.014 * upperLiftWeight;

              // 2. 頸部與頭部平滑左轉、右轉與微歪頭 (hNorm > 0.56 逐漸過渡到頭部)
              float headWeight = smoothstep(0.56, 0.76, hNorm);
              if (headWeight > 0.001) {
                float neckY = mix(uMinY, uMaxY, 0.62);
                vec3 p = worldPos - vec3(0.0, neckY, 0.05);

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

                worldPos = p + vec3(0.0, neckY, 0.05);
              }

              transformed = (uToLocal * vec4(worldPos, 1.0)).xyz;
              `
            );
          };
        }
      });

      scene.add(model);
      showOsBubble(`（搖晃著身體，開心地哈啊哈啊吐氣）${currentConfig.dogProfile.ownerCallName}來陪我了！`);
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
    animUniforms.uTime.value = t;

    // 隨機左轉頭、右轉頭與微歪頭排程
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

    // 平滑阻尼插值
    animUniforms.uHeadYaw.value = THREE.MathUtils.lerp(animUniforms.uHeadYaw.value, headState.targetYaw, 0.045);
    animUniforms.uHeadRoll.value = THREE.MathUtils.lerp(animUniforms.uHeadRoll.value, headState.targetRoll, 0.05);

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
