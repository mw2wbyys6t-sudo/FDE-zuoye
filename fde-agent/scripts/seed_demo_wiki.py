# -*- coding: utf-8 -*-
"""为本地演示环境播种已发布作业规则；已存在的 slug 跳过，不覆盖人工修改。"""

from app.deps import WIKI                                      # 复用已装配的 Wiki 服务

RULES = [
    {
        "slug": "similar-packing-check",
        "title": "相似包装与相邻货位规格核对",
        "summary": "R1：发现同系列相邻货位规格不同时，核对实物、货位与扫描规格，提示不阻断。",
        "dimension": "rule",
        "fact_refs": ["f10", "f21"],
        "visibility": ["viewer", "operator", "safety", "engineer", "admin"],
        "body": """适用：北仑仓拣选复核与装车核验演示。
触发：当前扫描规格与相邻货位规格不同（R1）。
现场动作：
1. 对照实物包装、货位标签和终端规格字段，不凭印象更换商品。
2. 确认无误后继续；无法确认时交复核组长，原扫描记录不得覆盖。
3. 新员工或高峰时段优先复核相邻货位，不把提示当作自动错发结论。
边界：只做并排提醒，不自动移动库存、不操作叉车；字段缺失时不出卡。
依据：f10（相似包装相邻货位易拿错规格）、f21（SKU、货位与复核事件可读）。""",
    },
    {
        "slug": "cancel-order-handoff",
        "title": "取消订单仍在流转的挂起与交接",
        "summary": "R2：取消状态可能滞后约 12 分钟，必须显示数据截止时间并交波次计划员核对。",
        "dimension": "rule",
        "fact_refs": ["f11", "f31", "f23"],
        "visibility": ["safety", "engineer", "admin", "operator"],
        "body": """适用：已进入波次、拣选完成但装车侧才看到取消状态的票据。
触发：终端可见“已取消”（R2）。
现场动作：
1. 暂停该票继续装车，保留原 WMS/OMS 状态与数据截止时间。
2. 交波次计划员核对取消事件；不得把“已发消息”当作交接完成。
3. 记录实际接手人、异常原因和对方确认时间；下一责任人未确认前保持待办。
4. 若取消同步延迟，按上一份只读快照处理，不承诺实时状态。
禁止：系统不得自动批准覆盖，不得删除原记录或回写库存；原扫描记录和提示不被覆盖。
依据：f11、f31、f23、f25。""",
    },
    {
        "slug": "system-outage-snapshot",
        "title": "关键系统中断时的只读快照与恢复补齐",
        "summary": "R4：WMS/OMS 或手持终端不可用时转人工，沿用带时间戳的只读快照并标注暂未更新。",
        "dimension": "rule",
        "fact_refs": ["f35"],
        "visibility": ["viewer", "operator", "safety", "engineer", "admin"],
        "body": """适用：关键接口中断或业务快照超过约定更新周期。
现场动作：
1. 继续执行现有人工流程，使用带时间戳的上一份只读快照，并明确标注“暂未更新”。
2. 无法确认的票据转人工，记录触发原因、接手人和确认时间。
3. 系统恢复后按业务编号去重补齐，避免同一票反复弹出待办。
4. 超过约定更新周期的信息不得作为实时承诺。
禁止：不得因中断绕过安全规程，不得自动变更库存或设备状态。
依据：f35。""",
    },
    {
        "slug": "handoff-three-elements",
        "title": "异常交接三要素与超时升级",
        "summary": "异常必须写清原因、实际接手人和确认时间；超过约定时限升级仓储经理。",
        "dimension": "rule",
        "fact_refs": ["f23", "f25"],
        "visibility": ["viewer", "operator", "safety", "engineer", "admin"],
        "body": """适用：取消单、系统中断、规格疑问及其他需跨岗处理的异常。
交接要求：
1. 触发原因：写清命中的规则、业务编号、资料版本和数据截止时间。
2. 实际接手人：分派给可处理该事项的人，不能只写“已转交”或群组名称。
3. 确认时间：对方确认接手后才结束本岗待办；超过约定时限升级仓储经理。
记录要求：保留业务编号、异常原因、实际接手人、确认时间与处理结果，便于事后还原交接过程。
依据：f23、f25。""",
    },
]


def seed() -> dict:
    """创建并发布缺失的演示规则。

    入参：无。
    出参：{"created": 新建数, "skipped": 已存在跳过数}。
    失败行为：事实引用非法或发布失败时抛出异常，避免留下“看似成功”的半初始化内容。
    """
    created = 0
    skipped = 0
    for item in RULES:
        slug = item["slug"]
        if WIKI.store.get(slug) is not None:                   # 已存在即跳过，保护人工修改
            skipped += 1
            continue
        page = WIKI.create("engineer", item)                   # 工程师创建草稿
        if page["status"] == "draft":                          # 新建必为草稿
            WIKI.publish("admin", slug)                        # 管理员发布，保留审计
        created += 1
    return {"created": created, "skipped": skipped}


if __name__ == "__main__":
    print(seed())
