# @francescoli/dsh-quota: DSH AI 额度与用量监控插件

[![version](https://img.shields.io/badge/version-v0.5.4-blue.svg)](./package.json)
[![npm](https://img.shields.io/badge/npm-@francescoli/dsh--quota-CB3837.svg)](https://www.npmjs.com/package/@francescoli/dsh-quota)
[![license](https://img.shields.io/badge/license-Apache--2.0-green.svg)](./LICENSE)

> 当前版本：**v0.5.4**

专门为 **DeepSeek Harness (DSH)** 打造的全功能 AI 服务额度、余额与用量监控插件。集中监控并展示 **DeepSeek 官方平台**、**Cursor**、**Codex (ChatGPT)**、**Google Antigravity**、**GitHub Copilot**、**OpenAI Platform**、**Anthropic Claude**、**Kimi**、**智谱 GLM**、**MiniMax**、**阿里通义千问**、**火山方舟**、**OpenCode-Go** 及 **OneAPI / NewAPI** 兼容中转的实时剩余额度、用量、充值余额、消耗速率及重置周期。

---

## ✨ 核心特性

1. **16+ 家服务全聚合**：
   - **国内大模型**：DeepSeek（充值/赠金实时查询）、硅基流动 SiliconFlow（实时余额与充值金）、Kimi（代金券/余额）、智谱 GLM、MiniMax（海螺）、通义千问（百炼）、火山方舟（豆包）；
   - **IDE 编程助手**：Cursor（免密读取 SQLite `state.vscdb`）、Google Antigravity（官方 `agy` CLI `/usage` 与 `agy-powertools` 本地缓存）、GitHub Copilot（本地凭据探测）；
   - **海外官方与聚合**：OpenRouter（全局配额/用量）、Codex (ChatGPT Wham)、OpenAI Platform Billing、Anthropic Claude、OpenCode-Go、OneAPI / NewAPI 中转。
2. **直观数据看板与 HUD 悬浮环**：
   - **概览看板**：顶部 4 宫格总览、分类筛选 Tab、多模型分组折叠 (Accordion) 与宋代青绿雅致配色；
   - **HUD 悬浮环**：与监控面板同一套语义配色（品牌色圆环 + 中性轨道），状态色只用于小圆点与文字强调；字号随球径（46px / 贴边 38px 微缩）自适应，长金额自动缩写，悬停可展开明细与暂停轮播；
   - **设置与测活**：为所有 Provider 提供一键「测试连接」与毫秒级延迟反馈。
3. **时序统计与智能预警**：
   - 本地 30 天时序历史采样记录（append-only JSONL，写入不阻塞请求）；
   - 自动计算近 24 小时平均消耗速率 (%/h) 与预估可用剩余时长；
   - 多级阈值告警与侧边栏「额度监控」动态小红点 Badge 联动。
4. **DSH Agent 深度协同**：
   - 注册 `get_quota_status` Agent Tool，支持在对话中直接让 AI 查额度与获取模型可用状态。
5. **安全与性能加固**：
   - 插件 API 统一守卫（`X-DSH-Quota` 头 + 回环 Host + 同源 Origin + 写入仅 JSON），阻断跨站改写配置；
   - 用户自填的 `baseUrl` 经安全校验（拒绝非 http(s)、云元数据与链路本地地址，允许本机/内网中转）；
   - 独立 Provider TTL 缓存池 + 整轮/实例双层 single-flight，单服务网络超时不阻塞全局；
   - 配置文件保存在本地 `~/.dsh/quota-config.json`，密钥拆分到 `quota-secrets.json`（均 `0600`）；
   - 历史数据写入 append-only `~/.dsh/quota-history.jsonl`，30 天/单 key 2000 点自动裁剪与每日 compaction。
6. **原生 UI 与国际化**：
   - 通过宿主官方 slots 注册一级导航「额度监控」（`sidebar.panellist` + `main` 面板），与搜索/插件/自动化任务同级；`ctx.layout.selectPanel` 负责选中，dsh-claude-style 的「编辑侧栏…」可直接勾选显隐；旧宿主自动回退 DOM 入口与覆盖层；
   - 响应式布局（1024/720/480 断点）、深浅色主题令牌、32px 圆心百分比、7 天用量柱、数据来源徽标与窄屏卡片化设置表；
   - 壳层文案支持中英切换（`dsh-quota` locale 命名空间）。

---

## 🆕 v0.5.4 / v0.5.3 / v0.5.2 / v0.5.1 / v0.5.0 更新要点

- **v0.5.4（额度窗口卡片与分区 HUD 明细）**：监控面板把每个额度窗口改为独立卡片，突出剩余百分比、进度条与重置时间；HUD 明细按服务、账号和模型分组，统一按 5h、日、周、月、余额排序，并在窄屏使用与定位计算一致的弹层宽度。同时修复打开面板重新取数的失败节流、长余额溢出和浅色模式文字回退色。
- **v0.5.3（额度刷新误报超时修复与交互反馈）**：将面板请求硬超时由 8 秒放宽到 60 秒，修复包含 Google Antigravity 官方 `agy` CLI 的「全部刷新」因真实取数超过 8 秒被前端误判为「额度接口请求超时（8 秒未响应）」的问题；同时覆盖多账号/多实例时的分批取数耗时。并为刷新、保存、测活与删除确认等操作补充进度提示与动画（「全部刷新」显示「刷新中…」并旋转、按钮处理中禁用），保存不再阻塞在约 10 秒的强制刷新上。Cursor 卡片改为读取 `usage-summary.billingCycleEnd`，年度订阅也能显示具体的额度重置时间与倒计时。

- **v0.5.2（Cursor 登录修复与独立刷新计划）**：兼容新版 Cursor 的 DPAPI / Electron Safe Storage 本地登录令牌，并为每个服务提供独立刷新频率与关闭自动刷新选项。

- **v0.5.1（配置升级、路径与保存健壮性修复）**：
  - 支持启动自动清理及保存时同步清除 `quota-config.json` 与 `quota-secrets.json` 中的旧版 `antigravity.oauth` / `autoDetectLocal`；
  - 严格区分「清空路径（删除）」与「未修改路径（保留）」，支持 `cliPath` / `homeDir` / `cachePath` 前导 `~` 展开与 `AGY_CLI_BIN` 报错提示；
  - 同步修复 `httpProxy` 清空与带账密代理保活、`baseUrl` / `groupId` / `codex.oauth` 清空以及保存后客户端状态同步与错误提示。
- **v0.5.0 — Google Antigravity 全面合规迁移（Breaking Change，遵守 [Terms of Service §6(a)](https://antigravity.google/terms/)）**：
  - 彻底移除内置 Google OAuth 网页授权、Token 刷新与伪造 Hub User-Agent 直连 `cloudcode-pa.googleapis.com` 内部接口；
  - 改由官方未修改的 `agy --output-format json --print /usage` CLI 读取额度，并支持零凭据读取 `~/.gemini/antigravity/plugin_data/agy-powertools/quota-samples.json` 本地缓存作为兜底；
  - 新增 `antigravity.source`（`auto` | `cli` | `cache`）、`cliPath` 与多账号隔离 `homeDir` 设置项，卡片与 HUD 全面兼容 `3p-weekly` / `3p-5h` / `gemini-argon-wtu-weekly` 桶 ID。
  - **迁移指引**：请安装官方 `agy` CLI 并在终端执行 `agy` 完成登录；建议从 `~/.dsh/quota-config.json` 与 `~/.dsh/quota-secrets.json` 清理旧版 `antigravity.oauth` 字段（在设置抽屉重新保存配置也会自动清理）。

<details>
<summary>v0.4.6 / v0.4.5 / v0.4.4（历史）</summary>

- **v0.4.6**：修复中文界面侧栏入口在插件重载时偶发回落英文 `Quota Monitor` 的问题。
- **v0.4.5**：取消侧栏底部「…」浮层里的二级入口；HUD 悬停明细改为一行「服务 · 模型/窗口」；悬浮球标签按「模型 · 窗口」命名（`GEM·周`/`GEM·5h`/`CLD·周`/`CLD·5h`）；连通性窗口不再进入 HUD 轮播。
- **v0.4.4**：注册根作用域一级导航 `sidebar.panellist` 与 `main` 面板、HUD 贴边微缩与状态点、面板版本号绑定 `PLUGIN_VERSION`。

</details>

---

## 📦 安装方法

### 方式一：通过 DSH 插件市场 (dsh-market) 一键安装（推荐）

1. 打开 DSH Web 界面 (`http://127.0.0.1:3080`)；
2. 进入 **设置 (Settings)** → **插件市场 (Plugin Market)**；
3. 搜索 `dsh-quota` 并点击 **安装 (Install)**；
4. 刷新网页即可在侧边栏看到「额度监控」入口。

### 方式二：通过 DSH CLI (npm Scoped 模式) 安装

```bash
dsh plugin --profile web add @francescoli/dsh-quota
```

### 方式三：通过 GitHub 源码链接安装

```bash
dsh plugin --profile web add github:Francesco502/dsh-quota
```

### 桌面版（Desktop）安装

桌面版使用**独立的 Desktop profile**，且 npm 版 CLI 会拒绝管理它（`profile "desktop" is managed exclusively by the Electron application`）。正确步骤：

1. 安装并**启动一次** DeepSeek Harness Desktop，让它初始化 `$DSH_HOME/profiles/desktop`，然后**完全退出**应用；
2. 用 **Desktop 自带的命令运行时**（不是 Homebrew / npm 安装的 `dsh`）执行：
   ```bash
   dsh plugin --profile desktop add @francescoli/dsh-quota@0.5.4
   ```
3. 重新打开 Desktop。

> 桌面版与 Web 版共享 `$DSH_HOME` 下的数据文件（配置、历史），但不共享插件安装目录；两端升级需要各自执行一次。

---

## 🛠️ 构建与发布验证

```bash
npm ci
npm run typecheck    # tsc --noEmit（host 类型走 types/dsh-shims.d.ts）
npm run build        # esbuild 产出 lib/index.js + lib/client.js（含 source map）
npm test             # 类型检查 + legacy 套件 + node:test 全量用例
npm run validate:release -- --tag v0.5.4
```

---

## 📚 详细文档

- [系统架构与实现原理](./docs/ARCHITECTURE.md)
- [新 Provider 扩展接入指南](./docs/PROVIDERS.md)
- [常见问题与解答 (FAQ)](./docs/FAQ.md)
- [版本管理与发布标准规范](./VERSIONING.md)
- [版本更新日志](./CHANGELOG.md)

---

## 📄 开源协议

[Apache-2.0](./LICENSE)
