# 糯籽 · Nuozi Desktop Pet (DSH plugin)

> ### 作者 / Author: **@JP-Shi**（JP-Alan，微电子学院最强大的畜生）
> **GitHub 主页: <https://github.com/JP-Shi>**
>
> ⚠ 引用本工程或素材时，**必须**注明作者 **@JP-Shi** 并附上主页链接：<https://github.com/JP-Shi>

把成熟的中科大「糯籽」宠物素材接入 DeepSeek Harness Web GUI，并将宠物动作状态与
DSH 工作状态联动。

## 当前版本

当前推荐版本：**v1.2.0**。

本版合并 v1.0.9 的独立左向小跑行与增强跳跃，同时保留 **DSH 窗口内 / 整个桌面** 两种显示模式，
并可在 DSH 的插件配置页中直接切换。

完整的 **原版 v1.0.1 → v1.2.0** 变化、逐版本记录和 GitHub 发布建议见 [CHANGELOG.md](CHANGELOG.md)。

**升级：** 替换插件目录后运行 `npm install`，再重载插件或重启 DSH，并刷新页面。
`electron` 是可选依赖；只用 DSH 窗口模式时不安装也能正常运行。

**验证：** 运行 `npm test`。测试使用实际客户端代码与模拟时钟、网络、React hooks 和 DOM；这些检查不替代浏览器视觉检查或 DSH 实机联调。

## 显示模式

在侧栏打开 **插件 → @local/nuozi-pet → nuozi-pet → 配置**，打开 **宠物显示模式**，
将开关切换到 **整个桌面** 后保存。设置会写入当前 profile 并立即生效，无需重启 DSH。

| 模式 | 行为 |
|---|---|
| `dsh` | 糯籽留在 DSH Web GUI 窗口内，可拖动、踱步和互动 |
| `desktop` | 糯籽进入独立原生窗口：无边框、透明、始终置顶、不进任务栏；可在整个桌面上拖动和踱步 |

桌面载体基于并适配自 [@acane117 的 PR #1](https://github.com/JP-Shi/nuozi-pet-ustc/pull/1)。
桌面模式使用可选的 Electron 运行时。若插件目录尚未安装依赖，在插件目录运行：

```sh
npm install
```

桌面载体默认穿透鼠标，光标移到角色身上时才接收输入；角色周围只保留少量透明留白。
右键糯籽可以调整大小、切换是否总在最前、回到右下角，或切回 DSH 窗口模式。
位置与缩放保存在 Electron 的 `userData/nuozi-desktop-pet.json` 中。

也可以手动启动桌面载体进行调试：

```sh
NUOZI_DSH_BASE=http://127.0.0.1:3080 npm run desktop
```

## 状态联动语义

所有动作统一主形象：直立双足、牛角、耳朵、尾巴、蓝色 `USTC` 围巾、完整四肢。

| DSH 状态 | Agent 状态 | 宠物动作 | 素材 |
|---|---|---|---|
| 无操作（所有 Agent 空闲） | 无任务 | `idle` 站立待机、呼吸起伏、眨眼；偶尔**抬蹄挥手、开心互动、回正**（自发小挥手，9~22s 一次） | atlas row 0 / row 3 |
| 任一 Agent 运行中（含子代理、工作流） | Running | **思考态**：歪头思考/检查循环为常驻底，穿插 16 向**张望**、**小范围来回踱步**（移动切跑动帧，走完踱回锚点），以及每 4.5~9s 一场的 row 7 **工作节拍小剧场**：工作处理中 → 思考 → 疲惫 → 惊醒 → 恢复工作（约 3s 演完，回思考循环） | atlas rows 8, 9-10, 1-2 + row 7 |
| 等待审批 / 等待用户回答问题 | Needs input | `waiting` 站立等待、抬蹄、眨眼、左右观察循环；等得急了会切 16 向**大张望**并**小范围来回踱步**（移动时切跑动帧，踱回原位继续等待） | atlas row 6 + rows 1-2, 9-10 |
| 光标聚焦在输入框（Agent 空闲时） | 输入中 | 复用 `waiting` 循环——站立抬蹄观察地陪你，焦点离开立即恢复 | atlas row 6 |
| 回合完成、输出就绪 | Ready | **直接回到 `idle` 呼吸态**——思考/审阅表情是工作态专属，空闲绝不装思考 | atlas row 0 |
| 用户刚发送消息 / 点击宠物 | — | `waving` 歪头抬蹄、开心挥动 | atlas row 3 |
| 双击宠物 | — | `jumping` 蓄力 → 起跳 → 悬空 → 落地 | atlas row 4 |
| **断网 / 命令执行 error** | Blocked（瞬时） | **「握草」**：瞬时关键帧 1.1s（青草突现双蹄、震惊表情，配“握草！”气泡并短暂抖动）→ `failed` 坍塌叙事**播一次**（愣住→泄气→坐下→躺平），坍塌阶段不抖动 | easter-eggs grass + atlas row 5 |
| **空闲随机彩蛋** | — | 一个不剧透的小动作（触发时自然可见；概率与间隔可配） | easter-eggs |

「握草」触发源（宿主半监听）：
- `agent/request-error` — 模型请求失败（断网、超时、5xx）
- `tools/result` — `bash` / `pwsh` 等命令工具 `isError` 或尾部 `[exit code: N≠0]`
- `agent/error` / `api-session/error` — 回合/会话级错误
- 浏览器 `offline` 事件与轮询失败（客户端本地即时检测，无需等轮询）

同一次断网只触发一次「握草」；错误反应播放期间不会被新错误反复重启，播放完成后恢复当前状态。

## 图集动作语义表（当前 8 帧版本）

以本包 `assets/atlas.png` 与 `client.js` 的帧定义为准，图集包含：

| 状态 | 帧数 | 实际动作 |
|---|---:|---|
| `idle` | 8 | 站立待机、呼吸起伏、眨眼 |
| `running-right` | 8 | 直立双足向右奔跑，前蹄摆臂 |
| `running-left` | 8 | 按右向逐帧对应制作的独立左向小跑，双腿交替、前蹄摆臂，USTC 字样正向 |
| `waving` | 8 | 抬蹄挥手、开心互动、回正 |
| `jumping` | 8 | 蓄力、起跳、空中、落地；默认额外抬升约 29.7 px |
| `failed` | 8 | 愣住、泄气、坐下、躺平、失意收尾 |
| `waiting` | 8 | 站立等待、抬蹄、眨眼、左右观察 |
| `running` | 8 | 工作处理中、思考、疲惫、惊醒、恢复工作 |
| `review` | 8 | 观察结果、换角度检查、思考、确认 |

左右小跑都使用独立图集行，不再靠水平镜像左行；两侧均为 95 ms / 帧、760 ms / 轮。
跳跃在第 180–560 ms 期间叠加升降，峰值额外抬升为 `54 × scale`，靠近窗口顶部时保留 4 px 边距。
可使用 [comparison.html](comparison.html) 同步对照左右对应帧。

另有两行不是普通动作，而是 **16 个观察方向**：`look-row-9`（8 向，0°–157.5°）、
`look-row-10`（8 向，180°–337.5°）。

独立彩蛋素材：**「握草」瞬时关键帧**；以及隐藏彩蛋的**站立到趴下三帧参考**。

> **勘误**：交付包里的 `waiting` 是**站立等待动作**；早期设计文档所述“坐着晃脚”
> **未进入**最终 Pet 图集（行号映射已经 rows-final 审批帧逐帧比对，IoU 1.00，无误）。

## 交互

- 拖动移动：糯籽会随拖动方向左右奔跑，反向拖动即时换向，松手后回到当前工作状态
  （位置存 localStorage）；点击 = 摸头挥手；双击 = 跳跃
- **光标聚焦在输入框时**（Agent 空闲前提下）：糯籽切换为站立抬蹄观察陪你，
  焦点离开输入框（含切换窗口）立即恢复；发送成功会先挥手迎接
- `prefers-reduced-motion` 时关闭散步、抖动和跳跃额外升降
- DSH 窗口内右键糯籽可直接切换显示模式；桌面模式下拖动移动的是原生窗口本身，滚轮缩放，右键打开模式与大小菜单

## 配置（profile `cordis.patch.yml` 中 `nuozi-pet` 条目的 `config`）

| 键 | 默认 | 说明 |
|---|---|---|
| `scale` | `0.55` | 精灵显示比例（atlas 单元 192×208） |
| `dadChance` | `0.15` | 空闲随机彩蛋的每次检查触发概率 |
| `dadCheckIntervalMs` | `30000` | 空闲彩蛋检查间隔（毫秒） |
| `errorHoldMs` | `3200` | 错误事件接收窗口及完整错误反应的时长基准（毫秒） |
| `mode` | `dsh` | `dsh` = DSH 窗口内，`desktop` = 整个桌面；可在插件配置页即时切换 |

## 结构

- `index.js` — 宿主半：监听 Cordis 事件维护工作状态机；注册
  `GET /nuozi-pet/state`（no-store 快照）、`POST /nuozi-pet/mode` 与
  `/nuozi-pet/assets/*`（白名单、ETag、immutable 缓存）；按模式启动/停止桌面载体。
- `client.js` — 客户端半：注册 `shell.overlay` Slot 与 `plugins.row.config`
  配置页，精灵动画（rAF 直写 background-position）、状态机节拍（100ms）、拖拽与彩蛋逻辑；
  每秒轮询宿主快照，并向桌面载体暴露共享图集词表。
- `desktop/` — Electron 桌面载体：透明置顶窗口、逐像素点击穿透、拖动、踱步、缩放和位置记忆。
- `preview.html` — 调用 `client.js` 共享播放器的离线动作预览。
- `comparison.html` — 左右小跑同步对照，支持暂停、逐帧和 0.5× 慢放。
- `source-assets/` — v1.0.9 独立左向小跑素材、生成源图和参考图。
- `docs/` — 素材生成记录、验证数据与接触表。
- `tests/runtime.test.mjs` — Node 回归测试，覆盖共享词表、模式 schema、载体解析与运行时行为。
- `assets/` — `atlas.png`（1536×2288, 8×11）＋ `grass.png`（握草关键帧）＋
  `dad-0..5.png`（空闲彩蛋 6 帧，已底对齐归一化画布）。
- `cordis.patch.yml` — bundle 注册片段：把该 `- insert` 条目并入你 profile 的
  `cordis.patch.yml`（并在 `dsh.profile.bundles` 中启用 `@local/nuozi-pet`）。

## 素材来源

官方交付包（sprite v2）中的 `final/spritesheet-extended-despilled.png` 与
`easter-eggs/` 两张彩蛋参考图（经切帧/降采样归一化）。

## 许可 / License

**Visual assets**（`assets/` 内全部素材，含图集与彩蛋图）— **CC BY-NC-ND 4.0 International**：

> You may share the original, unmodified assets for non-commercial purposes
> with proper attribution.
>
> You may not distribute modified, cropped, recolored, redrawn, rigged,
> animated, or otherwise derivative versions.
>
> Commercial use requires prior written permission.
>
> License: <https://creativecommons.org/licenses/by-nc-nd/4.0/>

**引用要求 / Attribution requirement**：任何形式的引用、转载、演示提及本工程或
其素材，都必须署名作者 **@JP-Shi** 并附作者 GitHub 主页链接
**<https://github.com/JP-Shi>**（即 CC BY-NC-ND 中 “proper attribution” 的最低标准）。

**Source code** — © [@JP-Shi](https://github.com/JP-Shi)（JP-Alan），保留所有权利（All rights reserved）。

**特别许可 / Named exception** 🎓：作者明确允许 **中国科学技术大学 · 词元工坊（USTC TokenWorks）**
将该宠物（素材与代码）作为其产品与服务的内置形象使用并随附分发。本例外仅授予词元工坊，
不适用于其他任何第三方。

完整条款见 [LICENSE](LICENSE)。
