import { t } from "./localize.mjs";

// 动效分级：
// - full（桌面、非低端、非 reduced-motion）：保留完整 5 层动效与可动桌宠，重脚本在 idle 或首次交互后加载。
// - light（移动端 / 低端设备）：最多 1 层轻量 ASCII 动效，不下载 three.js 与重粒子脚本；桌宠只显示静态图。
// - off（prefers-reduced-motion / saveData）：只保留静态 poster 与静态桌宠，不加载任何动效脚本。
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

  function publishMode() {
    document.documentElement.dataset.motionMode = currentMode();
  }

  publishMode();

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
    if (!lightDraw || lightUserPaused || reduced.matches || saveData || document.hidden) return;
    lightDraw(now / 1000);
    lightFrame = requestAnimationFrame(tickLight);
  }

  function syncLightFrame() {
    if (!lightStarted) return;
    const paused = lightUserPaused || reduced.matches;
    button.hidden = !lightDraw || reduced.matches;
    button.dataset.motionPaused = String(paused);
    button.textContent = t(paused ? "启用动效" : "暂停动效");
    if (!lightDraw || paused || saveData || document.hidden) {
      stopLightFrame();
      return;
    }
    if (lightFrame === undefined) lightFrame = requestAnimationFrame(tickLight);
  }

  function startLight() {
    if (lightStarted) {
      syncLightFrame();
      return;
    }
    if (currentMode() !== "light") return;
    lightStarted = true;
    loadClassic("./gradient-ascii.js?v=wide").then(() => {
      lightDraw = window.createAxonAscii?.(document.querySelector("#gradient-ascii"));
      if (!lightDraw) return;
      button.addEventListener("click", () => {
        if (reduced.matches) return;
        lightUserPaused = !lightUserPaused;
        syncLightFrame();
      });
      syncLightFrame();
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

  // 桌宠在所有模式都保留（移动端/低端/reduced-motion 只显示静态小图，不加载动画精灵图）。
  function loadPet() {
    if (petLoaded) return;
    petLoaded = true;
    import("./site-pet.js?v=site-optimization").catch(() => {});
  }

  function applyMode() {
    publishMode();
    const mode = currentMode();
    loadPet();
    if (mode === "light") startLight();
    else if (mode === "full") loadFull();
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

  reduced.addEventListener("change", () => {
    publishMode();
    if (lightStarted) syncLightFrame();
    if (!reduced.matches) schedule();
  });

  compact.addEventListener("change", () => {
    publishMode();
    if (lightStarted) syncLightFrame();
    if (currentMode() === "full") loadFull();
  });

  document.addEventListener("visibilitychange", () => {
    if (lightStarted) syncLightFrame();
  });

  if (document.readyState === "complete") schedule();
  else addEventListener("load", schedule, { once: true });
})();
