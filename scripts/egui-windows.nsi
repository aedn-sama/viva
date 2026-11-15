Unicode true
Name "viewMosch egui"
OutFile "${OUTPUT_DIR}/viewMosch-egui_0.2.0_x64-setup.exe"
InstallDir "$LOCALAPPDATA\viewMosch-egui"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Icon "${PROJECT_ROOT}/src-tauri/icons/icon.ico"
UninstallIcon "${PROJECT_ROOT}/src-tauri/icons/icon.ico"

!include "MUI2.nsh"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Application"
    SetOutPath "$INSTDIR"
    File "${PROJECT_ROOT}/native/target/x86_64-pc-windows-msvc/release/view-mosch-egui.exe"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateShortcut "$SMPROGRAMS\viewMosch egui.lnk" "$INSTDIR\view-mosch-egui.exe"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\viewMosch-egui" "DisplayName" "viewMosch egui"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\viewMosch-egui" "DisplayVersion" "0.2.0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\viewMosch-egui" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\viewMosch-egui" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
SectionEnd

Section "Uninstall"
    Delete "$SMPROGRAMS\viewMosch egui.lnk"
    Delete "$INSTDIR\view-mosch-egui.exe"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\viewMosch-egui"
SectionEnd
