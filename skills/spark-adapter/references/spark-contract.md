# Spark 公共广告配置 1.0.0

## 脚本接口

交付一个 UTF-8 的 `adapter.cjs`（工作台也接受 `.js`），最大 256 KiB。工作台按用户选择的包名在服务器上调用该包的脚本。脚本仅导出两个同步函数。

| 调用 | 输入 | 返回值 |
|---|---|---|
| `toApp(common)` | Spark 公共配置对象 | 可直接交给目标 App 生产解析器的广告配置对象，按目标协议写入其版本 |
| `fromApp(app)` | 目标 App 的配置对象 | 下文的公共配置对象，可在工作台编辑并再次导出 |

使用 `module.exports = { toApp, fromApp }`。两个函数都接收并返回 JSON 根对象。保持输入完整，相同输入重复执行应得到相同结果。失败时使用 `throw new Error('字段路径 · 具体原因')`，冲突涉及两项时指出两处位置。明确声明并校验适配脚本支持的协议版本；目标协议本身没有版本字段时，按其实际结构识别。

服务端使用 JavaScriptCore，每次调用独立执行。脚本所需逻辑全部写入单文件，可使用标准 JavaScript 的对象、数组和 JSON。运行环境没有 `require`、ES 模块导入、文件系统、网络、环境变量、DOM 或 Node `Buffer`。包名绑定、HTTP 包装、JSON 序列化和 Base64 编解码均由工作台处理。

## 公共配置

下面是一份可由 Spark 校验的公共 JSON。示例中的广告 ID 是本地验收占位值。`Opening` 和 `Reading` 是运营自定义的组名，目标 App 应根据实际配置解析组名。

```json
{
  "version": "1.0.0",
  "ab_name": "trial",
  "global_config": {
    "enable_bidding": true,
    "daily_display_limit": 300,
    "display_gap_seconds": 30,
    "reading_trigger_seconds": 90,
    "ad_load_timeout_seconds": 10,
    "bidding_downgrade_count": 3
  },
  "ad_groups": [
    {
      "group_name": "Opening",
      "group_config": { "enable_bidding": false },
      "waterfall": [
        { "platform": "admob", "format": "splash", "ad_id": "example-opening" }
      ],
      "bidding": []
    },
    {
      "group_name": "Reading",
      "group_config": { "enable_bidding": true, "biddingAdsLevelIndex": 1 },
      "waterfall": [
        { "platform": "admob", "format": "interstitial", "ad_id": "example-first", "level": 8 },
        { "platform": "topon", "format": "interstitial", "ad_id": "example-second", "level": 8, "test_price": 0 }
      ],
      "bidding": [
        { "platform": "admob", "format": "reward", "ad_id": "example-bid" }
      ]
    }
  ],
  "scene_bindings": [
    { "scene_name": "cold_start", "group_order": ["Opening"] },
    { "scene_name": "change_chapter", "group_order": ["Reading", "Opening"] }
  ]
}
```

| 公共字段 | 类型、含义及边界 |
|---|---|
| 根 `version`、`ab_name` | 公共版本为字符串 `"1.0.0"`。实验名为字符串，也可缺省或为 null。空名称和 null 在工作台历史中共用未命名记录 |
| `global_config.enable_bidding`、`ad_groups[].group_config.enable_bidding` | 布尔。单组显式值优先，缺省继承全局，两者均缺省时按 true。新建空草稿全局显式为 false。编辑时全局切换广播给所有组一次，随后全局显示为任一组开启。关闭某组比价仍保留其竞价清单 |
| `global_config.daily_display_limit`、`display_gap_seconds`、`reading_trigger_seconds`、`ad_load_timeout_seconds` | 全局每日展示次数为非负整数，后三项单位为秒。间隔可为 0，超时须大于 0。公共表单默认依次为 300、30、90、10 |
| `global_config.bidding_downgrade_count`、`topon_application_id`、`topon_application_key` | 降级次数为非负整数，表单默认 3。TopOn 凭据为包级字符串。目标广告协议不包含凭据时反向留空，需要凭据的目标按本包协议校验。测试使用占位值 |
| `ad_groups[]` | 有序数组。每组有非空、唯一的 `group_name`、`group_config`、`waterfall` 和 `bidding`。`waterfall` 为必需数组，可为空。缺省的组配置和竞价表分别按空对象和空数组读取 |
| `group_config.biddingAdsLevelIndex` | 非负整数，表示竞价之前要请求的价格档数。0 表示先跑竞价，1 表示先跑最高价档，同档多个 ID 仍算一档。工作台新建组默认 1 |
| `group_config.daily_display_limit`、`daily_reward_limit` | 可选，非负整数，单位为次，分别表示组内每日展示和激励上限 |
| `group_config.native_ctr_type`、`native_count_down`、`native_random_close`、`native_close_p` | 原生 CTR 样式为 5、7.5、10，接收相应数字或字符串。倒计时为非负秒数，随机关闭为布尔，关闭范围为 0–100 的整数百分比。表单显示默认依次为 7.5、0、false、100。转换到目标的样式、偏移或样式枚举时须查目标实现 |
| `waterfall[]`、`bidding[]` | 资源字段为 `platform`（`admob`、`topon`）、`format`（`splash`、`interstitial`、`reward`、`full_native`）、非空字符串 `ad_id`。瀑布流按价格档由高到低执行，同档保留原数组顺序。竞价资源保序，保留合法的重复广告 ID |
| `waterfall[].level`、两类资源的 `test_price` | 档价为非负数，缺省按 0。竞价项不能指定档价。独立的测试价可选，为非负数，显式 0 有意义。按本包 Debug 测试价支持范围转换 |
| `scene_bindings[]` | 每项含 `scene_name` 与有序组名数组 `group_order`。只引用已定义组，同一场景最多一项，组在该场景内不能重复。空绑定表示未配置。导出时，绑定组须有瀑布流资源，或已开启比价且有竞价资源 |
| `global_config.extras[包名]`、`group_config.extras[包名]` | 相应作用域按包名保存扩展键值对象。只转换当前发行包已定义的扩展键，写明类型、单位、范围和缺省。公共协议没有独立的库存有效期或一次性并发字段，有需要的包可以在对应作用域约定扩展键 |

可编辑的场景共七个，分别为 `cold_start`、`warm_start`、`enter_readingpage`、`change_chapter`、`reading`、`exit_readingpage`、`exit_search`。缺省的场景在编辑器中显示为空绑定。显式提供 `install_cold_start` 时，其 `group_order` 必须与 `cold_start` 一致，编辑器将两者合并。目标端是否需要两个冷启场景、搜索场景的目标名称，以该包实现为准。
