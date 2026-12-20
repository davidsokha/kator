; Installer hooks for the split layout (docs/split-update-design.md).
; tools/benchmarks/split-update/spike.mjs tests them with a throwaway product.
;
; The install directory can hold user data: source runs use %LOCALAPPDATA%\Kator as their state
; directory, which is also the default install directory. Only ever remove these named folders.
!define KATOR_COMPONENTS "$INSTDIR\kator-components"
!define KATOR_COMPONENTS_PREVIOUS "$INSTDIR\kator-components-previous"
; The version that an in-app update replaced, so Kator can go back to it (src/rollback.rs).
!define KATOR_PREVIOUS "$INSTDIR\kator-previous"
!define KATOR_DISCARDED "$INSTDIR\kator-discarded"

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
    ${If} ${FileExists} "${KATOR_COMPONENTS}\*.*"
      !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_PREVIOUS}"
      ClearErrors
      Rename "${KATOR_COMPONENTS}" "${KATOR_COMPONENTS_PREVIOUS}"
      ${If} ${Errors}
        Rename "${KATOR_PREVIOUS}\runtime" "$INSTDIR\runtime"
        !insertmacro KATOR_FAIL "Kator files are in use. Close Kator and try again."
      ${EndIf}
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
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_COMPONENTS_PREVIOUS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_PREVIOUS}"
    !insertmacro KATOR_REMOVE_DIR "${KATOR_DISCARDED}"
  ${EndIf}
!macroend
