# 错位表格与预期结果

## 原始表格

| 测试分组 | 广告组 | 广告位 | 客户端位置 | 广告ID | name | 类型 |
| --- | --- | --- | --- | --- | --- | --- |
| | | | 初始开屏 | ca-app-pub-3957569845561337/8172185742 | splash_origin | SPLASH |
| US+T1 | open_config | HOME_SPLASH | cold_start、warm_start | ca-app-pub-3957569845561337/5354450716 | open_inter_20_T1_1013 | INTER |
| ca-app-pub-3957569845561337/2025754801 | open_inter_10_T1_1013 | INTER | | | | |
| ca-app-pub-3957569845561337/4753569505 | open_splash_T1_1013 | SPLASH | | | | |
| charter_change_config<br>readingpage_config | CHARTER_CHANGE<br>DETAIL_NATIVE | change_charter<br>enter_readingpage、exit_readingpage | ca-app-pub-3957569845561337/9293695728 | inter_20_T1_1013 | INTER | |
| ca-app-pub-3957569845561337/1415205704 | inter_10_T1_1013 | INTER | | | | |
| ca-app-pub-3957569845561337/3211678117 | inter_T1_1013 | INTER | | | | |
| charter_change2_config | Native | change_charterenter_readingpage、exit_readingpage | ca-app-pub-3957569845561337/4700019604 | native_T1_1013 | NATIVE | |

首条没有测试分组的初始开屏属于共用配置，应保留。后续错位广告 ID 行不代表新的测试分组。

## 预期 JSON

```json
[
  {
    "name": "open_a",
    "ads": [
      "open_admob_ca-app-pub-3957569845561337/8172185742"
    ]
  },
  {
    "name": "open",
    "ads": [
      "interstitial_admob_ca-app-pub-3957569845561337/5354450716",
      "interstitial_admob_ca-app-pub-3957569845561337/2025754801",
      "open_admob_ca-app-pub-3957569845561337/4753569505"
    ]
  },
  {
    "name": "ep_1",
    "ads": [
      "interstitial_admob_ca-app-pub-3957569845561337/9293695728",
      "interstitial_admob_ca-app-pub-3957569845561337/1415205704",
      "interstitial_admob_ca-app-pub-3957569845561337/3211678117"
    ]
  },
  {
    "name": "ep_2",
    "ads": [
      "native_admob_ca-app-pub-3957569845561337/4700019604"
    ]
  }
]
```

此表共有 8 条广告记录；4 个 mix 的广告数量分别为 1、3、3、1。原始目标示例曾将 `9293695728` 写成 `92936957285`，此处按源表保留 `9293695728`，不要多添一位 `5`。
