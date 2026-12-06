# 06-MVP · Lumen（文献缺口挖掘助手）

> **Hands off the chores, head on the research.**

- 版本：v0.8.0（M5-A 安全/限额 + translations 持久化闭环 + Render 公网部署）
- 依据：`04-PRD.md` v0.8、`01-需求确认清单.md` v0.13
- 技术栈：FastAPI + SQLite（运行期缓存）+ 外部私有 HF Dataset（对话记忆持久化）+ 原生 HTML/CSS/JS

## 公网演示地址

- 常驻演示链接（不依赖本机开机）：https://research-gap-assistant.onrender.com
- 登录账号：`demo`（密码由服务端环境变量 `DEMO_PASSWORD` 配置，不在仓库中）。
- 部署方式：Render 免费档 Web Service，连接 GitHub `main` 分支，根目录 `06-MVP/`，Python 3.12，启动命令 `uvicorn app.main:app --host 0.0.0.0 --port $PORT`，健康检查路径 `/api/health`。
- 说明：免费档闲置约 15 分钟会休眠，首次点开冷启动约 1 分钟，随后恢复正常；`HF_TOKEN` 未配置时对话记忆降级为当次会话内存，不影响启动与主要功能。
- 本地运行：见下文「本地启动」，默认 `http://127.0.0.1:7860`。

## 当前进度（M5-A）

已完成：

- 单一演示账号登录/退出；会话创建、历史列表、详情、删除、清空；HF 对话记忆同步。
- PDF/文本/在线检索导入；PyMuPDF 解析、百度 OCR、自动重试、导入校验。
- 文献元数据持久化：authors、year、journal、doi、url、volume、issue、pages、abstract；旧库自动迁移。
- DeepSeek 逐篇结构化抽取：研究问题、方法、数据、结论、局限、未来工作、5–8 条证据；JSON 修复重试。
- 证据服务端定位：页码纠错、文档级字符偏移、`located/manual_review`、OCR 页标记、粘贴文本段落定位。
- 四类缺口归并与校验：结论冲突/方法与数据/作者未来工作/跨文献空白；≥3 个且 ≥2 类，否则失败不编造。
- 3–5 个带证据选题与研究设计；服务端计算四维 metrics、综合 score 与排名；非法引用/数量不足修复重试。
- 后台 JobManager：单账号 1 个、单会话 1 个、每日 3 次；本机并发 4/公网 2；阶段/进度/当前篇名/token 可查询。
- 结果写入 SQLite `results`；结果/对话消息写入后 best-effort 后台同步 HF 快照（不阻塞，失败仅日志）。
- M4-A 后端：AI 多轮对话（最近 50 条记忆、只引用已有结果/证据、不修改结果）、标题/摘要/结论/正文 AI 翻译（轻量模型、进程内缓存）、批内查重（字符 3-gram 余弦）、期刊分区 CSV、GB/T 7714 与 APA 7th 引用、Markdown/PDF/Word 三格式导出。
- 导出含项目信息、文献与引用、缺口、选题/研究设计、证据、查重摘要、分区、token；不含全文/页文本；manual_review 证据需确认。
- 解析文本只存本地 `data/conversations/<conversation_id>/`；进程启动清空全部 runtime，退出登录清空全部，运行期每 30 分钟清理超过 8h 会话目录和 `.upload-*` 残留；SQLite 记忆/元数据/结果保留。
- M4-B 前端（`static/`）：移植 05 原型的水玻视觉、欢迎页与六步向导；登录不预填密码，支持退出、对话历史、新建会话与隐私说明。
- 导入与解析 UI 全部接真实 API：PDF 多文件上传进度、单篇结果/错误/尝试次数/重试与补录，粘贴文本，在线检索并勾选导入，解析状态与 OCR 标记。
- 分析启动后每 2 秒轮询阶段、完成数/总数、当前篇名、token 与进度环；完成后进入真实结果。
- 结果页使用真实数据绘制概览 KPI、四类缺口环图/图例、证据定位状态、选题综合评分与优先选题图；选题卡含分数环、四维指标、理由、研究问题/切入点/可行性/设计与证据。
- 缺口卡支持四类筛选、零态、证据胶囊与 A/B 冲突列；证据清单支持筛选和连续上/下条导航。证据阅读器按真实 pages/paragraphs API 使用 `char_start/char_end` 精确高亮；`manual_review` 不跳转、不高亮；历史会话明确「原文未保留」。
- AI 对话 POST/GET 持久化；翻译的标题/摘要/结论随分析自动生成，正文按需调用 `/translate`，支持原文/译文切换与 AI 标识；查重、分区 CSV、GB/T 与 APA 引用切换；MD/PDF/Word 导出含章节预览、人工核对确认、服务端文件名与错误处理。
- 对话历史支持只读回看与清空；中/英切换默认跟随浏览器语言且不重跑结果；375px 响应式布局。
- v0.6.1 修复：导出文件名统一为 `<项目名>_<YYYYMMDD_HHMM>.<ext>`；分析抽取增加 `translations`，旧结果无翻译时前端自动补译且无需用户点击；`/api/config` 增加 `hf_configured` / `memory_persistent`，外部对话存储不可用时在登录后、结果页与历史抽屉显示明确降级提示。
- v0.7.0 M5-A：translations 仅在分析后写入进程内 `TranslationService` 缓存，保存前从结果副本删除；results、snapshot 与 HF payload 均不含 translations。缓存 key 与 `/translate` 完全一致，命中不调用 LLM。
- v0.7.0 安全：所有 unsafe 请求校验 Origin/Referer 与 Host 同源；登录、导入、检索、对话、翻译、分析、记忆 sync 均有限流；安全响应头、生产 HSTS、禁用 FastAPI docs/openapi；异常响应不包含内部路径或密钥。
- M4-B 前端在 `static/` 完成；M4-A API 契约保持不变。前端无模拟/占位数据，所有列表与图表来自真实接口。

## M5-A 自测

- 使用临时 `DATA_DIR` 与本地桩 LLM 自测；主流程覆盖登录、新建会话、粘贴 3 篇、分析、结果与翻译自动展示。
- translations 闭环：结果 API、SQLite save_result、`store.snapshot()` 与录制 HF payload 均无 translations；自动翻译 3 次 `/translate` 均为进程缓存命中，桩 LLM translation 调用数为 0。
- CSRF：伪造 Origin / Referer 返回 403；同源 Origin、无 Origin（非浏览器/TestClient）、同源 Referer 通过；https base_url 下 https/http Origin 只要 Host 一致均通过。
- 限流：登录第 6 次、导入第 11 次、检索第 21 次、对话第 21 次、翻译第 21 次、分析启动第 11 次、sync 第 11 次均返回 429，含中文 detail 与 Retry-After。
- 安全头：CSP、nosniff、Referrer-Policy、X-Frame-Options 全响应存在；生产环境 HSTS 存在；`/docs`、`/redoc`、`/openapi.json` 均为 404；内部异常返回通用中文 500，不泄露路径/密钥；69 篇分析预检返回 409（预计 71 次 LLM 调用 > 70）。
- Edge headless 正常流程 0 console error；未调用真实 DeepSeek / 百度 OCR / HF。

## 待完成（M5 后续）

- 验收、回归测试与公网部署。

## 导入、解析与分析 API（M2/M3）

所有接口需要先登录（Session Cookie）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/config` | 公开配置；含 `hf_configured` 与 `memory_persistent`，供前端展示外部存储降级提示 |
| POST | `/api/conversations/{id}/papers` | multipart 字段 `files`（可多个）导入 PDF；返回每篇 `ok`/`document`/`error`/`attempts` |
| POST | `/api/conversations/{id}/text` | JSON `{"title": "可选", "text": "正文"}`；按空行分段，`source_type=text`、`page_count=0` |
| POST | `/api/conversations/{id}/papers/{doc_id}/text` | 为 failed/metadata 文献补录全文；保留 `doc_id` 与标题，状态转 `success` |
| POST | `/api/conversations/{id}/papers/{doc_id}/retry` | 用保留的原始 PDF 重试解析；临时文件不存在时返回 409 与原因 |
| DELETE | `/api/conversations/{id}/papers/{doc_id}` | 删除单篇文献及其页文本/原始临时 PDF |
| GET | `/api/conversations/{id}/papers` | 文献元数据、总数、可分析数、`can_analyze` |
| GET | `/api/conversations/{id}/papers/{doc_id}/pages` | 返回页文本 `pages`（页码/原文/字符偏移/OCR 标记）、`paragraphs`（粘贴文本段落偏移，PDF 为 []）、`full_text_len`、`page_count`；无页文本或跨会话 404 |
| POST | `/api/conversations/{id}/search` | JSON `{"query": "...", "kind": "keyword/doi/title", "limit": 20}`；五个开放源检索 |
| POST | `/api/conversations/{id}/search/import` | JSON `{"items": [检索结果...]}`；OA PDF 下载解析，无 OA 建 metadata-only |
| POST | `/api/conversations/{id}/analysis` | 启动后台分析；202；已有任务 409、篇数不足 409、LLM 调用预算超 70 409、日限额 429、Key 未配置 503 |
| GET | `/api/conversations/{id}/analysis` | 当前任务状态：idle/queued/running/completed/failed，phase/completed/total/current_title/tokens/result_ready/error |
| GET | `/api/conversations/{id}/results` | 分析结果 JSON；无结果 404；不含页文本/全文/提示词 |
| POST | `/api/conversations/{id}/chat` | JSON `{"message":"..."}`；多轮对话，携带文献元数据、缺口/选题/证据摘要和最近 50 条消息；返回 reply/tokens/message_id |
| GET | `/api/conversations/{id}/messages` | 返回 `{items:[id,role,content,created_at],total}` |
| POST | `/api/conversations/{id}/translate` | JSON `{"document_id":1,"scope":"title\|abstract\|conclusion\|body","target_language":"zh\|en"}`；返回 original/translated/label/cached；分析阶段预热的标题/摘要/结论命中缓存不调 LLM |
| GET | `/api/conversations/{id}/plagiarism` | 批内 3-gram 余弦查重；返回相似对、分数、高相似标记与片段 |
| POST | `/api/conversations/{id}/partition` | multipart `file` CSV（utf-8-sig）；ISSN 优先、刊名兜底 |
| GET | `/api/conversations/{id}/partition` | 当前分区状态；未配置/未匹配明确 |
| GET | `/api/conversations/{id}/citations?format=gbt\|apa` | GB/T 7714-2015 或 APA 7th 引用 |
| POST | `/api/conversations/{id}/export` | JSON `{"format":"md\|pdf\|docx","confirm_manual_review":false}`；manual 证据未确认返回 409 |

检索结果字段：`title`、`authors`、`year`、`journal`、`abstract`、`doi`、`url`、`volume`、`issue`、`pages`、`oa_pdf_url`、`source`、`retrieved_at`；响应另含 `sources_errors`。不接 CNKI/Google Scholar，不绕过付费墙，只使用检索源给出的 OA PDF 链接。

文献状态值：`parsing`（解析中）、`success`（成功）、`ocr`（OCR 成功）、`failed`（失败）、`metadata`（仅元数据）。
仅 `success` / `ocr` 计入可分析篇数；少于 3 篇时 `can_analyze=false`（导入本身不强制凑满 3 篇）。

分析结果字段：

- 顶层：`version`、`created_at`、`language`、`documents`、`extractions`、`extraction_errors`、`evidence`、`evidence_summary`、`gaps`、`gap_summary`、`topics`、`tokens`、`token_usage`、`models`。
- `documents[]`：文献元数据（authors/year/journal/doi/url/volume/issue/pages/abstract、source_type/status/ocr/page_count/truncated），不包含全文。
- `extractions[]`：逐篇抽取结果（document_id/document_title/bibliographic/research_question/method/data/conclusion/limitations/future_work/evidence_ids/truncated）。分析时生成的 `translations` 只写入进程内翻译缓存，保存前从结果副本删除，因此 results/snapshot/HF payload 均不含 translations；旧结果由前端加载时自动调用 `/translate` 补译。
- `gaps[]`：`id/type/type_index/type_label/description/desc/evidence_ids/refs/document_ids`。
- `topics[]`：`id/title/research_question/q/entry_point/entry/gap_ids/evidence_ids/refs/feasibility/feas/design/scores/metrics/score/reasons/reason/rank`。
- 兼容 05 原型的 `metrics{evidence,feasibility,novelty,effort,overall}`、`score` 与 `rank` 均由服务端计算；`rank` 按综合分降序。
- `evidence[]`：`id/document_id/document_title/page_no/para_no/char_start/char_end/quote/kind/status/ocr`；粘贴文本 `page_no=0` 并带 `para_no`。
- 不返回 `full_text`、页/段落原文数组或提示词；`documents[].pages` 仅为卷期页码元数据字符串。
- 查重/分区在结果存在时会写回 `results`；翻译缓存与分区 CSV 仅进程内存，不持久化。分析阶段生成的 title/abstract/conclusion 译文会在保存结果前预热翻译缓存，后续 `/translate` 命中缓存不调 LLM。
- 导出文件名 `<项目名>_<YYYYMMDD_HHMM>.<ext>`（例如 `项目_20261205_1302.md`），PDF 使用 CJK 字体，Word 使用 python-docx；Manual review 证据未确认时返回 409 和待核对 ID。

本地运行数据：

- 上传原件：`data/uploads/<conversation_id>/`
- 解析文本：`data/conversations/<conversation_id>/<doc_id>.json`
- 以上目录由根目录 `.gitignore` 排除，不提交仓库，也不写入 HF Dataset。
- 进程启动清空全部 runtime 目录；退出登录清空全部；后台每 30 分钟清理超过 8 小时会话目录、孤儿目录，并递归清理有效目录中的 `.upload-*` 残留。SQLite 对话记忆、文献元数据和分析结果保留。

## 本地运行

```powershell
# Python 3.11+
py -m venv .venv
.\.venv\Scripts\activate
pip install -r requirements.txt

# 密钥放在仓库外：C:\Users\<你>\.gap-miner\secrets.env
# 或设置 APP_SECRETS_FILE 指向该文件；不要提交 .env
uvicorn app.main:app --host 127.0.0.1 --port 7860
```

打开 `http://127.0.0.1:7860`，用 `DEMO_USERNAME` / `DEMO_PASSWORD` 登录。

前端为无构建步骤的原生静态资源：`static/index.html`、`static/app.css`、`static/app.js`，由 FastAPI 直接提供。

## 环境变量

见 `.env.example`。关键项：

- `DEMO_USERNAME`、`DEMO_PASSWORD`、`SESSION_SECRET`
- `DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL=deepseek-v4-pro`、`DEEPSEEK_LIGHT_MODEL=deepseek-flash`
- `BAIDU_OCR_API_KEY`、`BAIDU_OCR_SECRET`、`BAIDU_OCR_ENDPOINT=accurate_basic`
- `HF_TOKEN`、`HF_ENDPOINT`、`HF_DATASET=2026210378-zm/gap-miner-memory`
- `HF_SPACE=2026210378-zm/gap-miner-demo`

## 安全约束

- 仓库不含 `.env`、真实密钥、数据库、用户数据；只保留 `.env.example`。
- PDF 原文、解析全文与临时文件仅存本地运行目录，删除文献/会话时清理，不写入 HF Dataset 或对话记忆快照。
- OCR Key/Secret 与 access_token 不进入响应或日志；HTTPX 请求级 INFO 日志已关闭，避免 URL 中的 token 落日志。
- OA PDF 下载仅接受标准 IPv4/IPv6 或域名，拒绝 `127.1`、整数、十六进制、八进制等非规范数字主机。
- 下载请求前及每次重定向前均校验 DNS 的全部解析 IP，任一经由 private/loopback/link-local/reserved/multicast/unspecified 即拒绝；连接固定到已校验 IP，避免 DNS rebinding，私网重定向不访问。
- 对话记忆仅保存对话消息、上传文献清单（元数据）与分析结果；不保存 PDF 原文与 translations。
- 外部对话存储不可用时降级为当前实例内存，并在界面提示「重启可能丢失」。
- 单一演示账号；不开放注册、邀请码、找回密码。
- CSRF：POST/PUT/PATCH/DELETE 校验 Origin（无 Origin 时回退 Referer）的 host 与请求 Host 一致；http/https 均可以兼容反向代理；无来源头允许非浏览器客户端/TestClient。失败返回 403。
- 进程内滑动窗口限流（按客户端 IP，60 秒）：登录 5；PDF/文本上传、检索导入、补全文共用 10；在线检索 20；AI 对话 20；翻译 20；分析启动 10（每日 3 次限额仍生效）；对话记忆 sync 10。超限返回 429、中文 detail 与 Retry-After。
- 单次分析预检 `文献数 + 2 次综合`，上限 70 次 LLM 调用；超出时在启动前返回 409。
- 所有响应设置 CSP、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-Frame-Options: DENY`；生产环境增加 HSTS。
- 禁用 `/docs`、`/redoc`、`/openapi.json`；未处理异常返回通用中文 500，不向响应泄露路径、密钥或堆栈。

## 部署（Render）

- 托管平台：Render 免费档 Web Service；连接 GitHub `main` 分支，根目录 `06-MVP/`，Python 3.12，启动命令 `uvicorn app.main:app --host 0.0.0.0 --port $PORT`，健康检查路径 `/api/health`。
- 常驻公网地址：https://research-gap-assistant.onrender.com ；在服务 Environment 中配置 `DEMO_PASSWORD`、`SESSION_SECRET`、`DEEPSEEK_API_KEY`、`BAIDU_OCR_API_KEY`、`BAIDU_OCR_SECRET` 等变量；`HF_ENDPOINT` 本地开发用 `https://hf-mirror.com`，线上用默认 `https://huggingface.co`。
- 对话记忆外部存储：私有 HF Dataset `gap-miner-memory`（或等价外部数据库）；`HF_TOKEN` 未配置时降级为当次会话内存，不影响启动与主要功能。
- 免费档闲置约 15 分钟休眠，冷启动约 1 分钟；公网链接记入 `06-MVP/README.md` 与交付包。
