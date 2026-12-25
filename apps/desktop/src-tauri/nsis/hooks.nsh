; Installer hooks for the split layout (docs/split-update-design.md).
; tools/benchmarks/split-update/spike.mjs tests them with a throwaway product.
;
; The install directory can hold user data: source runs use %LOCALAPPDATA%\Kator as their state
; directory, which is also the default install directory. Only ever remove these named folders.
!define KATOR_COMPONENTS "$INSTDIR\kator-components"
!define KATOR_COMPONENTS_PREVIOUS "$INSTDIR\kator-components-previous"
!define KATOR_COMPONENTS_NEW "$INSTDIR\kator-components-new"
; The version that an in-app update replaced, so Kator can go back to it (src/rollback.rs).
!define KATOR_PREVIOUS "$INSTDIR\kator-previous"
!define KATOR_DISCARDED "$INSTDIR\kator-discarded"

; The full installer carries the tools as the archives that updates download, already compressed
; (scripts/pack-tools.mjs). tauri.installer.conf.json turns off Tauri's solid compression, which
; would compress them again for minutes. Other files are compressed one by one.
!ifndef KATOR_UPDATE_ONLY
  SetCompress auto
  !ifndef KATOR_TOOL_ARCHIVES
    !define KATOR_TOOL_ARCHIVES "${TAURIDIR}\..\..\..\build\desktop\kator-tools"
  !endif
!endif

; NSIS `RMDir /r` deletes the contents of linked folders. `rd` removes only the link.
!macro KATOR_REMOVE_DIR directory
  nsExec::Exec '"$SYSDIR\cmd.exe" /d /c rd /s /q "${directory}"'
  Pop $0
!macroend

!macro KATOR_FAIL message
  SetErrorLevel 3
  MessageBox MB_ICONSTOP "${message}" /SD IDOK
  Abort "${message}"
!macroend

; Unpacks and checks the tools next to the installed ones, which stay in place until it is done.
!macro KATOR_UNPACK_TOOLS
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\kator-tools"
  SetCompress off
  File "${KATOR_TOOL_ARCHIVES}\*.pack.zst"
  SetCompress auto
  SetOutPath "$PLUGINSDIR"
  File "/oname=kator-unpack.exe" "${MAINBINARYSRCPATH}"
  !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_NEW}"
  nsExec::Exec '"$PLUGINSDIR\kator-unpack.exe" --install-tools "$PLUGINSDIR\kator-tools" "${KATOR_COMPONENTS_NEW}"'
  Pop $0
  SetOutPath "$INSTDIR"
  RMDir /r "$PLUGINSDIR\kator-tools"
  ${If} $0 != 0
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_NEW}"
    !insertmacro KATOR_FAIL "Could not unpack Kator's tools. Check free disk space and try again."
  ${EndIf}
!macroend

; A checkbox on the last page puts the `kator` command (runtime/bin) on the user's PATH. The app does
; the edit, because NSIS cuts off long values. Updates and silent installs leave PATH as it is.
!ifndef KATOR_UPDATE_ONLY
  !include nsDialogs.nsh
  Var KatorCommandCheckbox

  !macro NSIS_HOOK_PREFINISHPAGE
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW KatorFinishShow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE KatorFinishLeave
  !macroend

  ; Below the template's own checkboxes, which are at 90u and 110u.
  Function KatorFinishShow
    ${NSD_CreateCheckbox} 120u 130u 195u 10u "Add the &kator command to terminals"
    Pop $KatorCommandCheckbox
    SetCtlColors $KatorCommandCheckbox "000000" "FFFFFF"
    ${NSD_Check} $KatorCommandCheckbox
  FunctionEnd

  Function KatorFinishLeave
    Push $0
    ${NSD_GetState} $KatorCommandCheckbox $0
    ${If} $0 = ${BST_CHECKED}
      nsExec::Exec '"$INSTDIR\kator-desktop.exe" --command-path add'
    ${Else}
      nsExec::Exec '"$INSTDIR\kator-desktop.exe" --command-path remove'
    ${EndIf}
    Pop $0
    ${If} $0 != 0
      MessageBox MB_ICONINFORMATION "Kator is installed, but its terminal command could not be changed."
    ${EndIf}
    Pop $0
  FunctionEnd
!endif

!macro NSIS_HOOK_PREINSTALL
  !ifdef KATOR_UPDATE_ONLY
    !insertmacro KATOR_REQUIRE_COMPONENTS
  !else
    !insertmacro KATOR_UNPACK_TOOLS
  !endif
  ; Close the app before touching its files. The template only checks after this hook.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  ; Renaming is all or nothing, so a locked file leaves the installed version as it was.
  ${If} ${FileExists} "$INSTDIR\runtime\runtime-manifest.json"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
    CreateDirectory "${KATOR_PREVIOUS}"
    ClearErrors
    !ifdef KATOR_UPDATE_ONLY
      CopyFiles /SILENT "$INSTDIR\${MAINBINARYNAME}.exe" "${KATOR_PREVIOUS}"
      CopyFiles /SILENT "$INSTDIR\uninstall.exe" "${KATOR_PREVIOUS}"
    !endif
    ${If} ${Errors}
      !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
      !insertmacro KATOR_FAIL "Could not keep a copy of this version. Check free disk space and try again."
    ${EndIf}
    Rename "$INSTDIR\runtime" "${KATOR_PREVIOUS}\runtime"
    ${If} ${Errors}
      !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
      !insertmacro KATOR_FAIL "Kator files are in use. Close Kator and try again."
    ${EndIf}
  ${EndIf}
  ; The full installer brings every component, so older ones go too.
  !ifndef KATOR_UPDATE_ONLY
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_PREVIOUS}"
    ClearErrors
    ${If} ${FileExists} "${KATOR_COMPONENTS}\*.*"
      Rename "${KATOR_COMPONENTS}" "${KATOR_COMPONENTS_PREVIOUS}"
    ${EndIf}
    ; Reading the error flag clears it.
    ${If} ${Errors}
      SetErrors
    ${Else}
      Rename "${KATOR_COMPONENTS_NEW}" "${KATOR_COMPONENTS}"
    ${EndIf}
    ${If} ${Errors}
      ${IfNot} ${FileExists} "${KATOR_COMPONENTS}\*.*"
        Rename "${KATOR_COMPONENTS_PREVIOUS}" "${KATOR_COMPONENTS}"
      ${EndIf}
      Rename "${KATOR_PREVIOUS}\runtime" "$INSTDIR\runtime"
      !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_NEW}"
      !insertmacro KATOR_FAIL "Kator files are in use. Close Kator and try again."
    ${EndIf}
  !endif
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro KATOR_REMOVE_DIR "${KATOR_DISCARDED}"
  ; The full installer replaces the tools, so there is no complete version to go back to.
  !ifndef KATOR_UPDATE_ONLY
    !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_PREVIOUS}"
  !endif
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$INSTDIR\kator-desktop.exe" --command-path remove'
    Pop $0
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_PREVIOUS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_NEW}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_DISCARDED}"
  ${EndIf}
!macroend
