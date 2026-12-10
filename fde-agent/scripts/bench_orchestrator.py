# -*- coding: utf-8 -*-
"""编排级压测与整体回放：压整条四步编排链路，并在新目录重放验证结果一致。

与 scripts/bench_p95.py 的区别：那个只压单步 Runner，这里压「建任务 → 冲突 → 基线 → 方案
→ 核验 → 待签核 → 签核」的完整状态机，并在压测后重建一次编排，逐键比对产物是否一致。
编排四步是确定性规则计算，不依赖推理服务，因此离线可跑、结果可复现。
"""

import argparse                                             # 命令行参数
import json                                                 # 产物比对与摘要
import shutil                                               # 清理临时目录
import statistics                                           # 中位数
import sys                                                  # 退出码
import tempfile                                             # 临时目录
import time                                                 # 计时
from pathlib import Path                                    # 路径
from typing import Any, Dict, List, Tuple                   # 类型标注

ROOT = Path(__file__).resolve().parents[1]                   # 项目根
if str(ROOT) not in sys.path:                                # 补路径
    sys.path.insert(0, str(ROOT))                            # 保证可导入

from app.config import load_config, get                      # 配置
from app.knowledge.store import KnowledgeStore               # 知识库
from app.orchestrator.engine import STEPS, Orchestrator      # 编排器与步骤
from app.orchestrator.engine import OrchestratorError        # 编排异常

PAYLOAD_KEYS = ("conflicts", "baseline", "design", "verify")   # 需要比对一致的四份产物


def load_kb(config: Dict[str, Any]) -> KnowledgeStore:       # 载入知识库
    """从配置的知识库目录载入事实与索引。

    入参：config 已加载的配置字典。
    出参：已载入的 KnowledgeStore。
    失败行为：目录或事实文件缺失时抛 FileNotFoundError，提示先跑入库脚本。
    """
    kb_dir = ROOT / str(get(config, "app.kb_dir", "./var/kb"))   # 配置里的库目录
    store = KnowledgeStore(str(kb_dir))                       # 打开库
    if not (kb_dir / "facts.jsonl").exists():                  # 没有事实就无从压测
        raise FileNotFoundError("知识库为空，请先运行 python scripts/ingest.py：%s" % kb_dir)
    store.load()                                              # 恢复事实与索引
    return store                                              # 返回


def run_one(orch: Orchestrator) -> Tuple[float, Dict[str, Any], str]:   # 跑一整条
    """执行一条完整编排（含签核）并返回耗时、记录与失败原因。

    入参：orch 编排器实例。
    出参：(耗时毫秒, 任务记录, 失败原因)；成功时失败原因为空串。
    失败行为：不抛异常，异常与状态不符都折算为失败原因。
    """
    started = time.perf_counter()                             # 开始计时
    try:                                                      # 统一捕获，保证压测能跑完
        task = orch.create("engineer")                        # 建任务
        task = orch.run(task["task_id"])                      # 四步
        task = orch.decide(task["task_id"], "safety", "approve", "编排压测签核")   # 走完闸门
    except OrchestratorError as exc:                          # 业务失败
        return (time.perf_counter() - started) * 1000, {}, "%s: %s" % (exc.code, exc.msg)
    elapsed = (time.perf_counter() - started) * 1000          # 毫秒
    if task.get("state") != "approved":                       # 未走到批准态即失败
        return elapsed, task, "状态未达 approved：%s" % task.get("state")
    missing = [key for key in PAYLOAD_KEYS if not task.get("payload", {}).get(key)]   # 产物齐全性
    if missing:                                               # 缺产物
        return elapsed, task, "缺少产物：%s" % ",".join(missing)
    return elapsed, task, ""                                  # 成功


def canonical(record: Dict[str, Any]) -> str:                # 规范化产物
    """把任务产物压成可比较的字符串（键排序、去掉时间与编号）。

    入参：record 任务记录。
    出参：稳定字符串。
    失败行为：不抛异常；缺键按空处理。
    """
    payload = record.get("payload", {})                       # 产物
    picked = {key: payload.get(key) for key in PAYLOAD_KEYS}   # 只比对四份产物
    return json.dumps(picked, ensure_ascii=False, sort_keys=True)   # 排序后序列化


def replay(kb: KnowledgeStore, expect: str, workdir: Path, times: int = 2) -> Tuple[int, int]:   # 整体回放
    """在新目录重建编排并重跑，比较产物是否与压测首个任务一致。

    入参：kb 知识库；expect canonical 期望串；workdir 回放专用目录；times 回放次数。
    出参：(总次数, 一致次数)。
    失败行为：不抛异常，失败计入不一致。
    """
    consistent = 0                                            # 一致计数
    for index in range(times):                                # 逐次回放
        sub = workdir / ("replay-%d" % index)                  # 每次独立目录，避免幂等复用
        orch = Orchestrator(str(sub), kb)                      # 新编排器
        _, record, error = run_one(orch)                       # 重跑一遍
        if not error and canonical(record) == expect:          # 产物逐键一致
            consistent += 1                                    # 计一致
        shutil.rmtree(sub, ignore_errors=True)                 # 清掉本次目录
    return times, consistent                                  # 返回统计


def main() -> int:                                            # 入口
    """命令行入口：压测 → 回放 → 输出摘要。

    入参：--rounds 轮数；--keep-trace 保留临时目录并打印路径。
    出参：0 达标，1 超预算或有失败。
    失败行为：知识库缺失时打印原因并返回 2。
    """
    parser = argparse.ArgumentParser(description="编排级压测与整体回放")
    parser.add_argument("--rounds", type=int, default=20, help="压测轮数，默认 20")
    parser.add_argument("--keep-trace", action="store_true", help="保留临时目录")
    args = parser.parse_args()                                # 解析

    config = load_config()                                    # 配置
    budget = int(get(config, "slo.p95_ms", 8000))             # P95 预算，与单步压测同一口径
    try:                                                      # 载入知识库
        kb = load_kb(config)                                  # 共享同一份事实，保证输入相同
    except (FileNotFoundError, OSError) as exc:               # 缺库或缺文件
        print("FAIL 无法载入知识库：%s" % exc)                  # 提示
        return 2                                              # 退出
    work = Path(tempfile.mkdtemp(prefix="fde-bench-"))         # 临时目录，不污染 var/
    samples: List[float] = []                                 # 耗时样本
    errors = 0                                                # 失败计数
    first = ""                                                # 首个成功任务的产物串
    try:                                                      # 保证临时目录最终被清理
        orch = Orchestrator(str(work / "tasks"), kb)           # 压测用编排器
        for _ in range(max(1, args.rounds)):                   # 逐轮
            elapsed, record, error = run_one(orch)             # 跑一整条
            samples.append(elapsed)                            # 采样本（含失败轮，反映真实端到端）
            if error:                                          # 失败
                errors += 1                                    # 计数
                if errors <= 3:                                # 只打印前三条，避免刷屏
                    print("  失败：%s" % error)
            elif not first:                                    # 记住首条成功产物
                first = canonical(record)
        samples.sort()                                         # 排序后取分位
        p50 = statistics.median(samples)                       # 中位数
        p95 = samples[max(0, int(len(samples) * 0.95) - 1)]    # P95
        max_ms = samples[-1]                                   # 最大值
        total, consistent = replay(kb, first, work / "replay")  # 整体回放
        passed = (p95 <= budget) and errors == 0 and consistent == total and total > 0
        summary = {"rounds": len(samples), "p50_ms": round(p50, 1), "p95_ms": round(p95, 1),
                   "max_ms": round(max_ms, 1), "errors": errors,
                   "replay_total": total, "replay_consistent": consistent,
                   "budget_ms": budget, "passed": passed}       # 摘要字段
        out = work / "summary.json"                            # 摘要落盘
        out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print("轮数 %d  P50 %.1f ms  P95 %.1f ms  最大 %.1f ms  预算 %d ms  失败 %d"
              % (len(samples), p50, p95, max_ms, budget, errors))
        print("整体回放 %d/%d 一致  （步骤：%s）" % (consistent, total, " → ".join(STEPS)))
        print("摘要 %s" % out)
        print("%s 编排级压测与整体回放" % ("PASS" if passed else "FAIL"))
        return 0 if passed else 1                              # 退出码
    finally:                                                   # 清理
        if args.keep_trace:                                    # 保留现场
            print("临时目录已保留：%s" % work)
        else:
            shutil.rmtree(work, ignore_errors=True)            # 删除临时目录


if __name__ == "__main__":                                     # 直接运行
    sys.exit(main())                                           # 返回退出码
