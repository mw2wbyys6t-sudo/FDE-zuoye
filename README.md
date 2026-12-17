# FDE-zuoye

开源课程 FDE 作业仓库｜案例：远川物流「拣完了，却装错了车」——仓内拣选与装车核验。

本仓库完整记录一次 FDE 需求发现的交付链：客户简报 → 六角色访谈 → 证据台账 → 业务机会与基线 → 决策链 → 结论流程图 → 技术方案。所有材料基于**合成训练场景**，不代表真实客户验收。

## 目录结构

```
├─ README.md
├─ fde-agent/                                    # 可运行系统、测试与 WMS 报表
├─ deploy/static-demo/                           # 无后端静态演示包
├─ test/                                         # 安全测试报告（MD/DOCX）与扫描附件（SBOM 等）
└─ docs/
   ├─ 远川物流-拣完了，却装错了车-四份可核对资料.html   # 客户简报 / 现状信息请求表 / 访谈材料
   ├─ discovery-report.md                              # 业务需求发现报告（36 条事实、四来源核对、REQ-1~6）
   ├─ discovery-report.json                            # 同上，结构化数据
   ├─ discovery-report.csv                             # 6 条需求假设（优先级 / 负责人 / 验收与约束 / 证据编号）
   ├─ 仓内拣选与装车核验-业务挖掘报告.md                 # 三任务作答与模型评分（三项均 88/100）
   ├─ 远川物流-三任务作答-业务机会·基线·决策链.html      # 三任务作答的可读版本
   ├─ 远川物流-FDE结论总流程图.html                      # 现状 → 判断 → 路径 三段合一流程图
   ├─ agent-system/                                    # 提示词归档 + 智能体系统技术方案
   │  ├─ README.md
   │  ├─ PROMPT.md
   │  ├─ 远川物流-智能体系统-技术方案.md
   │  ├─ 远川物流-智能体系统-技术方案.docx
   │  ├─ 远川物流-仓内拣选与装车核验-技术方案.md
   │  └─ f25015349+朱胤陈+ollama本地部署/               # 本机 Ollama 安装与推理凭证（4 张截图）
   ├─ 提交凭证-issue与PR/                               # 向第三方仓库提交 Issue / PR 的凭证
   │  ├─ README.md
   │  ├─ 01-issue-1-已创建.png
   │  └─ 02-pull-request-2-已创建.png
   ├─ 结算复核助手-测试/                                 # 对他人 Demo 的验收测试留档
   │  ├─ README.md
   │  ├─ 测试报告.html / 测试报告.md
   │  ├─ 测试结果明细.json / 接口原始数据.json
   │  └─ screenshots/（17 张过程截图）
   └─ 自测报告/                                          # 本项目作者自测报告（2026-12-17）
      ├─ README.md                                      # 测试范围、结果摘要、缺陷与复现方式
      └─ 仓鉴CangJian-自测报告-2026-12-17.docx            # 18 条用例 + 3 条缺陷，截图已嵌入
```

## 材料说明

| 文件 | 内容 | 格式 |
|---|---|---|
| 四份可核对资料 | 客户简报、现状信息请求表、待索取记录清单、调查边界 | HTML |
| discovery-report.md | 六角色事实台账（f00–f55）、按角色整理的证据、四来源核对、候选需求 | Markdown |
| discovery-report.json / .csv | 结构化导出，便于二次处理 | JSON / CSV |
| 业务挖掘报告 | 任务1 识别业务机会、任务2 建立现状基线、任务3 确认立项与决策链，含评分与改进建议 | Markdown |
| 三任务作答（HTML） | 同上内容的可读排版版本 | HTML |
| FDE 结论总流程图 | 现状故障链 → 证据门槛判断 → G0–G6 落地路径与验收硬线 | HTML |
| agent-system/ | 会话提示词归档，以及两套技术方案（业务侧 + 智能体系统侧） | Markdown / DOCX |
| 自测报告/ | 作者按课程模板填写的自测记录：八方面 18 条用例、缺陷清单与结论，含逐条证据截图 | Markdown / DOCX |

## 阅读顺序（建议）

1. `docs/远川物流-拣完了，却装错了车-四份可核对资料.html`——先看客户说了什么、要什么记录。
2. `docs/discovery-report.md`——再看六个角色分别讲了什么，事实编号怎么来的。
3. `docs/仓内拣选与装车核验-业务挖掘报告.md`——三任务作答与评分，能看出哪些地方被扣分、为什么。
4. `docs/远川物流-FDE结论总流程图.html`——一张图看完结论与路径。
5. `docs/agent-system/README.md`——若关注系统实现，从这里进入技术方案。
6. `docs/自测报告/README.md`——看项目自测范围、结果摘要、缺陷与复现方式（完整报告见同目录 DOCX）。

## 核心结论（四条）

1. **需求是手段，结果才是交付物**：客户点名「AI 防错提示」，可验收的是错发率 1.8%→0.5%、复核漏扫为零、装车复核 35→20 分钟、取消单不再外溢到客户端。
2. **证据必须分级**：只有 12 分钟同步延迟、每日两次状态更新、22 万预算、90 天留存、编码不一致属事实级；1.8%/0.5%、35→20 分钟、7000 行/日、14 人时/日均为估计级；以估计值推算的「91 行/日」不得写入验收。
3. **不能先上功能**：口径未冻结、因果未分解（拣选与装车各占多少错发无数据）、基线未测量，三项门槛未过即不立项。
4. **治理是上线阻断项**：拣选差异放行与装车异常关闭的审批矩阵未定，出资者缺位（22 万由仓储经理确认，无财务角色）。

## 技术方案（agent-system）

- **业务方案**：判定用确定性规则（R1 规格差异 / R2 取消状态 / R3 说明随单 / R4 转人工），只提示不阻断、不回写业务库；先离线回放，再影子模式，最后单仓区并行。
- **系统方案**：Harness 优先的模块化单体 + 多智能体流水线；本地推理（OpenAI 兼容网关）、Mem0 四层记忆、四维知识库（事实/规则/指标/案例）；7 条可测适配函数作为架构不变量。
- Markdown 为唯一源文件，DOCX 由 Markdown 转换生成（A4 / 微软雅黑 / 正文 10.5pt）。

## 本地推理凭证（f25015349 · 朱胤陈 · Ollama 本地部署）

[`docs/agent-system/f25015349+朱胤陈+ollama本地部署/`](./docs/agent-system/f25015349+朱胤陈+ollama本地部署/) 留档了本机 Ollama 的安装与推理过程，用来支撑技术方案"本地推理、数据不出内网"的选型：

| 文件 | 内容 |
|---|---|
| `01-ollama版本.png` | `ollama --version` → 0.40.21 |
| `02-拉取qwen3模型.png` | `pulling manifest` 全部 100% → `success` |
| `03-本地推理-简单问答.png` | 输入「你好」，本机返回结果（4 秒） |
| `04-本地推理-完整会话.png` | 同一会话继续提问，返回结构化中文回答 |

- 与系统的衔接：`fde-agent` 设 `FDE_LLM_PROVIDER=openai_compatible`、`LLM_BASE_URL=http://127.0.0.1:11434/v1` 即可接本机 Ollama，模型只做现场解释，判定仍由规则给出。
- 边界：仅为环境可用性凭证，**不是性能评测**；耗时含人工输入时间，未做并发与长文本压测。

## 方法来源

需求归纳基于 `workflow-decomposition`、`outcome-risk-matrix`、`4-source-convergence` 三个框架：https://github.com/kalyvask/fde-simulation

## 边界与声明

- 本仓库为课程作业与合成训练材料，**不代表真实授权、业务执行或客户验收**。
- 不含账号口令、密钥、真实客户个人信息；所有指标均标注证据等级，不得直接用于对外承诺。
- 正式立项前需重新取得访谈引用授权、脱敏范围与历史资料回放调取授权。

## 维护约定

- 新增材料放入 `docs/`；与技术方案相关的放入 `docs/agent-system/`。
- 修改技术方案时先改 `.md`，再重新导出 `.docx`，避免两版不一致。
- 提交信息使用 `docs: 说明` / `docs(agent-system): 说明` 前缀。

## 内容整合（2026-11-26）

本仓库在原有 FDE 交付链之外，迁入了另一条独立的课程内容线，两者没有代码依赖，阅读与引用时请分别标注来源。

| 内容线 | 位置 | 说明 |
|---|---|---|
| FDE 需求发现与智能体系统 | `docs/`、`docs/agent-system/` | 远川物流仓内拣选与装车核验场景的分析、流程图与技术方案 |
| CANN GELU 算子课程工程 | `integrated/cann-gelu/` | 华为昇腾 Ascend C 算子实现、构建脚本、精度比对，以及第三周开源合规作业 |

- 迁移说明与逐目录索引：[`integrated/README.md`](./integrated/README.md)
- 许可证状态核对：[`integrated/LICENSE-STATUS.md`](./integrated/LICENSE-STATUS.md)
- 完整合规报告：[`docs/license/开源许可证合规核对报告.md`](./docs/license/开源许可证合规核对报告.md) ／ [DOCX 版](./docs/license/开源许可证合规核对报告.docx)

**重要声明**：迁入内容不改变上游许可证状态。上游仓库未附项目级 LICENSE，源码多处标注华为版权与 All rights reserved，`cmake/util/makeself/` 为 GPL-2.0 第三方组件。本仓库仅作课程归档，**不构成对这些代码的再许可**；对外分发前须按报告中的待办补齐授权与声明。

## 提交凭证（Issue 与 Pull Request）

向第三方开源仓库 `3ek1E/ollama-service-lab` 提交了一个 Issue 与一个 Pull Request，凭证截图与说明留档在 [`docs/提交凭证-issue与PR/`](./docs/提交凭证-issue与PR/)：

| 类型 | 编号 | 标题 | 状态 |
|---|---|---|---|
| Issue | [#1](https://github.com/3ek1E/ollama-service-lab/issues/1) | 就绪检查缺失：/healthz 不代表上游可用，public-tunnel.ps1 的前置校验因此失效 | open |
| Pull Request | [#2](https://github.com/3ek1E/ollama-service-lab/pull/2) | feat(gateway): 新增 /readyz 上游就绪探测，修正隧道前置校验 | open（5 files，+76 / −3） |

- 分支：`mw2wbyys6t-sudo:feat/readyz-upstream-probe`（commit `34a638c`）→ `3ek1E:main`；PR 正文含 `Closes #1`。
- 改动要点：新增免认证 `GET /readyz` 探测上游 `/api/version`（200/503，2 秒缓存），隧道脚本前置校验改用它，并补 2 个单元测试；本地 `Ran 10 tests ... OK`。
- 边界：PR 由 fork 发起，需上游维护者评审与批准后 Actions 才会运行，**不代表已被接受或合并**。

## 第三方 Demo 验收测试（结算复核助手）

对同学的 FDE 作业 Demo（[trade-settlement-trace-f25015243](https://github.com/yuzhouwudizhizuntianwang/trade-settlement-trace-f25015243)）做了一次独立验收测试，把过程截图、用例结果和接口原始数据留档在 [`docs/结算复核助手-测试/`](./docs/结算复核助手-测试/)：

| 项 | 内容 |
|---|---|
| 被测地址 | https://settlement-copilot.app.workbuddy.host/?sharecode=PFO3BIQLO2 |
| 测试方式 | 黑盒功能测试（真实浏览器操作）+ 接口抓包复核，三角色账号交叉验证 |
| 用例 | 19 条，通过 16 条（84.2%） |
| 核心结论 | ¥2,610 缺口、费率卡 V4、3 跳图谱、三角色服务端权限均可复现；存在 7 条缺陷（3 条 P1） |
| 推荐入口 | [`docs/结算复核助手-测试/测试报告.html`](./docs/结算复核助手-测试/测试报告.html)（单文件，17 张截图已内嵌） |
| 证据 | `screenshots/` 17 张、`测试结果明细.json`（用例+请求）、`接口原始数据.json`（接口响应体） |

主要问题：4xx 错误统一渲染成 JS TypeError（真实原因被吞）、复核人跨会话无待审列表、单证角色查询后整页空白、导出是 JSON 不是 PDF、追溯链只到一级。

> 边界：被测对象是他人课程作业 Demo，结论仅针对 2026-12-09 的线上快照；数据为演示环境合成样本，不含真实客户信息。

## 自测报告（2026-12-17）

按课程模板一《自测报告》完成对 `fde-agent` 的自测，完整报告与说明见 [`docs/自测报告/`](./docs/自测报告/)：

- 报告文件：[`docs/自测报告/仓鉴CangJian-自测报告-2026-12-17.docx`](./docs/自测报告/仓鉴CangJian-自测报告-2026-12-17.docx)
- 结果摘要：8 个方面共 **18 条用例，17 条通过、1 条不通过**；自测结论 **有条件通过**。
- 覆盖范围：能否跑起来、功能对不对、智能体真实调用（本地 Ollama）、回答质量、业务闭环（挂起三要素闭环 + 方案四步与人工签核）、异常与边界（403/400、390px 移动端）、性能与稳定性、文档与部署。
- 主要缺陷：D1 模型冷启动首次请求可能超过 30 秒超时（一般，待修复）；D2 WMS 报表 Agent 真实模型输出不符合 `ReportInsight` 契约，已降级为规则结果并保留 trace（一般，待修复）；D3 现场解释文案偏机械、缺标点（轻微，不修）。
- 说明：报告依据 2026-12-17 的真实执行记录整理，截图均嵌入 DOCX；姓名/学号与签名请作者本人核对确认。

## 安全测试（2026-12-17）

对 `fde-agent`（commit `a234776`）完成 SBOM、SCA、动态安全测试、Bandit SAST、密钥扫描与 OpenSSF Scorecard 评分，报告与原始扫描附件见 [`test/`](./test/)：

- 报告：[`test/安全测试报告-仓鉴CangJian-2026-12-17.docx`](./test/安全测试报告-仓鉴CangJian-2026-12-17.docx) ／ [`test/安全测试报告-仓鉴CangJian-2026-12-17.md`](./test/安全测试报告-仓鉴CangJian-2026-12-17.md)
- 附件：[`test/安全测试附件/`](./test/安全测试附件/)（CycloneDX SBOM、SBOM 清单 CSV、pip-audit、OSV、Bandit、动态探针、密钥扫描、Scorecard 原始结果）
- SBOM：24 个组件（22 个 Python 包 + 2 个内置前端库 three.js r128 / OrbitControls）；SCA：**0 个已知漏洞**；Bandit 14 条告警经复核 0 条可直接利用。
- OpenSSF Scorecard：**2.2 / 10**（空项为分支保护、Code Review、LICENSE、SECURITY.md、CI/SAST、Dependabot 等治理能力缺失）。
- 结论：**有条件通过**；公网部署前优先修复 F1（演示凭据与 X-Role 默认开启）、F2（服务端文件路径参数）、F3（`/v1/exec/import` 500 错误）。

## 系统代码（fde-agent）

`fde-agent/` 是实现远川物流仓内拣选与装车核验场景的完整工程：Harness 执行骨架、四维知识库、分层记忆、项目 Wiki（用户/管理员双模式）、多 agent、编排状态机、人工闸门、现场执行层与零构建控制台。

**技术栈**：Python 3.11+ / FastAPI / Pydantic v2 / pytest；前端为原生 HTML+CSS+JS，无构建步骤。

**本地运行**

```bash
cd fde-agent
pip install -r requirements.txt
uvicorn app.main:app --port 8000     # 控制台 http://127.0.0.1:8000/ui/
pytest -q                            # 119 项单元/接口测试（含 WMS 报表与 Agent 证据边界）
python scripts/verify_p0.py          # 逐阶段验收脚本 p0…p8
python -m scripts.seed_wms_demo      # 可选：首次导入 WMS 合成库存/出库批次
```

**目录职责**

| 路径 | 内容 |
|---|---|
| `app/harness/` | 契约、执行器、闸门、追踪、回放、故障注入 |
| `app/knowledge/` | 台账解析、切分、BM25 索引与检索 |
| `app/memory/` | 四层记忆、写入策略、环境画像、Mem0 适配器 |
| `app/wiki/` | 页面/版本/审计、双模式服务 |
| `app/agents/` | A1 证据抽取、A2 冲突检测、A3 口径基线、A4 方案生成、A5 独立核验 |
| `app/orchestrator/` | 任务状态机、幂等复用、断点续跑、人工闸门 |
| `app/execution/` | 现场规则引擎、事件溯源、处置闭环、CSV 导入与回放评估 |
| `app/wms/` | 库存/出库 CSV 适配、SQLite 批次报表、SQL 统计与 Agent 证据校验 |
| `app/web/` | 零构建控制台（岗位工作台 / 任务 / Wiki / 记忆 / 现场执行 / WMS 报表 / 三维孪生） |
| `data/sample/` | 合成样例 CSV（**非真实数据**） |
| `scripts/` | 入库、验收、评估门禁、压测、故障演练、回放 |
| `tests/` | 119 项单元与接口测试 |

**数据与边界**

- 演示数据为合成样例；WMS 报表另支持导入真实导出的库存/出库 CSV，但尚无 WMS/OMS 实时 API 凭据与文档，不能宣称实时同步。`var/` 运行时目录与本地数据库不纳入版本库。
- 角色通过请求头 `X-Role` 传递，仅用于演示，生产须由网关注入。
- 现场规则（R1–R4）尚未经真实历史数据验证，回放评估台的样例结果为精确率 0.50 / 召回率 0.80，不可作为业务结论。

## 静态演示包（deploy/static-demo）

`deploy/static-demo/` 是控制台的静态打包脚本与浏览器内 mock 层，用于在没有 Python 运行时的环境（如静态托管）演示界面。

```bash
python deploy/static-demo/build_demo.py    # 产出 deploy/static-demo/dist/public/
```

- `mock.js` 拦截 `/v1` 请求，用内存合成数据实现概览、任务编排、Wiki 双模式、记忆审计、现场执行与 WMS 库存/出库报表接口；离线 CSV 导入只提示需运行后端，不假装落库。
- `build_demo.py` 复制前端资源、注入 mock 脚本与演示横幅；`dist/` 为构建产物，已加入忽略规则。
- 已部署实例：`https://37ko78czrou73h0ul8b.traesite.cn`（仅自己可见）。
- 边界：数据在内存中，刷新即重置；页面顶部保留"演示模式"横幅；这是演示外壳，不是系统本体，真实系统需运行 `fde-agent`。
