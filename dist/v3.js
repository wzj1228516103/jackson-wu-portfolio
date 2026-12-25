import { t } from "./localize.mjs";

/* ============================================================
   v3 生产脚本：3D 微缩场景 + 3D 桌宠 + 降级/暂停/海报 + 筛选/AI 联动
   - 仅桌面（>800px、精细指针、非低端、非 reduced-motion）延迟加载本地 three
   - 移动/低端/reduced-motion/WebGL 失败只显示静态 poster + CSS aura，不请求 three
   - 暂停动效：停止 rAF、dispose 场景并释放 WebGL、替换 canvas 以便恢复
   ============================================================ */
(() => {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const mobileQuery = window.matchMedia("(max-width: 800px)");
  const finePointerQuery = window.matchMedia("(hover: hover) and (pointer: fine)");
  const THREE_URL = "./three-0.150.1.min.js";

  // GLB 精致资产后补接口占位（本轮不实现）：默认 null 时使用程序化场景/桌宠；
  // 后续填入 URL 时仅在桌面 3D 懒加载阶段按需加载 GLTFLoader 并替换场景内容，
  // 对外仍保持 setMood/setAi/pulse/petJump/resize 同一组钩子，移动/reduced 不请求 GLB。
  window.__V3_CONFIG = window.__V3_CONFIG || { sceneGlb: null, petGlb: null };

  const stage = $("#scene-stage");
  let sceneCanvas = $("#scene-3d");
  const petBtn = $("[data-site-pet]");
  let petCanvas = $("#pet-3d");
  const badge = $(".scene-badge");
  const badgeText = $("#scene-badge-text");
  const motionToggle = $("#motion-toggle");

  const pointer = { x: 0, y: 0, active: false };

  let threePromise = null;
  let world = null;
  let raf = 0;
  let lastTime = 0;
  let pausedByUser = false;
  let fallbackReason = "";
  let mode = "poster";
  let currentMood = "all";
  let aiState = "idle";
  let started = false;
  let requested = false;
  let loading3d = false;

  /* ---------------- helpers ---------------- */
  function hardwareLowEnd() {
    const cores = navigator.hardwareConcurrency || 8;
    const mem = navigator.deviceMemory || 8;
    const saveData = !!(navigator.connection && navigator.connection.saveData);
    return cores <= 2 || mem <= 2 || saveData;
  }

  function canvasContext(canvas, attrs) {
    if (!canvas) return null;
    if (canvas.__v3Context) return canvas.__v3Context;
    try {
      const gl = canvas.getContext("webgl2", attrs)
        || canvas.getContext("webgl", attrs)
        || canvas.getContext("experimental-webgl", attrs);
      if (gl) canvas.__v3Context = gl;
      return gl;
    } catch (_) {
      return null;
    }
  }

  // 直接在实际 scene/pet canvas 上建 context 并复用，避免探针通过但真实创建失败时
  // 仍下载 three 并产生 console.error；context 失败则不请求 three。
  function webglAvailable() {
    const sceneGl = canvasContext(sceneCanvas, { alpha: true, antialias: true, powerPreference: "high-performance" });
    if (!sceneGl) return false;
    const petGl = canvasContext(petCanvas, { alpha: true, antialias: true, powerPreference: "low-power" });
    return Boolean(petGl);
  }

  function canRun3d() {
    if (reducedQuery.matches) return false;
    if (mobileQuery.matches || !finePointerQuery.matches) return false;
    if (hardwareLowEnd()) return false;
    return true;
  }

  function setStageMode(next) {
    mode = next;
    if (stage) stage.dataset.mode = next;
    if (sceneCanvas) sceneCanvas.hidden = next !== "3d";
  }

  function posterReason() {
    if (mobileQuery.matches || !finePointerQuery.matches) return "移动端降级";
    if (reducedQuery.matches) return "reduced-motion 降级";
    if (hardwareLowEnd()) return "低端设备降级";
    if (pausedByUser) return "已暂停";
    if (fallbackReason === "webgl-fail") return "WebGL 不可用";
    if (fallbackReason === "three-load-fail") return "3D 资源加载失败";
    return "降级";
  }

  function syncPetLabel(is3d) {
    if (!petBtn) return;
    petBtn.setAttribute("aria-label", t(is3d ? "3D 桌面宠物，移动鼠标它会看向你，点击互动" : "桌面宠物，点击互动"));
  }

  function updateChrome() {
    const is3d = mode === "3d";
    if (is3d) {
      if (badge) badge.dataset.state = "3d";
      if (badgeText) badgeText.textContent = t("3D 微缩场景 · 信号岛");
      if (motionToggle) {
        motionToggle.hidden = false;
        motionToggle.textContent = t("暂停动效");
        motionToggle.dataset.motionPaused = "false";
      }
      if (petBtn) {
        petBtn.hidden = false;
        petBtn.classList.add("is-3d");
        syncPetLabel(true);
      }
      return;
    }
    if (mode === "loading") {
      if (badge) badge.dataset.state = "3d";
      if (badgeText) badgeText.textContent = t("3D 场景加载中…");
      if (motionToggle) motionToggle.hidden = true;
      if (petBtn) {
        petBtn.hidden = false;
        petBtn.classList.remove("is-3d");
        syncPetLabel(false);
      }
      return;
    }
    const reason = posterReason();
    if (badge) badge.dataset.state = "poster";
    if (badgeText) badgeText.textContent = t("静态海报 · {reason}", { reason: t(reason) });
    if (motionToggle) {
      const canResume = canRun3d() && fallbackReason !== "webgl-fail";
      motionToggle.hidden = !canResume;
      motionToggle.textContent = fallbackReason === "three-load-fail" ? t("重试 3D") : t("开启动效");
      motionToggle.dataset.motionPaused = "true";
    }
    if (petBtn) {
      petBtn.hidden = false;
      petBtn.classList.remove("is-3d");
      syncPetLabel(false);
    }
  }

  /* ---------------- three.js lazy loader ---------------- */
  function loadThree() {
    if (window.THREE) return Promise.resolve(window.THREE);
    if (threePromise) return threePromise;
    threePromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = THREE_URL;
      s.async = true;
      const fail = () => {
        s.remove();
        threePromise = null;
        reject(new Error("THREE load error"));
      };
      s.onload = () => window.THREE ? resolve(window.THREE) : fail();
      s.onerror = fail;
      document.head.appendChild(s);
    });
    return threePromise;
  }

  /* ---------------- lifecycle ---------------- */
  function releaseWorld() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (world) {
      try { world.dispose(); } catch (_) { /* ignore */ }
      world = null;
    }
    for (const canvas of [sceneCanvas, petCanvas]) {
      const gl = canvas && canvas.__v3Context;
      if (!gl) continue;
      try { gl.getExtension("WEBGL_lose_context")?.loseContext(); } catch (_) { /* ignore */ }
    }
    window.__v3Capture = undefined;
    // 释放过的 canvas 可能失去 WebGL context，换新 canvas 以便恢复 3D
    if (sceneCanvas) {
      const freshScene = sceneCanvas.cloneNode(false);
      freshScene.hidden = true;
      sceneCanvas.replaceWith(freshScene);
      sceneCanvas = freshScene;
    }
    if (petCanvas) {
      const freshPet = petCanvas.cloneNode(false);
      freshPet.hidden = true;
      petCanvas.replaceWith(freshPet);
      petCanvas = freshPet;
    }
  }

  function usePoster(reason) {
    releaseWorld();
    if (reason) fallbackReason = reason;
    setStageMode("poster");
    updateChrome();
  }

  async function enable3d() {
    if (!canRun3d() || pausedByUser) { usePoster(); return; }
    if (world) { setStageMode("3d"); updateChrome(); return; }
    if (loading3d) return;
    if (!webglAvailable()) { usePoster("webgl-fail"); return; }
    loading3d = true;
    setStageMode("loading");
    updateChrome();
    try {
      let THREE;
      try {
        THREE = await loadThree();
      } catch (_) {
        usePoster("three-load-fail");
        return;
      }
      if (!canRun3d() || pausedByUser) { usePoster(); return; }
      let api;
      try {
        api = createWorld(THREE);
      } catch (_) {
        usePoster("webgl-fail");
        return;
      }
      world = api;
      petCanvas.hidden = false;
      window.__v3Capture = () => api.capture();
      api.resize();
      api.setMood(currentMood, true);
      api.setAi(aiState, true);
      setStageMode("3d");
      updateChrome();
      startLoop();
    } finally {
      loading3d = false;
    }
  }

  function startLoop() {
    cancelAnimationFrame(raf);
    lastTime = performance.now();
    const tick = (now) => {
      raf = requestAnimationFrame(tick);
      if (!world) return;
      const rawDt = Math.max(0.001, (now - lastTime) / 1000);
      const dt = Math.min(0.05, rawDt);
      lastTime = now;
      world.update(dt, now / 1000, pointer);
      world.render();
    };
    raf = requestAnimationFrame(tick);
  }

  function refreshCapability() {
    if (!requested) {
      setStageMode(canRun3d() ? "loading" : "poster");
      updateChrome();
      return;
    }
    if (pausedByUser) {
      releaseWorld();
      setStageMode("poster");
      updateChrome();
      return;
    }
    if (canRun3d() && fallbackReason !== "webgl-fail" && fallbackReason !== "three-load-fail") {
      if (world) { setStageMode("3d"); updateChrome(); }
      else enable3d();
    } else {
      usePoster();
    }
  }

  /* ---------------- 3D world (island + pet) ---------------- */
  function createWorld(THREE) {
    const glowTex = makeGlowTexture(THREE);
    const geometries = [];
    const materials = [];
    const textures = [glowTex];
    const track = (geo, mat) => {
      if (geo) geometries.push(geo);
      if (mat) Array.isArray(mat) ? mat.forEach(m => materials.push(m)) : materials.push(mat);
    };
    let renderer;
    let petRenderer;
    try {
    /* ----- main renderer ----- */
    renderer = new THREE.WebGLRenderer({
      canvas: sceneCanvas,
      context: sceneCanvas.__v3Context,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance"
    });
    renderer.setClearColor(0x000000, 0);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.93;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 80);
    const CAM_BASE = new THREE.Vector3(0, 5.35, 12.7);
    const LOOK_BASE = new THREE.Vector3(0, 0.55, 0.2);
    camera.position.copy(CAM_BASE);
    camera.lookAt(LOOK_BASE);

    /* ----- lights ----- */
    const ambient = new THREE.AmbientLight(0x7c63c4, 0.34);
    scene.add(ambient);
    const hemi = new THREE.HemisphereLight(0x9d82f2, 0x08050f, 0.4);
    scene.add(hemi);
    const keyLight = new THREE.DirectionalLight(0xffd0b0, 0.62);
    keyLight.position.set(4.5, 8, 5.5);
    scene.add(keyLight);
    const accentLight = new THREE.PointLight(0xb79bff, 2.3, 16, 2);
    accentLight.position.set(-3.4, 3.1, 3.6);
    scene.add(accentLight);
    const warmLight = new THREE.PointLight(0xff8a5c, 2.0, 14, 2);
    warmLight.position.set(3.4, 2.0, 3.2);
    scene.add(warmLight);
    const coreLight = new THREE.PointLight(0xd9c2ff, 1.05, 7.5, 2);
    coreLight.position.set(0, 2.2, 0.8);
    scene.add(coreLight);

    /* ----- palette / mood state ----- */
    const MOODS = {
      all:       { accent: 0xb79bff, warm: 0xff8a5c, core: 0xdac6ff, speed: 1.00, energy: 0.00, props: { backend: .35, tools: .55, knowledge: .45, vision: .25 } },
      ai:        { accent: 0xc084ff, warm: 0xff5fd2, core: 0xd2b0ff, speed: 1.32, energy: 0.85, props: { backend: .22, tools: .45, knowledge: .62, vision: .30 } },
      backend:   { accent: 0xffb347, warm: 0xff8a4a, core: 0xffc27a, speed: 0.86, energy: 0.22, props: { backend: 1.00, tools: .35, knowledge: .28, vision: .18 } },
      tools:     { accent: 0xff7a52, warm: 0xffc27a, core: 0xffb199, speed: 1.12, energy: 0.42, props: { backend: .30, tools: 1.00, knowledge: .28, vision: .20 } },
      knowledge: { accent: 0x8ad0ff, warm: 0x9b8cff, core: 0xb9dcff, speed: 1.00, energy: 0.50, props: { backend: .25, tools: .34, knowledge: 1.00, vision: .24 } },
      vision:    { accent: 0x55e6c1, warm: 0x7ad7ff, core: 0x9ff5e0, speed: 1.15, energy: 0.58, props: { backend: .26, tools: .32, knowledge: .24, vision: 1.00 } }
    };
    const accentColor = new THREE.Color(MOODS.all.accent);
    const warmColor = new THREE.Color(MOODS.all.warm);
    const coreColor = new THREE.Color(MOODS.all.core);
    const targetAccent = new THREE.Color();
    const targetWarm = new THREE.Color();
    const targetCore = new THREE.Color();
    const white = new THREE.Color(0xffffff);
    let mood = MOODS.all;
    let energy = 0;
    let pulseVal = 0;
    let intro = 0;
    let clock = 0;
    let spinSpeed = 1;
    const propState = { backend: .35, tools: .55, knowledge: .45, vision: .25 };

    /* ----- floor grid + stars ----- */
    const grid = new THREE.GridHelper(26, 30, 0x7a55c4, 0x2c1d4a);
    grid.position.y = -1.32;
    grid.material.transparent = true;
    grid.material.opacity = 0.32;
    grid.material.depthWrite = false;
    scene.add(grid);
    track(grid.geometry, grid.material);

    {
      const n = 240;
      const g = new THREE.BufferGeometry();
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = 7 + Math.random() * 9;
        arr[i * 3] = Math.cos(a) * r;
        arr[i * 3 + 1] = -1 + Math.random() * 11;
        arr[i * 3 + 2] = -4 - Math.random() * 10;
      }
      g.setAttribute("position", new THREE.BufferAttribute(arr, 3));
      const m = new THREE.PointsMaterial({ color: 0xbfa6ff, size: 0.075, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
      const stars = new THREE.Points(g, m);
      scene.add(stars);
      track(g, m);
    }

    /* ----- island ----- */
    const island = new THREE.Group();
    scene.add(island);

    const rockMat = new THREE.MeshStandardMaterial({ color: 0x120d1d, roughness: 0.92, metalness: 0.14, flatShading: true });
    const rockLow = new THREE.Mesh(new THREE.CylinderGeometry(2.32, 1.18, 1.15, 9, 1), rockMat);
    rockLow.position.y = -1.0;
    island.add(rockLow);
    track(rockLow.geometry, rockMat);

    const platMat = new THREE.MeshStandardMaterial({ color: 0x171027, roughness: 0.86, metalness: 0.2 });
    const plat = new THREE.Mesh(new THREE.CylinderGeometry(2.46, 2.56, 0.42, 56, 1), platMat);
    plat.position.y = -0.21;
    island.add(plat);
    track(plat.geometry, platMat);

    const rimMat = new THREE.MeshStandardMaterial({ color: 0xb79bff, emissive: 0xb79bff, emissiveIntensity: 1.1, roughness: 0.3, metalness: 0.22 });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(2.5, 0.058, 12, 110), rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -0.015;
    island.add(rim);
    track(rim.geometry, rimMat);

    const innerRingMat = new THREE.MeshBasicMaterial({ color: 0xb79bff, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false });
    const innerRing = new THREE.Mesh(new THREE.TorusGeometry(1.72, 0.018, 8, 96), innerRingMat);
    innerRing.rotation.x = Math.PI / 2;
    innerRing.position.y = 0.012;
    island.add(innerRing);
    track(innerRing.geometry, innerRingMat);

    /* pedestal */
    const pedMat = new THREE.MeshStandardMaterial({ color: 0x241a3a, roughness: 0.45, metalness: 0.55 });
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.8, 0.26, 24), pedMat);
    ped.position.y = 0.13;
    island.add(ped);
    track(ped.geometry, pedMat);

    /* warm path dots on platform */
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xffb37a });
    const dotGeo = new THREE.SphereGeometry(0.035, 8, 8);
    for (let i = 0; i < 7; i++) {
      const a = -0.4 + i * 0.16;
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.position.set(Math.cos(a) * 1.25, 0.022, Math.sin(a) * 1.25);
      island.add(dot);
    }
    track(dotGeo, dotMat);

    /* ----- core (AI signal core) ----- */
    const coreGroup = new THREE.Group();
    coreGroup.position.set(0, 1.62, 0);
    island.add(coreGroup);

    const coreMat = new THREE.MeshStandardMaterial({
      color: 0x5f48b8, emissive: 0x8d68ff, emissiveIntensity: 0.78,
      roughness: 0.3, metalness: 0.32, flatShading: true
    });
    const coreMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.56, 1), coreMat);
    coreGroup.add(coreMesh);
    track(coreMesh.geometry, coreMat);

    const coreWireMat = new THREE.MeshBasicMaterial({ color: 0xd9c4ff, wireframe: true, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false });
    const coreWire = new THREE.Mesh(new THREE.IcosahedronGeometry(0.74, 1), coreWireMat);
    coreGroup.add(coreWire);
    track(coreWire.geometry, coreWireMat);

    const orbitMatA = new THREE.MeshBasicMaterial({ color: 0xb79bff, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
    const orbitA = new THREE.Mesh(new THREE.TorusGeometry(0.96, 0.012, 8, 90), orbitMatA);
    orbitA.rotation.set(1.12, 0.25, 0.4);
    coreGroup.add(orbitA);
    track(orbitA.geometry, orbitMatA);

    const orbitMatB = new THREE.MeshBasicMaterial({ color: 0xff9bd2, transparent: true, opacity: 0.46, blending: THREE.AdditiveBlending, depthWrite: false });
    const orbitB = new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.009, 8, 90), orbitMatB);
    orbitB.rotation.set(-0.72, 0.5, 1.05);
    coreGroup.add(orbitB);
    track(orbitB.geometry, orbitMatB);

    const coreGlowMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xb79bff, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false });
    const coreGlow = new THREE.Sprite(coreGlowMat);
    coreGlow.scale.set(2.9, 2.9, 1);
    coreGroup.add(coreGlow);
    materials.push(coreGlowMat);

    /* ----- props: backend / tools / knowledge / vision ----- */
    const props = { backend: null, tools: null, knowledge: null, vision: null };

    /* backend: server monolith stack */
    {
      const g = new THREE.Group();
      g.position.set(-1.42, 0, -0.42);
      const boxMat = new THREE.MeshStandardMaterial({ color: 0x1d1732, roughness: 0.42, metalness: 0.62, emissive: 0x0c0818, emissiveIntensity: 0.5 });
      const slotMats = [];
      const sizes = [[0.66, 0.44, 0.5, 0, 0.22], [0.58, 0.4, 0.46, 0.08, 0.65], [0.62, 0.38, 0.48, -0.04, 1.05]];
      sizes.forEach((s, i) => {
        const b = new THREE.Mesh(new THREE.BoxGeometry(s[0], s[1], s[2]), boxMat);
        b.position.set(s[3], s[4], 0);
        g.add(b);
        const sm = new THREE.MeshStandardMaterial({ color: i === 1 ? 0x35b8e8 : 0xff9a2e, emissive: i === 1 ? 0x35b8e8 : 0xff9a2e, emissiveIntensity: 1.0, roughness: 0.4, metalness: 0.2 });
        slotMats.push(sm);
        for (let k = 0; k < 3; k++) {
          const slot = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.035, 0.02), sm);
          slot.position.set(s[3] - 0.1 + k * 0.1, s[4] - 0.06 + (k % 2) * 0.12, s[2] / 2 + 0.012);
          g.add(slot);
          track(slot.geometry);
        }
        track(b.geometry);
      });
      track(null, boxMat); track(null, slotMats);
      // antenna
      const antMat = new THREE.MeshStandardMaterial({ color: 0x8d7ab5, emissive: 0xb79bff, emissiveIntensity: 0.9, roughness: 0.4, metalness: 0.5 });
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 8), antMat);
      ant.position.set(0.18, 1.45, 0);
      g.add(ant);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 10), antMat);
      tip.position.set(0.18, 1.68, 0);
      g.add(tip);
      track(ant.geometry, antMat); track(tip.geometry);
      island.add(g);
      props.backend = { group: g, mats: [boxMat, ...slotMats, antMat] };
    }

    /* tools: three floating modular cubes */
    {
      const g = new THREE.Group();
      g.position.set(1.42, 0.3, 0.48);
      const cubes = [];
      const mats = [];
      const colors = [0xff7a45, 0xffa04a, 0xe85a2e];
      for (let i = 0; i < 3; i++) {
        const m = new THREE.MeshStandardMaterial({ color: colors[i], emissive: colors[i], emissiveIntensity: 0.45, roughness: 0.42, metalness: 0.26, flatShading: true });
        mats.push(m);
        const c = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), m);
        c.position.set(Math.cos(i * 2.1) * 0.34, 0.55 + i * 0.32, Math.sin(i * 2.1) * 0.34);
        c.userData.baseY = c.position.y;
        c.userData.ph = i * 1.7;
        g.add(c);
        cubes.push(c);
        track(c.geometry);
      }
      island.add(g);
      track(null, mats);
      props.tools = { group: g, mats, cubes };
    }

    /* knowledge: floating slabs + crystal */
    {
      const g = new THREE.Group();
      g.position.set(0.98, 1.15, -0.95);
      const mats = [];
      const blue = new THREE.MeshStandardMaterial({ color: 0x4fa3e8, emissive: 0x2f7fd0, emissiveIntensity: 0.55, roughness: 0.38, metalness: 0.28, flatShading: true });
      mats.push(blue);
      for (let i = 0; i < 3; i++) {
        const slab = new THREE.Mesh(new THREE.BoxGeometry(0.72 - i * 0.06, 0.055, 0.5 - i * 0.04), blue);
        slab.position.set(0, i * 0.18, 0);
        slab.rotation.y = -0.35 + i * 0.12;
        slab.rotation.z = 0.12 - i * 0.06;
        g.add(slab);
        track(slab.geometry);
      }
      const crystalMat = new THREE.MeshStandardMaterial({ color: 0x8f7df0, emissive: 0x6f5ade, emissiveIntensity: 0.9, roughness: 0.28, metalness: 0.35, flatShading: true });
      mats.push(crystalMat);
      track(null, mats);
      const crystal = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 0), crystalMat);
      crystal.position.set(0.02, 0.72, 0.06);
      g.add(crystal);
      g.userData.crystal = crystal;
      track(crystal.geometry);
      island.add(g);
      props.knowledge = { group: g, mats, crystal };
    }

    /* vision: scan ring + lens + beam */
    {
      const g = new THREE.Group();
      g.position.set(-0.55, 0.26, 1.2);
      const lensMat = new THREE.MeshStandardMaterial({ color: 0x27384a, roughness: 0.22, metalness: 0.7, emissive: 0x1f6f70, emissiveIntensity: 0.8 });
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 16), lensMat);
      lens.position.set(0, 0.42, 0);
      g.add(lens);
      const irisMat = new THREE.MeshBasicMaterial({ color: 0x36d6ae, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
      const iris = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.018, 8, 48), irisMat);
      iris.position.set(0, 0.42, 0.04);
      iris.rotation.x = 0.15;
      g.add(iris);
      const scanRing = new THREE.Mesh(new THREE.TorusGeometry(0.92, 0.014, 8, 90), irisMat);
      scanRing.rotation.x = Math.PI / 2;
      scanRing.position.y = 0.02;
      g.add(scanRing);
      const beamMat = new THREE.MeshBasicMaterial({ color: 0x55e6c1, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.62, 2.6, 16, 1, true), beamMat);
      beam.position.y = 1.5;
      g.add(beam);
      track(lens.geometry, lensMat);
      track(iris.geometry, irisMat);
      track(scanRing.geometry);
      track(beam.geometry, beamMat);
      island.add(g);
      props.vision = { group: g, mats: [lensMat, irisMat, beamMat], scanRing, beam };
    }

    /* trees */
    {
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3d2848, roughness: 0.88, metalness: 0.05, flatShading: true });
      const treePos = [[-1.92, 0.5, 0.72, 0.95], [1.86, -1.18, 0.88, 1.05], [-0.42, -1.86, 0.8, 0.86]];
      const treeColors = [0xf2542f, 0xff6a3a, 0xc93b22];
      track(null, trunkMat);
      treesLoop:
      for (let ti = 0; ti < treePos.length; ti++) {
        const [x, z, s, hs] = treePos[ti];
        const t = new THREE.Group();
        t.position.set(x, 0, z);
        t.scale.setScalar(s);
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.12, 0.6 * hs, 7), trunkMat);
        trunk.position.y = 0.3 * hs;
        t.add(trunk);
        track(trunk.geometry);
      const fm = new THREE.MeshStandardMaterial({ color: treeColors[ti % 3], emissive: treeColors[ti % 3], emissiveIntensity: 0.08, roughness: 0.66, metalness: 0.04, flatShading: true });
        track(null, fm);
        const f1 = new THREE.Mesh(new THREE.IcosahedronGeometry(0.44, 0), fm);
        f1.position.set(0, 0.82 * hs, 0);
        const f2 = new THREE.Mesh(new THREE.IcosahedronGeometry(0.32, 0), fm);
        f2.position.set(0.24, 1.12 * hs, 0.1);
        const f3 = new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 0), fm);
        f3.position.set(-0.24, 1.0 * hs, -0.12);
        t.add(f1, f2, f3);
        track(f1.geometry); track(f2.geometry); track(f3.geometry);
        island.add(t);
      }
    }

    /* rocks + lanterns */
    {
      const rockMat2 = new THREE.MeshStandardMaterial({ color: 0x2c223e, roughness: 0.9, metalness: 0.12, flatShading: true });
      track(null, rockMat2);
      const rockData = [[2.12, 0.66, 0.22], [-2.1, -1.0, 0.26], [0.7, 1.95, 0.18], [-1.5, 1.7, 0.15], [1.65, 1.55, 0.2]];
      rockData.forEach(([x, z, r]) => {
        const m = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), rockMat2);
        m.position.set(x, 0.12, z);
        m.rotation.set(x, z, x + z);
        island.add(m);
        track(m.geometry);
      });
      const lampMat = new THREE.MeshBasicMaterial({ color: 0xffb37a });
      const lampGeo = new THREE.SphereGeometry(0.055, 10, 10);
      track(lampGeo, lampMat);
      [[-1.9, 0.15], [2.05, 0.2], [0.2, 2.02]].forEach(([x, z]) => {
        const lamp = new THREE.Mesh(lampGeo, lampMat);
        lamp.position.set(x, 0.28, z);
        island.add(lamp);
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff9a5c, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
        sp.position.set(x, 0.28, z);
        sp.scale.set(0.8, 0.8, 1);
        island.add(sp);
        materials.push(sp.material);
      });
    }

    /* ----- particles ----- */
    const PCOUNT = 620;
    const pGeo = new THREE.BufferGeometry();
    const pPos = new Float32Array(PCOUNT * 3);
    const pCol = new Float32Array(PCOUNT * 3);
    const pData = [];
    const palette = [0xb79bff, 0xff8a5c, 0x7ad7ff, 0xff9bd2, 0xdbc8ff];
    for (let i = 0; i < PCOUNT; i++) {
      const col = new THREE.Color(palette[i % palette.length]);
      col.multiplyScalar(0.75 + Math.random() * 0.5);
      pCol[i * 3] = col.r; pCol[i * 3 + 1] = col.g; pCol[i * 3 + 2] = col.b;
      pData.push({
        r: 1.35 + Math.random() * 2.55,
        ang: Math.random() * Math.PI * 2,
        y: 0.12 + Math.random() * 3.1,
        spd: (0.1 + Math.random() * 0.32) * (Math.random() < 0.5 ? -1 : 1),
        ph: Math.random() * Math.PI * 2,
        bob: 0.06 + Math.random() * 0.18
      });
    }
    pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
    pGeo.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
    const pMat = new THREE.PointsMaterial({
      size: 0.062, vertexColors: true, transparent: true, opacity: 0.88,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true
    });
    const particles = new THREE.Points(pGeo, pMat);
    scene.add(particles);
    track(pGeo, pMat);

    /* ----- pet renderer ----- */
    petRenderer = new THREE.WebGLRenderer({ canvas: petCanvas, context: petCanvas.__v3Context, alpha: true, antialias: true, powerPreference: "low-power" });
    petRenderer.setClearColor(0x000000, 0);
    petRenderer.outputEncoding = THREE.sRGBEncoding;
    petRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    petRenderer.toneMappingExposure = 1.1;
    const petScene = new THREE.Scene();
    const petCam = new THREE.PerspectiveCamera(26, 192 / 256, 0.1, 20);
    petCam.position.set(0, 0.42, 5.2);
    petCam.lookAt(0, 0.22, 0);
    const petAmbient = new THREE.AmbientLight(0x9c86e0, 0.8);
    petScene.add(petAmbient);
    const petKey = new THREE.DirectionalLight(0xffd7c2, 1.7);
    petKey.position.set(2, 3, 3);
    petScene.add(petKey);
    const petRim = new THREE.PointLight(0xb79bff, 3.2, 12, 2);
    petRim.position.set(-1.6, 1.2, -1.4);
    petScene.add(petRim);

    const petRoot = new THREE.Group();
    petScene.add(petRoot);
    const petBodyMat = new THREE.MeshStandardMaterial({ color: 0xb79bff, roughness: 0.42, metalness: 0.18, emissive: 0x3f2a86, emissiveIntensity: 0.65 });
    const petHeadMat = new THREE.MeshStandardMaterial({ color: 0xd9c8ff, roughness: 0.38, metalness: 0.2, emissive: 0x4a3196, emissiveIntensity: 0.5 });
    const petAccentMat = new THREE.MeshStandardMaterial({ color: 0xff8a5c, emissive: 0xff7a4a, emissiveIntensity: 1.3, roughness: 0.35, metalness: 0.25 });
    const petEyeMat = new THREE.MeshBasicMaterial({ color: 0x9df5ff });
    const petBody = new THREE.Mesh(new THREE.SphereGeometry(0.44, 24, 18), petBodyMat);
    petBody.scale.set(1, 0.94, 0.92);
    petRoot.add(petBody);
    const petHeadGroup = new THREE.Group();
    petHeadGroup.position.set(0, 0.74, 0);
    petRoot.add(petHeadGroup);
    const petHead = new THREE.Mesh(new THREE.SphereGeometry(0.36, 24, 18), petHeadMat);
    petHead.scale.set(1, 0.92, 0.94);
    petHeadGroup.add(petHead);
    const eyeGeo = new THREE.SphereGeometry(0.075, 14, 12);
    const eyeL = new THREE.Mesh(eyeGeo, petEyeMat);
    eyeL.position.set(-0.135, 0.03, 0.31);
    const eyeR = new THREE.Mesh(eyeGeo, petEyeMat);
    eyeR.position.set(0.135, 0.03, 0.31);
    petHeadGroup.add(eyeL, eyeR);
    const pupilMat = new THREE.MeshBasicMaterial({ color: 0x221844 });
    const pupilL = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), pupilMat);
    pupilL.position.set(-0.13, 0.03, 0.37);
    const pupilR = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), pupilMat);
    pupilR.position.set(0.14, 0.03, 0.37);
    petHeadGroup.add(pupilL, pupilR);
    const earGeo = new THREE.ConeGeometry(0.09, 0.22, 8);
    const earL = new THREE.Mesh(earGeo, petAccentMat);
    earL.position.set(-0.27, 0.3, 0);
    earL.rotation.z = 0.5;
    const earR = new THREE.Mesh(earGeo, petAccentMat);
    earR.position.set(0.27, 0.3, 0);
    earR.rotation.z = -0.5;
    petHeadGroup.add(earL, earR);
    const antGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.24, 8);
    const antenna = new THREE.Mesh(antGeo, petAccentMat);
    antenna.position.set(0, 0.46, 0);
    const antTip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 10), petAccentMat);
    antTip.position.set(0, 0.6, 0);
    petHeadGroup.add(antenna, antTip);
    const armGeo = new THREE.SphereGeometry(0.11, 14, 12);
    const armL = new THREE.Mesh(armGeo, petBodyMat);
    armL.position.set(-0.47, 0.02, 0.08);
    const armR = new THREE.Mesh(armGeo, petBodyMat);
    armR.position.set(0.47, 0.02, 0.08);
    petRoot.add(armL, armR);
    const belly = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.025, 8, 32), petAccentMat);
    belly.position.set(0, 0.02, 0.4);
    petRoot.add(belly);
    const petGlowMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xb79bff, transparent: true, opacity: 0.34, blending: THREE.AdditiveBlending, depthWrite: false });
    const petGlow = new THREE.Sprite(petGlowMat);
    petGlow.position.set(0, 0.4, -0.35);
    petGlow.scale.set(2.2, 2.2, 1);
    petScene.add(petGlow);
    materials.push(petGlowMat);
    [petBody, petHead, earL, earR, antenna, antTip, armL, armR, belly].forEach(m => track(m.geometry, m.material));
    [eyeGeo, eyeL, eyeR, pupilL, pupilR].forEach(o => { if (o.geometry) track(o.geometry); if (o.material) materials.push(o.material); });

    const pet = {
      gaze: { x: 0, y: 0 },
      blinkIn: 2.2,
      blinkT: 0,
      jumpT: 0
    };

    /* ----- resize ----- */
    function resize() {
      const w = Math.max(1, stage.clientWidth || 1);
      const h = Math.max(1, stage.clientHeight || 1);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // 窄桌面（801–约 1000px）中间舞台很窄：按比例拉远镜头，避免信号岛横向裁切。
      camera.zoom = Math.min(1, Math.max(0.32, camera.aspect / 0.64));
      camera.updateProjectionMatrix();
      const pw = Math.max(120, petBtn.clientWidth || 116);
      const ph = Math.max(160, petBtn.clientHeight || 155);
      petRenderer.setPixelRatio(dpr);
      petRenderer.setSize(pw, ph, false);
      petCam.aspect = pw / ph;
      petCam.updateProjectionMatrix();
    }

    /* ----- API ----- */
    function setMood(key, instant = false) {
      const next = MOODS[key] || MOODS.all;
      currentMood = MOODS[key] ? key : "all";
      mood = next;
      if (instant) {
        accentColor.setHex(next.accent);
        warmColor.setHex(next.warm);
        coreColor.setHex(next.core);
        spinSpeed = next.speed;
        energy = next.energy;
        Object.keys(propState).forEach(k => { propState[k] = next.props[k]; });
      }
    }

    function setAi(state, instant = false) {
      aiState = state;
      const target = state === "thinking" ? 1.35 : state === "answering" ? 1.0 : state === "focus" ? 0.5 : 0;
      if (instant) energy = target;
    }

    function pulse(strength = 1) {
      pulseVal = Math.max(pulseVal, Math.min(1.4, strength));
      if (pet) pet.jumpT = Math.max(pet.jumpT, 0.65 * Math.min(1, strength));
    }

    function petJump() {
      pet.jumpT = 1;
    }

    const lookTarget = new THREE.Vector3();

    function update(dt, time, ptr) {
      clock += dt;
      intro = Math.min(1, intro + dt / 1.5);
      const ease = 1 - Math.pow(1 - intro, 3);

      pulseVal *= Math.exp(-dt * 2.2);
      const stateEnergy = aiState === "thinking" ? 1.35 : aiState === "answering" ? 1.0 : aiState === "focus" ? 0.5 : 0;
      const aiTarget = stateEnergy + (mood.energy || 0) * 0.45;
      energy += (aiTarget - energy) * (1 - Math.exp(-dt * 4.2));

      const lerpK = 1 - Math.exp(-dt * 3.2);
      targetAccent.setHex(mood.accent);
      targetWarm.setHex(mood.warm);
      targetCore.setHex(mood.core);
      accentColor.lerp(targetAccent, lerpK);
      warmColor.lerp(targetWarm, lerpK);
      coreColor.lerp(targetCore, lerpK);
      spinSpeed += (mood.speed - spinSpeed) * lerpK;
      Object.keys(propState).forEach(k => {
        propState[k] += (mood.props[k] - propState[k]) * lerpK;
      });

      /* lights & materials */
      rimMat.color.copy(accentColor);
      rimMat.emissive.copy(accentColor);
      rimMat.emissiveIntensity = 0.96 + energy * 0.4 + pulseVal * 0.82;
      coreMat.emissive.copy(coreColor);
      coreMat.emissiveIntensity = 0.62 + Math.sin(clock * 2.1) * 0.07 + energy * 0.3 + pulseVal * 0.4;
      coreWireMat.color.copy(accentColor);
      coreWireMat.opacity = 0.3 + energy * 0.2 + pulseVal * 0.24;
      orbitMatA.color.copy(accentColor);
      orbitMatB.color.copy(warmColor);
      innerRingMat.color.copy(accentColor);
      innerRingMat.opacity = 0.34 + energy * 0.25;
      accentLight.color.copy(accentColor);
      accentLight.intensity = 2.05 + energy * 0.55 + pulseVal * 0.7;
      warmLight.color.copy(warmColor);
      warmLight.intensity = 1.8 + energy * 0.5;
      coreLight.color.copy(coreColor);
      coreLight.intensity = 0.78 + energy * 0.6 + pulseVal * 0.95;
      coreGlowMat.color.copy(coreColor);
      coreGlowMat.opacity = 0.3 + energy * 0.16 + pulseVal * 0.16;
      const grad = accentColor.clone().lerp(warmColor, 0.35 + 0.35 * Math.sin(clock * 0.25));
      pMat.color.copy(white).lerp(grad, 0.35);
      keyLight.color.setHex(0xffc9a6).lerp(warmColor, 0.3 + 0.2 * Math.sin(clock * 0.2));
      keyLight.intensity = 0.58 + energy * 0.12;
      grid.material.opacity = 0.28 + energy * 0.1;

      /* props intensity */
      const setProp = (key, mats, factor) => {
        const f = Math.max(0.04, propState[key]);
        mats.forEach(m => {
          if (m.emissive) m.emissiveIntensity = 0.3 + f * 2.3 + pulseVal * 0.5;
          if (m.transparent) m.opacity = key === "vision" ? (0.06 + f * 0.85) : Math.min(1, 0.25 + f * 0.75);
        });
        if (props[key] && props[key].group) props[key].group.position.y += ((factor === undefined ? 0 : 0) - 0) * 0;
      };
      if (props.backend) {
        props.backend.mats.forEach(m => { if (m.emissive) m.emissiveIntensity = 0.22 + propState.backend * 1.05 + pulseVal * 0.22; });
      }
      if (props.tools) {
        props.tools.mats.forEach(m => { m.emissiveIntensity = 0.24 + propState.tools * 1.0; });
        props.tools.cubes.forEach((c, i) => {
          c.position.y = c.userData.baseY + Math.sin(clock * 1.7 + c.userData.ph) * (0.05 + energy * 0.06);
          c.rotation.x += dt * (0.35 + propState.tools * 0.6);
          c.rotation.y += dt * (0.5 + propState.tools * 0.5);
        });
        props.tools.group.rotation.y += dt * 0.12 * (0.3 + propState.tools);
      }
      if (props.knowledge) {
        props.knowledge.mats.forEach(m => { m.emissiveIntensity = 0.26 + propState.knowledge * 1.05; });
        if (props.knowledge.crystal) {
          props.knowledge.crystal.position.y = 0.72 + Math.sin(clock * 1.5 + 1) * (0.05 + propState.knowledge * 0.06);
          props.knowledge.crystal.rotation.y += dt * (0.4 + propState.knowledge * 0.7);
        }
      }
      if (props.vision) {
        props.vision.mats[0].emissiveIntensity = 0.3 + propState.vision * 0.9;
        props.vision.mats[1].opacity = 0.15 + propState.vision * 0.8;
        props.vision.mats[2].opacity = 0.02 + propState.vision * 0.16;
        props.vision.scanRing.rotation.z += dt * (0.5 + propState.vision * 1.6);
        props.vision.scanRing.visible = propState.vision > 0.06;
        props.vision.beam.visible = propState.vision > 0.1;
      }

      /* core motion */
      coreGroup.position.y = 1.48 + Math.sin(clock * 1.4) * 0.08 + energy * 0.14 + pulseVal * 0.1;
      const cs = (0.82 + 0.18 * ease) * (1 + Math.sin(clock * 2.4) * 0.025 + pulseVal * 0.16);
      coreGroup.scale.setScalar(cs);
      coreMesh.rotation.y += dt * (0.35 * spinSpeed + energy * 0.6);
      coreMesh.rotation.x += dt * (0.14 * spinSpeed + energy * 0.3);
      coreWire.rotation.y -= dt * (0.22 * spinSpeed + energy * 0.4);
      coreWire.rotation.z += dt * 0.12;
      orbitA.rotation.z += dt * (0.5 * spinSpeed + energy * 1.2);
      orbitB.rotation.z -= dt * (0.42 * spinSpeed + energy * 1.0);
      coreGlow.scale.setScalar(2.0 + Math.sin(clock * 1.8) * 0.09 + energy * 0.36 + pulseVal * 0.65);

      /* intro scale / position */
      island.position.y = -0.55 * (1 - ease);
      island.rotation.y += dt * 0.045 * spinSpeed;

      /* pointer / camera parallax */
      const px = ptr.active ? ptr.x : 0;
      const py = ptr.active ? ptr.y : 0;
      const camTargetX = CAM_BASE.x + px * 0.82 * ease;
      const camTargetY = CAM_BASE.y - py * 0.42 * ease + (1 - ease) * 0.9;
      const camTargetZ = CAM_BASE.z + (1 - ease) * 3.0 - Math.abs(px) * 0.2;
      const ck = 1 - Math.exp(-dt * 3.4);
      camera.position.x += (camTargetX - camera.position.x) * ck;
      camera.position.y += (camTargetY - camera.position.y) * ck;
      camera.position.z += (camTargetZ - camera.position.z) * ck;
      lookTarget.set(LOOK_BASE.x + px * 0.14, LOOK_BASE.y - py * 0.1, LOOK_BASE.z);
      camera.lookAt(lookTarget);

      /* particles */
      const pT = clock * spinSpeed;
      const pwx = px * 2.5;
      const pwy = 1.5 - py * 1.9;
      const pwz = 0.7;
      for (let i = 0; i < PCOUNT; i++) {
        const d = pData[i];
        const a = d.ang + pT * d.spd * 0.55;
        const rr = d.r * (1 - energy * 0.16) + pulseVal * 0.32 * Math.sin(d.ph + clock * 2.2);
        let x = Math.cos(a) * rr;
        let z = Math.sin(a) * rr;
        let y = d.y + Math.sin(pT * 1.1 + d.ph) * d.bob + energy * 0.35 * (0.5 + 0.5 * Math.sin(d.ph + pT));
        if (ptr.active) {
          const dx = x - pwx, dy = y - pwy, dz = z - pwz;
          const dist2 = dx * dx + dy * dy + dz * dz;
          if (dist2 < 2.6) {
            const dist = Math.sqrt(dist2) || 0.001;
            const force = (2.6 - dist2) * 0.34;
            x += (dx / dist) * force - (dz / dist) * force * 0.65;
            y += (dy / dist) * force;
            z += (dz / dist) * force + (dx / dist) * force * 0.65;
          }
        }
        pPos[i * 3] = x;
        pPos[i * 3 + 1] = y;
        pPos[i * 3 + 2] = z;
      }
      pGeo.attributes.position.needsUpdate = true;
      particles.rotation.y += dt * 0.045 * spinSpeed;

      /* pet update */
      const petBob = Math.sin(clock * 1.7) * (0.055 + energy * 0.05);
      petRoot.position.y = petBob + Math.sin(Math.min(1, pet.jumpT) * Math.PI) * 0.34 * (pet.jumpT > 0 ? 1 : 0);
      if (pet.jumpT > 0) pet.jumpT = Math.max(0, pet.jumpT - dt * 1.7);
      petRoot.rotation.z = Math.sin(clock * 1.1) * 0.035 * (1 + energy);
      petRoot.rotation.y = Math.sin(clock * 0.7) * 0.14 + px * 0.16;
      const gazeX = ptr.active ? px : 0;
      const gazeY = ptr.active ? py : 0;
      pet.gaze.x += (gazeX - pet.gaze.x) * (1 - Math.exp(-dt * 4.5));
      pet.gaze.y += (gazeY - pet.gaze.y) * (1 - Math.exp(-dt * 4.5));
      petHeadGroup.rotation.y = pet.gaze.x * 0.55;
      petHeadGroup.rotation.x = pet.gaze.y * 0.32 + Math.sin(clock * 0.9) * 0.03;
      /* blink */
      pet.blinkIn -= dt;
      if (pet.blinkIn <= 0) { pet.blinkIn = 2.6 + Math.random() * 2.8; pet.blinkT = 0.14; }
      if (pet.blinkT > 0) {
        pet.blinkT -= dt;
        const sy = Math.max(0.12, Math.abs(pet.blinkT - 0.07) / 0.07);
        eyeL.scale.y = sy; eyeR.scale.y = sy;
        pupilL.scale.y = sy; pupilR.scale.y = sy;
      } else {
        eyeL.scale.y = eyeR.scale.y = pupilL.scale.y = pupilR.scale.y = 1;
      }
      petRim.color.copy(accentColor);
      petGlowMat.color.copy(accentColor);
      petGlowMat.opacity = 0.28 + energy * 0.2 + pulseVal * 0.2;
      petBodyMat.color.copy(white).lerp(accentColor, 0.55).multiplyScalar(0.92);
      petHeadMat.color.copy(white).lerp(accentColor, 0.35).multiplyScalar(1.05);
      petAccentMat.color.copy(warmColor);
      petAccentMat.emissive.copy(warmColor);
      petAccentMat.emissiveIntensity = 1.1 + energy * 0.9 + pulseVal * 0.8 + (pet.jumpT > 0 ? 0.8 : 0);
      petGlow.position.x = petRoot.position.x;
      petGlow.position.y = 0.4 + petRoot.position.y;
      armL.rotation.z = Math.sin(clock * 2.2) * 0.25 + (pet.jumpT > 0 ? -0.6 : 0);
      armR.rotation.z = -Math.sin(clock * 2.2) * 0.25 + (pet.jumpT > 0 ? 0.6 : 0);
    }

    function render() {
      renderer.render(scene, camera);
      petRenderer.render(petScene, petCam);
    }

    function capture() {
      render();
      return {
        scene: sceneCanvas.toDataURL("image/png"),
        pet: petCanvas.toDataURL("image/png")
      };
    }

    function dispose() {
      geometries.forEach(g => { try { g.dispose(); } catch (_) {} });
      materials.forEach(m => { try { m.dispose(); } catch (_) {} });
      textures.forEach(t => { try { t.dispose(); } catch (_) {} });
      try { renderer.dispose(); renderer.forceContextLoss(); } catch (_) {}
      try { petRenderer.dispose(); petRenderer.forceContextLoss(); } catch (_) {}
    }

    return { resize, update, render, capture, setMood, setAi, pulse, petJump, dispose };
    } catch (error) {
      geometries.forEach(g => { try { g.dispose(); } catch (_) {} });
      materials.forEach(m => { try { m.dispose(); } catch (_) {} });
      textures.forEach(t => { try { t.dispose(); } catch (_) {} });
      try { renderer?.dispose(); renderer?.forceContextLoss(); } catch (_) {}
      try { petRenderer?.dispose(); petRenderer?.forceContextLoss(); } catch (_) {}
      throw error;
    }
  }

  function makeGlowTexture(THREE) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const ctx = c.getContext("2d");
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.32, "rgba(255,255,255,.62)");
    g.addColorStop(0.72, "rgba(255,255,255,.14)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  /* ---------------- filters + scene mood linkage ---------------- */
  const filterButtons = $$(".filters [data-filter]");
  const projectCards = $$(".project-card");
  const moodKeys = new Set(["all", "ai", "backend", "tools", "knowledge", "vision"]);

  function cardCats(card) {
    return (card.dataset.category || "").split(/\s+/).filter(Boolean);
  }

  filterButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.filter || "all";
      currentMood = moodKeys.has(key) ? key : "all";
      if (world) {
        world.setMood(currentMood);
        world.pulse(0.5);
      }
    });
  });

  projectCards.forEach(card => {
    card.addEventListener("click", () => {
      const cats = cardCats(card);
      const mood = ["ai", "backend", "tools", "knowledge", "vision"].find(k => cats.includes(k)) || "all";
      currentMood = mood;
      if (world) {
        world.setMood(mood);
        world.pulse(0.55);
      }
    });
  });

  /* ---------------- production scene API for chat.js ---------------- */
  window.__v3Scene = {
    setMood(key, instant = false) {
      if (moodKeys.has(key)) currentMood = key;
      world?.setMood?.(currentMood, instant);
    },
    setAi(state, instant = false) {
      aiState = state;
      world?.setAi?.(state, instant);
    },
    pulse(strength = 1) {
      world?.pulse?.(strength);
    },
    petJump() {
      world?.petJump?.();
    },
    getMode: () => mode,
    getMood: () => currentMood,
    getAi: () => aiState
  };

  /* ---------------- motion toggle + pet click ---------------- */
  if (motionToggle) {
    motionToggle.hidden = true;
    motionToggle.addEventListener("click", () => {
      if (mode === "3d" || world) {
        pausedByUser = true;
        fallbackReason = "paused";
        usePoster("paused");
        return;
      }
      if (!canRun3d()) return;
      pausedByUser = false;
      fallbackReason = "";
      requested = true;
      refreshCapability();
    });
  }

  let petNudgeTimer = 0;
  if (petBtn) {
    petBtn.hidden = false;
    petBtn.addEventListener("click", () => {
      if (world) {
        world.petJump();
        world.pulse(0.45);
      }
      petBtn.classList.remove("is-nudging");
      void petBtn.offsetWidth;
      petBtn.classList.add("is-nudging");
      clearTimeout(petNudgeTimer);
      petNudgeTimer = window.setTimeout(() => petBtn.classList.remove("is-nudging"), 380);
    });
  }

  /* ---------------- global pointer ---------------- */
  window.addEventListener("pointermove", e => {
    pointer.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    pointer.y = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    pointer.active = true;
  }, { passive: true });
  window.addEventListener("pointerleave", () => { pointer.active = false; }, { passive: true });

  /* ---------------- resize & visibility & media ---------------- */
  let resizeRaf = 0;
  let mediaTimer = 0;
  function scheduleResize() {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      if (world) { try { world.resize(); } catch (_) { /* ignore */ } }
    });
  }
  function scheduleMediaCheck() {
    clearTimeout(mediaTimer);
    mediaTimer = setTimeout(onMediaChange, 120);
  }
  let dprQuery;
  function onDprChange() {
    scheduleResize();
    watchDpr();
  }
  function watchDpr() {
    if (dprQuery?.removeEventListener) dprQuery.removeEventListener("change", onDprChange);
    dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    if (dprQuery.addEventListener) dprQuery.addEventListener("change", onDprChange, { once: true });
  }
  watchDpr();
  window.addEventListener("resize", () => {
    scheduleResize();
    scheduleMediaCheck();
  });
  if (window.ResizeObserver && stage) {
    try { new ResizeObserver(scheduleResize).observe(stage); } catch (_) { /* ignore */ }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (world && !raf && !pausedByUser) {
      startLoop();
    }
  });

  function onMediaChange() {
    if (!requested) {
      setStageMode(canRun3d() ? "loading" : "poster");
      updateChrome();
      return;
    }
    refreshCapability();
  }
  for (const query of [reducedQuery, mobileQuery, finePointerQuery]) {
    if (query.addEventListener) query.addEventListener("change", onMediaChange);
  }

  /* ---------------- lazy start ---------------- */
  function requestStart() {
    if (requested || !started) return;
    requested = true;
    refreshCapability();
  }
  function whenIdle(callback, timeout = 1400) {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(() => callback(), { timeout });
    } else {
      window.setTimeout(callback, 600);
    }
  }
  function scheduleStart() {
    const run = () => setTimeout(() => whenIdle(requestStart), 350);
    if (document.readyState === "complete") run();
    else window.addEventListener("load", run, { once: true });
  }
  for (const type of ["pointerdown", "keydown", "touchstart", "wheel"]) {
    window.addEventListener(type, requestStart, { once: true, passive: true });
  }

  /* ---------------- init ---------------- */
  function init() {
    if (started) return;
    started = true;
    if (petBtn) petBtn.hidden = false;
    setStageMode(canRun3d() ? "loading" : "poster");
    updateChrome();
    scheduleStart();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
