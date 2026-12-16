# 仓鉴 CangJian · 北仑仓拣选与装车核验

远川物流 FDE 智能体系统的可运行演示：围绕相似包装防错拿、取消单防误装、异常交接闭环与方案签核，提供零构建控制台、三维波次仿真、证据追溯和回放。代码模块仍沿用 `fde-agent` 名称，接口前缀保持 `/v1`。

## 启动

```bash
pip install -r requirements.txt      # 安装依赖（本地已具备可跳过）
uvicorn app.main:app --reload        # 启动服务，默认 127.0.0.1:8000
```

打开 http://127.0.0.1:8000/ui/ 进入登录页（`/` 会自动跳转）；API 文档在 http://127.0.0.1:8000/docs 。

**登录**：账号 `inspector / leader / engineer / admin / viewer`，口令统一为 `账号名@Fde2026`（如 `engineer@Fde2026`），登录页点演示账号卡片会自动填入。角色由账号绑定，未登录访问控制台会自动跳回登录页；令牌 120 分钟过期，退出即销毁。

**三维仿真**：http://127.0.0.1:8000/ui/scene.html （控制台侧边栏也有入口）。一条输送线上 6 箱待检，过复核台时由后端判定，模型只在后端解释；点异常区红箱可登记处置闭环，点「回放最近波次」可按历史事件重走一遍。详见 [docs/三维仿真场景.md](docs/三维仿真场景.md)。

接真实模型（本机 Ollama）只需三个环境变量，前端与代码都不用改：

```bash
set FDE_LLM_PROVIDER=openai_compatible
set LLM_BASE_URL=http://127.0.0.1:11434/v1
set LLM_PRIMARY_MODEL=qwen2.5:3b-instruct-q4_K_M
```

不设置时 `provider: fake`，全链路走规则文案，适合离线自测。

控制台按角色显示不同工作台，同时保留公共内容（服务状态、知识库、记忆统计与检索、当前角色可见的已发布 Wiki、三维场景）：

| 账号 / 角色 | 登录后可见的专属内容 | 不可执行的操作 |
|---|---|---|
| viewer / 参观者 | 只读概览、可见 Wiki、记忆检索；三维页可查看与回放 | 任务、现场判定、写记忆、编辑 Wiki、审计、处置 |
| inspector / operator 复核员 | 现场终端、扫码判定、处置闭环、判定与未闭环指标；任务只读 | 创建/执行任务、签核、写记忆、编辑 Wiki、审计 |
| leader / safety 班组长 | 待签核任务列表、批准/驳回、未闭环与超时指标、三维处置 | 建任务/执行编排、扫码、写记忆、编辑 Wiki、审计 |
| engineer / 工程师 | 创建/执行编排、方案与核验、Wiki 草稿编辑、写记忆、扫码 | 人工签核、Wiki 发布/回滚、审计 |
| admin / 管理员 | 全部入口，含签核、Wiki 发布/回滚与审计 | 无（仍受证据与边界闸门约束） |

右上角显示当前登录账号，角色下拉在登录后隐藏；退出可换账号。任务页提供最近任务下拉与「只看待签核」，因此退出换 leader/admin 后能直接找到工程师创建的任务。前端按 `data-roles` 统一裁剪入口，后端各路由仍独立校验，手动调用接口不能越权。生产环境身份须由网关注入。

登录后的首屏按岗位采用不同工作形态：

- **复核员：全屏专注终端**。左侧现场情况、中间票据判定与交接、右侧最近记录；支持 Enter 扫码、三要素闭环和 Esc 退出的全屏模式，复用 `/v1/exec/*` 规则与事件。
- **班组长：四列签核队列看板**。方案生产中 / 待签核 / 已批准 / 已驳回；点击卡片查看冲突、基线、停止条件并直接批准或驳回。
- **工程师：方案画布**。冲突 → 基线 → 方案 → 核验 → 人工闸门五节点，展示缺口、待答问题和版本轨迹，可新建/运行并跳完整证据页。
- **管理员 / 参观者**：保留发布治理台与三步只读导览。

所有岗位下方共享**数字孪生模块**与**共同协作看板**。孪生用 iframe 复用 Three.js 场景，可回放最近演示波次、全屏打开；事件来自 `/v1/demo/events`，只做只读联动，不向 WMS 或设备下发指令。共同看板展示相同的最近方案进度、波次交接和五岗位共同规则，点击摘要可进入原业务页。

首页的「北仑仓现状与试点目标」来自访谈台账：错发率 1.8%→0.5%、复核 35→20 分钟、日均 7000 行、重复复核 14 人时/日、取消延迟 12 分钟，均明确标注为访谈基线而非实时 WMS 成绩；演示事件票数也不代表今日生产。方案页展示口径冲突、分子/分母/周期、指标缺口、四条现场规则、停止条件、接入边界与证据核验，事实编号可点击查看裁剪后的业务原文（不返回受访者和来源文件名）。现场页提供最近扫码与交接记录。执行 `python -m scripts.seed_demo_wiki` 可补齐 4 篇对应作业规则，已有页面不会被覆盖。

### 库存与出库报表（WMS 底座 + Harness Agent）

侧边栏「库存与出库报表」提供传统 WMS/SaaS 的货物统计能力：SKU、品名、分类、库位、现有/锁定/可用/安全库存、缺货与低库存；出库行、订单、数量、取消、人工确认异常、日期趋势与异常 SKU。支持关键词/分类/风险/日期/SKU 筛选、分页、当前筛选库存 CSV 导出，以及库存/出库 CSV 导入。每次导入创建新批次，保留来源、原始文件名、行数和导入时间；出库按「单号+行号」在批次内去重，不覆盖历史批次。

```bash
python -m scripts.seed_wms_demo     # 可选：首次导入合成库存 18 行、出库 27 行；已有批次默认跳过
```

- **风险口径**：可用=现有−锁定；`out`=可用≤0；`low`=可用>0 且现有<安全库存+锁定。风险按库位行计数，SKU 数按编码去重。库存 KPI 与当前库存筛选同口径，分类分布始终按全批汇总。
- **出库口径**：取消率=取消行数/出库明细行数；异常率=人工确认异常行数/出库明细行数。两者都不是订单错发率，也不应在未确认前随意剔除取消行或测试单。
- **数据边界**：内置 CSV 与首次种子数据明确标记 `SYNTHETIC_DEMO`（合成演示批次）；只有通过 `/v1/wms/import/*` 导入的批次才标记 `WMS_CSV_IMPORT`。当前没有 WMS API 文档、地址与凭据，因此只支持文件导入，不宣称实时同步；报表不含成本、售价或金额。
- **Agent 边界**：所有数字由 SQLite 聚合，模型不参与计算。诊断只能引用本批 SKU、登记过的证据路径和报表内数字；未知 SKU、非法证据路径或报表外数字会触发 `rules_fallback`，同时保留 `trace_id` 与降级原因。fake 模式也通过统一 `Runner`，记录 `prompt_version=wms-insight-v1`、schema 校验和 JSONL trace。Agent 只给排查建议，不自动改库存、取消订单或审批异常。
- **权限**：五个合法岗位均可读取报表与导出；只有 engineer / admin 可导入。前端显隐只是体验控制，后端权限闸门独立生效。

## 自测

```bash
pytest -q                            # 119 项单元/接口测试（含 WMS 报表、Agent 证据边界、三维仿真、登录与角色权限）
python -m scripts.seed_demo_wiki     # 可选：补齐 4 篇已发布演示作业规则（已有 slug 跳过）
python -m scripts.seed_wms_demo      # 可选：首次导入 WMS 合成库存/出库批次（已有批次跳过）
python scripts/verify_p0.py          # 10 项 Harness 端到端验证
python scripts/verify_p1.py          # 12 项知识库验证（解析/四维/持久化/检索/权限）
python scripts/verify_p2.py          # 18 项记忆与 Wiki 验证（分层/冲突/双模式/回滚/审计）
python scripts/verify_p3.py          # 14 项 Agent 验证（冲突/基线/核验/评估门禁/接口）
python scripts/verify_p4.py          # 17 项编排验证（方案/幂等/续跑/闸门/相关性）
python scripts/verify_p5.py          # 11 项交付验证（回放/P95/故障演练/手册）
python scripts/verify_p6.py          # 12 项前端验证（静态审查/挂载/角色权限对齐）
python scripts/verify_p7.py          # 18 项执行层验证（四规则/三要素/指标/接口权限）
python scripts/verify_p8.py          # 10 项接入验证（格式/回放门禁/来源隔离）
python scripts/bench_p95.py           # 单步 P95 压测（Fake 模型，预算 8000ms）
python scripts/bench_orchestrator.py --rounds 20   # 编排级压测 + 整体回放（四步状态机 + 签核）
python scripts/replay_csv.py --csv data/sample/picking_sample.csv   # 历史回放评估
python scripts/eval_run.py --suite all   # 黄金集：FF1/FF2/FF3 门禁
python scripts/replay_check.py --trace var/trace/<id>.jsonl   # 单次回放
python scripts/bench_p95.py          # P95 压测
python scripts/drill.py --fault all  # 三类故障演练
python scripts/ingest.py --source ../discovery-report.md   # 手动入库
python scripts/check_comment_rules.py   # 关键函数「为什么这么卡」注释
python scripts/check_config.py          # 禁止硬编码密钥与地址
python scripts/check_imports.py         # 依赖方向：harness/model 不得依赖 api
python scripts/check_line_comments.py   # 行注释覆盖率 ≥ 0.95
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/health` | 依赖与配置状态 |
| POST | `/v1/harness/selftest` | 三个用例：正常、重试、证据拦截（需 `X-Role` 头） |
| GET | `/v1/kb/stats` | 知识库片段数与维度分布 |
| POST | `/v1/kb/ingest` | 台账入库，仅 engineer / admin |
| GET | `/v1/kb/facts?ids=f00,f10` | 批量读取当前角色可见的访谈事实，供基线追溯 |
| GET | `/v1/kb/facts/{id}` | 读取单条事实原文；不可见时返回 404，避免探测受限内容 |
| POST | `/v1/kb/search` | 按角色与维度检索，返回带 `fact_id` 的片段 |
| POST | `/v1/memory/write` | 写记忆，仅 engineer / admin；语义层强制核验+事实编号 |
| POST | `/v1/memory/search` | 按角色与层检索记忆（自动跳过过期项） |
| GET | `/v1/memory/stats` | 分层数量与冲突数 |
| GET | `/v1/wiki/pages?mode=user\|admin` | 双模式列表：用户只看已发布且可见；管理员看全部 |
| POST | `/v1/wiki/pages` | 创建草稿（需引用真实事实编号） |
| PATCH | `/v1/wiki/pages/{slug}` | 更新并升版本 |
| POST | `/v1/wiki/pages/{slug}/publish` | 发布，仅管理员签核 |
| POST | `/v1/wiki/pages/{slug}/rollback/{version}` | 回滚到历史版本（回滚本身升版本） |
| POST | `/v1/wiki/draft-from-facts` | 按维度聚合事实生成草稿 |
| GET | `/v1/wiki/audit` | 审计记录，仅管理员 |
| POST | `/v1/agents/conflicts` | 冲突检测（数值 / 口径 / 范围），限 engineer / safety / admin |
| POST | `/v1/agents/baseline` | 五个指标的基线表 + 独立核验 |
| POST | `/v1/agents/verify` | 核验一组结论是否带真实事实编号 |
| POST | `/v1/agents/pipeline` | 冲突 → 基线 → 核验 一次跑完 |
| POST | `/v1/tasks` | 创建编排任务（engineer / admin） |
| GET | `/v1/tasks?state=awaiting_gate&limit=50` | 最近任务摘要；可按状态过滤，供跨账号签核与任务切换 |
| POST | `/v1/tasks/{id}/run` | 按步执行，已完成步骤自动复用（幂等） |
| GET | `/v1/tasks/{id}` | 查看状态、产物与历史 |
| POST | `/v1/tasks/{id}/gate/decide` | 人工签核，仅 safety / admin |
| POST | `/v1/exec/scan` | 现场判定：R1 规格差异 / R2 取消 / R3 说明随单 / R4 系统不可用 |
| POST | `/v1/exec/dispositions` | 处置闭环；挂起单必须带原因、接手人、确认时间 |
| GET | `/v1/exec/metrics` | 判定数、提示/挂起、未闭环、闭环率、分规则命中（operator / safety / engineer / admin） |
| GET | `/v1/exec/events` | 执行事件流（扫码与处置），供排查与回放 |
| POST | `/v1/exec/import` | 导入现场导出 CSV，返回条数与回放指标（engineer / admin） |
| GET | `/v1/demo/scene` | 三维仿真场景：工位、6 条样本、规则目录与模型信息 |
| POST | `/v1/demo/scan` | 场景内扫码判定：规则结果 + 模型解释 + 耗时 |
| GET | `/v1/demo/events` | 波次事件流：每票最近一次判定 + 对应处置，供一键回放 |
| POST | `/v1/demo/dispose` | 场景内处置闭环：`accept / override / return` + 接手人 + 原因 |
| POST | `/v1/demo/warmup` | 预热本地模型，避免首票冷启动 |
| GET | `/v1/demo/llm/health` | 探测推理服务与目标模型是否就绪 |
| GET | `/v1/wms/overview?date_from=&date_to=` | 库存+出库 KPI、趋势、分类与批次，供报表首屏 |
| GET | `/v1/wms/inventory?q=&category=&risk=low\|out&limit=&offset=` | 库存聚合、分类、明细分页；KPI 与筛选同口径 |
| GET | `/v1/wms/outbound?date_from=&date_to=&sku=&limit=&offset=` | 出库 KPI、日趋势、异常 SKU 与明细分页 |
| POST | `/v1/wms/import/inventory`、`/v1/wms/import/outbound` | 导入 CSV 文本并建立新批次，仅 engineer / admin；错误带行号 |
| GET | `/v1/wms/export/inventory?q=&category=&risk=` | 导出当前筛选的全部库存行（UTF-8 BOM CSV） |
| POST | `/v1/wms/agent/insight` | Harness 报表诊断；证据/数字越界时返回规则降级与 trace |
| POST | `/v1/auth/login` | 账号口令换会话令牌（`E_UNAUTHORIZED` / `E_LOCKED`） |
| GET | `/v1/auth/me` | 令牌换当前用户；过期返回 401，前端自动回登录页 |
| POST | `/v1/auth/logout` | 销毁令牌（幂等） |
| GET | `/v1/auth/accounts` | 演示账号清单，只含账号名、展示名与角色 |

`GET /v1/exec/metrics?provenance=real` 只统计真实数据；合成演示数据一律标记 `synthetic`，不得进入验收口径。

所有响应固定为 `{"ok", "data", "error"}`；错误码见 `app/errors.py`。

## 结构

```
app/
  api/        统一 envelope、角色鉴权、登录、知识库/记忆/Wiki/Agent 路由
  auth/       登录会话：口令摘要校验、令牌签发与有效期、失败冷却
  agents/     A1 证据抽取、A2 冲突检测、A3 口径基线、A5 独立核验 + 契约
  domain/     Fact / Chunk / Hit 领域模型（四维 + 四档证据等级）
  deps.py     配置、追踪、知识库、记忆、Wiki 的进程内单例
  harness/    契约(schema)、执行器(runner)、闸门(guards)、追踪(trace)、回放(replay)、故障注入
  knowledge/  入库(ingest)、切分(chunk)、倒排索引(index)、检索(retrieve)、存储(store)
  memory/     分层模型、写入策略、本地存储、环境画像、Mem0 适配器
  orchestrator/ 任务状态机、幂等与断点续跑、人工闸门
  wiki/       页面/版本/审计模型、存储、双模式服务
  wms/        库存/出库 CSV 适配、SQLite 批次报表、规则诊断与 Agent 证据校验
  model/      模型接口、OpenAI 兼容网关、Fake、按配置装配的工厂
  web/        零构建控制台 + 登录页 + Three.js 三维仿真场景（vendor 内置，离线可用）
  config.py   配置加载（${ENV} 展开）
scripts/      验证、入库与规范检查
tests/        单元与接口测试
```

## 阶段范围

- **P0 已实现**：契约强校验、失败重试与降级、证据/边界/权限闸门、JSONL 追踪、统一响应、角色白名单。
- **P1 已实现**：36 条事实解析、四维自动归类（事实 10 / 规则 11 / 指标 5 / 案例 10）、按条目切分、中文二元组 BM25 检索、角色可见性过滤、JSONL + 索引持久化、知识库接口。
- **P2 已实现**：四层记忆（working / episodic / semantic / procedural）、写入策略（语义层必须有核验+事实编号）、冲突并存不合并、90 天 TTL 与过期清理、环境画像、Mem0 可选适配器（缺失自动降级）；项目专属 Wiki 双模式（用户只读已发布 / 管理员可写可发布可回滚），版本快照、审计留痕、按维度从事实聚合草稿。
- **P3 已实现**：A1 证据抽取（走 Runner，输出即过证据闸门）、A2 三类冲突（数值 / 完成口径 / 提示与阻断）、A3 五指标基线（缺项写 TBD 并标注证据等级）、A5 独立核验（无上游上下文）；黄金集 6 例 + FF1/FF2/FF3 门禁（实测 1.000 / 1.000 / 1.000）；`/v1/agents/*` 四个端点。
- **P4 已实现**：A4 方案生成（固定范围 + 4 条规则草案 + 验收/停止条件/边界/待答问题，全部带事实编号）；A5 增加"文本-证据相关性"判定（字符二元组重合度，默认阈值 0.25）；编排状态机（conflicts → baseline → design → verify → 待签核），幂等复用、断点续跑、失败留痕；人工闸门强制 safety/admin 签核并记录触发原因/接手人/确认时间。
- **P5 已实现**：追踪可选记录模型原文并支持按原文回放（FF6 结构一致）；模型故障（异常/超时/垃圾输出）统一走重试与降级，全挂时报 `E_MODEL_UNAVAILABLE`；追踪不可写时业务不中断并标记 `trace_degraded`；P95 压测脚本（本地链路 P95 ≈ 1.8ms，预算 8000ms）；三类故障演练脚本与运行手册 `docs/runbook.md`。
- **P6 已实现（三维仿真 + 处置闭环 + 登录）**：Three.js 场景（货架 / 输送线 / 复核台 / 装车口 / 异常区 / 已处置区），6 条合成样本过站判定；后端接本机 Ollama（`provider: openai_compatible`），模型只做解释、判定仍由规则给出；模型不可达自动降级并标注 `fallback`；点红箱可登记处置（复用 `EXEC.dispose` 三要素校验）并刷新闭环率；「回放最近波次」按 `/v1/demo/events` 历史事件逐票重走，不重复调用模型；新增视角预设与快捷键、面板折叠与窄屏布局；新增登录页与会话令牌（`/v1/auth/*`），角色由账号绑定，`X-Role` 直连通道可配置关闭。后端新增 6 个接口，测试 15 项 + 登录 10 项；`scripts/bench_orchestrator.py` 压整条编排链路（实测 P50≈21ms / P95≈25ms，预算 8000ms）并做整体回放一致性校验（2/2 一致）。
- **未实现（可选后续）**：Qdrant/PG 真实故障注入；按业务编号的跨仓批次级回放（当前回放粒度为单任务与单波次）。

## 约定

- 判定不进模型：规则与闸门在代码里，模型只做抽取与解释。
- 配置只走 `config.yaml` 与 `${ENV}`，禁止硬编码地址与密钥。
