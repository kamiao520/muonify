; ============================================================
; Muonify NSIS installer — 外观与启动优化
; 这个文件会被 electron-builder 放在主脚本之前 include，
; 所以这里的 !define 能影响后面插入的 MUI 页面。
; ============================================================

; 启动时不再对 80MB+ 的安装包做整包 CRC 校验：
; 双击后要等 3-4 秒才有反应，主要就是这步 + 杀软扫描。
; 安装包本身由 electron-builder 生成，文件损坏的概率极低。
CRCCheck off

; 品牌条 + 页面配色（浅色页面配深色左侧图，和主界面同一套气质）
BrandingText "Muonify · Liquid Glass Music"
!define MUI_BGCOLOR "F7F5FF"
!define MUI_TEXTCOLOR "17141F"
!define MUI_INSTFILESPAGE_COLORS "17141F F7F5FF"
!define MUI_ABORTWARNING

; 页眉横幅和欢迎/完成页左侧竖图由 electron-builder 按约定自动拾取：
;   build/installerHeader.bmp   (150×57)
;   build/installerSidebar.bmp  (164×314)
; 这里不要再 !define MUI_HEADERIMAGE / MUI_*_BITMAP，builder 已经用命令行定义过，
; 脚本里重复定义会让 makensis 直接报 “already defined”。

; 欢迎页文案
!define MUI_WELCOMEPAGE_TITLE "安装 Muonify"
!define MUI_WELCOMEPAGE_TEXT "一款为本地音乐库打造的液态玻璃播放器。$\r$\n$\r$\n安装会保留现有音乐库、音源登录与设置；旧版本会被直接覆盖。$\r$\n$\r$\n点击「下一步」选择安装位置。"

; 目录页文案
!define MUI_DIRECTORYPAGE_TEXT_TOP "选择 Muonify 的安装位置。安装到非系统盘可以节省 C 盘空间。"
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "安装到："

; 完成页文案（运行勾选框由 electron-builder 默认提供）
!define MUI_FINISHPAGE_TITLE "Muonify 已安装"
!define MUI_FINISHPAGE_TEXT "点击「完成」启动 Muonify。$\r$\n$\r$\n如果安装前开着旧版本，请先退出再启动，避免旧进程占用文件。"
!define MUI_FINISHPAGE_RUN_TEXT "启动 Muonify"

; 安装进度页：默认只有一条细进度条，信息太少。
; 这里把页眉换成明确的「正在安装 / 正在解压」，安装结束后再显示「安装完成」。
!define MUI_INSTFILESPAGE_PROGRESSBAR "colored smooth"
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "安装完成"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "Muonify 已经装好，点击「完成」启动"
!macro customPageAfterChangeDir
  !define MUI_PAGE_HEADER_TEXT "正在安装 Muonify"
  !define MUI_PAGE_HEADER_SUBTEXT "正在解压文件，请稍候…进度条走完即可完成"
!macroend

; 升级时跳过欢迎页，少点一次
!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend

; 安装目录默认值：Program Files (x86)\Muonify
; electron-builder 通过 INSTALL_REGISTRY_KEY 里的 InstallLocation 决定 $INSTDIR 默认值，
; 所以在 preInit 里把它写死。perMachine=true 时安装器会请求管理员权限。
!macro preInit
  SetRegView 64
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\Program Files (x86)\Muonify"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\Program Files (x86)\Muonify"
  SetRegView 32
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\Program Files (x86)\Muonify"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "C:\Program Files (x86)\Muonify"
  SetRegView lastused
!macroend
