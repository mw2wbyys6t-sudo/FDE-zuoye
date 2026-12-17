# 安全测试（2026-12-17）

本目录保存对 `fde-agent`（仓鉴 CangJian）的安全测试报告与原始扫描证据，测试对象为公开仓库 `main` 分支 commit `a234776`。

## 报告

| 文件 | 说明 |
|---|---|
| [`安全测试报告-仓鉴CangJian-2026-12-17.md`](./安全测试报告-仓鉴CangJian-2026-12-17.md) | Markdown 版完整报告 |
| [`安全测试报告-仓鉴CangJian-2026-12-17.docx`](./安全测试报告-仓鉴CangJian-2026-12-17.docx) | Word 版完整报告（含全部表格） |

报告包含：测试范围与方法、SBOM 软件物料清单（24 个组件全表）、SCA 依赖漏洞扫描、动态安全测试（认证/权限/注入/路径/响应头）、Bandit SAST 人工复核、密钥扫描、OpenSSF Scorecard 逐项评分与提升路线、F1–F8 风险整改清单。

## 核心结果

| 项目 | 结果 |
|---|---|
| SBOM | CycloneDX 1.5，24 个组件（22 个 Python 包 = 6 直接 + 16 传递；2 个内置前端库 three.js r128 / OrbitControls，MIT） |
| SCA 依赖漏洞 | 0 个已知漏洞（pip-audit 审计 22 个 Python 包；OSV 查询 three@0.128.0） |
| SAST（Bandit） | 原始 14 条告警（High 2 / Medium 10 / Low 2），人工复核后 0 条可直接利用漏洞 |
| 密钥扫描 | 285 个跟踪文件无真实密钥；6 处命中均为演示口令 `@Fde2026` 文档/测试说明 |
| 动态安全测试 | 未认证/伪造角色 403、登录与令牌失效、5 次失败锁定 300 秒、RBAC、SQL 注入与静态路径穿越阴性；发现 3 个中等风险问题 |
| OpenSSF Scorecard | **2.2 / 10**（v5.7.0，18 项检查；Binary-Artifacts 10、Vulnerabilities 10；治理与 CI 项缺失） |
| 总体结论 | **有条件通过**：无高危可利用漏洞；公网部署前需先修复 F1（X-Role 与演示凭据）、F2（服务端路径参数）、F3（`/v1/exec/import` 500 错误） |

## 原始扫描附件（`安全测试附件/`）

| 文件 | 说明 |
|---|---|
| `SBOM-fde-agent-cyclonedx-1.5.json` | CycloneDX 1.5 标准 SBOM（24 组件、23 条依赖边、JS 文件 SHA-256） |
| `SBOM-components.csv` | SBOM 可读清单（组件/版本/范围/许可证/PURL/漏洞） |
| `pip-audit.json` | pip-audit 2.10.1 对 `requirements.txt` 的扫描结果（22 包，0 漏洞） |
| `osv-three.json` | OSV API 对 npm `three@0.128.0` 的查询结果（无漏洞） |
| `bandit-app.json` | Bandit 1.9.4 对 `app/` 的 SAST 原始结果（60 文件、4549 LOC、14 告警，路径已归一化为相对路径） |
| `dynamic-probe.json` | 隔离实例（127.0.0.1:8016）动态安全探针 30+ 条请求与结果 |
| `secrets-scan.json` | git 跟踪文件密钥/口令模式扫描结果 |
| `scorecard-result.json` | OpenSSF Scorecard v5.7.0 原始 JSON（总分 2.2，commit a234776） |

## 复现与边界

以下命令均在仓库根目录执行（`test/` 为报告与附件目录，`fde-agent/` 为被测项目）：

```bash
# SCA / SBOM
pip-audit -r fde-agent/requirements.txt -f json -o test/安全测试附件/pip-audit.json
pip-audit -r fde-agent/requirements.txt -f cyclonedx-json -o sbom-python.cdx.json
cyclonedx-py requirements fde-agent/requirements.txt --of JSON --sv 1.5 -o sbom-cdx-py.json

# SAST
python -m bandit -r fde-agent/app -f json -o test/安全测试附件/bandit-app.json

# Scorecard（远程公开仓库）
scorecard --repo=github.com/mw2wbyys6t-sudo/FDE-zuoye --format json --show-details \
  --checks=Binary-Artifacts,Branch-Protection,CI-Tests,CII-Best-Practices,Code-Review,Contributors,Dangerous-Workflow,Dependency-Update-Tool,Fuzzing,License,Maintained,Packaging,Pinned-Dependencies,SAST,Security-Policy,Signed-Releases,Token-Permissions,Vulnerabilities
```

- 测试日期 2026-12-17，漏洞数据为当日 PyPI Advisory / OSV 快照。
- 动态探针只在隔离临时实例执行（临时 KB 副本与 SQLite），未污染演示数据；未做完整渗透测试、LLM 提示词注入红队、容器/云配置审计与持续 fuzz。
- SBOM/SCA 只覆盖 `fde-agent` 运行时与测试依赖及内置前端库，不含 `integrated/cann-gelu` 第三方内容与操作系统层组件。
- 本报告只给出测试结论与整改建议，未改动业务代码；修复后建议重跑上述命令并更新本报告。
