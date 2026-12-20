; Hooks for the small update installer, not shipped yet. spike.mjs defines KATOR_REQUIRE_COMPONENTS.
!define KATOR_UPDATE_ONLY
!include "${__FILEDIR__}\..\..\..\apps\desktop\src-tauri\nsis\hooks.nsh"

; Opened by hand, the template would offer to uninstall first and remove the tools this installer
; does not carry. Stop before any page is shown.
!define MUI_CUSTOMFUNCTION_GUIINIT KatorRequireUpdateMode
Function KatorRequireUpdateMode
  Push $0
  Push $1
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${If} ${Errors}
    SetErrorLevel 3
    ${GetOptions} $0 "/KATORTEST" $1
    ${If} ${Errors}
      MessageBox MB_ICONINFORMATION "This file only updates Kator from inside the app. To install Kator, download the full installer."
    ${EndIf}
    Quit
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd
