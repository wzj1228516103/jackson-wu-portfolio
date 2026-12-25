# 作品集问答部署

首页在 GitHub Pages 上运行。FastAPI 服务独立部署，通过 HTTPS 接收问题并流式返回带来源的答复。基础资料取自网站当前的公开简历和三个代表项目。

## 与线上作品集前端的接口约定

当前 GitHub Pages 作品集前端（配置在 [`dist/site-config.mjs`](../dist/site-config.mjs)）实际对接的是线上 `portfolio-agent` 网关（Nginx 反向代理到私有的 `jacksonwu-agent` 服务，模型为服务端现有 DeepSeek 配置），约定三条同源路径：

- `GET /portfolio-agent/health`：返回 `200 {"status":"ok"}`，供前端 4 秒探活；跨域调用时必须返回允许页面 Origin（`https://wzj1228516103.github.io`）的 `Access-Control-Allow-Origin`。
- `POST /portfolio-agent/chat/access`：提交 Turnstile `challengeToken`（续期时附带 `accessToken`/`sessionId`），返回 `{ "accessToken": "...", "expiresIn": 秒, "continued": true|false }`。
- `POST /portfolio-agent/chat/stream`：请求体 `{ "message": "...", "sessionId"?: "...", "accessToken": "..." }`，返回 SSE：`data: {"type":"delta","text":"..."}`、`data: {"type":"error","code":"..."}`、`data: {"type":"done","text":"...","sessionId":"..."}`；响应需带正确的 CORS 头。

本目录 `chat/` 下的 FastAPI 应用只暴露 `GET /health` 与 `POST /api/chat`，请求体与 SSE 事件格式与上述 `portfolio-agent` 网关不同，也没有 Turnstile 换票接口；不能直接把 `dist/site-config.mjs` 指向 `/api/chat`。它保留作独立/本地部署参考，若要替换线上网关需先补齐 `/chat/access`、`/chat/stream`（SSE `type` 字段）与 Turnstile 校验契约。

切换 API 域名时只需修改 `dist/site-config.mjs` 的 `CHAT_API_DOMAIN`（自动派生 health/access/stream 三条地址），并确认 `health` 对 `https://wzj1228516103.github.io` 返回 200 与 ACAO。前端在健康检查失败、超时、断连、不可恢复的非 2xx 或 Turnstile 拒绝时会自动隐藏 AI 入口；可恢复错误（HTTP 429、带 session 的 404 会话过期、503 `chat_capacity`/`session_capacity`、409 `session_busy`，以及 `/chat/access` 的 429/5xx）保留入口并显示提示/倒计时。

## 启动服务

在仓库根目录运行以下命令。编辑 `chat/.env`，填写模型接口根地址、模型名和所需的密钥。模型接口需支持兼容 Chat Completions 的流式请求。

```sh
cp chat/.env.example chat/.env
docker build -f chat/Dockerfile -t jacksonwu-portfolio-chat .
docker run -d --name jacksonwu-portfolio-chat --restart unless-stopped \
  --env-file chat/.env -p 127.0.0.1:8000:8000 jacksonwu-portfolio-chat
curl --fail http://127.0.0.1:8000/health
```

给 `/api/chat` 配置 HTTPS 反向代理，关闭响应缓冲并保留流式响应。若通过可信反向代理转发客户端 IP，由代理覆盖客户端传入的 `X-Forwarded-For`，并用 `FORWARDED_ALLOW_IPS` 指定应用实际连接的代理地址。进程内限流适用于单进程部署。

如自行部署本 FastAPI 服务，需要另行提供与上面线上 `portfolio-agent` 网关一致的 `/portfolio-agent/health`、`/chat/access`、`/chat/stream` 路由、SSE 事件格式与 Turnstile 校验，并在 [`dist/site-config.mjs`](../dist/site-config.mjs) 中将 `CHAT_API_DOMAIN` 指向对应域名。浏览器来源由 `PORTFOLIO_ALLOWED_ORIGINS` 配置。

## 接入审核后的笔记

把允许公开引用的 Markdown 或纯文本副本放入服务器上的专用目录，再添加 `manifest.json`。每项填写文件相对路径、标题和可公开访问的 HTTPS 出处。清单可列出最多 20 份资料，每份最长 2,000 字符。

```json
[
  {
    "title": "公开笔记标题",
    "url": "https://example.com/notes/public-note",
    "file": "public-note.md"
  }
]
```

把专用目录以只读方式挂载到容器内，例如使用 `--mount type=bind,src=/srv/portfolio/approved,dst=/approved,readonly`，并将 `PORTFOLIO_CHAT_NOTE_DIR` 设为 `/approved`。更新清单或笔记后重启服务。公开简历或项目正文更新后，重新构建服务镜像即可同步。
