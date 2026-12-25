import { t } from "./localize.mjs";

// 动效分级：
// - full（桌面精细指针、非低端、非 reduced-motion）：保留完整 5 层动效与可动桌宠，重脚本在 idle 或首次交互后加载。
// - light（移动端 / 触屏横向 / 低端设备）：最多 1 层轻量 ASCII 动效，不下载 three.js 与重粒子脚本；桌宠只显示静态图。
// - off（prefers-reduced-motion / saveData）：只保留静态 poster 与静态桌宠，不加载任何动效脚本。
(() => {
  const compact = matchMedia("(max-width: 800px)");
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const button = document.querySelector("#motion-toggle");
  const surface = document.querySelector(".motion-surface");
  if (!surface || !button) return;

  const connection = navigator.connection || {};
  const cores = Number.isFinite(navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : 8;
  const memory = Number.isFinite(navigator.deviceMemory) ? navigator.deviceMemory : 8;
  const lowEnd = cores <= 2 || memory <= 2;
  const saveData = connection.saveData === true;

  function currentMode() {
    if (reduced.matches || saveData) return "off";
    if (compact.matches || lowEnd || !finePointer.matches) return "light";
    return "full";
  }

  // 模式缓存：只在初始化/媒体变化/applyMode 时更新；rAF 与按钮回调只读缓存，
  // 避免每帧读取 matchMedia().matches 导致 Chromium 吞掉 reduced-motion change 事件。
  let activeMode = "poster";

  function publishMode(force = false) {
    const mode = currentMode();
    activeMode = mode;
    const previous = document.documentElement.dataset.motionMode;
    document.documentElement.dataset.motionMode = mode;
    if (force || previous !== mode) {
      document.dispatchEvent(new CustomEvent("portfolio:modechange", { detail: { mode } }));
    }
    return mode;
  }

  publishMode(true);

  function loadClassic(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = false;
      script.addEventListener("load", () => resolve(), { once: true });
      script.addEventListener("error", () => {
        script.remove();
        reject(new Error("Motion script failed to load"));
      }, { once: true });
      document.head.append(script);
    });
  }

  // 共享同一个 ASCII canvas 控制器：light 与 full 复用同一实例，避免重复 ResizeObserver / 双 rAF。
  let asciiReady;
  let asciiFactoryWrapped = false;

  function ensureAscii() {
    if (!asciiReady) {
      asciiReady = (window.createAxonAscii
        ? Promise.resolve()
        : loadClassic("./gradient-ascii.js?v=wide")
      ).then(() => {
        if (asciiFactoryWrapped || typeof window.createAxonAscii !== "function") return;
        const original = window.createAxonAscii;
        let shared;
        window.createAxonAscii = canvas => {
          if (!shared) shared = original(canvas);
          return shared;
        };
        asciiFactoryWrapped = true;
      });
    }
    return asciiReady;
  }

  function whenIdle(callback, timeout = 1600) {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(() => callback(), { timeout });
    } else {
      window.setTimeout(callback, 600);
    }
  }

  // 轻量模式：只加载 3 KB 的 ASCII canvas，最多 1 层动效；暂停/切回动效时正确停止或重启 rAF。
  let lightStarted = false;
  let lightDraw;
  let lightFrame;
  let lightUserPaused = false;

  function stopLightFrame() {
    if (lightFrame !== undefined) cancelAnimationFrame(lightFrame);
    lightFrame = undefined;
  }

  function tickLight(now) {
    lightFrame = undefined;
    if (activeMode !== "light") return;
    if (document.documentElement.dataset.motionMode !== activeMode) {
      applyMode();
      return;
    }
    if (!lightDraw || lightUserPaused || document.hidden) return;
    lightDraw(now / 1000);
    lightFrame = requestAnimationFrame(tickLight);
  }

  function syncLightFrame() {
    if (!lightStarted) return;
    if (activeMode !== "light") {
      stopLightFrame();
      if (activeMode === "off") button.hidden = true;
      return;
    }
    const paused = lightUserPaused;
    button.hidden = !lightDraw;
    button.dataset.motionPaused = String(paused);
    button.textContent = t(paused ? "启用动效" : "暂停动效");
    if (!lightDraw || paused || document.hidden) {
      stopLightFrame();
      return;
    }
    if (lightFrame === undefined) lightFrame = requestAnimationFrame(tickLight);
  }

  function onLightButtonClick() {
    if (activeMode !== "light") return;
    lightUserPaused = !lightUserPaused;
    syncLightFrame();
  }

  function startLight() {
    if (lightStarted) {
      syncLightFrame();
      return;
    }
    if (activeMode !== "light") return;
    lightStarted = true;
    ensureAscii().then(() => {
      lightDraw = window.createAxonAscii?.(document.querySelector("#gradient-ascii"));
      if (!lightDraw) return;
      button.addEventListener("click", onLightButtonClick);
      syncLightFrame();
    }).catch(() => { /* 静态 poster 保留。 */ });
  }

  // 完整模式：按依赖顺序加载重脚本，最后启动 motion.js。
  let fullStarted = false;
  let petLoaded = false;

  async function loadFull() {
    if (fullStarted || activeMode !== "full") return;
    fullStarted = true;
    try {
      await ensureAscii();
      await loadClassic("./three-0.150.1.min.js");
      await loadClassic("./fluid.js");
      await loadClassic("./particles.js?v=live-scatter");
      await loadClassic("./motion-canvas.js");
      await import("./motion.js?v=live-scatter");
    } catch {
      // WebGL 或脚本不可用时保持静态 poster，不抛出控制台错误。
    }
  }

  // 桌宠在所有模式都保留（移动端/低端/reduced-motion 只显示静态小图，不加载动画精灵图）。
  function loadPet() {
    if (petLoaded) return;
    petLoaded = true;
    import("./site-pet.js?v=site-optimization").catch(() => {});
  }

  function applyMode() {
    const mode = publishMode();
    loadPet();
    if (mode === "light") {
      if (lightStarted) syncLightFrame();
      else startLight();
      return;
    }
    stopLightFrame();
    // 非 full 模式由 motion-boot 统一管理按钮显隐/状态；full 模式由 motion.js 独占管理。
    if (mode === "off") {
      button.hidden = true;
      button.dataset.motionPaused = "true";
    }
    if (lightStarted) syncLightFrame();
    if (mode === "full") loadFull();
  }

  function schedule() {
    publishMode();
    whenIdle(applyMode);
  }

  function onFirstInteraction() {
    applyMode();
  }

  const interactionEvents = ["pointerdown", "keydown", "touchstart", "wheel"];
  for (const type of interactionEvents) {
    addEventListener(type, onFirstInteraction, { once: true, passive: true });
  }

  reduced.addEventListener("change", applyMode);
  compact.addEventListener("change", applyMode);
  finePointer.addEventListener("change", applyMode);
  let resizeTimer;
  addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(applyMode, 120);
  }, { passive: true });

  document.addEventListener("visibilitychange", () => {
    if (lightStarted) syncLightFrame();
  });

  if (document.readyState === "complete") schedule();
  else addEventListener("load", schedule, { once: true });
})();
