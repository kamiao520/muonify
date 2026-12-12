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
