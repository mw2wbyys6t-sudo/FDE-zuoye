# 提交凭证：Issue 与 Pull Request

本目录是**向第三方仓库提交 Issue 与 Pull Request 的凭证留档**，用于证明课程作业中「发现问题 → 提 Issue → 提 PR 修复」这一完整协作流程确实发生了，而不只是本地改动。

## 目标仓库

| 项目 | 内容 |
|---|---|
| 上游仓库 | [`3ek1E/ollama-service-lab`](https://github.com/3ek1E/ollama-service-lab)（Ollama 本地部署、四种 API 协议、认证网关、工具调用与 RAG 示例） |
| 我的 fork | [`mw2wbyys6t-sudo/ollama-service-lab`](https://github.com/mw2wbyys6t-sudo/ollama-service-lab) |
| 提交分支 | `feat/readyz-upstream-probe`（commit `34a638c`，5 files changed，+76 / −3） |
| 提交账号 | `mw2wbyys6t-sudo` |

## 已提交的对象

| 类型 | 编号 | 标题 | 链接 | 创建时间（UTC） |
|---|---|---|---|---|
| Issue | #1 | 就绪检查缺失：/healthz 不代表上游可用，public-tunnel.ps1 的前置校验因此失效 | https://github.com/3ek1E/ollama-service-lab/issues/1 | 2026-12-02 13:30:41 |
| Pull Request | #2 | feat(gateway): 新增 /readyz 上游就绪探测，修正隧道前置校验 | https://github.com/3ek1E/ollama-service-lab/pull/2 | 2026-12-02 13:31:19 |

PR 正文包含 `Closes #1`，合入后 Issue 会自动关闭。

## 截图凭证

| 文件 | 内容 |
|---|---|
| [`01-issue-1-已创建.png`](./01-issue-1-已创建.png) | 上游仓库 Issues 列表：`Open 1`，可见 Issue #1「就绪检查缺失：/healthz 不代表上游可用，public-tunnel.ps1 的前置校验因此失效」，作者 `mw2wbyys6t-sudo`，带 1 条评论计数 |
| [`02-pull-request-2-已创建.png`](./02-pull-request-2-已创建.png) | 上游仓库 Pull requests 列表：`Open 1`，可见 PR #2「feat(gateway): 新增 /readyz 上游就绪探测，修正隧道前置校验」，作者 `mw2wbyys6t-sudo` |

截图取自 `github.com/3ek1E/ollama-service-lab` 的 Issues 与 Pull requests 页，均为公开可核对的页面状态；编号、标题、作者与仓库名可从截图直接对应到上表的链接。

## 提交内容说明

### Issue #1：问题描述

`/healthz` 只要网关进程在监听就返回 `200`，不检查上游 Ollama；而 `scripts/public-tunnel.ps1` 把它当作发布前置校验，导致「网关起来了、Ollama 没起来」时隧道照样发布，外部请求全部 `502`，排查时容易误判成隧道或防火墙问题。

### PR #2：修复内容

| 文件 | 改动 |
|---|---|
| `gateway.py` | 新增免认证 `GET /readyz`：探测上游 `127.0.0.1:11434/api/version`，可达返回 `200`、不可达返回 `503`，2 秒缓存避免压上游，只返回状态字符串 |
| `tests/test_gateway.py` | 新增 2 个用例：上游可用返回 `200`、上游不可达返回 `503` |
| `scripts/public-tunnel.ps1` | 发布隧道前的前置校验由 `/healthz` 改为 `/readyz`，失败时提示先运行 `start.ps1` 并确认 Ollama |
| `README.md`、`docs/deployment.md` | 区分「进程存活」与「上游就绪」两种语义 |

**本地验证**：`python -m unittest discover -s tests -v` → `Ran 10 tests` / `OK`（8 个原有 + 2 个新增）。

**兼容性**：未改动认证、路由白名单、请求体限制与流式转发逻辑；`/healthz` 语义保持「进程存活」，向后兼容。

## 当前状态与边界

- Issue #1 与 PR #2 均为 `open`，等待上游维护者评审；PR 由 fork 发起，来自首次贡献者，GitHub Actions 需维护者批准后才会运行（页面显示 `Checks (0)`）。
- 本目录只做凭证留档，不代表上游已接受或已合并该改动。
- 截图仅包含公开仓库页面信息，不含账号口令、令牌或个人信息。
