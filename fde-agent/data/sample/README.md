# 样例数据说明

`picking_sample.csv` 是**合成样例**，不是任何客户的真实数据。

- 用途：演示接入格式与回放评估，不用于得出业务结论。
- 标注列 `is_error`：0/1，由人工标注是否真的发生错发。
- 字段含义见 `app/execution/importer.py`；`neighbor_specs` 用 `|` 或逗号分隔。
- 导入时必须传 `provenance=synthetic`，验收统计只允许看 `provenance=real`。
- 本样例的规则表现为：精确率 0.5、召回率 0.8 —— 说明单靠当前规则误报偏高，这正是需要真实数据才能判断的地方。

## WMS 报表演示文件

`wms_inventory_demo.csv` 与 `wms_outbound_demo.csv` 同样是**合成数据**，只用于验证库存/出库统计、筛选、导出和 Agent 证据边界，不能作为补货、绩效或错发率结论。

- 首次执行 `python -m scripts.seed_wms_demo` 导入；批次来源为 `SYNTHETIC_DEMO`，已有任一类批次时默认跳过，避免覆盖真实导入。
- 库存必需列：`sku`、`on_hand`；可选：品名、分类、库位、锁定库存、安全库存、单位、数据时间。
- 出库必需列：`biz_id`、`line_id`、`sku`、`qty`、`created_at`；可选：状态、是否取消、是否异常、异常类型、备注。
- 支持常见中英文表头；布尔列可填 `1/0`、`true/false`、`是/否` 等。缺列、非法数字、负库存或非正出库数量会明确报行号，不会静默改成 0。
- 通过报表页或 `/v1/wms/import/*` 导入的文件才标记为 `WMS_CSV_IMPORT`；文件内容仍需人工确认来源与口径。
