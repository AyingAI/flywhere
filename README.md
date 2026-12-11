# 飞哪里 FlyWhere

> 没有目的地，只看什么时候便宜，就飞哪里。

[![License: MIT](https://img.shields.io/badge/License-MIT-2c5e49.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-2c5e49.svg)](https://nodejs.org/)
[![Latest Release](https://img.shields.io/github/v/release/AyingAI/flywhere?label=Release&color=2c5e49)](https://github.com/AyingAI/flywhere/releases/latest)

![飞哪里 FlyWhere：通过航线雷达、价格票签和登机牌探索低价目的地](assets/flywhere-cover.jpg)

想出去玩，但还没想好去哪儿——打开传统机票网站，第一关却永远是填死 **「出发城市 + 目的城市 + 具体哪一天」**。你只能一个城市一个日期地反复试探，算上机建燃油和不同航司拼往返，还要担心「机票买便宜了，同期酒店贵翻倍」。

**飞哪里 FlyWhere** 把这个顺序反了过来：**只填出发地、选大概什么时候能走、定一个预算上限**，直接在地图与日期矩阵上告诉你——接下来哪几天、飞哪个城市最划算、天气和同期酒店什么价，一键做出「真能出发」的决定。

本地运行、没有广告与弹窗，所有 API Key、查询历史和 AI 建议都只保存在你自己的设备上。

---

## v0.4.0 解决了什么痛点

| 你在找便宜机票时遇到的痛点 | FlyWhere v0.4.0 的解法 |
| --- | --- |
| **不知道哪天走最便宜**，只能一天天点日历猜 | 新增 **「周末闪现」**（一次扫未来 2–6 个周五/周六往返）与 **「弹性低价」**（扫描未来 14–45 天窗口，按游玩天数自动配对），顶部自解释 **出发档期条** 直接标出每档 `¥起`、`最低` 与 `+¥差价`，配合 **目的地 × 日期矩阵** 一眼看穿谷底。 |
| **看到一个价格，不知道算不算捡漏** | 搜索栏直接前置 **总价预算与快捷档（¥800 / ¥1200 / ¥2000）**；系统自动对比同城多日期中位数与全盘报价，给真正便宜的班次打上 **「近期低谷」** / **「捡漏好价」** 与节省比例。 |
| **怕踩「机票便宜、酒店翻倍」的坑** | 点开任意目的地抽屉时，按需查询飞猪同期舒适/高档酒店报价区间，直接算出 **「机 + 酒参考总预算」**，避免低价机票配高价住宿。 |
| **备选太多挑花眼，或想发给旅伴商量** | 升级为 **海图质感地图**（Top 3 最低价高对比票签 + 航线 Hover 联动），支持 **未去过 / 晴天 / 直飞 / 捡漏价** 氛围快筛、**最多 3 城并排对比**，以及一键生成 **1200×600 复古登机牌 PNG** 分享图。 |
| **想要 AI 参谋，但不想看它胡编价格** | 支持 OpenAI 兼容 API 或本地已登录 CLI（Codex / Claude Code / Gemini CLI / Pi / Kimi Code / OpenCode），可点选 **想看晴天 / 少请假 / 带家人轻松点** 等场景侧重，点击建议卡直接打开对应航班与酒店详情。 |

---

## 快速开始（网页版）

### 环境要求

- [Node.js 20+](https://nodejs.org/)
- 飞猪航班查询组件（可在网页右上角「运行设置」中一键安装）

### 启动步骤

```bash
git clone https://github.com/AyingAI/flywhere.git
cd flywhere
npm start
```

打开 <http://127.0.0.1:4173>（若 `4173` 被占用，可用 `PORT=4174 npm start` 指定端口）：

1. 点击右上角 **「运行设置」**，点击 **「一键安装」** 安装本机航班查询组件（或手动执行 `npm install -g @fly-ai/flyai-cli`）。如果飞猪要求授权，可从 [飞猪 AI 开放平台](https://flyai.open.fliggy.com/) 获取 API Key 并保存在本地。
2. 回到首页，如果一时没有头绪，直接点空状态下的 **4 张灵感卡片**（如 `本周末 3 天不请假`、`¥1000 内全国飞`、`未来 30 天 · 玩 4 天`、`热门出境目的地`），立刻开始探索。

项目默认只监听 `127.0.0.1`，不会暴露到局域网或公网。

---

## 核心功能一览

- **三种时间探索模式**：支持 **固定日期**、**周末闪现**（周五–周日 3 天 / 周六–周日 2 天）与 **弹性低价**（14 / 30 / 45 天窗口 + 2–7 天停留），自动配对去程与回程。
- **出发档期条与日期矩阵**：多日期扫描时自动生成「全部 N 档 + 每档最低价/价差」切换条，并解锁 **地图 / 列表 / 矩阵** 三视图，按「目的地 × 出发日期」横向比对。
- **真实往返混搭与多机场出发**：去回程分别查询并支持不同航司组合；选「上海 · 全部机场」可同时比较虹桥与浦东，也能在结果中筛选「去回同一机场」。
- **机 + 酒参考总预算**：在目的地航司抽屉内按需拉取同期酒店估算区间价与代表酒店，展示 N 晚住宿与「机票 + 酒店」参考总花费。
- **天气与探索足迹**：行程进入可靠预报窗口时拉取 Open-Meteo 目的地天气，支持标记「已去过」、筛选「未去过」或「晴天」，以及最多 3 个城市并排对比。
- **复古登机牌导出**：在任意航线卡片或详情抽屉点击「登机牌」，离线通过 Canvas 渲染高清 PNG 登机牌，方便保存或转发给同行伙伴。
- **可折叠登机摘要条**：搜索完成后顶部自动收起为单行摘要，把最大视口留给地图与价格卡片；修改条件时保留已有结果不打断浏览。

---

## 桌面应用与本地构建

桌面安装包和 SHA-256 校验文件见 [v0.4.4 Release](https://github.com/AyingAI/flywhere/releases/tag/v0.4.4)（全部版本见 [GitHub Releases](https://github.com/AyingAI/flywhere/releases)）：

| 平台 | 安装包 | 适用系统 |
| --- | --- | --- |
| macOS | [FlyWhere-0.4.4-universal.dmg](https://github.com/AyingAI/flywhere/releases/download/v0.4.4/FlyWhere-0.4.4-universal.dmg) | macOS 12+，Intel 与 Apple Silicon |
| Windows | [FlyWhere-0.4.4-x64.exe](https://github.com/AyingAI/flywhere/releases/download/v0.4.4/FlyWhere-0.4.4-x64.exe) | Windows 10/11 x64 |

桌面版内置 Node.js 运行环境与 `@fly-ai/flyai-cli`，不需要另装命令行工具。设置保存在系统用户数据目录的 `data/settings.json`（macOS：`~/Library/Application Support/飞哪里 FlyWhere/`；Windows：`%APPDATA%\飞哪里 FlyWhere\`），API Key 使用 Electron `safeStorage` 加密存储。macOS 安装包已包含 Ad-hoc 签名（无商业 Apple Developer ID 签名与公证）；首次打开如遇 macOS 安全提示，可在「系统设置 → 隐私与安全性」点击「仍要打开」，或执行 `xattr -cr "/Applications/飞哪里 FlyWhere.app"` 后启动。请仅从本仓库 Release 页下载并核对 `SHA256SUMS.txt`。

如需在本地打包桌面应用：

```bash
npm ci

# macOS（Apple Silicon 测试包 / 通用安装包）
npm run make:mac
npm run make:mac:universal

# Windows x64 安装包
npm run make:win
```

产物输出至 `out/`。正式签名与 Apple 公证可设置 `APPLE_TEAM_ID`、`APPLE_ID`、`APPLE_APP_PASSWORD` 环境变量后运行 `npm run make:mac:universal`（切勿将证书与密码提交到仓库）。

---

## 全球航班

切换到 **「全球航班」** 后，可输入任意国际城市或三字码（如东京 `TYO` / 成田 `NRT`），或选择 **「国际探索」** 一次比较覆盖东亚、东南亚、港澳台、中东、欧洲、北美和大洋洲的热门目的地：

- 国际探索支持流式进度反馈，并展示每个候选城市的查询状态（有报价 / 暂无匹配 / 查询失败 / 未查询）。
- 优先采用飞猪完整往返报价；当指定航线无直连往返报价或探索结果偏少时，在超时预算内自动尝试两张单程票组合，并明确标注需分别购买。
- 世界底图采用随应用提供的 [Natural Earth 陆地轮廓](https://www.naturalearthdata.com/downloads/110m-physical-vectors/)，机场坐标参考 [OurAirports](https://github.com/davidmegginson/ourairports-data)。

---

## AI 建议（可选）

航班搜索、价格排序与所有筛选功能均**不依赖 AI**。开启 AI 建议后，可在结果页一键生成「优先考虑 / 最省钱 / 少折腾」三组真实候选对比：

- **OpenAI 兼容 API**：填写服务地址、API Key 并拉取模型列表。
- **本地 CLI 授权**：直接调用本机已授权的 `Codex`、`Claude Code`、`Gemini CLI`、`Pi`、`Kimi Code` 或 `OpenCode`。
- 支持在建议面板选择场景侧重（如 `想看晴天`、`少请假`、`带家人轻松点` 或自定义一句话偏好），AI 仅基于本次真实航班与天气数据给出判断，不会篡改价格排序，点击建议卡可直接打开对应航班抽屉。

---

## 价格口径

```text
全员总价 =（去程票面价 + 回程票面价 + 去程费用 + 回程费用）× 成人数量
```

1. **接口税费优先**：FlyAI 返回明确税费（包括 `0` 元）时，直接使用接口值。
2. **国内缺失税费时按航段估算**：依据各航段大圆距离估算中国内地普通成人票税费（适用自 2026 年 11 月 5 日起销售的客票）：
   - 800 公里及以内：民航发展基金 `50` 元 + 燃油附加费 `80` 元 = `130` 元/航段
   - 800 公里以上：民航发展基金 `50` 元 + 燃油附加费 `140` 元 = `190` 元/航段
   - 参考：[国航燃油附加费公告](https://www.airchina.com.cn/zh-CN/content/c/2026-11-02/30816.shtml) · [财政部民航发展基金说明](https://yss.mof.gov.cn/2024zyjs/202507/t20250715_3967876.htm)
3. **国际航班**：按接口返回人民币报价计算；缺少税费字段时标记「税费待确认」。
4. **同期酒店参考**：按需拉取飞猪酒店报价（含 `¥2xx` 类掩码区间），取中位估算每晚参考价与区间，仅供行前预算辅助，最终房态、余票及行李政策均以飞猪下单页为准。

---

## 本地数据与外部请求

| 数据或请求 | 用途 | 保存位置 |
| --- | --- | --- |
| `.flymap-config.json` | 网页版飞猪与 AI 设置 | 项目目录，仅本机，权限 `0600`，已被 Git 忽略 |
| 桌面数据目录 + Electron `safeStorage` | 桌面版设置与加密后的 API Key | macOS Application Support；Windows `%APPDATA%` |
| 本地查询记录（`localStorage`） | 最近 12 条快照、AI 建议、已去过标记 | 桌面版保存在系统数据目录；网页版保存在当前浏览器 |
| 飞猪 AI 开放平台（`@fly-ai/flyai-cli`） | 查询真实航班与按需查询同期酒店参考 | 由本机 FlyAI CLI 请求 |
| Open-Meteo | 目的地天气预报与地理编码 | 不保存个人身份信息 |
| 阿里云 DataV | 中国地图边界 | 服务端缓存 |
| jsDelivr | ECharts 运行时（带 SHA-256 校验） | 服务端缓存 |
| Gitee | 产品 Logo 源文件 | 服务端代理并缓存 |
| 你配置的 AI 服务或本地 CLI | 生成可选建议 | 仅在主动点击时调用 |

---

## 安全边界

- 密钥绝不向浏览器返回明文，设置界面仅展示掩码。
- `.env`、`.flymap-config.json`、本地 Agent 配置与调试产物均在 `.gitignore` 中。
- 当前没有账号体系与多用户隔离，**请勿将本服务直接部署到公网**；若修改 `HOST` 为 `0.0.0.0`，同一局域网设备亦可访问设置与查询接口。

详细说明与漏洞反馈见 [SECURITY.md](SECURITY.md)。

---

## 开发与测试

```bash
npm run check
npm test
```

项目保持极简架构：前端单页位于 `index.html`，本地 HTTP 服务与查询/估算编排位于 `server.js`，桌面端入口位于 `desktop/main.js`，打包配置位于 `electron-builder.config.js`。欢迎阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 参与改进。

---

## 项目限制

- 本项目定位为目的地探索与行前比价工具，不负责账号登录、占座或下单支付。
- 航班与酒店完整度及实时性取决于 FlyAI 与上游接口。
- 天气仅在出发前 16 天预报窗口内显示；超出窗口时不展示占位数据。
- 交互地图仅供本地个人探索；若用于公开部署或商业传播，请替换为依法审核并标注审图号的地图底图。

---

## 许可证与声明

代码与仓库自有资源采用 [MIT License](LICENSE)。

飞哪里 FlyWhere 是独立开源项目，并非飞猪官方产品，也未获得飞猪、OpenAI 或其他第三方服务的背书。相关商标、接口及数据归各自权利人所有，使用第三方服务时请遵守其服务条款与数据政策。
