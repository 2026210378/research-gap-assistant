# 测试报告

> 由 Test 角色独立填写；Dev 不得修改本文件。仅在代码开发阶段使用。

- 对应版本：06-MVP v0.7.0（`app.main` version 0.7.0，M5-A 安全/限额 + translations 持久化闭环）；依据 PRD v0.7、开发计划 v0.3
- 测试时间：2026-12-05（M1–M5 各轮；最新 M5 D2 临时 HF 补测 16:16，Asia/Shanghai）
- 执行人：Test（独立 Agent）

## 用例与结果

| 用例 | 命令 | 实际输出摘要 | 结果 |
| -- | -- | ------ | -- |

## 结论

- [ ] 全部通过 → 提交 Accept 验收
- [ ] 存在失败 → 退回 Dev 修复并升版本号

## M2 导入与解析（Test 独立）

- 对应版本：06-MVP v0.2（`app.main` version 0.2.0，M2 导入与解析）；依据 PRD v0.7、开发计划 v0.1
- 测试时间：2026-12-04 17:02（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1
- 测试环境：独立 env `%TEMP%\gap-miner-m2-test.env`，仅设 `APP_ENV=local`、`DEMO_USERNAME=demo`、`DEMO_PASSWORD=<测试密码>`、`SESSION_SECRET=<随机值>`、`DATA_DIR=%TEMP%\gap-miner-test-data`、`PORT=7861`；`APP_SECRETS_FILE` 指向该文件；未读取 `~/.gap-miner/secrets.env`；未配置 `BAIDU_OCR_*` / `HF_*` / `DEEPSEEK_*`。OCR 使用进程内 stub，HTTPX 使用 fake client，未访问外部服务。
- 执行命令（测试脚本在 `%TEMP%`，未提交仓库）：

```powershell
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"
```

- 汇总：14/14 PASS，0 FAIL；退出码 0；总耗时约 1.5s。完整控制台输出见 `%TEMP%\gap-miner-m2-test\last_run.log`。

### 用例与结果（M2）

| 用例 | 命令 | 实际输出摘要 | 结果 |
| -- | -- | ------ | -- |
| T00 测试环境隔离 | `run_m2_tests.py`（统一脚本） | env 仅 6 项；settings：APP_ENV=local、PORT=7861、DATA_DIR 指向临时目录；BAIDU_OCR/HF/DEEPSEEK 均为空。 | PASS |
| T01 未登录 401 / 登录后 200 | 同上 | 未登录 GET papers、POST 上传、POST 文本、POST 重试、DELETE=401×5；错误密码=401；正确登录=200；登录后 GET papers=200 total=0。 | PASS |
| T02 混合上传单篇失败隔离 | 同上 | 有效 PDF ok=true/status=success/page_count=2；docx=`仅支持 PDF（.pdf）…`；损坏 PDF=`PDF 已损坏或无法读取…`；加密 PDF=`PDF 已加密…`；total=3、analyzable=1、can_analyze=false；无 `.upload-*` 残留。 | PASS |
| T03 页文本 char_start/char_end 切片 | 同上 | pages=3，full_text_len=313；page1[0:103] 切片等于页文本；page2.char_start=105=page1.char_end+2；metadata.author=`M2 Test Author`。 | PASS |
| T04 OCR stub 成功/失败/未配置/断网 | 同上 | 未配置：failed，错误含「需要 OCR…未配置」，recognize 调用 0；OCR 失败：failed，`第 1 页 OCR 失败：模拟OCR服务失败`，传入 PNG 16319B；OCR 成功：status=ocr、ocr=true、page.ocr=true、页文本=stub 文本；断网：failed，`OCR 鉴权请求失败，请检查网络连接`；失败均无页文本文件。 | PASS |
| T05 粘贴文本分段与偏移 | 同上 | source_type=text、page_count=0、status=success；3 段偏移 `[(0,14),(16,28),(30,43)]`；full_text_len=43；默认标题=首段。 | PASS |
| T06 文献列表计数与门禁 | 同上 | 初始 0/0/false；parsing+failed 后 total=2、analyzable=0；+2 篇 text 后 total=4、analyzable=2、can_analyze=false；+1 篇 ocr 后 total=5、analyzable=3、can_analyze=true；min=3、max=100。 | PASS |
| T07 重试成功 / 原件删除 409 | 同上 | 失败后原件保留；注入 OCR stub 重试=200 ok=true status=ocr；删除原件后重试=409，detail=`原始 PDF 临时文件已清理…`；已成功状态未被 409 破坏。 | PASS |
| T08 删除单篇清理与计数 | 同上 | 删除 PDF=200，total 2→1、analyzable 2→1，PDF+页文本删除、其他文献保留；删除文本=200，total→0；重复删除=404，detail=`文献不存在`。 | PASS |
| T09 页数/大小/篇数/扩展名上限 | 同上 | config：max_pdf_mb=50、max_pdf_pages=200、max_papers_local=100；200 页=success pages=200；201 页=failed `PDF 超过 200 页上限`；`.txt`=`仅支持 PDF`；伪 PDF=`文件内容不是有效 PDF`；空文件=`文件为空`；>50MiB=`文件超过 50MB 上限` 且 total=0、无 `.upload-*`；第 101 篇 PDF/文本=400 含「最多 100 篇」。 | PASS |
| T10 snapshot 不含页文本/全文 | 同上 | snapshot version=1、conversations=15；本会话 2 篇文献仅 `title/source_type/size_label/status/ocr/page_count`；无 `full_text/pages/paragraphs/char_start/char_end/char_offset_basis`；PDF 与粘贴正文 marker 未出现。 | PASS |
| T11 DocumentTextStore 路径穿越 | 同上 | 12 个非法 conversation_id×3 操作全部 `ValueError`；6 个非法 document_id 全部 `ValueError`；非 dict payload 拒绝；探测路径未创建；合法读写删通过。 | PASS |
| T12 OCR 日志与 token 安全 | 同上 | httpx/httpcore effective level=30/30（WARNING）；源码无含 `access_token/client_secret/api_key` 的日志语句；模拟 quota/网络错误均不含 Key/token；`/api/health` ocr_configured=false 且不含 Key。 | PASS |
| T13 解析失败/删除会话临时文件清理 | 同上 | 解析失败无 `.upload-*` 暂存、原件保留供重试、无页文本；删除会话后 `uploads/<id>` 与 `conversations/<id>` 均清理，DB 无记录、API=404。 | PASS |

### 结论（M2 本轮）

- [x] 全部通过 → 提交 Accept 验收
- [ ] 存在失败 → 退回 Dev 修复并升版本号

M2 必测用例 14/14 PASS，无失败、无阻塞项；建议提交 Accept 进行 M2（导入/解析/OCR/文献元数据/页文本与偏移）验收。

### 范围说明（不计入上述 PASS/FAIL）

- AC-16 在线检索：M2 未实现在线检索 API/UI（README 列为待接入，属 P1/后续里程碑），本轮不判 PASS/FAIL。
- AC-25 的「补全文后转可分析」：已验证仅 success/ocr 计入、<3 不能分析、≥3 可分析；M2 没有对既有文献补全文并转换状态的接口，当前补录路径为粘贴文本新增文献或保留原件重试。如 Accept 要求同一文献状态转换，需后续补齐。
- 页文本读取：M2 未暴露 HTTP 页文本接口，char_start/char_end 由 `DocumentTextStore.load()` 读取本地 JSON 校验；M3 证据阅读器接入时需补读取通道。
- 本轮未覆盖：退出登录/会话超时/重启后的临时文件清理（AC-07）、PRD §6.2 自动重试 2 次、登录/上传限流（AC-20）、公网 60 篇上限（APP_ENV=local 仅验证本机 100 篇）。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M2 修复复测（Test 独立）

- 对应版本：06-MVP v0.2（`app.main` version 0.2.0，M2 修复复测）；依据 PRD v0.7、开发计划 v0.1
- 测试时间：2026-12-04 18:00（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1
- 测试环境：
  - 功能复测：`%TEMP%\gap-miner-m2-fix.env`，仅 `APP_ENV=local`、`DEMO_USERNAME=demo`、`DEMO_PASSWORD=<测试密码>`、`SESSION_SECRET=<随机值>`、`DATA_DIR=%TEMP%\gap-miner-fix-test-data`、`PORT=7863`；`APP_SECRETS_FILE` 指向该文件；未配置 `BAIDU_OCR_*` / `HF_*` / `DEEPSEEK_*`，未读取 `~/.gap-miner/secrets.env`。搜索五源与 OA 下载全部使用 HTTP stub，未访问真实学术源/OA。
  - 公网上限：`%TEMP%\gap-miner-m2-prod.env`，`APP_ENV=production`、`DATA_DIR=%TEMP%\gap-miner-prod-test-data`、`PORT=7862`；TestClient 使用 HTTPS base URL 以携带 Secure Cookie。
  - SSRF 探针：本地临时 HTTP 服务 + 进程内模拟 DNS 解析，未访问外部网络。
- 执行命令：

```powershell
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix-test\run_fix_tests.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix-test\probe_ssrf_dns.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-prod-test\run_prod_limit_test.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"
```

- 输出留档：`%TEMP%\gap-miner-m2-fix-test\last_run.log`、`ssrf_probe.log`、`%TEMP%\gap-miner-m2-prod-test\prod_run.log`、`%TEMP%\gap-miner-m2-test\regression_run.log`。

### 用例与结果（M2 修复复测）

| 用例 | 命令 | 实际输出摘要 | 结果 |
| -- | -- | ------ | -- |
| F00 环境隔离与新端点鉴权 | `run_fix_tests.py` | env 仅 6 项；APP_ENV=local；无 BAIDU_OCR/HF/DEEPSEEK；未登录 search/import/supplement=401,401,401；登录=200。 | PASS |
| F01 在线检索：五源/字段/合并/≥10 | 同上 | items=13、total=13、≥10；五个来源全覆盖；每条 10 个字段齐全且 `retrieved_at` 可解析；DOI/标题重复各合并为 1；Shared.abstract 合并为 Crossref 摘要，TitleOnly.abstract 合并为 PubMed 摘要；五源 HTTP 调用 6 次（PubMed 含 esearch+efetch）。 | PASS |
| F02 检索 kind/逐源失败/脱敏 | 同上 | kind=doi 返回 200 且命中 DOI Test Paper，Crossref/OpenAlex/Semantic/arXiv/PubMed 的 DOI 参数正确；kind=title 返回 200 且 ≥10 条，Crossref `query.title`、arXiv `ti:`、PubMed `[Title]` 正确；非法 DOI=400「DOI 格式不正确」；Crossref HTTP 500 时 `sources_errors={'Crossref':'HTTP 500'}` 且其余 11 条保留；OpenAlex 抛含敏感串异常时 `sources_errors='检索源异常'`，响应无泄漏。 | PASS |
| F03 检索导入：OA/无 OA/下载失败/SSRF | 同上 | 9 条：OA valid=success/pages=1；无 OA=metadata+原文链接；HTML/非 PDF 内容/超 50MB/私网直链/私网重定向/HTTP 500 均降级 metadata 且有明确原因，互不影响；OA 损坏 PDF=failed/attempts=1；analyzable=1；私网地址未被请求；uploads 仅保留 2 个原件、无 `.upload-*` 残留。 | PASS |
| F04 同篇补全文 failed/metadata/success | 同上 | failed 补录：doc_id/标题保留、status=success、ocr=false、page_count=0、analyzable 0→1；metadata 补录：doc_id/标题保留、source_type=search 保留、analyzable 1→2；再加 1 篇 text 后 total/analyzable=3、can_analyze=true；success 文档补录=409「仅解析失败或仅元数据的文献可补录全文」，原文未被覆盖。 | PASS |
| F05 自动重试 3/2/1 次 | 同上 | 可重试 OCR 错误：calls=3、attempts=3、最终 failed、无页文本；第二次成功：calls=2、attempts=2、status=ocr；不可重试 OCR 错误：calls=1、attempts=1；加密/损坏/超 200 页：attempts=1、OCR 调用 0。 | PASS |
| F06 退出登录临时文件清理 | 同上 | 未登录 logout temp_cleaned=false 且文件保留；登录 logout temp_cleaned=true；uploads 与 conversations 根目录清空；app.db 存在；会话、2 篇文献元数据与 results 保留；会话 Cookie 失效（随后 API=401）。 | PASS |
| F07 启动/周期清理 | 同上 | 启动清理：有效未超期目录保留，旧会话目录、孤儿目录、根目录散落文件删除，DB 会话保留；直接调用周期清理 `stats={'removed':1,'kept':2,'errors':0}`，间隔 1800s。 | PASS |
| F08 检索/OA 安全与日志 | 同上 | 9 个字面私网/本地/凭据/非法 scheme URL 全部拒绝且未发起请求；302 重定向到 10.0.0.1 被拒绝且未请求第二跳；OA HTTP 500 错误不含响应体；httpx/httpcore=WARNING；search 源码无 token/key 日志；health 未暴露 Key。 | PASS |
| F09 SSRF：DNS 解析到回环/非规范 IP | `probe_ssrf_dns.py` | `_validate_download_url` 对 `127.1`、`2130706433`、`0x7f000001`、`0177.0.0.1` 返回 ALLOWED；`rebind.test` 模拟解析到 127.0.0.1 后，本地 HTTP 服务的 PDF 被下载成功（`RESULT=DOWNLOADED size=803`）。字面 `127.0.0.1`/`10.0.0.1`/`[::1]` 会被拒绝。 | FAIL |
| F10 公网 60 篇上限 | `run_prod_limit_test.py` | APP_ENV=production、max_papers_public=60；59 篇 metadata + 第 60 篇 text=success（total=60）；第 61 篇 search import/upload/text 均 400，detail 含「公网单次会话最多 60 篇」「当前已有 60 篇」；total 保持 60。 | PASS |
| R01 M2 原有用例回归 | `run_m2_tests.py` | T00–T13 共 14 项全部 PASS：鉴权、混合上传隔离、页文本偏移、OCR stub、粘贴、列表门禁、重试/409、删除清理、上限、snapshot、路径穿越、日志安全、临时文件清理。 | PASS |

### 失败项详情（F09）

- 复现：`probe_ssrf_dns.py` 启动本地 HTTP 服务（127.0.0.1），将测试主机名 `rebind.test` 在进程内解析到 127.0.0.1，再调用真实 `download_oa_pdf`。
- 实际：
  - `_validate_download_url("http://127.1/x.pdf")` → ALLOWED；`2130706433`、`0x7f000001`、`0177.0.0.1` 同样 ALLOWED。
  - `download_oa_pdf("http://rebind.test:<port>/secret.pdf", ...)` → 下载成功（size=803，本地文件存在）。
- 原因：`search.py::_validate_download_url` 只检查 URL 字面主机名/字面 IP，不做 DNS 解析后 IP 校验；重定向虽逐跳校验，仍无法阻止解析到私网的主机名。`127.1` 等非规范 IPv4 写法也只按主机名放行。
- 影响：攻击者可构造或重定向 OA 链接到内网/回环地址；公网 Space 部署下构成 SSRF，可能访问内部服务或元数据地址。
- 建议：在发起请求前及每一跳重定向前解析主机名，校验所有解析结果均为 `is_global`；拒绝非规范数字 IP；必要时固定解析结果或使用域名/IP allowlist，并防止解析与连接之间的 DNS rebinding。

### 结论（M2 修复复测）

- [ ] 全部通过 → 提交 Accept 验收
- [x] 存在失败 → 退回 Dev 修复并升版本号

本轮功能性修复项均通过：AC-16 检索/导入、AC-25 同篇补全文、PRD §6.2 自动重试、退出/启动/周期清理、公网 60 篇上限；M2 原有用例回归 14/14 PASS。**但 F09 证明 OA 下载仍存在 DNS/非规范 IP 的 SSRF 绕过，按安全范围判定为失败并阻塞验收，退回 Dev 修复。**

### 测试脚本修正说明

- F07 首轮失败是测试脚本在已运行 TestClient 之外再启动一个 lifespan，导致 `_temp_cleanup_task` 跨事件循环取消的 RuntimeError；改为单 lifespan 后 PASS，不是实现缺陷。
- 原 M2 回归 T12 首轮断言仍期待旧 OCR 错误文案；Dev 已将可重试错误统一为「OCR 服务暂时不可用或调用受限，请稍后重试」，更新测试断言后 14/14 PASS，不是实现失败。

### 范围与未覆盖项

- 真实外部学术源与真实 OA 下载未调用（按要求使用 HTTP stub）；真实源字段差异、限流/超时和 AC-28「在线检索首批 ≤10 秒」未计时。
- 检索结果字段只在响应中校验；M2 `conversations`/`documents` 未持久化 authors/year/journal/abstract/doi/url，metadata-only 仅保留标题、来源、状态、原文链接提示，M3/M4 回溯/分析前需确认存储方案。
- 真实 OCR、HF Dataset、DeepSeek、登录/上传/检索限流（AC-20）、CSRF、公网 HTTPS 部署未在本轮执行。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；所有新增测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M2 修复复测（F09 SSRF 复验）

- 对应版本：06-MVP v0.2（`app.main` version 0.2.0）；本次 Dev 仅改 `app/search.py` + `README.md`
- 测试时间：2026-12-04 18:12（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1
- 测试环境：
  - SSRF/OA 复验：`%TEMP%\gap-miner-m2-ssrf.env`，仅 `APP_ENV=local`、`DEMO_USERNAME=demo`、`DEMO_PASSWORD=<测试密码>`、`SESSION_SECRET=<随机值>`、`DATA_DIR=%TEMP%\gap-miner-ssrf-test-data`、`PORT=7864`；`APP_SECRETS_FILE` 指向该文件；未配置 `BAIDU_OCR_*` / `HF_*` / `DEEPSEEK_*`，未读取 `~/.gap-miner/secrets.env`。
  - 使用本机临时 HTTP 服务和模拟 DNS 解析，未访问真实外网/学术源/OA/OCR/HF/DeepSeek。F03R 为接通本机服务仅临时允许测试主机解析到 127.0.0.1；F09R 使用未修改的真实 `_is_global_ip`/DNS 校验逻辑。
- 执行命令：

```powershell
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix2\run_ssrf_oa_fix2.py"
$env:GAP_MINER_SKIP_DOWNLOAD_TESTS="1"; & "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix-test\run_fix_tests.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-prod-test\run_prod_limit_test.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"
```

- 输出留档：`%TEMP%\gap-miner-m2-fix2\last_run.log`、`%TEMP%\gap-miner-m2-fix-test\fix2_regression_run.log`、`%TEMP%\gap-miner-m2-prod-test\prod2_run.log`、`%TEMP%\gap-miner-m2-test\regression2_run.log`。

### 用例与结果（F09 复验 + 回归）

| 用例 | 命令 | 实际输出摘要 | 结果 |
| -- | -- | ------ | -- |
| F09R SSRF DNS/非规范 IP 复验 | `run_ssrf_oa_fix2.py` | `127.1`、`2130706433`、`0x7f000001`、`0177.0.0.1`、`0x7f.0.0.1` 均拒绝；`rebind.test` 伪造解析到 127.0.0.1 被拒绝，本地 HTTP 请求数 0，PDF 未下载；global+loopback 混合 DNS 整体拒绝；重定向到 `rebind.test` 被拒绝，二次请求数 0、无 PDF；字面 127.0.0.1/10.0.0.1/[::1]/IPv4-mapped 拒绝；DNS 解析失败拒绝；global-only DNS 允许。 | PASS |
| F03R OA 下载校验与导入回归 | 同上 | OA valid=success/pages=1；Host=`oa.test:<port>`（连接固定到 127.0.0.1 但保留域名）；无 OA=metadata+原文链接；Content-Type 非 PDF/非 PDF 内容/超 50MB/私网直链/私网重定向/HTTP 500 均降级 metadata+明确原因；OA 损坏 PDF=failed；analyzable=1；`/secret.pdf` 请求数 0；uploads 仅 2 个原件、无 `.upload-*` 残留。 | PASS |
| F08R 检索/OA 安全与日志回归 | 同上 | 18 个私网/本地/链路本地/保留/组播/CGNAT/IPv4-mapped/凭据/非法 scheme URL 全部拒绝；httpx/httpcore=WARNING；源码无 Key/token 日志；health 未暴露 Key。 | PASS |
| R00 检索/补全文/重试/清理回归 | `run_fix_tests.py`（`GAP_MINER_SKIP_DOWNLOAD_TESTS=1`） | 7/7 PASS：环境隔离与新端点鉴权；五源检索/字段/合并；kind/逐源失败/脱敏；同篇补全文；自动重试 3/2/1；退出登录清理；启动/周期清理。 | PASS |
| R01 M2 原有用例回归 | `run_m2_tests.py` | 14/14 PASS（T00–T13）：鉴权、混合上传隔离、页文本偏移、OCR stub、粘贴、列表门禁、重试/409、删除清理、上限、snapshot、路径穿越、日志安全、临时文件清理。 | PASS |
| R02 公网 60 篇上限 | `run_prod_limit_test.py` | APP_ENV=production；59 metadata + 第 60 篇 text=success（total=60）；第 61 篇 import/upload/text 均 400，detail 含「公网单次会话最多 60 篇」「当前已有 60 篇」；total 保持 60。 | PASS |

### F09 复验结论

- 修复前失败项：`127.1` 等非规范数字 IP 被放行；`rebind.test` 解析到 127.0.0.1 后 PDF 实际下载成功（size=803）。
- 本次实测：上述路径全部拒绝；`rebind.test` 直连与重定向均未产生本地 HTTP 请求，未落地 PDF；混合 global+loopback DNS 整体拒绝；标准私网/链路本地/保留/组播/映射地址拒绝；global-only DNS 正常；DNS 失败明确拒绝。
- 固定 IP 连接：本地服务收到 `Host: oa.test:<port>`，实际 TCP 连接为 127.0.0.1，说明连接固定已校验 IP 且 Host 保留域名；SNI 未做本地 TLS 端到端验证，按 httpcore 使用原 URL 主机进行代码审查，建议部署后以真实 HTTPS OA 源抽检。
- F03R 本地服务器在“超大小”响应后主动断开连接会产生一条预期的 `ConnectionAbortedError` 服务端日志，不影响用例 PASS。

### 结论（F09 复验）

- [x] 全部通过 → 建议提交 Accept 复验
- [ ] 存在失败 → 退回 Dev 修复并升版本号

本轮复测 **25/25 PASS，0 FAIL**：F09 SSRF 复验 3/3 PASS；F03/F08 安全回归 PASS；检索/补全文/重试/清理 7/7 PASS；原 M2 14/14 PASS；公网 60 上限 PASS。F09 原失败项已修复，未见回归，建议提交 Accept 复验。

### 范围与未覆盖项

- 真实外部学术源、真实 OA 下载、真实 OCR/HF/DeepSeek 未调用；使用本机 HTTP 服务与 DNS stub。
- SNI 未用本地 TLS 证书端到端验证；Host 域名保留已实测，SNI 依据 httpcore URL 主机做代码审查。
- AC-28 在线检索首批 ≤10 秒、AC-20 限流/CSRF、公网 HTTPS 部署未在本轮计时/执行。
- 检索结果字段仅在响应中校验；M2 不持久化 authors/year/journal/abstract/doi/url 的既有观察仍待 M3/M4 确认。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；所有测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M2 条件复测（2026-12-04 19:07）

- 对应版本：06-MVP v0.3（`app.main` version 0.3.0，README v0.3）
- 测试时间：2026-12-04 19:07（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1
- 测试环境：`%TEMP%\gap-miner-m2-cond.env`，仅 `APP_ENV=local`、`DEMO_USERNAME=demo`、`DEMO_PASSWORD=<测试密码>`、`SESSION_SECRET=<随机值>`、`DATA_DIR=%TEMP%\gap-miner-m2-cond-test-data`、`PORT=7865`；`APP_SECRETS_FILE` 指向该文件；未配置 `BAIDU_OCR_*` / `HF_*` / `DEEPSEEK_*`，未读取 `~/.gap-miner/secrets.env`。OCR 使用进程内 stub，未调用真实 OCR/外网。

### 执行命令

```powershell
# A-E 聚焦复测
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-cond-test\run_condition_tests.py"

# F1 原 M2 14 项回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"

# F2 检索/补全文/重试/退出清理回归（跳过已由 A/B 单独覆盖的启动与下载用例）
$env:GAP_MINER_SKIP_DOWNLOAD_TESTS="1"; $env:GAP_MINER_SKIP_STARTUP_TESTS="1"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix-test\run_fix_tests.py"

# F3 F09 SSRF/OA 安全回归（本机 HTTP 服务 + DNS stub）
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix2\run_ssrf_oa_fix2.py"
```

- 输出留档：`%TEMP%\gap-miner-m2-cond-test\last_run.log`、`%TEMP%\gap-miner-m2-test\cond_regression_m2.log`、`%TEMP%\gap-miner-m2-fix-test\cond_regression_search_supplement.log`、`%TEMP%\gap-miner-m2-fix2\cond_regression_ssrf.log`。

### 用例与结果

| 用例 | 步骤 | 预期 | 实际 | 结果 |
| -- | -- | -- | -- | -- |
| A 启动清理 | 预置 `data/uploads/<conv>/1.pdf`、`data/conversations/<conv>/1.json`、`.upload-*` 残留和 SQLite 会话/文献/结果/消息；启动 TestClient。 | runtime 目录清空；app.db、SQLite 会话/文献元数据/结果/消息保留；周期任务启动。 | `uploads`/`conversations` 均不存在；app.db 存在；会话、1 篇文献、results(g-startup)、1 条消息保留；`_temp_cleanup_task` 已创建；app=0.3.0、README v0.3。 | PASS |
| B 周期清理 | 建近期有效会话目录、9h 旧会话目录、两处孤儿目录、根散落文件；在有效上传/页文本目录放 `.upload-*`（含嵌套）；调用 `_cleanup_stale_temp_files()`。 | 旧目录/孤儿/散落文件删除；近期目录保留；`.upload-*` 递归清理；SQLite 不删；8h/30min 常量正确。 | `stats={'removed':5,'kept':2,'residue_removed':3,'errors':0}`；fresh 保留，old(9h)/orphan/stray 删除；根/嵌套/页文本目录 `.upload-*` 均清理，`keep.bin` 保留；fresh+old SQLite 会话与文献保留；常量为 28800s/1800s。 | PASS |
| C 退出登录清理 | 新建会话并上传 PDF、粘贴文本、写入 results；登录状态调用 `/api/logout`。 | runtime 清空；SQLite/文献/结果保留；会话 Cookie 失效。 | `temp_cleaned=true`；`uploads`/`conversations` 根目录不存在；app.db 存在；会话、2 篇文献元数据、results(g-logout) 保留；随后 API=401。 | PASS |
| D 解析重试 | D1 fitz 打开 I/O 失败 2 次后成功；D2 打开连续失败 3 次；D3 加密/损坏 PDF；D4 读页 I/O 失败 1 次后成功；D5 OCR 临时错误 3 次失败/第二次成功；D6 读页+OCR 取最大 attempts；D7 上传 API attempts 传播；全程 stub OCR。 | 可重试 I/O 最多 3 次；确定性错误 1 次；attempts 正确取最大；最终失败/成功状态正确。 | D1 calls=3/attempts=3；D2 attempts=3、retryable=true、最终 failed；D3 加密/损坏/超 200 页 attempts=1；D4 load_calls=2/attempts=2；D5 OCR 3 次失败 attempts=3、第二次成功 attempts=2/ocr=true、OCR 鉴权确定性错误 calls=1/attempts=1；D6 read(2)+OCR(3) attempts=3；D7 API 成功 attempts=3、失败 attempts=3。 | PASS |
| E pages API | 上传 2 页 PDF、OCR 页、粘贴文本、metadata-only 文献；调用 pages API；另测未登录、不存在文献、跨会话。 | 字段/页码/偏移/ocr/page_count/full_text_len 正确；text 为 page_count=0、pages=[]；无页文本/跨会话 404；未登录 401。 | PDF pages=2，page_no/text/char_start/char_end/ocr 与存储 JSON 一致，切片一致；OCR page ocr=true；text page_count=0、pages=[]、full_text_len 正确；metadata 无页文本=404；不存在文献/跨会话=404；未登录=401。 | PASS |
| F1 原 M2 回归 | 运行原 M2 14 项。 | 鉴权、混合上传、偏移、OCR、粘贴、门禁、重试/409、删除、上限、snapshot、路径穿越、日志、临时清理均通过。 | T00–T13 14/14 PASS。 | PASS |
| F2 检索/补全文/重试/清理回归 | 运行 F00/F01/F02/F04/F05/F06（跳过由 A/B/F3 覆盖的 F03/F07/F08）。 | 检索五源/字段/去重/失败隔离；补全文；自动重试；退出清理无回归。 | 6/6 PASS：F01 items=13 五源；F02 DOI/title/逐源失败/脱敏；F04 补全文计数与 409；F05 attempts 3/2/1；F06 退出清理；F00 鉴权。 | PASS |
| F3 F09/OA 安全回归 | 本机 HTTP 服务 + DNS stub 复跑 SSRF 与 OA 下载校验。 | 非规范 IP/私网 DNS/重定向拒绝；OA 下载校验/降级/无残留；日志安全。 | F09R：非规范数字 IP、rebind.test、混合 DNS、重定向、标准私网/IPv4-mapped 均拒绝，请求数 0；F03R/F08R PASS；共 3/3 PASS。 | PASS |

### 总计与未通过项

- 聚焦复测 A-E：5/5 PASS（D 内 8 个子场景、E 内 3 个子场景全部通过）。
- 回归：F1 14/14 PASS；F2 6/6 PASS；F3 3/3 PASS。
- **关键判定点合计 28/28 PASS，未通过项 0。**
- 未发现实现缺陷或回归；条件复测通过，建议提交 Accept 复验。

### 未覆盖项

- 真实外部学术源/OA、真实 OCR/HF/DeepSeek 未调用；OCR 使用 stub，OA 使用本机 HTTP 服务。
- AC-28 在线检索首批 ≤10 秒、AC-20 登录/上传/检索限流与 CSRF、公网 HTTPS 部署未在本轮计时/执行。
- 公网 60 篇上限在上一轮已 PASS，本轮未重复。
- pages API 使用生成 PDF/OCR stub 验证；未使用真实扫描件。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；所有测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M3 分析与缺口（2026-12-04 23:28）

- 对应版本：06-MVP v0.4（`app.main` version 0.4.0，M3 分析与缺口）；依据 PRD v0.7、开发计划 v0.3
- 测试时间：2026-12-04 23:28（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1
- 测试环境：
  - A–G、I：`%TEMP%\gap-miner-m3-*.env`，临时 DATA_DIR；本地 stub LLM HTTP 服务或 stub OCR；未配置真实 OCR/HF，未访问真实学术源/OA/OCR。
  - H：真实 DeepSeek 冒烟 1 次；临时 env 仅从用户 `~/.gap-miner/secrets.env` 复制 `DEEPSEEK_*`，未复制 OCR/HF Key；测试结束后临时 env 删除。API Key 未写入报告/日志。
- 执行命令：

```powershell
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_stub_main.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_lifecycle.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_no_key.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_failures.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_migration_storage.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_real_smoke.py"
# 原 M2/检索/SSRF 回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"
$env:GAP_MINER_SKIP_DOWNLOAD_TESTS="1"; $env:GAP_MINER_SKIP_STARTUP_TESTS="1"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix-test\run_fix_tests.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix2\run_ssrf_oa_fix2.py"
```

- 输出留档：真实结果 `%TEMP%\gap-miner-m3-real-result.json`；回归日志 `%TEMP%\gap-miner-m3-test\regression_m2.log`、`regression_supplement_search.log`、`regression_ssrf.log`。其余脚本输出见本节实际摘要。

### 用例与结果

| 用例 | 步骤 | 预期 | 实际 | 结果 |
| -- | -- | -- | -- | -- |
| A–D 完整分析/证据/缺口/选题（stub LLM HTTP） | 上传 1 篇文本 PDF、1 篇 OCR PDF、1 篇粘贴文本；本地 stub 返回 3 篇抽取、4 类缺口、4 选题；真实 API 启动分析并轮询。 | 顶层 schema 齐全；documents 9 元数据字段；extractions/evidence/gaps/topics 有效；tokens 与 token_usage 一致；无全文/页文本/提示词。 | 分析 completed；documents=3、extractions=3、extraction_errors=0；evidence=15（located=12、manual=3，受控样本切片 exact=12/12）；OCR 证据 ocr=true；粘贴文本 para_no/offset 切片一致；gaps=4/4 类且 evidence_ids 有效；topics=4，metrics 0–100、overall 均值、score/rank 一致、UI 兼容字段齐全；tokens=750、calls=5、models=['deepseek-v4-pro']；顶层字段 14 个；无 full_text/paragraphs/页文本数组/提示词；零类分析 gaps=3/3 类且未补造 cross_literature。 | PASS |
| E analysis API 生命周期 | 401/404、<3 篇、Key、活跃任务、日限额、运行/完成状态、失败不覆盖旧结果。 | 状态码/字段符合；旧结果保留；第 4 次 429。 | 未登录 analysis/status/results=401；不存在会话/无结果=404；<3 篇=409；无 Key=503（独立用例）；活跃任务二次启动=409；运行状态含 phase/completed/total/current_title/tokens/result_ready；完成后 phase=finalizing、completed=total=3、current_title=''、tokens>0、result_ready=true；第 4 次启动=429；失败任务 failed 且 error 可读，旧结果哨兵保留。 | PASS |
| E2 无 Key 503 | 不配置 DEEPSEEK_API_KEY，3 篇可分析文献启动分析。 | 503 + 明确原因；状态 idle。 | `DeepSeek Key 未配置，请部署者检查环境变量`；analysis status=idle、result_ready=false。 | PASS |
| F 迁移/存储/重启 | 预置旧版 SQLite（documents 无 9 列）；启动迁移；上传混合、检索导入、补全文、删除、pages paragraphs、结果/快照、重启子进程读结果。 | 9 列迁移；旧数据保留；回归通过；结果/快照无全文；重启可读。 | 9 列全部迁移，authors=[]、year=None、字符串默认；混合上传 valid/corrupt 隔离、analyzable=1；检索导入 metadata+补全文 success、analyzable=3；文本 pages paragraphs 2 段偏移正确；删除后计数正确；result/snapshot 无 full_text/paragraphs；重启子进程 GET results=200、tokens=123、status=completed。 | PASS |
| G JSON 修复/失败隔离 | 非 JSON→修复 1 次；修复失败；4 篇 1 篇失败；3 篇 1 篇失败。 | 修复 1 次成功；修复失败可读；单篇失败隔离；<3 成功失败。 | 首次非 JSON→修复成功 calls=2；修复仍失败→AnalysisError calls=2；4 篇中 1 篇失败→completed、extractions=3、extraction_errors=1；3 篇中 1 篇失败→failed（仅 2/3 <3，符合「<3 成功则失败」）。 | PASS（见需求冲突说明） |
| H1 真实 DeepSeek 冒烟 | 选 3 篇最小中文文本 PDF（B2/N27/N31，各 15 页）；真实上传→分析→结果；仅调用 1 次。 | 完成分析并记录真实指标。 | 3 篇上传成功、analyzable=3；端到端 51.45s；completed；extraction_errors=0；evidence=24（located=24、manual=0、ocr=0）；gaps=6，类型 3 类（method_data=2、future_work=2、cross_literature=2；conclusion_conflict=0）；topics=5，metrics/rank 一致；tokens=58081、calls=5、models=['deepseek-v4-pro']；documents 3，B2/N31 元数据较完整，N27 authors/year/journal 等为空，上传 PDF 的 url 均为空；结果无 full_text/paragraphs。 | PASS |
| H2 真实证据严格切片 | 对 24 条 located 用 pages API/本地页文本按 char_start/char_end 切片，与 quote 逐字符比较；另核对 page_no。 | 按任务 B 要求 ≥5 条完全一致。 | page_no 正确 24/24；**逐字符切片一致 0/24**。样例 E1 quote 长 33、切片长 34（原文换行），E2 quote 长 63、切片长 73（原文 NBSP/换行）；原因是定位时忽略空白差异，但 evidence.quote 保留模型输出文本，char span 覆盖原文空白。 | FAIL |
| I1 原 M2 回归 | 运行原 M2 14 项。 | 14/14 PASS。 | T00–T13 14/14 PASS（测试断言已更新以允许 M3 新增 9 个文献元数据字段与 `documents.pages` 元数据字符串；快照仍禁止全文/段落）。 | PASS |
| I2 检索/补全文回归 | F00/F01/F02/F04/F05/F06。 | 检索字段/去重/失败隔离、补全文、重试、退出清理无回归。 | 6/6 PASS；F01 字段断言已更新为 M3 的 13 个检索字段（新增 volume/issue/pages）。 | PASS |
| I3 F09/OA 安全回归 | 本机 HTTP 服务 + DNS stub 复跑。 | SSRF 私网/非规范 IP/重定向拒绝；OA 校验。 | 3/3 PASS；非规范数字 IP、rebind.test、混合 DNS、重定向、标准私网/IPv4-mapped 均拒绝，请求数 0。 | PASS |

### 失败项详情（H2）

- 复现：
  1. 使用真实冒烟结果 `%TEMP%\gap-miner-m3-real-result.json`、会话 `conv-74d6b9bd32024a2fbd31dea4a25bea06`、DATA_DIR `%TEMP%\gap-miner-m3-real-data`。
  2. 对每条 located 证据读取对应文献页文本，计算 `full_text[char_start:char_end]`，与 `evidence.quote` 逐字符比较。
  3. 实际：`located=24`、`page_no_correct=24/24`、`exact_quote_slice=0/24`；真实冒烟内抽样 5 条也是 `checked=5 exact=0`。
- 根因：`analysis.py::_find_quote` 用去空白文本定位，然后返回原 unit 的 char_start/char_end；但 `evidence.quote` 仍保留模型输出文本。真实 PDF 原文含换行/NBSP，模型 quote 用空格代替，导致 span 切片与 quote 不逐字符相等（页内定位仍正确）。
- 影响：任务 B 的「quote 与 char 切片完全一致」对真实模型输出不成立；AC-02「回原文页码/高亮」在页码层面 24/24 正确，但 M4 阅读器若逐字符比较 quote 会误判。
- 建议修复（不改代码）：定位成功后把 `evidence.quote` 规范为实际 `full_text[char_start:char_end]` 原文切片，或同时返回 `quote`（模型原文）与 `quote_exact`（span 原文），并在 M4 高亮使用 exact；或明确验收改为空白归一化后一致并记录理由。修复后复跑 H2 与 A/B。

### 总计与未通过项

- 顶层用例 10 组：**9 PASS / 1 FAIL**。
- 失败项：H2 真实证据严格字符切片一致性 0/24（page_no 仍 24/24 正确）。
- 其余 A–G、I 全部通过；M3 主链路、缺口/选题、生命周期、迁移/重启、失败路径与原 M2/检索/SSRF 回归未见失败。
- 测试脚本修正（非实现失败）：原 M2 T10/F01 的旧断言未包含 M3 新增 metadata 字段；更新断言后分别 14/14、6/6 PASS。
- 需求表述冲突（非代码失败）：G 中「3 篇中 1 篇失败仍可完成」与「<3 成功则失败」不能同时成立；实现按「至少 3 篇抽取成功」执行，4 篇 1 失败可完成，3 篇 1 失败失败。请 Accept 明确以哪条为准。

### 未覆盖项

- 真实 OCR（本次真实 PDF 均有文本层）、真实 HF Dataset、真实五源检索/OA 下载未调用；F09 使用本机 stub。
- 仅 1 次真实 DeepSeek 冒烟（3 篇，51.45s）；模型输出有随机性，未做多样本稳定性。
- AC-04/05 的 50/60 篇规模与时限、AC-28 检索/导出时限、AC-20 限流/CSRF、公网 HTTPS 未在本轮执行。
- M4 结果页/证据阅读器/导出等未实现，H2 对高亮的影响需在 M4 联调确认。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，真实临时 env 已删除，未提交仓库。

## M3 H2 证据切片复测（2026-12-05 10:07）

- 对应版本：06-MVP v0.4.1（`app.main` version 0.4.1，README v0.4.1）；仅复测 H2/A/B 与必要回归
- 测试时间：2026-12-05 10:07（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1
- 测试环境：`%TEMP%\gap-miner-m3-h2.env`，临时 DATA_DIR；本地 stub LLM HTTP 服务；使用真实中文 PDF 的本地页文本（B2/N31），未调用真实 DeepSeek/OCR/HF/外网。
- 执行命令：

```powershell
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-h2-test\run_h2_retest.py"
```

- 输出留档：`%TEMP%\gap-miner-m3-h2-test\last_run.log`。

### 实现核查

- `analysis.py::_find_quote` 已改为 `re.findall(r"\S+", quote)` 生成 `\s+` 连接的正则，在 `unit["text"]` 原文上 `re.search`，用 match span 作为 `char_start/char_end`，并返回 `text[match.start():match.end()]`。
- 证据组装使用 `evidence_quote = located["quote"]`，写回 `"quote": evidence_quote`，不再用归一化下标切原文。
- `app.main` version=0.4.1；README v0.4.1。
- 文件时间戳：仅 `app/analysis.py`、`app/main.py`、`README.md` 为 2026-12-05 10:05；其余 app 文件仍为 2026-12-04 旧时间戳，未发现其它实现文件改动。

### 用例与结果

| 用例 | 步骤 | 预期 | 实际 | 结果 |
| -- | -- | -- | -- | -- |
| A 真实 PDF 空白折叠切片 | 解析 B2/N31 两篇真实中文 PDF 的 10 个页面；从含换行/NBSP 的原文短句构造模型 quote（空白折叠为空格）；stub 分析后逐条核对。 | ≥10 条 located；`page_text[char_start:char_end] == quote`；page_no 正确。 | PDF located=10、exact=10、覆盖 10 个页面；10/10 quote 含换行/NBSP；page_no 全部正确。 | PASS |
| B 粘贴文本 paragraphs | 4 段粘贴文本，构造含换行/NBSP 的 quote；分析后核对 paragraphs。 | located；para_no/char 偏移与切片一致。 | 文本 located=4、exact=4；para_no 正确；文档级 char 偏移切片等于 quote。 | PASS |
| C manual_review | 对第 3/4 段 quote 做文字替换（H2→H9），使其无法在原文匹配。 | manual_review；quote 保持模型文本；不伪造 char/para。 | manual_review=1；quote 保持模型文本；char_start/char_end=None、para_no=None。 | PASS |
| D 回归 | 3 篇 stub 完整分析；四类缺口；3–5 选题引用；tokens；结果/快照无全文；pages API 401/404；M2 上传/补全文。 | schema/引用/无全文/状态码正确；M2 上传与补全文正常。 | 顶层 14 字段；documents=3、extractions=3、extraction_errors=0；gaps=4 类；topics=3 且 gap/evidence 引用有效；tokens=750 且等于 token_usage.total；result/snapshot 无 full_text/paragraphs；pages 未登录 401、不存在 404；M2 真实 PDF 上传成功、metadata+补全文转 success。 | PASS |
| E 版本/README/diff 范围 | 检查 version、README、源码路径与文件时间戳。 | 0.4.1；README 同步；仅 H2 相关与版本文件改动。 | app.version=0.4.1；README v0.4.1；源码含正则定位与 evidence.quote 回写；仅 analysis.py/main.py/README.md 新时间戳。 | PASS |

### 总计与未通过项

- 定向用例 5/5 PASS，未通过项 0。
- 原 H2 失败已修复：真实 PDF/粘贴文本空白差异场景共 14/14 located 逐字符切片一致，page_no 10/10 正确；manual_review 不伪造高亮。
- A/B 定向复测通过；D 回归通过；E 版本/README/diff 范围通过。
- 本轮未再调用真实 DeepSeek（按要求最多 1 次且非必需）；真实 OCR/HF、M4 阅读器高亮与全量 M3 回归未在本轮执行。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M3 0.4.2 真实 quote 复测（2026-12-05 10:24）

- 对应版本：06-MVP v0.4.2（`app.main` version 0.4.2，README v0.4.2）；仅定向复测真实 quote 定位与必要回归
- 测试时间：2026-12-05 10:24（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1
- 测试环境：真实 H1 结果复用 `%TEMP%\gap-miner-m3-real-result.json` 与 `%TEMP%\gap-miner-m3-real-data`；本地 stub LLM/OCR；临时 DATA_DIR/env；**未调用真实 DeepSeek/OCR/HF/外网**。
- 执行命令：

```powershell
# A/B/E 真实 H1 quote 直接重定位 + synthetic + 版本范围
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-042-test\run_real_quote_retest.py"

# C 重跑 H2 14/14 夹具
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-h2-test\run_h2_retest.py"

# D 回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_stub_main.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_lifecycle.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_no_key.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_failures.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_migration_storage.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-fix2\run_ssrf_oa_fix2.py"
```

- 输出留档：`%TEMP%\gap-miner-m3-042-test\real_quote.log`、`h2_fixture.log`、`m2_regression.log`、`m3_stub_main.log`、`m3_lifecycle.log`、`m3_no_key.log`、`m3_failures.log`、`m3_migration.log`、`ssrf.log`。

### 实现核查

- `analysis.py::_find_quote` 使用 quote 的非空白单字符，字符之间以 `\s*` 连接，在 `unit["text"]` 原文上 `re.search`，以 match span 作为 `char_start/char_end`，并返回原文切片 `text[match.start():match.end()]`。
- 证据组装使用 `evidence_quote = located["quote"]`，回写 `"quote": evidence_quote`。
- `app.main` version=0.4.2；README v0.4.2；今日修改的 app 文件仅 `analysis.py`、`main.py`，README 同步；其余 app 文件仍为 2026-12-04 时间戳。

### 用例与结果

| 用例 | 步骤 | 预期 | 实际 | 结果 |
| -- | -- | -- | -- | -- |
| A 真实 H1 24 条 quote | 读取 H1 结果中的真实模型 `evidence.quote`（不构造/不替换空白），用 B2/N27/N31 三篇 PDF 的页文本 units 逐条调用 `_find_quote`，并按代码回写 quote。 | located 24/24；page_text 切片 == 回写 quote 24/24；page_no 24/24。 | located=24、exact=24、page_no=24；原模型 quote 与回写原文切片不同 24/24（说明确实回写了原文，而非保留模型空白）。 | PASS |
| B synthetic | 真实页文本原文含换行/NBSP，构造完全删除所有空白的 quote；另构造粘贴文本段落 synthetic quote；文字/标点改变 quote。 | 空白全删仍 located + 原文切片 exact；文字/标点不同→manual_review。 | 真实页 synthetic located + exact + page_no 正确；文本 paragraph synthetic located + exact + para_no 正确；文字/标点改变均无 located（manual_review）。 | PASS |
| C H2 14/14 夹具 | 重跑上一轮真实 PDF/文本空白折叠夹具。 | 不回退。 | PDF located=10 exact=10、文本 located=4 exact=4；manual_review=1；schema/四类缺口/选题/tokens/no-full-text/pages 401/404/M2 上传补全文均 PASS。 | PASS |
| D 回归 | M2 14 项；M3 A–D stub、E 生命周期、无 Key、F 迁移/重启、G 修复/失败隔离、F09 SSRF。 | 无回归。 | M2 14/14 PASS；M3 A–D PASS（schema/证据/四类缺口/选题/tokens/无全文）；E PASS（401/404/409/429/状态/旧结果）；无 Key 503 PASS；F PASS（9 列迁移/补全文/重启）；G PASS；F09 3/3 PASS。 | PASS |
| E 版本/范围 | 检查 version、README、源码关键路径与今日变更文件。 | 0.4.2；README 同步；仅 analysis.py/main.py/README 变。 | version=0.4.2、README v0.4.2；源码为 `\s*` 单字符匹配 + match span + quote 回写；今日修改 app 文件仅 analysis.py、main.py。 | PASS |

### 总计与未通过项

- 定向用例 A–E：5/5 PASS，未通过项 0。
- 回归：M2 14/14；M3 A–D/E/F/G/无 Key 全 PASS；F09 SSRF/OA 3/3 PASS。
- 原 0.4.1 H2 复测受控 14/14 在本轮 0.4.2 未回退；真实 H1 24 条模型 quote 从“旧版 exact 0/24”变为“重写后 exact 24/24”。
- 本轮未调用真实 DeepSeek；真实 OCR/HF、M4 阅读器高亮与 60 篇规模未测试。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M4-A 后端（2026-12-05 11:00）

- 对应版本：06-MVP v0.5.0（`app.main` version 0.5.0，README v0.5.0，M4-A 结果与导出后端）
- 测试时间：2026-12-05 11:00（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1 / reportlab / python-docx
- 测试环境：`%TEMP%\gap-miner-m4.env`，临时 DATA_DIR；本地 stub LLM HTTP 服务；生成 PDF/CSV；未调用真实 DeepSeek/OCR/HF/外网。M4-B 前端未测。
- 执行命令：

```powershell
# M4-A 定向测试
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m4-test\run_m4_backend.py"
# M2 回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"
# M3 A–D 分析/结果回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_stub_main.py"
```

- 输出留档：`%TEMP%\gap-miner-m4-test\last_run.log`、`m2_regression.log`、`m3_ad_regression.log`。

### 用例与结果

| 用例 | 步骤 | 预期 | 实际 | 结果 |
| -- | -- | -- | -- | -- |
| A 鉴权 | 未登录调用 chat/messages/translate/plagiarism/partition GET+POST/citations/export。 | 8 端点均 401。 | 8/8 均 401。 | PASS |
| A AI 对话 | 预置 60 条消息、结果和页文本 sentinel；POST chat；GET messages；检查 prompt、results、404、无 Key。 | 最近 50 条上下文、消息持久化、不改 results、跨会话/未登录/无 Key 正确处理。 | reply=CHAT_REPLY_OK、tokens=150、message_id 有效；prompt 含 HIST-11/HIST-60、不含 HIST-10；不含全文 sentinel；messages total=62 且角色/内容正确；results 未变化；无结果 chat 404、跨会话消息隔离；无 Key 503。 | PASS |
| B 翻译 | doc1 的 title/abstract/conclusion/body；重复 title；跨会话；无 Key；检查缓存、模型、label、snapshot。 | 四范围成功、轻量模型 deepseek-flash、label=AI 翻译、缓存命中、不持久化。 | 四范围 200；label=AI 翻译；stub 捕获 model=deepseek-flash；首次 cached=false，第二次 true 且不重复调用；body original 含全文 sentinel；跨会话 404；snapshot 无译文/全文；无 Key 503。 | PASS |
| C 查重 | 5 篇文档（1 对高相似 + 9 个正常对）；GET plagiarism；GET results。 | 高相似 ≥80、正常对不误报、fragments、结果写回、无全文。 | pairs=10；高相似=1，score=100，fragments=2；正常对=9 均 <80 且 fragments=[]；results 写回 plagiarism/plagiarism_summary(high=1)；无全文 sentinel。 | PASS |
| D 分区 | 未配置 GET；导入 UTF-8-sig CSV（ISSN/刊名/未匹配/额外 secret 行）；GET status/results/snapshot。 | 未配置、ISSN 优先、刊名兜底、未匹配、source_rows、CSV 不持久化、结果写回。 | 未配置 configured=false/message=未配置分区数据；导入 configured=true source_rows=3 matched=2 unmatched=3；doc1 match_by=issn/Q1/row2，doc2=journal/Q2，doc3 未匹配；results 写回 5 项；CSV secret 未出现在 snapshot。 | PASS |
| E 引用 | GET citations gbt/apa；检查 doc1/doc2 精确、doc3 缺失字段；非法 format。 | 两种格式抽检 3 条正确、缺失字段不编造、非法 400。 | GBT/APA 各 5 条；doc1/doc2 字符串精确匹配；doc3 使用佚名/Anon./n.d.，无 None/nan；format=mla 400。 | PASS |
| F 导出 | manual 未确认；确认后 md/pdf/docx；检查 filename/章节/全文 sentinel/打开；无结果；模拟导出失败。 | 409 列 manual ID；三格式成功可打开；文件名规范；章节齐全；无全文；失败可读。 | 未确认 409 detail.manual_review_ids=['E2']；确认后 md/pdf/docx 200；文件名匹配 `M4 项目_<12位时间戳>.<ext>`；MD/PDF/DOCX 章节齐全且可打开；三格式均无全文 sentinel；无结果 404；模拟 ExportError=500「模拟导出失败」。 | PASS |
| G 回归 | M2 检索导入 metadata→补全文→pages；M2 14 项；M3 A–D stub。 | M2/M3 关键链路无回归。 | M2 补全文 success、pages paragraphs=2；M2 14/14 PASS；M3 A–D PASS（schema/证据/四类缺口/选题/tokens/无全文）。 | PASS |
| H 版本 | 检查 app.version/README。 | 0.5.0 同步。 | app.version=0.5.0；README v0.5.0。 | PASS |

### 总计与未通过项

- M4-A 定向用例 9/9 PASS，未通过项 0。
- 回归：M2 14/14 PASS；M3 A–D PASS；M4 鉴权 8/8 401。
- 说明：E 首轮失败是测试断言把 GB/T 西文作者姓写为小写，实际规范实现为大写（ZHANG A, LI B）；修正测试期望后 PASS，非实现缺陷。
- 未覆盖：M4-B 前端（本轮只测后端）；真实 DeepSeek/OCR/HF、真实外部检索/OA、AC-09/10/11/15 的人工/浏览器体验、AC-27 HF 重启持久化、AC-28 时限、60 篇规模、Linux 部署字体/导出兼容性、翻译/引用的人工质量抽检。
- PDF/DOCX 已用 fitz/python-docx 打开并校验章节与 sentinel；未做版式视觉验收。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M4 全链路（2026-12-05 13:02）

- 对应版本：06-MVP v0.6.0（`app.main` version 0.6.0，README v0.6.0，M4-B 结果 UI 与全流程集成）
- 测试时间：2026-12-05 13:02（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1 / Edge headless + CDP (websockets)
- 测试环境：`%TEMP%\gap-miner-m4-e2e`；临时 DATA_DIR；本地 stub LLM HTTP、stub OCR、stub 五源检索；生成 4 篇 PDF（含 1 篇 OCR、1 篇损坏）与 CSV；未调用真实 DeepSeek/OCR/HF/外部检索/OA。
- 执行命令：

```powershell
# Edge headless + CDP 全链路
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m4-e2e\run_m4_e2e.py"
# M4-A 回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m4-test\run_m4_backend.py"
# M2 回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m2-test\run_m2_tests.py"
# M3 A–D 回归
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m3-test\run_m3_stub_main.py"
```

- 输出留档：`%TEMP%\gap-miner-m4-e2e\last_run.log`、`m4a_regression.log`、`m2_regression.log`、`m3_regression.log`；截图 `screenshots\login-375.png`、`result-375.png`、`login-final.png`；下载文件 `downloads\M4 E2E 项目_<12位时间戳>.md/.pdf/.docx`。

### 用例与结果

| 用例 | 实际 | 结果 |
| -- | -- | -- |
| A 登录/欢迎 | 密码输入初始为空；错误密码显示「账号或密码错误」；正确登录；欢迎语/3 功能卡/3 步引导；点击开始后焦点在 `#new-name`；无文献时分析步骤禁用；退出登录回到登录页。 | PASS |
| B 导入/解析 | 4 个 PDF 多选上传：3 成功（含 1 OCR）+1 损坏，逐篇显示原因；失败文献重试仍失败、补全文转可分析、删除后回到 3 篇；粘贴文本导入后删除；在线检索 UI（stub 五源）检索、勾选、导入 metadata 后删除；步骤门禁随文献数/可分析数变化。 | PASS |
| C 分析 | 启动后显示进行中、总进度环、阶段、完成/总数、当前篇名、token；完成显示 100%、3/3、token 750，可进入结果；失败会话 UI 显示「仅 0/3 篇…模型输出格式校验失败…」可读；刷新后结果/对话仍在。 | PASS |
| D 结果可视化 | 概览 KPI 3 文献/3 缺口/4 选题/15 证据与 results 一致；缺口环图 4 类图例数值 1/1/1/0；证据定位状态 12 located/3 manual；选题评分对比；4 张选题卡含评分环、四维指标、文字理由。 | PASS |
| E 证据 | 随机 5 条 located 点击，阅读器 `<mark>` textContent == evidence.quote；E13 quote 含换行与 NBSP（`future work\nevidence\xa0continued`）仍逐字符一致；OCR 证据显示「OCR 来源」；manual_review 无 mark、显示「需人工核对」；历史只读回看标「原文未保留」。 | PASS |
| F 结果功能 | 四类缺口筛选按钮齐全；跨文献空白 0 类显示「本次未发现」；结论冲突 A/B 双栏弹窗；翻译 title/abstract/conclusion 显示 AI 翻译并可原文/译文切换；查重 UI 高相似 100%、正常对列出；分区未配置→CSV 后已匹配 2/未匹配 1/CSV 行 3；GB/T 与 APA 引用切换。 | PASS |
| G AI 对话 | 两轮消息均得到回复；刷新后两轮消息仍在；结果 JSON/token 未被对话修改。 | PASS |
| H 导出 | manual 未确认时 UI 提示并阻止；勾选确认后 MD/PDF/DOCX 实际下载；文件名 `<项目名>_<12位时间戳>.<ext>`；MD/PDF/DOCX 均含项目/文献引用/缺口/选题设计/证据/查重/分区/token，且无全文 sentinel；PDF 用 fitz、DOCX 用 python-docx 打开成功；断网导出显示可读失败提示。 | PASS |
| I 历史 | 历史列表显示文献/缺口/选题/token；只读回看包含对话消息、上传文献清单、分析结果与「原文未保留」；单会话清空与全部清空成功。 | PASS |
| J 响应式/语言 | 375px 登录页、结果页、选题卡、证据抽屉、新建/导入/分析页均无横向溢出；中英切换；切换界面语言后结果 token 与中文结果内容均不变；正常流程无应用 JS 异常。浏览器网络日志有 favicon.ico 404（及测试故意 401/断网），见观察项。 | PASS |
| K 回归/版本 | app.version=0.6.0、README v0.6.0；M4-A 9/9、M2 14/14、M3 A–D PASS。 | PASS |

### 总计与未通过项

- Edge E2E 功能检查 **95/95 PASS，0 功能失败**；M4-A 9/9、M2 14/14、M3 A–D PASS。
- 未通过项：无功能性失败。
- 非阻塞观察：
  - 浏览器正常流程网络日志存在 `/favicon.ico` 404；应用 JS 异常/console.error 为 0。严格「console error=0」字面未完全满足，但无应用逻辑错误。
  - 测试故意制造的错误密码 401 与断网导出失败也会产生网络级日志，已从“非预期 console error”中排除。
  - 2 秒轮询只通过运行中状态与代码审查确认，未做精确计时。
  - G 的对话错误 UI 未单独触发（M4-A 已测 401/503 错误响应）；H 的“失败后改用其它格式”未在断网后实际再导一次。
- 未覆盖：真实 DeepSeek/OCR/HF/外部检索/OA、AC-04/05 的 50/60 篇规模与时限、AC-27 HF 重启持久化、真实浏览器 Firefox/Safari/移动真机、Linux 字体与导出兼容性、翻译/引用人工质量抽检。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

## M4.1 三项修复复测（2026-12-05 14:29）

- 对应版本：06-MVP v0.6.1（`app.main` version 0.6.1，README v0.6.1）
- 测试时间：2026-12-05 14:29（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 运行时：Python 3.12.15 / PyMuPDF 1.25.1 / FastAPI 0.115.6 / Starlette 0.41.3 / HTTPX 0.28.1 / Edge headless + CDP
- 测试环境：`%TEMP%\gap-miner-m4-e2e`；临时 DATA_DIR；本地 stub LLM/OCR/五源检索，生成 PDF/CSV；未调用真实 DeepSeek/OCR/HF/外部源。为验证“已配置外部存储”分支，使用测试进程内 `/test/hf-on|off` 切换 hf_sync 状态，并将 HF pull/push 替换为本地桩，不访问网络。
- 执行命令：

```powershell
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m4-e2e\run_m4_e2e.py"
& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m4-test\run_m4_backend.py"
```

- 输出留档：`%TEMP%\gap-miner-m4-e2e\m41_run.log`、`m41_m4a.log`；截图 `screenshots\result-375.png`（真实结果页 375px）、`login-375.png`、`analysis-375.png`；下载实际文件 `downloads\M4 E2E 项目_20261205_1340.md/.pdf/.docx`。

### 用例与结果

| 用例 | 实际 | 结果 |
| -- | -- | -- |
| A AC-08 文件名 | 后端 M4-A 导出实际下载名 `M4 E2E 项目_20261205_1340.md/.pdf/.docx`，正则 `<项目名>_YYYYMMDD_HHMM` 通过；前端导出预览/预测名同样显示下划线格式；不再出现 12 位连续数字。 | PASS |
| B AC-11 自动翻译 | 带 `extractions[].translations` 的 stub 结果：结果页自动显示 title/abstract/conclusion 三项 AI 翻译，`LLM_COUNTS.translate=0`（未调用 `/translate`），可切换原文；删除结果 translations 后重载自动补译 3 次并显示三项译文，结果 JSON/tokens 未被写回；正文仍按需调用 `/translate`（计数 3→4）并显示。 | PASS |
| C AC-27/31 降级提示 | HF 未配置时 `/api/config` 返回 `hf_configured=false`、`memory_persistent=false`；登录后、结果页、历史抽屉均显示「外部对话存储未配置/不可用，重启可能丢失；PDF 原文仍不保存」。测试切换 HF 可用后两字段 true，提示隐藏；切回未配置后恢复显示。 | PASS |
| D Edge E2E 回归 | 107/107 checks PASS：登录/新建、4 PDF（3 成功含 OCR +1 损坏）、重试/补全/删除、粘贴/检索 stub、步骤门禁、3 篇 stub 分析（进度/阶段/token）、结果 KPI/缺口环图（4 类含 0 类）/选题卡、随机 5 条证据（含 E13 换行+NBSP exact）、manual 不高亮、自动翻译/正文、查重/分区/引用、历史只读/单会话与全部清空、三格式实际下载、375px 各页无横向溢出且真实结果页截图非空、无 Failed to fetch。 | PASS |
| E 版本/范围 | app.version=0.6.1、README v0.6.1；M4-A 回归 9/9 PASS（文件名断言与版本已同步更新）。 | PASS |

### 总计与未通过项

- M4.1 定向用例 A–E：**5/5 PASS**；Edge E2E 107/107 checks PASS；M4-A 回归 9/9 PASS。未通过项：无功能性失败。
- 非阻塞观察：
  - 浏览器正常流程仍有 `/favicon.ico` 404 网络日志；应用 JS 异常/console.error 为 0。严格「console error=0」字面未完全满足，但无应用逻辑错误。
  - 错误密码 401 与断网导出失败为测试故意动作，已从非预期错误中排除。
  - “HF 已配置”分支通过测试桩切换，未验证真实 HF Dataset 重启恢复。
- 未覆盖：真实 DeepSeek/OCR/HF/外部检索/OA、真实 60 篇规模与时限、AC-27 真实 HF 重启持久化、Firefox/Safari/移动真机、Linux 导出字体兼容性、翻译/引用人工质量抽检。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

### 结论

M4.1 三项 Accept FAIL 修复均通过定向复测，未见功能回归；仅有 favicon 404 的非阻塞观察。建议 Accept 复签 M4（M4 前端与导出链路）。

## M5 安全/规模/真实外部（2026-12-05 16:12）

- 对应版本：06-MVP v0.7.0（`app.main` version 0.7.0，README v0.7.0）
- 测试时间：2026-12-05 16:12（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 测试环境：`.venv312`；临时 DATA_DIR/env；本地 stub LLM/OCR/检索、生成 PDF；真实外部仅 D1/D3/D4 各有限调用；未跑真实 60 篇 LLM、未调用真实 DeepSeek 60 篇。生产安全测试使用 `APP_ENV=production` + https TestClient。
- 命令与输出留档：
  - A/B：`%TEMP%\gap-miner-m5-test\run_m5_security_translations.py`、`run_m5_prod_security.py`；日志 `sec_trans.log`。
  - C：`%TEMP%\gap-miner-m5-test\run_m5_scale.py`（`M5_SCALE_MODE=prod60`/`local50`）；M2/M3/M4 回归日志 `m2_reg.log`、`m3_reg.log`、`m4_reg.log`、`m3_lifecycle.log`、`m4_e2e_070.log`。
  - D：`run_d1_ocr.py`、`run_d2_hf.py`、`run_d3_search.py`、`run_d4_deepseek.py`；日志 `d1_ocr.log`、`d2_hf.log`、`d3_search.log`、`d4_deepseek.log`。
  - E：快照 `D:\Claude\cd\versions\06-MVP_v0.7.0_1205.zip`（133,212 bytes，2026-12-05 15:51）。

### A 安全

| 项目 | 实际 | 结果 |
| -- | -- | -- |
| CSRF | 伪造 Origin `https://evil.example` → 403「跨站请求校验失败」；同源 Origin/无 Origin/同源 Referer 均 200；https base_url + `https://testserver` Origin + Host 一致 200。 | PASS |
| 限流 | 登录第 6 次、导入第 11 次、检索第 21 次、对话第 21 次、翻译第 21 次、分析启动第 11 次、sync 第 11 次均 429；中文 detail 均含「请求过于频繁」，`Retry-After: 60`；前 N 次允许（分析前 10 次 409 门禁而非限流）。 | PASS |
| 安全头/生产 | 200/404/500 响应均含 CSP、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`X-Frame-Options`；production 下有 HSTS；登录 Set-Cookie 含 Secure/HttpOnly/SameSite=lax；`/docs`、`/redoc`、`/openapi.json` 均 404。 | PASS |
| 500/预检 | 构造内部异常返回 `{"detail":"服务器内部错误，请稍后重试"}`，不含路径/Key，仍有安全头；69 篇分析预检 409（约 71 次 > 70）；60 篇预检通过，仅因测试环境清空 Key 返回 503（未被调用数上限拒绝）。 | PASS |

### B translations 闭环

| 项目 | 实际 | 结果 |
| -- | -- | -- |
| 持久化闭环 | 3 篇 stub 分析后 `/results`、`store.snapshot()`、SQLite `results.payload` 均无 `translations` 键；分析结果正常保存。 | PASS |
| 缓存命中 | title/abstract/conclusion 三次 `/translate`（target=zh）均 `cached=true`，译文来自分析 translations；stub LLM translation 调用 0→0；不修改 results。 | PASS |
| 正文按需 | body 翻译调用 LLM 1 次，`cached=false`、译文非空。 | PASS |
| 前端自动展示 | 0.7.0 Edge E2E 107/107 checks：初始结果自动显示 title/abstract/conclusion 三项 AI 翻译并切原文（缓存命中、LLM 0）；清除 translations/缓存后重载自动补译 3 次并显示；正文按需；结果未被写回。 | PASS |

### C 规模/时限（stub）

| 项目 | 实际 | 结果 |
| -- | -- | -- |
| 公网 60 | APP_ENV=production，60/60 篇抽取成功、extraction_errors=0；gaps=3、topics=3；分析 6.08s；1s 轮询 7 次且每次含 phase/completed/total/current_title/tokens/result_ready；stub 并发峰值 2/2；PDF 导出 0.91s；tokens=930；第二任务启动 409。 | PASS |
| 本机 50 | APP_ENV=local，50/50 抽取成功、errors=0；gaps=3、topics=3；分析 3.04s；轮询 4 次；并发峰值 4/4；PDF 导出 0.68s；tokens=780。 | PASS |
| 限额/回归 | M3 生命周期回归 PASS：4 次分析启动第 4 次 429、活跃任务 409、无 Key 503；M2 14/14、M3 A–D、M4-A 9/9、M4 Edge E2E 107/107 PASS。 | PASS |

说明：规模测试用直接 store 播种 60/50 篇文本以避免 import 限流干扰；并发/流程/限额为 stub 验证，不代表真实 LLM 时限。

### D 真实外部（有限调用）

| 项目 | 实际 | 结果 |
| -- | -- | -- |
| D1 百度 OCR | 真实中文 PDF 页渲染为无文本层扫描 PDF；上传后 status=ocr、attempts=1、OCR 文本 1212 字符、OCR 标记 true；耗时 2.64s。 | PASS |
| D2 HF Dataset | 先尝试 pull 现有 `conversations.json` 备份；hf-mirror 返回 404 Entry Not Found，huggingface.co 直连网络错误，无法获得可恢复备份。为避免覆盖共享 Dataset，**未执行写入**，测试后无 HF 写操作。 | BLOCKED（未执行） |
| D3 五开放源 | 真实 query 一次：HTTP 200，20 条，耗时 3.68s（≤10s）；来源 OpenAlex 17、Crossref 3；Semantic Scholar 429「请求频率受限」；arXiv/PubMed 无条目；`sources_errors` 如实返回。 | PASS（部分源受限） |
| D4 DeepSeek | 真实 3 篇中文 PDF 一次：上传 3/3、分析 51.75s、status=completed、tokens=59991、extractions=3/errors=0、evidence=24（located 22/manual 2）、gaps=5/3 类、topics=5、models=['deepseek-v4-pro']；保存结果/snapshot 无 translations；title/abstract/conclusion 三次 `/translate` 均 cached=true。 | PASS |

### E 版本/快照

- app.version=0.7.0、README v0.7.0；快照 `D:\Claude\cd\versions\06-MVP_v0.7.0_1205.zip` 存在（133,212 bytes）。
- 报告头部版本/时间已更新为 v0.7.0。

### 总计与未通过项

- A 安全：PASS；B translations：PASS；C 规模/时限/回归：PASS。
- D：D1/D3/D4 PASS；D2 **BLOCKED（未执行，非代码失败）**，因无法备份/确认现有 HF Dataset 内容，未写入以免覆盖共享数据。
- 未通过功能性用例：无；唯一未完成项为 D2 真实 HF 持久化验证。
- 非阻塞观察：M4 E2E 正常流程仍有 `/favicon.ico` 404 网络日志（应用 JS 异常 0）；D3 Semantic Scholar 429 为上游限流；规模测试为 stub，不代表真实 LLM 60 篇时限。
- 未覆盖：真实 60 篇 LLM、D2 真实 HF 恢复、真实 OCR 多页/扫描件质量、Firefox/Safari/移动真机、Linux 字体导出、真实 LLM 翻译质量抽检。
- Test 未修改 06-MVP 实现、PRD、验收标准或 01–05 文档；测试脚本/环境/数据均在 `%TEMP%`，未提交仓库。

### 结论

M5-A 安全、限额、translations 闭环与 stub 规模回归均通过；D1/D3/D4 真实外部冒烟通过。D2 HF 持久化因无法安全备份现有 Dataset 而 BLOCKED，建议在提供可备份/独立测试 Dataset 后补测；其余无功能性失败。建议 Accept 对 M5-A 代码签收，D2 标记为部署前必测条件。

## M5 D2 临时 HF 补测（2026-12-05 16:16）

- 对应版本：06-MVP v0.7.0（`app.main` version 0.7.0）
- 测试时间：2026-12-05 16:16（Asia/Shanghai）
- 执行人：Test（独立 Agent）
- 环境：`.venv312`；临时 DATA_DIR/env；未调用真实 DeepSeek/OCR；HF 仅使用临时私有 Dataset。
- 命令：`& "D:\Claude\cd\缺口挖掘助手\06-MVP\.venv312\Scripts\python.exe" -I "$env:TEMP\gap-miner-m5-test\run_d2_temp_hf.py"`；日志 `%TEMP%\gap-miner-m5-test\d2_temp_hf.log`。

### 实际结果

| 步骤 | 实际 | 结果 |
| -- | -- | -- |
| 1 创建临时私有 Dataset | `HfApi(endpoint=https://hf-mirror.com).create_repo` 创建 `2026210378-zm/gap-miner-memory-verify-161558`，repo_type=dataset、private=true，返回 OK。 | PASS |
| 2 临时 DATA_DIR + push | app 配置 HF_DATASET=临时库；创建会话、1 篇文献元数据、消息 2 条、结果（test_marker=M5-D2-TEMP-RESTORE、tokens=7）；`POST /sync` 200 `{"ok":true,"error":""}`。 | PASS |
| 2 远端校验 | 通过 hf-mirror 下载 `conversations.json`，conversations=1；包含测试会话、documents=1、messages=2、result marker；无 `translations`/`full_text`。 | PASS |
| 3 空 DATA_DIR 启动 pull | 新空 DATA_DIR 同配置启动，startup pull 恢复成功；会话、1 篇文献元数据、2 条消息、结果 marker 均恢复；结果/快照无 translations/全文。 | PASS |
| 4 删除临时 Dataset | `delete_repo` 返回 OK；随后 `repo_info` 报 `RepositoryNotFoundError`，确认临时库已删除。 | PASS |

- 生产 Dataset `gap-miner-memory` 未被写入；此前的生产库尝试仅为只读 pull 且失败，未发生写操作。临时 Dataset 已删除，相关临时 DATA_DIR/env 与 HF 缓存目录已清理。
- 本轮未使用真实 LLM 做分析；D2 只验证 HF 快照 push、远端文件、空 DATA_DIR startup pull 与清理闭环。

### 结论

M5 D2 临时 HF 补测通过；结合前节，M5 A/B/C/D1/D2/D3/D4 全部通过（D3 Semantic Scholar 上游 429 已如实记录，不影响用例 PASS）。无功能性失败项；建议 Accept 对 M5 代码签收。真实 60 篇 LLM 未跑（按要求 stub）、真实 OCR 多页质量/真实 LLM 翻译质量等仍为 M5 后续验收项。
