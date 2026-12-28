# 铁道图志 · Rail Atlas

用开源技术栈自建的全国铁路交互地图：线路、车站、图定时刻表，加上筛选、行程查询、自定义标记/GeoJSON 图层，以及可切换的深色/浅色界面。

> **定位**：这是一个**铁路可视化与出行规划**工具——用图定时刻表展示线路与径路、比较车次与换乘方案。数据是静态快照，**不含余票、实时票价与晚点，也不能代为购票**；实际出行请以 12306 为准。本项目为独立第三方项目，不隶属于中国国家铁路集团、12306 或任何铁路运营方。

## 使用须知与隐私

- 顶栏常驻「使用须知」入口，集中说明工具定位、数据时效、行程估算、数据来源、许可与隐私边界。
- 行程面板与附近车站处提供上下文提示，明确「图定计划 / 非实时信息」。
- 完整说明见 [NOTICE.md](NOTICE.md)（数据与使用告知）与 [PRIVACY.md](PRIVACY.md)（隐私说明）。
- 这些说明用于减少误解，不替代地图审核、备案、数据授权或法律意见。

> 灵感来自 [中国铁路地图 cnrail.geogv.org](https://cnrail.geogv.org/)（作者 Kejing Peng，版权 2026）。该站**没有公开源码**（作者 GitHub 无此仓库、前端只有压缩后的单文件且无 source map），所以无法直接 `git clone`。本项目是按“开源栈重做自己的版本”的路线独立实现的：**没有复制原站的任何代码、瓦片或接口**，数据来自开放铁路 GTFS 与 OpenStreetMap，底图来自 OpenFreeMap。

![首页（深色）](docs/screenshots/home-dark.png)

## 功能

- **地图探索**
  - 按车次号首字母分四类：**普速 Z/N/V**（2026-11-25 车次改革后的编号：Z 快速、N 特快（原 T）、V 普速（原 K 与无字母普快）；含 S 市郊、Y 旅游，即常说的绿皮）、**城际 C**、**动车 D**、**高铁 G**
  - **默认「普速优先」**：地图只显示最便宜的普速连通网（绿色，全国视野即显示、默认画在最上层）；高铁/动车/城际默认隐藏，可在地图左下角或「筛选」面板按需叠加并调整叠放顺序
  - 3,267 座时刻表车站（已合并 25 组上游重复电报码），圆点大小反映繁忙程度，缩放分级显示站名；车站与站名跟随当前开启的车次类型变化（只显示有对应车次停靠的站）
  - 点击线路查看对应车次（打开所点击车次类型下的车次），点击车站查看详情与发车时刻表；所有 12,101 个车次都有可显示的径路（上游缺径路的车次已推算补全，抽屉里标注「推算径路」）
  - 「探索」面板：数据快照、图例、繁忙枢纽 Top 12、759 条命名线路的目录（可按线路名/途经站/省份筛选）
  - **附近车站**：点「定位」后按直线距离列出最近 8 座车站及**图定下一班车**（非实时到站信息；位置只在浏览器本地计算，不上传）；手机端可快速找到「我在哪、图定下一班去哪」
- **筛选**
  - 车次类型开关与「普速优先 / 高铁优先 / 全部显示」预设（同时作用于线路、车站与标签）
  - **叠放顺序**：车次类型列表从上到下就是绘制顺序（越靠上越在上层），按住每行左侧的 ⠿ 手柄拖动即可调整（基于 framer-motion 的 Reorder，弹簧动画实时让位，支持触摸与键盘 ↑ / ↓）；地图左下角的快捷条保持点击切换、但按同一顺序排列。解决开启高铁后被普速绿皮线压住的问题，顺序保存在浏览器本地
  - 车站显示门槛（全部 / ≥40 / ≥110 / ≥200 班每日，按当前开启的车次类型计）
- **行程查询**
  - 任意两站之间的图定**直达**车次列表，支持「普速优先 · 省钱」（默认，按 普速 → 城际 → 动车 → 高铁 分组，再按出发时间）与「最快优先」（按出发时间）两种排序，可展开全部
  - 自动推荐**一次换乘**方案（同站换乘 + **同城异站换乘**：站名同城且相距 50 km 内按距离预留 12–90 分钟换站，换乘卡片明确标注；普速优先模式下优先保留全程普速的方案，最快模式比较总用时）
  - **按出发日期过滤**：默认只看所选日期当天开行的车次（依据时刻表开行日历，跨零点按次日记），可选「今天」或「不限」查看图定全部车次；车站详情里的发车时刻表同样可按日期筛选
  - 点击任意方案直接在地图上高亮该车次的完整径路与停站，并打开停站时刻表
  - **运行剖面**：车次抽屉的停站时刻可切到「运行剖面」，按站序显示到发时刻、停站时长与累计里程（优先用已加载的径路里程）
- **分享链接**
  - 当前地图视野、标签页、车次类型与叠放顺序、车站门槛、选中的车站/车次/线路都会编码进 URL hash（如 `#v=113.264,23.129,9&tab=explore&st=IZQ`），复制地址即可复现同一画面；粘贴新链接会直接应用
  - **行程方案一键分享**：起点、终点、出发日期与排序偏好也写进 hash（`f` / `t` / `d` / `jp`），点「复制行程链接」发给别人即可打开同一查询结果并自动执行查询
- **自定义**
  - 地图取点添加图钉标记，可改名、改色、写备注、拖拽调整位置
  - 导入自己的 GeoJSON 图层（点/线/面，WGS84，≤2MB），可开关显示、改色、缩放到图层
  - 数据保存在浏览器 `localStorage`，支持一键导出 `railmap-custom.json` 备份
- **界面与移动端 / PWA**
  - 深色 / 浅色主题一键切换（底图同步切换，状态栏主题色跟随）
  - 底图地名只显示中文（已去掉 OpenFreeMap 默认的「拼音 + 中文」双行），车站拼音只在该站详情抽屉与搜索候选中出现
  - 车站圆点与站名是同一个符号：名字显示不出来时（缩放太小或位置被占），圆点也一起隐藏，不会在连线上留下「虚线」
  - 精简的浮层布局：顶部搜索 + 左侧四个标签页 + 右侧详情抽屉，可收起侧栏
  - 移动端适配：窄屏默认收起侧栏、全屏抽屉、整图取景；适配刘海屏安全区；抽屉关闭按钮吸顶、触控按钮加大；点击侧栏中的车站/线路/车次后自动收起侧栏并打开详情；侧栏外遮罩可点按收起
  - **可安装为 PWA**：Android Chrome / 桌面 Chrome 顶栏会出现「安装」按钮，iOS Safari 点顶栏安装图标会提示「分享 → 添加到主屏幕」；安装后以独立窗口运行、有主屏图标与快捷方式（行程查询、自定义），并支持离线缓存
- **搜索**
  - 一次搜索车站（中文/拼音/英文/电报码）、车次（如 G1）、线路（如 沪昆线、按省份），支持键盘上下选择与回车
  - 按 `/` 或 `Ctrl/⌘ + K` 聚焦搜索框并全选；`?q=北京` 可直接打开预填搜索结果的链接

### 开发者模式（默认隐藏）

「探索」面板最底部、数据署名下方有一个很不起眼的「关于本工具」入口。展开后除了一段定位说明，还有一个**开发者模式**开关；开启后才会出现：

- **在途推演**：按图定时刻推算任意时刻在途列车的位置（每 5 秒推进 / 可拖动时间轴回放）。这是图定推演，**不是实时定位**，也不保证实际开行。
- 车次抽屉的**运行模拟**（沿径路播放动画）与车站抽屉的**车站大屏**（按图定时刻滚动的发车屏）。

这些是演示性视图，与「可视化规划」的核心用途无关，因此默认收起；关掉开发者模式时在途推演会自动关闭。

| 车次详情（高亮径路 + 停站时刻） | 行程查询 |
| --- | --- |
| ![车次详情](docs/screenshots/train-detail.png) | ![行程](docs/screenshots/journey.png) |

| 换乘方案 | 浅色主题 |
| --- | --- |
| ![换乘](docs/screenshots/transfers.png) | ![浅色](docs/screenshots/home-light.png) |

| 自定义图层 | 移动端 |
| --- | --- |
| ![自定义](docs/screenshots/custom-layer.png) | ![移动端](docs/screenshots/mobile.png) |

## 快速开始

环境：Node.js ≥ 20（本项目用 22 验证），npm。数据构建管线已全部改为 Node/JS，不需要 Python。

```bash
cd railmap
npm install
npm run dev        # 开发预览 http://127.0.0.1:5173
# 或
npm run build && npm run preview   # 生产构建后 http://127.0.0.1:4173
```

> 数据文件是构建产物，不随仓库提交（`public/data/` 已加入 `.gitignore`）。首次克隆后先运行 `npm run data`（本地已有 `data/raw/` 输入时）或 `npm run update`（自动下载 GTFS 与 OSM），生成 `public/data/` 后再启动；线上部署由 CI 自动完成这一步。
> 首次打开只加载约 4MB 的站点与时刻表 + 约 0.5MB（gzip）的全国概览径路，页面即可交互；放大到 5.5 级后按当前视野的 2° 网格分片按需加载细节径路（`public/data/shapes/<x>_<y>.json`），不再一次性下载 24MB。底图矢量瓦片来自 `tiles.openfreemap.org`，需要联网。

## 安装到手机（PWA）与离线

线上版通过 HTTPS 提供，满足 PWA 安装条件（manifest、192/512 图标、Service Worker 均以相对路径部署在仓库子路径下）。

- **Android / 桌面 Chrome / Edge**：打开线上地址，等页面加载完成后，浏览器会触发安装条件；顶栏右侧出现「安装」按钮时点它即可，或在浏览器菜单选「安装应用 / 添加到主屏幕」。
- **iOS Safari**：点顶栏的安装图标会提示「分享 → 添加到主屏幕」；按提示操作后从主屏图标打开，即可以独立窗口运行。
  - 主屏快捷方式（长按图标）可直接打开「行程查询」`./?tab=journey` 或「自定义标记」`./?tab=custom`。
  - 通过 `?tab=...` 打开时，窄屏也会自动展开对应面板。
- **离线能力**：PWA 由标准的 `vite-plugin-pwa`（injectManifest）+ Workbox 驱动。`src/sw.ts` 用 Workbox 策略预缓存带哈希的应用壳（HTML/JS/CSS/图标/manifest），数据文件走 stale-while-revalidate，底图样式/字体/精灵走后台更新，矢量瓦片 cache-first 且最多 450 张（LRU 淘汰）。首次联网打开并再加载一次（或安装后从主屏图标打开一次）后，断网仍可查看线路、车站、时刻表与行程查询；底图背景未缓存时会显示为纯色，但铁路线与交互不受影响。
- **注意**：Service Worker 只在线上生产域名注册；`localhost / 127.0.0.1`（包括 `npm run preview`）下不注册，并会自动注销已有 worker、清掉旧缓存，避免本地预览看到过期数据。应用壳更新由 Workbox 按内容哈希自动接管（不再需要手改版本号）；旧版手写 worker 的 `*-vN` 缓存会在新 worker 激活时清理。

## 线上部署

本项目已部署到 GitHub Pages：**https://wy2010344.github.io/rail-atlas/**

`.github/workflows/deploy.yml` 会在每次推送到 `main` 分支后自动完成：下载上游 GTFS → 拉取 OSM 线网输入（`data-inputs` Release 附件 `osm_railways.json`）→ `npm run data` 生成数据 → `npm run audit -- --strict` 体检 → `npm test` 数据完整性测试 → `npm run build` → 发布 Pages。构建使用相对路径（`vite.config.ts` 中的 `base: './'`），所以在本地根目录和 Pages 子路径下都能正常读取数据文件。若想改成自定义域名或个人主页地址，只需调整仓库名 / `base` 并重新推送。

> 本地/CI 想手动重新生成数据时，`data/raw/` 需要 `output_gtfs.zip`、`lines.json`（`npm run data:fetch`）与 `osm_railways.json`（`npm run data:osm`，或从 Release 附件下载）。`data/raw/` 不进仓库。

## 更新数据

时刻数据由 [wensimehrp/chinese-railway-gtfs](https://github.com/wensimehrp/chinese-railway-gtfs) 每日发布（CC BY 4.0）。数据产物不进仓库，本地或 CI 用下面的命令重建：

```bash
npm run update         # 一条命令：下载 GTFS + 更新 OSM 缓存 + 重新生成 public/data/*（全 Node/JS）
# 也可以分步：
npm run data:fetch     # 下载最新 release 的 output_gtfs.zip + lines.json 到 data/raw/
                       # 默认走 gh-proxy.com 加速；GH_PROXY= npm run data:fetch 可直连 GitHub
npm run data:osm       # 下载并缓存 OSM 铁路线网到 data/raw/（手动更新，加 --refresh 强制重下）
npm run data           # 运行 scripts/build_data.mjs，重新生成 public/data/*
npm run audit          # 只读检查上游 GTFS 的时刻 / 坐标 / shape_id 异常，写 data/raw/audit_report.json（--strict 有严重错误时退出码 1）
npm test               # 校验生成数据的不变量（站点/车次/日历/分片索引完整性）
npm run build          # 重新构建
```

上游时刻表偶有错误（例如 20261215/1216 版把 D3812/D3816/D3820/D3824/D3828 五趟昆明局动车写成“乌鲁木齐—库尔勒”，还有部分 shape_id 串到别的线路）。这些不手改产物，也不改上游 zip：确认有误的班次写进 `scripts/upstream_fixes.json`（按车次号覆盖停站与终到站，构建时校验站名存在），可由规则判定的错误在构建时自动修复并打印计数。`npm run audit` 可在更新数据后快速检查上游是否出现新的此类问题；某条本地修正若上游已改对，会在审计里标 `[upstream ok]`。

`data/raw/output_gtfs.zip`（约 110MB）与 `data/raw/lines.json` 是原始输入，可保留用于离线重建；不需要可删除。`data/raw/osm_railways.json`（OSM 铁路线网缓存）缺失时管道会退回用 GTFS 径路推算。

数据管道 `scripts/build_data.mjs`（纯 Node/JS）做的事：

1. 解析 GTFS 的车站、车次、停站时刻、开行日历，合成 `stations.geojson`、`trips.json`
   - 用 `scripts/station_coords.json` 修正 39 座上游坐标有误的车站（上游用相邻站插值或把同名货运站当成客运站，例如把成都龙泉驿写成了淮口南的坐标、把郑蒲港写成郑蒲港专线货运站、把定州东写成朔黄线定州东）
   - 用 `scripts/upstream_fixes.json` 覆盖确认有误的班次停站（当前 5 趟：D3812 昆明南—珠海、D3816/D3820 昆明南—广州南、D3824 昆明南—广州、D3828 大理—广州南；上游把它们错写成了乌鲁木齐—库尔勒）
   - 自动修复 `stop_times` 跨午夜到达被多算 24 小时（81 处）、终到站出发时刻早于到达（95 处）、始发站到达≠出发（3 处）
   - 合并 25 组同名重复电报码（如成都东 ICW / WEI），车站数 3,292 → 3,267
2. 读取 327MB、8739 条原始 `shapes.txt` 时校验每条 shape 与所引用车次的首末站和里程是否匹配：上游存在 shape_id 串线（如 G12 沈阳北—北京引用了上海虹桥—北京南的 shape、C830 广州东引用了新疆的 shape），不匹配的 377 个车次丢弃错误 shape、改走 OSM 推算；通过校验的路径用 Douglas–Peucker（容差 0.004°，约 400m）简化，同一径路被多种车次等级共用时按等级拆成多条要素
3. 为上游 `shape_id` 为空或 shape 校验失败的 1,821 个车次（约 15%，主要是 2026 年改号车次、新线与上游串线车次）推算径路：把车站吸附到 OSM 铁路线网（`scripts/fetch_osm.mjs` 缓存的 OpenStreetMap 主干线与双线渡线 crossover，ODbL 许可）后做最短路；没有 OSM 缓存时退回用 GTFS 已有径路提取的线网。吸附时按“线段”建空间索引、车站接入站场 1km 内所有股道，并保留 OSM 共用的道岔/接轨点，避免双线上下行被拆成两条互不连通的链。OSM 有缺口时（例如成昆复线西昌—成都未绘制的隧道段），先从其他车次**校验通过**的 shape 中借用同一区间的真实线位（本次借用 18 段），不再退化成站间直线。剩余站间直线只出现在 GTFS 与 OSM 都没有曲线的区间；`fetch_osm.mjs` 的抓取范围已补上中老铁路老挝段（`laos-n` / `laos-se` / `laos-w` 三个网格），全部 1,821 个推算车次现已 0 段站间直线（`straight 0 legs`）。结果以 `est-*` 编号写入径路几何
4. 解析 `lines.json` 得到 759 条线路的站点/里程/交汇线路目录
5. 输出 `meta.json` 统计与数据署名
6. 径路几何输出三份：`shapes-lite.geojson`（全国概览，Douglas–Peucker 容差 0.03°、坐标保留 2 位小数，约 5MB / gzip 0.5MB）、`shapes/<x>_<y>.json`（按 2° 网格切分的细节分片，跨网格的折线在边界点处衔接）、`shapes-index.json`（分片列表与 `sid → 分片` 映射，供前端按视野/按车次加载）

## 目录结构

```
railmap/
├─ README.md
├─ NOTICE.md                  # 数据来源、许可、修改与使用边界
├─ PRIVACY.md                 # 定位、本地存储、第三方请求与分享链接说明
├─ index.html
├─ package.json
├─ vite.config.ts
├─ public/
│  ├─ data/                   # 构建产物（不进 git，由 scripts/build_data.mjs 生成）
│  │  ├─ stations.geojson     # 3267 座车站点要素
│  │  ├─ shapes-lite.geojson  # 9920 条运行径路的全国概览（简化）
│  │  ├─ shapes-index.json    # 分片索引 + 径路 id → 分片映射
│  │  ├─ shapes/              # 2° 网格细节分片（约 220 个，按视野加载）
│  │  ├─ trips.json           # 12101 班车次 + 停站时刻 + 开行日历（紧凑格式）
│  │  ├─ lines.json           # 759 条命名线路目录
│  │  └─ meta.json            # 快照信息、统计、署名
│  ├─ manifest.webmanifest    # PWA 清单（名称、图标、快捷方式）
│  └─ icons/                  # 192/512/180/maskable 图标与 SVG 源
├─ scripts/
│  ├─ build_data.mjs          # 数据管道（Node/JS）
│  ├─ data.test.mjs           # 数据完整性测试（node:test）
│  ├─ station_coords.json     # 39 座车站的坐标修正表
│  ├─ upstream_fixes.json     # 确认有误的上游班次覆盖表（停站/终到站）
│  ├─ audit.mjs               # 上游 GTFS 只读体检脚本（npm run audit）
│  ├─ fetch_data.mjs          # 下载最新 GTFS release
│  └─ fetch_osm.mjs           # 下载并缓存 OSM 铁路线网（手动更新）
├─ src/
│  ├─ App.tsx                 # 全局状态、布局、各面板编排
│  ├─ types.ts                # 领域类型
│  ├─ styles.css              # 手写主题（CSS 变量 + 组件样式 + 响应式）
│  ├─ sw.ts                   # Service Worker 源码（Workbox 策略，构建为 dist/sw.js）
│  ├─ lib/
│  │  ├─ data.ts              # 数据加载/索引、搜索、格式化、开行日历判断、颜色与文案
│  │  ├─ shapes.ts            # 径路分片仓库：概览/细节按需加载、按 sid 拼接几何
│  │  ├─ playback.ts          # 列车运行模拟：站点到径路的里程映射与位置插值
│  │  ├─ live.ts              # 「在途推演」：按图定时刻推算任意时刻在途列车的位置
│  │  ├─ journey.ts           # 直达 + 一次换乘算法（同城异站 + 按出发日期过滤）
│  │  └─ city.ts              # 同城站群推导与换站时间估算
│  └─ components/
│     ├─ MapView.tsx          # MapLibre 地图、图层、聚焦、图钉、自定义图层渲染
│     ├─ LiveBar.tsx          # 地图左下角的在途推演开关与时间轴
│     ├─ NoticeDialog.tsx     # 使用须知、数据来源与隐私说明
│     ├─ SearchBox.tsx        # 顶部统一搜索
│     ├─ ExplorePanel.tsx     # 探索：统计/图例/枢纽/线路目录
│     ├─ FilterPanel.tsx      # 筛选
│     ├─ JourneyPanel.tsx     # 行程查询
│     ├─ CustomPanel.tsx      # 自定义标记与图层
│     ├─ Drawers.tsx          # 车站 / 车次 / 线路 三个详情抽屉
│     └─ Icons.tsx            # 内联 SVG 图标
└─ data/raw/                  # 原始 GTFS zip 与 lines.json（可删）
```

## 继续加入自己的东西：常见改动点

| 想改什么 | 位置 |
| --- | --- |
| 车次类型颜色、名称、图例文案 | `src/lib/data.ts` → `CLASS_META`；`src/components/MapView.tsx` → `CLASS_COLOR` |
| 深/浅主题配色、圆角、字号、间距 | `src/styles.css` 顶部 `.theme-dark` / `.theme-light` 的 CSS 变量；组件样式按注释分区 |
| 底图样式 | `src/components/MapView.tsx` → `THEME_STYLE`（可替换为任意 MapLibre style URL） |
| 底图地名的语言（中文/双语/纯拼音） | `src/components/MapView.tsx` → `LOCAL_NAME_EXPR` 与 `stripBasemapPinyin()`（在每次样式加载后改写底图 symbol 层的 `text-field`） |
| 线路/车站图层样式、显示缩放级别 | `src/components/MapView.tsx` → `setupLayers()` 中的 `rail-*`、`station-*` 图层（车站为「圆点图标 + 站名」同一 symbol，图标由 `ensureStationDotImage()` 生成；想让圆点在无站名时也显示，把 `text-optional` 改回 `true`） |
| 初始视野、聚焦边距 | `src/components/MapView.tsx` → `homeView()`、focus 的 `fitBounds` 内 `pad` |
| 换乘规则（最短预留、最长等待、结果数） | `src/lib/journey.ts` → `MIN_WAIT`、`MAX_WAIT`、`slice(0, 8)` |
| 换乘算法（如加入同城异站换乘） | `src/lib/journey.ts` → `planJourney()` |
| 「在途推演」的推算逻辑、刷新间隔、时间轴 | `src/lib/live.ts`（`LiveEngine`）、`src/App.tsx` 的 `live*` 状态与 5 秒定时器、`src/components/LiveBar.tsx`、`src/components/MapView.tsx` 的 `live-trains` 图层 |
| 新增自定义面板/新标签页 | `src/App.tsx` → `TABS` 与 `tab === ...` 分支，新建对应组件 |
| 自定义标记颜色、图钉样式 | `src/App.tsx` → `PIN_COLORS`；`src/styles.css` → `.rm-pin` |
| 搜索排序规则 | `src/lib/data.ts` → `stationSearch()`、`searchTrains()`、`searchLines()` |
| PWA 应用名、主题色、快捷方式 | `public/manifest.webmanifest`；`index.html` 的 `theme-color` 与 Apple meta；主题色动态值在 `src/App.tsx` 的 theme effect |
| PWA 图标、离线缓存策略/瓦片数量 | `public/icons/`（`icon.svg` 为源，另含 192/512/apple-touch/maskable PNG）、`src/main.tsx`（`registerSW` 注册）、`src/sw.ts`（Workbox 各路由策略、瓦片上限 450）、`vite.config.ts`（`VitePWA` 配置） |
| 移动端安全区、触控尺寸、抽屉吸顶 | `src/styles.css` 的 `--safe-*` / `--topbar-h`、`@media (max-width: 900px)` 与 `@media (pointer: coarse)`；窄屏选站后收起侧栏在 `src/App.tsx` 的 `openStation/openTrain/openLine` |

## 数据与许可

- 列车时刻、停站与车站坐标：**[wensimehrp/chinese-railway-gtfs](https://github.com/wensimehrp/chinese-railway-gtfs)**，**CC BY 4.0**；快照 `20261215`，票期 2026-11-30 至 2027-03-06
- 车站坐标上游来自 **OpenStreetMap** 贡献者（ODbL，WGS84）
- 底图：**OpenFreeMap**（OpenMapTiles + OpenStreetMap 数据），深浅两套样式
- 本项目代码为独立实现，仅用于个人学习与出行参考；不保证数据时效与准确，**实际开行、购票请以铁路 12306 为准**

## 已知限制

- 普速列车站已按 2026 年新图处理：例如成都的普速车主要在 2026-10-30 启用的**成都龙泉驿**站始发终到，成都东/成都西/成都南以动车组为主，查普速行程时请选对应车站
- 同城异站换乘按「站名前两字相同 + 直线距离 ≤50 km」推断站群，换站预留时间按距离估算（12–90 分钟），未接入地铁/公交实时接驳；实际换乘请自行留足时间
- 时刻表是**图定计划**：行程查询与车站时刻表已按开行日历过滤所选日期（跨零点按次日记），但仍不含余票、实时票价、实时晚点；「普速优先」用车次等级近似票价（普速 Z/N/V < 城际 C < 动车 D < 高铁 G），同一等级内的实际票价仍可能有差异，购票请以 12306 为准
- 「在途推演」的列车位置是按**图定时刻**沿简化径路推算的，不是真实 GPS 位置；显示范围跟随当前开启的车次类型与叠放顺序，线条与圆点同色时以浅色描边区分
- 线路几何是按车次运行径路绘制的简化折线（容差约 400m），不是精确轨道图；同一径路不同车次会重叠
- 上游未提供径路或 shape 校验不通过（串线）的 1,821 个车次（约 15%）使用推算径路：吸附到 OSM 铁路线网后按真实线位绘制（车次抽屉标注「推算径路」）；OSM 缺口会从其他车次校验通过的 shape 借用真实线位（成昆复线、琼州海峡轮渡等 18 段），中老铁路老挝段已补入 OSM 抓取网格，目前全部车次都沿真实线位绘制、无站间直线
- 线条粗细暗示班次频率：同一径路每日车次越多线越粗
- 线路目录来自单独的线路资料，少数站名与时刻表站名不一致时，地图只高亮能匹配到坐标的车站（抽屉中会显示实际高亮数量）
- 自定义标记与 GeoJSON 图层只存在当前浏览器的 `localStorage`（上限约 5MB），换设备/清缓存前请先“导出”
- 完整开行日历保存在 `trips.json` 的 `k` 字段 + `cal` 数组中；开行日期过滤在浏览器内按 `Set` 查表完成
- 底图瓦片依赖 `tiles.openfreemap.org` 网络连通；若底图加载慢，铁路线路、车站与所有交互功能仍会正常工作
- PWA 离线仅在联网访问过之后可用，且底图瓦片只缓存已浏览区域（上限 450 张）；清除站点数据会同时清掉离线缓存与自定义标记，自定义标记请先导出备份
- Service Worker 的数据缓存采用「先返回缓存、后台更新」：更新数据快照后首次打开可能看到上一版，再刷新一次即更新为最新数据
