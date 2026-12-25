// AI 问答集中配置。后端交付 API 域名后，只需要填写下面这一行即可切换：
//   const CHAT_API_DOMAIN = "api.jacksonwu.site";
// 留空时 AI 问答入口自动隐藏（不显示死按钮，也不会请求旧裸 IP）。
//
// 域名就绪后会使用以下同源路径：
//   流式问答   https://<CHAT_API_DOMAIN>/portfolio-agent/chat/stream
//   访客换票   https://<CHAT_API_DOMAIN>/portfolio-agent/chat/access
//   健康检查   https://<CHAT_API_DOMAIN>/portfolio-agent/health（GET，200 且返回 {"status":"ok"}）
// Turnstile widget 运行在作品集页面上，公开 site key 保持不变，不需要随 API 域名改动。
//
// AI 问答入口隐藏条件：必填项为空、健康检查超时/非 2xx 或未返回 {"status":"ok"}、请求不可达/超时、
// 不可恢复的非 2xx、/chat/access 400/403、Turnstile 校验失败等，页面其他功能不受影响。
// 可恢复错误保留入口并显示提示/倒计时：HTTP 429、带 session 的 404（会话过期）、
// 503 chat_capacity / session_capacity、409 session_busy，以及 /chat/access 的 429/5xx。
const CHAT_API_DOMAIN = "api.jacksonwu.site";
const chatHost = CHAT_API_DOMAIN.trim()
  .replace(/^https?:\/\//i, "")
  .replace(/\/+$/, "");
const chatBase = chatHost ? `https://${chatHost}/portfolio-agent` : "";

export const chatConfig = {
  endpoint: chatBase ? `${chatBase}/chat/stream` : "",
  accessEndpoint: chatBase ? `${chatBase}/chat/access` : "",
  turnstileSiteKey: "0x4AAAAAAGIUEsPE03CdPc_I",
  healthEndpoint: chatBase ? `${chatBase}/health` : ""
};
