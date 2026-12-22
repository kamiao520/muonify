# Muonify

一个桌面音乐播放器。界面和交互参考了 [MuoniumPlayer](https://github.com/zihe114514/MuoniumPlayer-multiversion)。

手机版（Android）在另一个仓库：[muonify-mobile](https://github.com/kamiao520/muonify-mobile)。

## 功能

- 本地音乐库：递归扫描，支持 ID3v2、FLAC、MP4/M4A、Ogg，读取内嵌封面
- 逐字歌词：增强 LRC 与逐字标签，四种排版（填涂、词云、绘光、瀑布）
- 灵动岛：胶囊、卡片、搜索、通知四种形态
- 液态玻璃界面，主题跟着封面取色
- 节奏模式：整曲离线分析节拍，画面按网格出音符，分析失败时退回实时检测
- 一起听：酷狗房间、局域网房间
- 在线音源：内置酷狗、网易云、QQ、汽水、Spotify 五家，支持 LX 脚本格式

## 下载

支持 Windows 10 / 11 64 位，暂不支持 32 位系统。

到 [Releases](https://github.com/kamiao520/muonify/releases) 下载：

- **安装包**：`Muonify-Setup-<版本>-x64.exe`

安装包没有代码签名，SmartScreen 会提示“未知发布者”。这是未签名程序的正常提示，点“更多信息 → 仍要运行”即可。

本项目只在 GitHub Releases 发布。其他渠道的收费版、去广告版都不是本项目，欢迎举报。

## 音源

五家音源随包自带，首次启动自动装到 `%APPDATA%\Muonify\sources`，不需要 Node，也不需要跑脚本。

想加自己的音源，把 `.js` 或 `.native.cjs` 丢进那个目录，重开应用。格式说明和示例见 [`examples/sources`](examples/sources)。

## 从源码构建

```bash
npm install
npm start                 # 开发模式
bash build-portable.sh    # 绿色版
bash build-installer.sh   # 安装包，需要 Node
```

## 测试

```bash
node test/logic.test.js
```

## 使用约定

本项目基于 Apache License 2.0 发布，下面几条是对它的补充。

1. 个人学习、修改、非商业分享都可以，二次分发请保留出处。
2. 不要用于商业用途，也不要转售、打包进收费产品。
3. 本项目没有授权任何人以 Muonify 名义收费分发。
4. 歌曲、歌词、封面版权归各平台，本地缓存只用于播放加速。
5. 本项目按“现状”提供，不附带任何担保。

## 致谢

- [MuoniumPlayer](https://github.com/zihe114514/MuoniumPlayer-multiversion)：设计参考，Apache-2.0
- KuGouMusicApi、qq-music-api、qishui-music-api：音源依赖

## 许可

Apache License 2.0，全文见 [LICENSE](LICENSE)。

Minecraft 是 Mojang AB 的商标，各音乐平台的名称和商标归各自权利人。
