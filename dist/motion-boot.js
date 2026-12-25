import { t } from "./localize.mjs";

// 动效分级：
// - desktop（非低端、非 reduced-motion）：保留完整 5 层动效，重脚本在 idle 或首次交互后加载。
// - light（移动端 / 低端设备）：最多 1 层轻量 ASCII 动效，不下载 three.js 与重粒子脚本。
// - off（prefers-reduced-motion / saveData）：只保留静态 poster，不加载任何动效脚本。
(() => {
  const compact = matchMedia("(max-width: 800px)");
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
    if (compact.matches || lowEnd) return "light";
    return "full";
  }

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

  function whenIdle(callback, timeout = 1600) {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(() => callback(), { timeout });
    } else {
      window.setTimeout(callback, 600);
    }
  }

  // 轻量模式：只加载 3 KB 的 ASCII canvas，最多 1 层动效。
  let lightStarted = false;
  let lightDraw;
  let lightFrame;
  let lightPaused = false;

  function stopLightFrame() {
    cancelAnimationFrame(lightFrame);
    lightFrame = undefined;
  }

  function tickLight(now) {
    if (!lightPaused && !document.hidden) lightDraw?.(now / 1000);
    lightFrame = requestAnimationFrame(tickLight);
  }

  function syncLightButton() {
    button.dataset.motionPaused = String(lightPaused);
    button.textContent = t(lightPaused ? "启用动效" : "暂停动效");
  }

  function startLight() {
    if (lightStarted || currentMode() === "off") return;
    lightStarted = true;
    loadClassic("./gradient-ascii.js?v=wide").then(() => {
      lightDraw = window.createAxonAscii?.(document.querySelector("#gradient-ascii"));
      if (!lightDraw) return;
      lightPaused = reduced.matches;
      button.hidden = false;
      syncLightButton();
      button.addEventListener("click", () => {
        lightPaused = !lightPaused;
        syncLightButton();
      });
      if (!lightFrame) lightFrame = requestAnimationFrame(tickLight);
    }).catch(() => { /* 静态 poster 保留。 */ });
  }

  // 完整模式：按依赖顺序加载重脚本，最后启动 motion.js。
  let fullStarted = false;
  let petLoaded = false;

  async function loadFull() {
    if (fullStarted || currentMode() !== "full") return;
    fullStarted = true;
    try {
      await loadClassic("./gradient-ascii.js?v=wide");
      await loadClassic("./three-0.150.1.min.js");
      await loadClassic("./fluid.js");
      await loadClassic("./particles.js?v=live-scatter");
      await loadClassic("./motion-canvas.js");
      await import("./motion.js?v=live-scatter");
    } catch {
      // WebGL 或脚本不可用时保持静态 poster，不抛出控制台错误。
    }
  }

  function loadPet() {
    if (petLoaded || currentMode() !== "full") return;
    petLoaded = true;
    import("./site-pet.js?v=site-optimization").catch(() => {});
  }

  function schedule() {
    const mode = currentMode();
    if (mode === "off") return;
    whenIdle(() => {
      if (mode === "light") startLight();
      else if (mode === "full") {
        loadFull();
        loadPet();
      }
    });
  }

  function onFirstInteraction() {
    if (currentMode() === "light") startLight();
    else if (currentMode() === "full") {
      loadFull();
      loadPet();
    }
  }

  const interactionEvents = ["pointerdown", "keydown", "touchstart", "wheel"];
  for (const type of interactionEvents) {
    addEventListener(type, onFirstInteraction, { once: true, passive: true });
  }

  reduced.addEventListener("change", () => {
    if (reduced.matches) {
      lightPaused = true;
      stopLightFrame();
      if (button.hidden === false && lightStarted) syncLightButton();
    } else {
      schedule();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopLightFrame();
    else if (lightDraw && !lightFrame && !reduced.matches) lightFrame = requestAnimationFrame(tickLight);
  });

  if (document.readyState === "complete") schedule();
  else addEventListener("load", schedule, { once: true });
})();
