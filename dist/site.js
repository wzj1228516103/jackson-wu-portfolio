import { locale, t } from "./localize.mjs";
import { setupProjectVideo } from "./project-video.mjs?v=site-optimization";
import { chatConfig } from "./site-config.mjs";

(() => {
  const filters = document.querySelector(".filters");
  const cards = [...document.querySelectorAll(".project-card")];
  const count = document.querySelector("#project-count");
  const status = document.querySelector("#filter-status");

  function whenIdle(callback, timeout = 1500) {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(() => callback(), { timeout });
    } else {
      window.setTimeout(callback, 600);
    }
  }

  filters.hidden = false;
  filters.addEventListener("click", event => {
    const clicked = event.target.closest("[data-filter]");
    if (!clicked) return;

    const category = clicked.dataset.filter;
    for (const button of filters.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button === clicked));
    }
    for (const card of cards) {
      card.hidden = category !== "all" && !card.dataset.category.split(" ").includes(category);
    }

    const total = cards.filter(card => !card.hidden).length;
    const message = t("正在展示 {count} 个项目", { count: total });
    count.textContent = String(total).padStart(2, "0");
    count.setAttribute("aria-label", message);
    status.textContent = message;
    document.querySelector(".project-scroll").scrollTop = 0;
  });

  function highlightLocation() {
    const active = location.hash || "#profile";
    for (const link of document.querySelectorAll(".profile-nav a, .project-card, .essay-card")) {
      if (link.getAttribute("href") === active) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  }

  async function showProjectStars() {
    let stars;
    try {
      const response = await fetch("./project-stars.json");
      if (!response.ok) return;
      stars = await response.json();
    } catch {
      return;
    }
    if (!stars || typeof stars !== "object") return;

    const format = new Intl.NumberFormat(locale);
    for (const card of cards) {
      const repo = card.dataset.githubRepo;
      if (!repo) continue;
      const total = stars[repo];
      if (!Number.isSafeInteger(total) || total < 0) continue;

      const badge = card.querySelector(".project-stars");
      if (!badge) continue;
      const count = format.format(total);
      badge.textContent = "★ " + count;
      const label = t("GitHub 星标数：{count}", { count });
      badge.setAttribute("aria-label", label);
      badge.title = label;
      badge.hidden = false;
    }
  }

  // 重型脚本按需加载：贡献日历与 AI 问答都不在首屏关键路径上。
  function bootContributions() {
    if (!document.querySelector("#contributions")) return;
    whenIdle(() => {
      import("./contributions.js?v=site-optimization").catch(() => {});
    });
  }

  function bootChat() {
    const footer = document.querySelector(".chat-footer");
    if (!footer) return;
    const endpoint = (footer.dataset.chatEndpoint || chatConfig?.endpoint || "").trim();
    if (!endpoint) return; // 未配置 endpoint 时不下载 chat.js，入口保持隐藏。
    whenIdle(() => {
      import("./chat.js?v=site-optimization").catch(() => {
        footer.hidden = true;
      });
    }, 900);
  }

  addEventListener("hashchange", highlightLocation);
  setupProjectVideo(cards, highlightLocation);
  highlightLocation();
  showProjectStars();
  bootContributions();
  bootChat();
})();
