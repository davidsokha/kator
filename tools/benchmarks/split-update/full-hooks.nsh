; Spike hooks for docs/split-update-design.md. Not used by the production installer.
;
; The install directory can hold user data: source runs use %LOCALAPPDATA%\Kator as their state
; directory, which is also the default install directory. Only ever remove these named folders.
!define KATOR_COMPONENTS "$INSTDIR\kator-components"
!define KATOR_PREVIOUS "$INSTDIR\runtime-previous"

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

!macro NSIS_HOOK_PREINSTALL
  !ifdef KATOR_UPDATE_ONLY
    !insertmacro KATOR_REQUIRE_COMPONENTS
  !endif
  ; Close the app before touching its files. The template only checks after this hook.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  ; Renaming is all or nothing, so a locked file leaves the installed version as it was.
  ${If} ${FileExists} "$INSTDIR\runtime\runtime-manifest.json"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
    ClearErrors
    Rename "$INSTDIR\runtime" "${KATOR_PREVIOUS}"
    ${If} ${Errors}
      !insertmacro KATOR_FAIL "Kator files are in use. Close Kator and try again."
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
  ${EndIf}
!macroend
