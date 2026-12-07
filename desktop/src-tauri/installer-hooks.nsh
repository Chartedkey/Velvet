; The standard NSIS directory page selects the workspace on a clean install.
; Reinstall and /UPDATE get the registered Core path from Tauri.
!macro NSIS_HOOK_PREINSTALL
  ${GetFileName} "$INSTDIR" $R9
  ${If} $R9 != "Core"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    StrCpy $INSTDIR "$INSTDIR\Core"
    SetOutPath "$INSTDIR"
  ${EndIf}
!macroend
