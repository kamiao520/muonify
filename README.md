# Muonium Desktop

把 MuoniumPlayer 里最值得留下的那部分搬到桌面：液态玻璃界面、逐字歌词、灵动岛、封面取色主题，以及一个能真正日常使用的本地音乐库。

> 这不是 Minecraft mod 的 1:1 移植。原项目是自绘渲染引擎 + 10 个平台音源 + 3D 世界歌词 + ViPER 音效 + HRTF 的工业级工程（2300+ 个类），完整复刻不现实。这里保留的是**使用体验**：界面质感、歌词呈现、播放流。

---

## 直接运行

```
release/Muonium-win32-x64/Muonium.exe
```

绿色版，免安装。双击即用，首次启动会引导你添加音乐文件夹。

想播在线歌曲，再运行同目录下的 **`安装酷狗音源.bat`**（需要 Node.js）。它会装好第三方库并把适配器放进音源目录，之后在搜索框搜歌即可。

想从源码跑：

```bash
npm install
npm start          # 开发模式
npm run dist-web   # 或直接用浏览器打开 src/index.html
```

重新打包绿色版：

```bash
bash build-portable.sh
```

---

## 已实现

| 模块 | 说明 |
|---|---|
| 本地音乐库 | 递归扫描文件夹，读 ID3v2.2/2.3/2.4、FLAC Vorbis Comment、MP4/M4A ilst、Ogg；提取内嵌封面 |
| 逐字歌词 | 增强 LRC（`<mm:ss.xx>` 逐字标签）、整行 LRC、翻译副行配对、offset 校正 |
| 四套歌词排版 | 经典逐字（填涂 + 发光）、词云（大小错落）、绘光（glyph 上浮 + 光晕）、瀑布（左侧标线） |
| 灵动岛 | 收起胶囊 / 展开小卡 / 搜索 / 通知四种形态。**点击展开并保持**，点外部或 Esc 收起；切歌自动浮现 3.4 秒后自动收回；Ctrl+F 唤出搜索 |
| 液态玻璃 | 多层半透明 + 镜面边缘 + 噪点纹理；15 套主题位已留好，当前由封面取色驱动 |
| 封面取色 | 色相分桶投票提取主色，整界面渐变、光斑、按钮全部跟随当前歌曲 |
| 播放引擎 | Web Audio + 淡入淡出、播放模式（顺序/列表循环/单曲/随机）、队列、播放记忆、媒体键与 SMTC |
| 一起听 | 两种房间：酷狗房间（房间开在酷狗，跨网络，需账号实名才能建房）与局域网房间（主进程内置 WebSocket，人数不限）。房主广播时钟，客人自动校正漂移 |
| 音源插件 | 两种通道：`.js` 走 vm 沙箱（兼容 LX 脚本格式）；`.native.cjs` 走真 Node 模块，可 require 第三方库。远程流经本地代理以保持 Web Audio 同源 |
| 音源面板 | 五家一排：酷狗 / 网易云 / QQ音乐 / 汽水 / Spotify。图标按各家图形（耳机·云·音符·气泡·声波）画在品牌色圆底上，选中的圆会展开成胶囊——沿用灵动岛那套伸缩语感，不做左右两栏。已登录显示昵称与会员，未登录直接出二维码，插件实现 `login:{start,poll,cancel,logout,status}` 就能扫；没装的标「未安装」并给安装步骤，不画假二维码。可设「首选音源」只搜一家，或切回全部并行 |
| 酷狗音源 | 随包附适配器 + 一键安装脚本。搜索/取流/逐字歌词全通，面板内扫码登录，VIP 歌曲按平台限制拒绝并标角标 |
| 音质标签 | 播放条角标显示**实测**码率（`128K` / `320K` / `无损`）。平台静默降档时标签跟着变，不虚标请求档位。本地 flac/wav/ape 显示「无损」 |
| 歌词页信息卡 | 歌名 + 歌手，下方是**带标签**的列表：专辑 · 作词 · 作曲 · 编曲 · 音质 · 音源 · 语言；缺的项自动省略，不会出现空标签 |
| 翻译副行 | 酷狗官方双语：解析 KRC 头部 `[language:]` 里的 base64 JSON，按行对齐成同时间戳副行。插件返回 `{ lyric, tlyric }` 时宿主也会按 120ms 容差合并 |
| 远程播放 | 切到哪首才取哪首的流（随机/下一首都能播）；取流或解码失败自动跳下一首，连续 5 首失败才停；随机模式会避开本次已失败的曲目 |
| 单实例 | 重复启动 exe 不再开第二个窗口，只把已有窗口唤起并置前（实测第二次启动 ~305ms 内静默退出） |

## 没有做 / 降级了

- **不把平台接口作为依赖内置**：网易云/QQ/酷狗/汽水/Apple Music 都没有对外开放的音乐播放 API，社区方案基于逆向协议与签名算法。本软件不打包这些库、不分发取流代码——但提供了原生插件通道，你自己装库、自己放脚本。区别在于：责任和来源都在你这边。酷狗是个现成适配器（见下）。
- **加密下载文件**：网易云 `.ncm`、酷狗 `.kgm/.kgma` 等是平台 DRM 封装，不做解密。官方客户端下载的明文 mp3/flac 可以直接拖进本地库播放。
- **3D 世界歌词**：歌词字形画进 Minecraft 世界，脱离游戏渲染管线就没有这个场景，未实现。
- **ViPER 蝰蛇音效 / HRTF 空间音频 / Automix 鼓点切歌**：需要独立 DSP 与节拍分析，未实现。
- **酷狗翻译在 KRC 头部，不在候选列表里**：`search_lyric` 的 `transuid`/`transname` 恒为 0，看着像没有翻译；实际译文藏在 KRC 的 `[language:BASE64]` 标签里——base64 解出 JSON，`content[].lyricContent` 与正文计时行**按索引一一对应**。我已解析并合成为同时间戳副行（实测《Big Big World》51 组），原文没有译文的行是 `[" "]`，会被跳过。
- **制作信息不丢，只是换了位置**：KRC 开头/结尾的「作词：黄家驹」「Lyrics by：…」原本会混进歌词一起滚动。现在解析成结构化 `credits`（英文角色自动归一成中文：Lyrics by→作词、Composed by→作曲、Arranged by→编曲），在歌词页信息列表里单独成行。只有「歌手 - 歌名」这种标题行会真正丢弃，因为它和信息列表重复。

---

## 音源插件

左下角「音源插件」会打开脚本目录（`%APPDATA%/Muonium/sources/`），丢一个 `.js` 进去就能用。同时支持两种写法：

**Muonium 原生格式**

```js
module.exports = {
  name: '我的音源',
  async search(keyword, page) {
    return { list: [{ id, title, artist, album, duration, cover }] };
  },
  async getUrl(song) {
    return 'https://…/audio.mp3';
  },
  async getLyric(song) {          // 可选，支持逐字 LRC
    return '[00:01.00]<00:01.00>逐<00:01.40>字';
  },
};
```

**LX Music 脚本格式**（直接兼容，不用改写）

```js
const { EVENT_NAMES, request, utils } = lx;

module.exports = {
  name: 'LX 源',
  async search(keyword, page) { return { list: [...] } },
  async musicUrl({ musicInfo, quality }) { return { type, url } },
  async lyric({ musicInfo }) { return { lyric, lxlyric } },   // lxlyric 会被当成逐字歌词
};
```

沙箱里提供了 `lx.request`、`lx.utils.crypto`（md5/sha1/sha256/aes/rsa）、`lx.utils.buffer`、`lx.env`，以及 `request` / `fetchJson` 两个通用助手。超时 12s，响应上限 6MB。

字段自动映射：`songmid→id`、`singer→artist`、`albumName→album`、`interval "03:20"→200s`、`img→封面`、`musicUrl→getUrl`、`lxlyric→逐字歌词`。

> 脚本以你的身份访问网络，且**由你自己提供**——本软件不内置任何平台接口、不包含任何取流密钥。只运行你信任的脚本。

完整模板见 `examples/source-template.js`。

### 原生模式（`.native.cjs`）

上面两种都跑在 vm 沙箱里，**不能 `require` npm 包**。需要接第三方逆向库时，把文件命名成 `xxx.native.cjs`：

| | `.js`（沙箱） | `.native.cjs`（原生） |
|---|---|---|
| 运行方式 | `vm.runInContext`，4 秒内必须结束 | 真正的 Node 模块 |
| 能用 `require` | ❌ 只有 `lx.request` 等助手 | ✅ 任意包 |
| 能读写文件 / 起进程 | ❌ | ✅ |
| 权限边界 | 收窄到 HTTP + 加密工具 | 等同主进程 |

**`require` 的解析路径**：插件在 `%APPDATA%/Muonium/sources/`，Node 会从这里向上找 `node_modules`，所以把库装在 `sources/node_modules` 里即可，插件里直接 `require('包名')`。

> 原生脚本拥有完整权限，能力边界只取决于你放了什么进去。文件名后缀就是你的明确授权——别放来源不明的脚本。

### 已适配：酷狗

`examples/sources/kugou.native.cjs` 接的是 [KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)（不在 npm 上，只能从 GitHub 装）。

一键安装：双击发行包里的 **`安装酷狗音源.bat`**，它会装库并把脚本放进音源目录（需要 Node.js）。

手装也行：

```bash
cd "%APPDATA%\Muonium\sources"
npm init -y
npm install https://github.com/MakcRe/KuGouMusicApi/archive/refs/tags/v1.6.0.tar.gz
copy <发行包>\kugou.native.cjs .
```

装完打开 Muonium，侧栏「音乐库」→ 搜索框输入歌名 → 结果在「在线音源」分区。

**能播什么**：不登录就能搜全部结果、播免费歌曲（128k/320k）。带 `VIP` 角标的需要酷狗会员，点了会提示取不到流——不是 bug，是平台侧限制。

**扫码登录**走应用内的音源面板（侧栏「音源」卡片、在线歌单右上角，或音乐库搜索页）：点开就是二维码，手机扫码确认即可。登录态只写本机文件，Muonium 不留副本。发行包里的 `登录酷狗.bat` 仍然可用，但已经不是必需。

**取流为什么要设备指纹**：酷狗的 `/v5/url` 会校验 `dfid`/`mid`/`webgl`，缺失直接回 `502` + `ssa-code`。适配器首次运行会生成一组随机设备身份存在 `.kugou-device.json`，之后固定复用（GUID 频繁变更会被判异常）。

**歌词**：拿 KRC 逐字格式，转成增强 LRC（`[mm:ss.xx]<mm:ss.xx>字`）。搜歌词必须带 `man=yes`，否则接口一律回 404。

### 登录你的账号（听自己的歌单）

打开**音源面板**（侧栏底部「音源」卡片 / 在线歌单右上角 / 搜索页），酷狗那一行点「登录」，二维码直接出现在右侧，手机酷狗扫码 → 手机上点确认。面板里还能看到昵称、会员状态，点「退出登录」就是删掉本机登录文件。

成功后 token 写入：

```
%APPDATA%\Muonium\sources\.kugou-session.json
```

只在本机，不上传；删掉这个文件就是退出登录。命令行版本 `登录酷狗.bat` 依然保留，适合没开图形界面时用。

登录后侧栏「在线歌单」会列出你账号下的歌单，「我喜欢」排第一个，点进去直接播。列表分页，底部「加载更多」。

**登录之后的变化**（实测）：

| | 未登录 | 登录后 |
|---|---|---|
| 搜索 | 全部结果 | 全部结果 |
| 免费歌 | 128k | 320k / 无损 |
| VIP 歌 | 取不到流（标 VIP 角标） | **能播**，最高拿到 710kbps |
| 账号歌单 | 不可用 | 可用，含「我喜欢」 |

### 一个踩过的坑：appid 必须一致

库里有三套 appid：`1005`（Android）、`3116`（概念版 lite）、`1001`（扫码登录写死的）。

`process.env.platform = 'lite'` 会让库选 `3116`，但登录拿到的是 `1001` 的 token —— 于是 `user_detail` 报 `20018`、`user_playlist` 报 `20017`，歌单一首读不出来。

**结论：不要设 `platform=lite`。** Android 通道（`1005`）既能读账号数据，也能取流（含 VIP 无损），一套通道全通。

另外两个坑：

- `playlist_track_all` 只认 `global_collection_id`（`collection_3_<userid>_<listid>_0`），传数字 `listid` 回 `20010`
- 歌单曲目没有独立歌手字段，`name` 是「歌手 - 歌名」连在一起，要按第一个 ` - ` 拆开

---

## 键盘

| 键 | 作用 |
|---|---|
| `Space` | 播放 / 暂停 |
| `←` / `→` | 后退 / 前进 5 秒 |
| `Ctrl+←` / `Ctrl+→` | 上一首 / 下一首 |
| `↑` / `↓` | 音量 |
| `L` | 歌词页 |
| `M` | 静音 |
| `Ctrl+F` | 搜索（从灵动岛长出） |
| `Esc` | 关闭当前层 |

---

## 结构

```
electron/
  main.js           主进程：窗口、media:// 协议（支持 Range）、扫描、一起听、音源宿主
  preload.js        contextBridge 白名单
  party-server.js   手写 RFC6455 WebSocket 房间服务
  kugou-party.js    酷狗一起听：Android 签名直连 rmservice / genting 接口
  source-host.js    vm 沙箱 + 受限 HTTP + 远程流代理
src/
  index.html        单页结构 + 图标 sprite
  css/              tokens / glass / app / island / lyrics
  js/
    tags.js         ID3v2 · FLAC · MP4 · Ogg 二进制解析
    lyric-parser.js LRC / 增强逐字 / 翻译 / offset
    lyrics-view.js  逐字填涂渲染 + 四套排版
    theme.js        封面取色
    player.js       Web Audio 播放引擎
    island.js       灵动岛状态机
    library.js      扫描、元数据、检索
    views.js        页面渲染
    source.js       音源插件桥接
    party.js        一起听
test/logic.test.js  47 项解析器测试（node test/logic.test.js）
```

---

## 开发说明

这个项目的代码基本是 AI 写的喵。我负责提需求、定设计、跑测试。

AI 写出来的东西会有一些我自己也没注意到的问题。遇到崩溃、界面错位、放歌失败，开 Issue 贴日志就行。

## 使用约定

本项目基于 Apache License 2.0 发布。下面几条是对它的补充，有冲突的地方以这里为准。

1. 个人学习、研究、修改、非商业分享都可以。二次分发请保留出处链接。
2. 不要用于商业用途，也别转售、代购，或者打包进收费产品里。
3. 本项目没有授权任何人以 Muonify 的名义收费分发。你在别的渠道花钱买到的版本，跟作者无关。
4. 音频、歌词、封面都来自第三方平台，版权归各自的权利人。本地缓存只为播放加速，不做别的用途。

## 法律与免责声明

这是个非官方项目，跟 MuoniumPlayer 团队没有关系。

软件里出现的歌曲、歌词、封面都来自第三方平台，版权归各自的权利人。音频由各平台提供，本地只做播放缓存。

有条件还是去官方平台听正版。

本项目按“现状”提供，不附带任何担保。

另外，Windows 安装包没有代码签名证书，SmartScreen 可能提示“未知发布者”。这是未签名程序的正常提示。

## 下载渠道

本项目只在 GitHub Releases 发布。

其他渠道看到的收费版、加速版、去广告版，都不是本项目做的，欢迎举报。

## 致谢

- [MuoniumPlayer](https://github.com/zihe114514/MuoniumPlayer-multiversion)：设计参考来源，Apache-2.0 许可。MuoniumPlayer 很好用喵
- KuGouMusicApi、qq-music-api、qishui-music-api：音源实现依赖的开源项目。

## 许可

代码 Apache-2.0，全文见仓库根目录的 [LICENSE](LICENSE)。

内置示例曲目为正弦波合成音，无第三方版权。

Minecraft 是 Mojang AB 的商标。各音乐平台的名称和商标，归各自的权利人。
