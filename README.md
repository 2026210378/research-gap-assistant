# 文献缺口挖掘助手（Research-Gap Mining Assistant）

面向研究生开题/论文写作的网页版 AI 工具：输入一批文献 → 逐篇抽取证据 → 跨篇识别四类研究缺口 → 给出 3–5 个带原文证据的选题与研究设计；证据可回到页码/段落高亮；结果可导出 Markdown/PDF/Word。

## 当前交付

- 版本：06-MVP v0.7.0（M5 安全/限额完成；M4 全链路已签收）
- 代码：`06-MVP/`（FastAPI + SQLite + 外部私有 HF Dataset 对话记忆 + 原生 HTML/CSS/JS）
- 文档：`01-需求确认清单.md`、`02-产品形态说明书.md`、`03-竞品分析报告.md`、`04-PRD.md`、`05-原型/`
- 测试与验收：`tests/report.md`（Test 独立执行；Accept 只读判定；用户终裁）
- 版本快照：`versions/`（含 06-MVP v0.4.2 / v0.6.1 / v0.7.0 等）
- 过程证据：`过程证据/`（访谈、产品形态比较、PRD 评审、阶段五试用记录、验收报告、脱敏决策记录）

## 公网演示

公网链接待部署平台确认后补充。2026-12-05 实测 HF 免费 Docker Space 需 PRO（402）；用户选择先完成代码/测试/GitHub/过程包，部署平台稍后确定。

## 本地运行

```powershell
cd 06-MVP
py -m venv .venv
.\.venv\Scripts\activate
pip install -r requirements.txt
# 密钥放在仓库外：C:\Users\<你>\.gap-miner\secrets.env，或 APP_SECRETS_FILE 指向
uvicorn app.main:app --host 127.0.0.1 --port 7860
```

打开 `http://127.0.0.1:7860`，用预置演示账号登录。详细 API、环境变量、安全与限制见 `06-MVP/README.md`。

## 部署与冷启动

- 目标形态：Hugging Face Spaces Docker（`gap-miner-demo`）+ 私有 Dataset（`gap-miner-memory`）；Space 需在 Settings → Secrets 配置 `DEEPSEEK_*`、`BAIDU_OCR_*`、`HF_TOKEN`、`HF_DATASET=2026210378-zm/gap-miner-memory`、`DEMO_*`、`SESSION_SECRET`，Space 内 `HF_ENDPOINT=https://huggingface.co`。
- 免费 Docker Space 当前返回 402（free cpu-basic 需 PRO）；平台/订阅尚未确定，公网链接待补。
- Space 休眠/重启后当前会话临时 PDF/页文本清空；对话记忆在外部 HF Dataset 可用时自动 pull。未配置/不可用时界面提示「外部对话存储未配置/不可用，重启可能丢失；PDF 原文仍不保存」。HF Dataset 写入仅在同步/分析/对话等动作后 best-effort 进行。

## 边界

单一演示账号；不开放注册；PDF 原文/解析全文不持久化；对话记忆仅保存对话消息、文献清单（元数据）与分析结果，可清空；分析调用 DeepSeek 与百度 OCR；请勿上传涉密材料。公网部署、真实 60 篇/本机 50 篇长期时限、真实浏览器兼容性仍属部署前验证项。
