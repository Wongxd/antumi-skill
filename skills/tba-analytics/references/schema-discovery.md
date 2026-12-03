# Schema 探索与对账：埋点文档 ↔ 线上数据

服务 onboarding 阶段 4–5（也适用于日后遇到陌生事件时）。原则：**文档是线索，
线上数据才是事实** —— 文档常年失修是常态，一切以实测为准，差异记入
`schema-notes.md`。

## 1. 拿到埋点文档时怎么消化

埋点文档长什么样都有可能：Excel（事件表 + 属性表）、飞书多维表格、Word、
散落的截图。消化流程：

1. **原件归档**进 `~/.tba/knowledge/<pid>/`（改名如 `原始埋点文档_<日期>.xlsx`）。
2. 提取三层信息：事件名 + 触发时机；每事件的属性（名/类型/取值枚举）；
   公共属性（所有事件都带的）。
3. 按 `onboarding.md` 的 events.md 模板整理，**每条标 `[文档]`**，第 5 步实测
   后再升级标注。
4. 文档里含糊的（"状态: 1/2/3" 却没说 1 是什么）列成**待问清单**，凑 3–5 个
   一起问用户，别一条一条烦他。
5. 注意文档 ≠ 全量：SDK 预置事件/属性（`#` 开头，如 `#os`、`#app_version`、
   `ta_app_start` 之类）通常不在业务埋点文档里，但线上都有。

## 2. 没有文档：从零实探

```bash
# ① 事件清单：最近 7 天有哪些事件、量级如何（自动窗口到昨天）
python3 .agents/skills/tba-analytics/scripts/tba.py events --days 7

# ② 逐个采样：这个事件真实长什么样（隐藏空字段，所见即有值字段）
python3 .agents/skills/tba-analytics/scripts/tba.py sample <事件名>
python3 .agents/skills/tba-analytics/scripts/tba.py sample <事件名> -n 5 --date 2026-07-15   # 换天多看几行
```

实探节奏（新手友好）：

1. `events` 结果按量级排好 → 拿给用户："这是你们 App 实际在上报的事件，
   从名字你能认出哪些？"能认的直接记；认不出的进入 2。
2. 对 TOP 事件逐个 `sample`，把字段名 + 样本值摆给用户："`pay_finish` 里有
   `amount: '4.99'` 和 `sku: monthly_pro`，这是订阅付费成功吧？"——用样本值
   猜含义 + 用户确认，比让他凭空回忆高效得多。
3. 每确认一个事件，当场写入 `events.md`（标 `[实测]` 或 `[用户口述]`）。
4. 低量级长尾事件不必穷尽——先覆盖 TOP 量级 + 用户点名关心的，其余标
   `未整理`，用到再补。

## 3. 对账清单（阶段 5 逐项跑）

| # | 检查 | 方法 | 结果去向 |
|---|---|---|---|
| 1 | 文档事件 vs 线上事件 | `events` 输出与 events.md 对照 | 双向差集：文档有线上无（未上线/已下线？）、线上有文档无（补记） |
| 2 | 字段存在且有值 | `sample` 看重要事件；空字段=sample 里不出现 | 缺失/常空 → schema-notes |
| 3 | 字段类型 | sample 样本值 + 下面的类型探针 | 字符串数字 → 记"必须 try_cast" |
| 4 | 枚举取值 | `SELECT f, count(*) ... GROUP BY 1 ORDER BY 2 DESC` | 实际取值表进 events.md |
| 5 | 填充率 | 下面的填充率模板 | <90% 的关键字段记 schema-notes |
| 6 | 新旧版本差异 | 关键查询按 `"#app_version"` 分组看事件是否各版本都有 | 仅新版有的事件记清楚起始版本 |

常用探针 SQL（`<pid>`/`<D>` 自行代入；规则详见 `querying.md`）：

```sql
-- 类型探针：能 cast 的占比（低 → 字符串里混了别的东西，如本地化数字）
SELECT count(*) n, count(try_cast(f as double)) n_num
FROM v_event_<pid> WHERE "$part_date"='<D>' AND "$part_event"='<e>'

-- 填充率
SELECT round(100.0 * count(f) / count(*), 1) pct_filled
FROM v_event_<pid> WHERE "$part_date"='<D>' AND "$part_event"='<e>'

-- 枚举取值分布
SELECT f, count(*) n FROM v_event_<pid>
WHERE "$part_date"='<D>' AND "$part_event"='<e>'
GROUP BY 1 ORDER BY 2 DESC

-- 用户属性表有哪些"段"可用（探 v_user 的某个属性）
SELECT p, count(*) n FROM v_user_<pid> GROUP BY 1 ORDER BY 2 DESC
```

## 4. 实测时的已知全局坑（详见 querying.md，这里只列会影响判断的）

- 今天（有时含昨天）的分区**入库有延迟**——量突然为 0 先怀疑延迟，别下结论。
- `SHOW TABLES`/`information_schema` 被禁——别试图用元数据语句探 schema。
- 结果 1000 行封顶——枚举分布加 `ORDER BY 2 DESC` 保证截断的是长尾。
- `#` 开头预置字段每个项目都有一套（设备/版本/地理/渠道），不用等文档：
  `#os` `#app_version` `#device_model` `#country_code` `#network_type` 等，
  sample 任一事件即可确认本项目实有哪些。
- 布尔列用 `= true`；数值属性默认按字符串对待，先探针再决定 cast 方式。
