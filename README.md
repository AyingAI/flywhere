# 飞哪里 FlyWhere

**什么时候便宜，就飞哪里。**

[![License: MIT](https://img.shields.io/badge/License-MIT-2c5e49.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-2c5e49.svg)](https://nodejs.org/)
[![Latest Release](https://img.shields.io/github/v/release/AyingAI/flywhere?label=Release&color=2c5e49)](https://github.com/AyingAI/flywhere/releases/latest)

![飞哪里 FlyWhere 的目的地地图、低价航线和登机牌](assets/flywhere-cover.jpg)

> 两个人从广州出发，接下来四个周末都有空，往返机票一共不超过 1,200 元。哪天走，去哪里？

FlyWhere 从出发地、时间和预算开始找票。先在地图上看能飞到哪，再用日期矩阵比较不同周末的往返总价。挑出两三个目的地后，把航班时刻、天气和住宿费用放在一起看，再决定去哪儿。

[下载桌面版](https://github.com/AyingAI/flywhere/releases/latest) · [从源码运行](#从源码运行) · [价格怎么算](#价格怎么算) · [数据与隐私](#数据与隐私) · [更新记录](https://github.com/AyingAI/flywhere/releases)

## 第一次使用

查询机票和酒店需要你自己的 [飞猪 AI 开放平台 API Key](https://flyai.open.fliggy.com/)。**AI 建议可选**，不配置模型也能查票、比价和导出登机牌。

### 下载桌面版

在 [最新发行版](https://github.com/AyingAI/flywhere/releases/latest) 的 **Assets** 中选择对应文件。桌面版已内置 Node.js 和飞猪查询组件。

| 平台 | 文件名后缀 | 安装方法 |
| --- | --- | --- |
| macOS，Apple Silicon 或 Intel | `-universal.dmg` | 打开镜像，把「飞哪里 FlyWhere」拖到「应用程序」 |
| Windows x64 | `-x64.exe` | 运行安装程序，按提示选择安装位置 |

<details>
<summary>如何校验安装包？</summary>

下载同一版本的 `SHA256SUMS.txt`，在下载目录打开终端。以下命令以 v0.4.6 为例，其他版本请替换文件名。

**macOS**

```bash
shasum -a 256 FlyWhere-0.4.6-universal.dmg
```

**Windows PowerShell**

```powershell
Get-FileHash .\FlyWhere-0.4.6-x64.exe -Algorithm SHA256
```

将输出的 64 位十六进制摘要与校验文件里对应文件名那一行逐位比较，字母大小写不影响结果。若不一致，请勿安装。

</details>

macOS 如提示无法验证开发者，请先核实下载来源及校验值，再决定是否在「系统设置 → 隐私与安全性」中允许打开。

### 从源码运行

网页版需要 [Node.js 20 或更高版本](https://nodejs.org/)，无需前端构建。

```bash
git clone https://github.com/AyingAI/flywhere.git
cd flywhere
npm start
```

打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。在「运行设置」中点击「一键安装」，或手动运行 `npm install -g @fly-ai/flyai-cli` 安装飞猪查询组件。端口被占用时，macOS 和 Linux 可用 `PORT=4174 npm start`。

### 试一次周末出行

1. 打开右上角「运行设置」，填入飞猪 API Key 并保存。
2. 选择广州、2 位成人和「周末闪现」，保留「未来 4 个周末」和「周五–周日」，把总价预算设为 ¥1,200，点击「扫描低价周末」。
3. 在「矩阵」里比较同一城市不同周末的总价。结果太少时，可以直接放宽预算，也可以在「时间与偏好」里扩大出发时段再搜索。若提示部分查询未完成，点击「重新查询」补查。
4. 加入最多 3 个候选城市并排对比。打开详情，看回程时间和同期酒店参考价。选好后可导出 PNG 登机牌，发给旅伴讨论。

## 怎么选日期和目的地

| 你已经确定了什么 | 建议用法 |
| --- | --- |
| 只能某天走 | 用「固定日期」指定去程，按需加上回程。多机场城市可选择全部机场，再筛选去回同一机场。 |
| 只想周末去 | 用「周末闪现」比较未来 2、4 或 6 个周末，可选周五至周日或周六至周日。 |
| 想玩几天，时间灵活 | 用「弹性低价」选择未来 14、30 或 45 天和 2、3、4、5 或 7 天的行程。全球航班在窗口中最多抽取 4 个出发日，可能错过其他日期的低价。 |
| 想出境，目的地还没想好 | 在「全球航班」中按地区探索热门城市，也能输入城市或机场代码，例如东京 `TYO`、成田 `NRT`。 |

「近期低谷」和「捡漏好价」来自本次查询中的报价比较。遇到查询不完整，请留意页面提示，当前最低价只代表已返回的结果。天气预报通常只覆盖未来 16 天。

### 继续上次查询

打开「查询记录」并选择「恢复查看」，可以回看当时的航班、筛选条件和已保存的 AI 建议。**恢复快照不会重新查票**，准备下单时请重新搜索并在飞猪核实价格。可以逐条删除快照，或用「清空记录」一次删除全部查询记录。出发地、人数和去过的城市等偏好会单独保留。

### 可选的 AI 建议

可以在设置里连接 OpenAI 兼容接口，或使用本机已安装并登录的 Codex、Claude Code、Gemini CLI、Pi、Kimi Code 或 OpenCode。

点击「AI 建议」后，可按「想看晴天」「少请假」等偏好，比较「优先考虑」「最省钱」「少折腾」三种选择。建议只在当前候选中挑选，保留原始价格排序。使用程序规则补齐或纠正的结果会标注「规则推荐」。

## 价格怎么算

**往返机票总价 =（去程票面价 + 回程票面价 + 两程税费）× 成人数**。单程只计去程。预算筛选用的是全员机票总价，住宿另计。

- **国内航班**优先采用接口返回的税费，包括明确返回的 0 元。缺少明细时，当前版本按每人每航段估算，800 公里及以内 ¥130，超过 800 公里或距离未知 ¥190。费率可能变化。
- **全球航班**缺少税费时会显示「税费待确认」。标有「需分别购买两程机票」的组合需要分开下单，请核对两程余票和退改条件。
- **住宿**按所选航班的日期查询同期酒店。上游只返回类似 `¥2xx` 的价格时，程序按区间中值估算。机票加住宿仅供比较行程开销。

FlyWhere 用于探索和比价，无法锁票、预订或支付。查询有缓存，实际价格、库存、行李额和退改规则以下单页为准。

## 数据与隐私

FlyWhere 的服务运行在本机，默认只监听 `127.0.0.1`。服务没有账号登录或多用户隔离，请勿直接暴露到公网。

| 数据 | 保存位置或去向 |
| --- | --- |
| 网页版设置 | 项目目录的 `.flymap-config.json`。密钥按明文保存在本机，请勿分享该文件。环境变量示例见 [.env.example](.env.example)。 |
| 桌面版设置 | Electron 用户数据目录下的 `data/settings.json`，密钥由系统安全存储能力加密。 |
| 查询记录和偏好 | 网页版写入 `.flymap-user-state.json`，桌面版写入 `data/user-state.json`。界面同时使用本地存储。最多保留 12 条查询快照，数据过大时保留条数会减少。 |
| 机票和酒店 | 查询条件由 FlyAI 组件发往飞猪。组件可能附带随机生成的设备标识和系统环境信息。 |
| 天气、地图和界面资源 | 按需访问 Open-Meteo、阿里云 DataV、jsDelivr、Google Fonts 和 Gitee。 |
| AI 建议 | 生成建议时，候选行程、天气和偏好会交给所选接口或本地 CLI。本地 CLI 也可能调用云端模型。 |

请勿在 Issue 中上传原始配置、查询记录或未脱敏的截图。安全问题请按 [安全说明](SECURITY.md) 私下报告。

## v0.4.6 更新

- **跨次启动保留查询记录。** 重新打开桌面版也能恢复最近的行程和偏好。单条记录过大时保留已有历史。
- **搜索结果更容易判断。** 部分查询失败时显示实际覆盖范围。国内弹性查询可覆盖 45 天，放宽预算可直接查看已有报价。
- **对比时保留选中的航班。** 筛选后隐藏的城市不占对比名额，切换日期后只显示对应行程的酒店报价和天气。
- **AI 建议区分多人总价、人均价和票面价。** 切换日期、恢复历史或取消分析后，过期的分析提示会消失。
- **改进 Windows 兼容性。** 修复从源码运行时的飞猪查询组件安装、检测和调用，修正桌面版密钥存储提示。

## 开发与打包

网页界面在 [index.html](index.html)，查询和本地服务在 [server.js](server.js)，桌面入口在 [desktop/main.js](desktop/main.js)。桌面开发请使用与持续集成相同的 **Node.js 24**。Windows 使用 NSIS 打包，安装依赖时跳过未使用的 Squirrel.Windows 工具链。

```bash
npm ci --omit=peer
npm run check
npm test
npm run desktop
```

| 命令 | 产物 |
| --- | --- |
| `npm run make:mac` | macOS Apple Silicon 安装包 |
| `npm run make:mac:universal` | macOS 通用安装包 |
| `npm run make:win` | Windows x64 安装包 |

请在对应平台构建，产物写入 `out/`。[发布工作流](.github/workflows/build-release.yml) 会在两个系统运行测试，核对应用内的文件清单、代码和版本，并验证 macOS 签名。macOS 如需 Developer ID 签名和公证，请在构建环境中配置证书、`APPLE_TEAM_ID`、`APPLE_ID` 和 `APPLE_APP_PASSWORD`。详细配置见 [electron-builder.config.js](electron-builder.config.js)。

## 贡献与许可

欢迎[提交反馈](https://github.com/AyingAI/flywhere/issues)或阅读[贡献指南](CONTRIBUTING.md)。代码与仓库自有资源按 [MIT License](LICENSE) 发布。

世界陆地轮廓来自 [Natural Earth](https://www.naturalearthdata.com/downloads/110m-physical-vectors/)，机场坐标参考 [OurAirports](https://github.com/davidmegginson/ourairports-data)。交互地图仅供本地探索，公开使用前请核对地图来源和审图要求。

飞哪里 FlyWhere 是独立开源项目，与飞猪等第三方服务没有官方隶属关系。第三方组件、商标、接口和数据保留各自的许可及使用条款。
