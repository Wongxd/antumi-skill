# Onboarding 剧本：从零到"想查什么都知道"

对象：一个**新手用户**（不懂命令行/SQL/自己埋点细节的产品、运营或老板）。
你的任务不只是装好工具，而是边装边建立对**他的项目**的认知，存进
`~/.tba/knowledge/<projectId>/`。通用守则见 SKILL.md（一次一步、步步验证、
进度落盘、学到即存档）——本文是每一步怎么做。

每个阶段结束都要：
① 更新 `onboarding.md` 进度清单；
② 告诉用户"这步完成了，下一步是什么、需要他做什么"。用户中途消失、换会话回来是常态。

---

## 阶段 0 — 环境

**目标**：`python3`、`pip3` 和 `websockets` 可用。

```bash
python3 --version
pip3 --version
pip3 install websockets
python3 -c "import websockets; print(websockets.__version__)"
```

如果 `python3` 或 `pip3` 不存在，引导用户先安装 Python 3，
重新打开终端后再执行以上命令。只有依赖导入成功才能继续，别带病往下走。

## 阶段 1 — 身份（token 提取）

**目标**：`~/.tba/config.json` 就位，`doctor` 全绿。

这步只有用户能做（要他的浏览器登录态）。话术要点，逐条给：

1. "用浏览器打开你们的 TB Analytics / 数数控制台，确认已登录（能看到看板）。"
2. 帮他把脚本放进剪贴板：`cat .agents/skills/tba-analytics/scripts/tba-extract.js | pbcopy`（macOS；
   其他平台让他打开文件全选复制）。
3. "在那个网页上按 F12（或右键→检查），点顶部的 Console/控制台标签，粘贴，
   回车。会自动下载一个 `tba-config.json` 文件——这是你自己的登录凭证和项目
   列表，**没有发到任何地方**。"
   - 粘贴被浏览器拦截时，控制台会要求先输入 `allow pasting` —— 提前告诉他。
4. 归位：`mkdir -p ~/.tba && mv ~/Downloads/tba-config.json ~/.tba/config.json`
5. 验证：`python3 .agents/skills/tba-analytics/scripts/tba.py doctor` —— 必须看到 live check ok 才算过。

**常见故障**：`No session token found` = 没登录/不是控制台页面；doctor live
check FAILED + 未登录 = token 已过期，重做 2–4；公司 SSO 弹窗挡住 = 先完成登录。

**以后 token 过期**（任何查询报 `未登录`）：重复本阶段 2–5，一分钟的事。
提前把这点告诉用户，避免他以为"工具坏了"。

## 阶段 2 — 项目对应 + 业务画像

**目标**：确定用户的 projectId，设为默认；建立 `profile.md` 初稿。

1. `python3 .agents/skills/tba-analytics/scripts/tba.py projects` —— 列出他能看到的所有项目。
2. 让用户认领："哪个是你的项目？"名字认不出时的辅助：让他看控制台左上角的
   项目名；或看板 URL `#/dashboard/{projectId}_{...}` 里的数字。
   多项目（如 Android/iOS 分开）都记下，选一个当默认。
3. `python3 .agents/skills/tba-analytics/scripts/tba.py use <名称或id>`，再 `doctor` 确认 default 正确。
4. **访谈业务**（这是认知库的地基，别跳过）。问：
   - 这个 App/产品是做什么的？主要平台（Android/iOS/Web）？主要市场？
   - 平时最关心哪几个数？（日活？留存？付费？转化漏斗？某个核心动作？）
   - 团队内部黑话 ↔ 具体含义（比如"转化"到底指哪一步到哪一步）。
5. 建库并写 `profile.md`（模板见文末），进度记入 `onboarding.md`。

## 阶段 3 — 看板检索与存档

**目标**：把控制台里的看板/卡片全部映射成 id↔名称档案，并搞清哪些重要。

1. 又是浏览器步骤，话术同阶段 1：项目要先在控制台里**切到目标项目**，然后
   `cat .agents/skills/tba-analytics/scripts/tba-dashboards.js | pbcopy` → F12 Console → 粘贴回车 →
   等绿色完成提示（会逐行打进度，卡片多时要几十秒）。
2. `mv ~/Downloads/tba-dashboards-*.json ~/.tba/`
3. 验证：`python3 .agents/skills/tba-analytics/scripts/tba.py dashboards` 能列出看板树。
4. **和用户过一遍**："这些看板里，你/你老板每天看的是哪几个？每个看板在回答
   什么问题？"把答案写进 `profile.md` 的看板一节（重要看板 + 它回答的业务
   问题 + dashbordId）。
5. 多项目则每个项目重复 1–2（每项目一个文件，CLI 自动合并）。

导出失败（控制台报错）时的兜底：看板 id 手工从 URL 读，卡片 id 用
`protocol.md` §4 的 WS 钩子抓；把拿到的记录手工补进认知库。

## 阶段 4 — 埋点文档 → 事件字典

**目标**：`events.md` —— 这个项目"有哪些事件、各自什么含义、带什么字段"。

1. **开口要文档**："你们有埋点文档吗？（记录了 App 上报哪些事件、每个事件
   有什么字段的表格/文档）Excel、飞书表格、Word、截图都行，直接发我 /
   给我路径。"这是最高价值的一份输入，认真要。
2. 拿到后：解析 → 按模板整理成 `events.md`。保留原文档说不清的地方，标注
   `待实测`。原文档本身也留档（拷进认知库目录，如 `原始埋点文档.xlsx`）。
3. **没有文档**（常见）：走实探路线，见 `schema-discovery.md` ——
   `tba.py events` 拉事件清单 → 逐个 `tba.py sample` 看真实字段 → 事件名 +
   字段名 + 样本值摆给用户猜含义（"con_start 看起来是发起连接？对吗？"），
   确认一个记一个。
4. 无论哪条路线，`events.md` 里每条都标注来源：`[文档]` / `[实测]` /
   `[用户口述]` / `[推测-未确认]`。

## 阶段 5 — 实测校验（文档 ≠ 现实）

**目标**：把 `events.md` 从"文档说的"升级成"验证过的"；沉淀 `schema-notes.md`。

按 `schema-discovery.md` 的对账清单跑，核心动作：

1. `tba.py events --days 7` ↔ 文档对照：文档里有但线上没有的（没上线/已下线）、
   线上有但文档没有的（补文档）。
2. 对每个重要事件 `tba.py sample <event>`：文档说的字段真的有值吗？类型是
   字符串还是数字？取值和文档描述一致吗？
3. 抽查关键字段的填充率/类型（SQL 模板在 schema-discovery.md）。
4. 所有"和文档不一致 / 反直觉"的发现 → `schema-notes.md`（这是以后少踩坑
   的资产），并回写修正 `events.md`。

## 阶段 6 — 认知就绪（cookbook）

**目标**：用户最关心的问题变成**跑通且数字可信**的 SQL 配方。

1. 从 `profile.md` 的核心指标里挑 3–5 个（日活、某核心转化、留存……）。
2. 逐个：写 SQL（规则见 `querying.md`）→ 跑通 → **和用户已知的数对一下**
   （"控制台看板上昨天日活多少？我算出来 X，对得上吗？"）。对不上就查口径
   （常见：设备 vs 账号、去重口径、时区、版本过滤），直到一致或搞清差异原因。
3. 每个配方写进 `cookbook.md`：业务问题、SQL、口径说明、已知注意点。
4. `onboarding.md` 全部勾完，向用户宣布就绪："以后直接问我要数就行，比如
   '昨天日活多少''这周转化率比上周呢'。"

**此后的日常**：每次会话按 SKILL.md 的"会话开始协议"先读库；查询中学到的
新事实随手更新 events.md / schema-notes.md / cookbook.md —— 认知库是活文档。

---

## 认知库文件模板

### onboarding.md
```markdown
# Onboarding 进度 — <项目名> (projectId <id>)
- [ ] 0 环境 (python3 + pip3 + websockets)
- [ ] 1 身份 (config.json + doctor 全绿)     完成日期:
- [ ] 2 项目对应 (use 默认=<id>) + profile 初稿
- [ ] 3 看板导出存档 + 重要看板标注
- [ ] 4 事件字典 events.md (来源: 埋点文档 / 实探)
- [ ] 5 实测校验 + schema-notes.md
- [ ] 6 cookbook (N 个配方已和用户对数)
## 中断现场 / 待办
- (记录停在哪、卡在哪、下一步做什么)
```

### profile.md
```markdown
# 项目画像 — <项目名> (projectId <id>)
## 业务
产品是什么 / 平台 / 市场 / 商业模式(免费+广告? 订阅?)
## 核心指标(用户原话 → 精确口径)
- "日活" = ...
- "转化" = ... → 对应事件 A → B
## 术语对照
- <内部黑话>: <含义> → 事件/字段 <x>
## 重要看板 (dashbordId ↔ 回答什么问题)
- [<id>] <名称> — 谁在看 / 回答什么
## 相关项目
- <projectId> <名称>(如 iOS 版) — 关系
```

### events.md
```markdown
# 事件字典 — projectId <id>   (表: v_event_<id> / v_user_<id>)
最后校验: <日期>   来源标注: [文档]/[实测]/[用户口述]/[推测-未确认]

## <事件名>  [实测]
含义: ...
量级: ~N 行/日, ~M 用户/日 (YYYY-MM-DD 实测)
关键字段:
- <字段>: <类型(实测)> — <含义>; 取值如 <样本>; 注意 <坑>
```

### schema-notes.md
```markdown
# Schema 实测笔记 — projectId <id>
每条: 发现 + 证据(哪天用什么查的) + 对查询的影响
- <日期> <字段 x> 是字符串型数字 → 必须 try_cast; 证据: sample 输出 "3.14"
```

### cookbook.md
````markdown
# 查询配方 — projectId <id>
## <业务问题, 用用户的话>
口径: ...(和看板 [<dashbordId>] 对过数, <日期>, 差异 <说明>)
```sql
<SQL>
```
注意: ...
````
