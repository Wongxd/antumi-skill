# 针对 ThinkingData 表编写 SQL — 实战指南

本文内容均来自真实项目中踩过的坑。查询引擎是 **Presto/Trino**（因此使用
Presto SQL 方言：`approx_percentile`、`count_if`、`try_cast`、`date_diff` 等）。

这些是平台通用规则。项目特有的事实（存在哪些事件、字段含义、验证过的指标配方）
保存在 `~/.tba/knowledge/<projectId>/` 的认知库中——先读取它，并持续更新
（见 SKILL.md / references/onboarding.md）。

## 1. 表和必需过滤条件

- 事件表：**`v_event_<projectId>`**。用户属性表：**`v_user_<projectId>`**
  （例如项目 1234 → `v_event_1234`、`v_user_1234`）。
- 元数据语句会被**禁止**（`SHOW TABLES`、`SHOW SCHEMAS`、
  `information_schema` → 无权限）。通过查询已知事件并读取错误信息来发现列，
  或从控制台 UI 的元数据页面查看。
- 每个 `v_event_*` 查询都**必须过滤分区列 `"$part_date"`**
  （例如 `"$part_date" = '2026-07-01'` 或 `BETWEEN`），否则会报错要求添加过滤。
- 事件名称位于 `"$part_event"`（同时映射为 `"#event_name"`）。
- 名称以 `#` 或 `$` 开头的列必须使用双引号：
  `"#os"`、`"#app_version"`、`"#user_id"`、`"$part_event"`。
- **最新分区入库有延迟**——今天（有时包括昨天）的分区可能连续数小时看起来接近
  空值。未先检查入库延迟时，绝不能根据最近一天的数据断言“使用量暴跌”。

## 2. 身份模型（谁是“用户”）

- `"#user_id"` —— 规范的设备/访客 id，始终存在。漏斗、分群、DAU 使用此字段。
- `"#account_id"` —— 仅为已注册/已登录用户设置；在没有账号的 App 中大多为空。
  只有在明确表示账号时才使用。
- 用户属性（分群标签、首次访问时间 `"#reg_time"` 等）位于 `v_user_<pid>`，
  **不在**事件上。标准地域/分群切片 = 半连接：

```sql
AND "#user_id" IN (SELECT "#user_id" FROM v_user_1234 WHERE some_prop = 'X')
```

- 平台口径的“新用户”：数数的 生命周期=0 ≙ SQL 中的
  `date("#reg_time") = <cohort date>`——当天首次激活的真正新用户，而
  `first_open` 类事件并不能保证这一点（升级可能再次触发它）。

## 3. 类型是雷区

- 大多数自定义事件属性以**字符串**形式传入，即使它们看起来像数字
  → 在 `avg`/`sum`/百分位数之前使用 `try_cast(x as double)`。
- 真正的 **boolean** 列必须按布尔值比较：`"is_success" = true`，
  而不是 `= 'true'`。
- **混合地区数字字符串**：使用 RTL/亚洲语言环境的 App 会用波斯数字（۰-۹）、
  阿拉伯-印度数字（٠-٩），甚至缅甸数字（၀-၉），以及 `,`/`٫` 小数标记来记录数字。
  直接 `try_cast` 会静默丢弃这些行（甚至可能是大多数行！）。先进行归一化：

```sql
try_cast(replace(translate(x,
  '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩٫،', '01234567890123456789..'), ',', '.') as double)
```

- Android 上的 `"#os_version"` 是 **API level**（34、35 等），不是面向市场的
  版本。`"#carrier"` 是 SIM 的 **MCC+MNC** 编码，不是名称。

## 4. 结果集规则

- WebSocket 查询完成消息中的 `rows` 是前端预览，最多 **1000 行**；CLI 的
  `sql` 子命令会使用同一响应里的 `queryId` 调用下载接口，获取完整 CSV，平台
  上限为 **100 万行**。大结果请用 `--format csv > result.csv`，避免在终端打印
  巨型表格。即使能下载全量结果，能在 SQL 中聚合的场景仍应优先聚合。
- 大扫描的单次查询可能耗时几分钟；CLI 默认超时为 180 秒。长批量任务：从后台
  脚本运行，并随查询进度将结果写入文件。
- **严格串行查询**——在同一个 token 上并行执行 WebSocket 查询会出现异常。
  每个查询外层的重试循环（CLI 的 `--tries`，默认 3）可吸收后端偶发的
  `403 SignatureDoesNotMatch` / `Iceberg split` / 内部超时错误。`未登录` 不是
  瞬态错误——刷新 token。

## 5. 方法陷阱（容易避免，发现成本高）

- 漏斗阶段统计**去重用户，而不是行数**——重试风暴会让行数膨胀几个数量级：

```sql
SELECT "#app_version" v,
  count(distinct case when "$part_event"='app_open'    then "#user_id" end) opened,
  count(distinct case when "$part_event"='key_action'  then "#user_id" end) acted
FROM v_event_1234
WHERE "$part_date" BETWEEN '2026-07-01' AND '2026-07-07'
  AND "$part_event" IN ('app_open','key_action')
GROUP BY 1
```

- **比率有两个合理的分母**——事件加权
  （`count_if(ok)/count(*)`，由高频重试用户主导）与用户加权
  （从每用户子查询得到 `avg(per_user_rate)`）。二者的变化方向可能相反；
  始终说明报告的是哪一种。
- **跨版本比较**：始终按 `"#app_version"` 分组——合并版本后，新版本中新增的事件
  会看起来像“退化”。检查要比较的每个事件是否确实存在于所有版本。
- 在声称某个切片存在影响前的**混杂检查清单**：版本构成、设备构成、星期构成，
  以及（对于非完整日期）时段构成。
- 小样本分组：报告原始 k/n，而不只是百分比。

## 6. 实用 Presto 片段

```sql
-- 字符串类型数值的百分位数
approx_percentile(try_cast(x as double), 0.5)

-- 满足条件的占比
round(100.0 * count_if(cond) / count(*), 1)

-- 时间戳字符串的按日分桶
substr(cast(ts as varchar), 1, 10)

-- 留存：D 日分群，D+1 日回访
WITH coh AS (SELECT distinct "#user_id" u FROM v_event_1234
             WHERE "$part_date"='2026-07-01' AND "$part_event"='first_event'),
d1  AS (SELECT distinct "#user_id" u FROM v_event_1234 WHERE "$part_date"='2026-07-02')
SELECT count(*) cohort, count(d1.u) retained
FROM coh LEFT JOIN d1 ON d1.u = coh.u
```
