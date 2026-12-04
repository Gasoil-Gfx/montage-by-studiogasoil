!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ; When Montage is already installed, keep its existing per-user or per-machine
    ; scope automatically so upgrades/reinstalls replace in-place cleanly instead of
    ; asking again or creating duplicate installations side-by-side.
    ${if} $hasPerUserInstallation == "1"
    ${andIf} $hasPerMachineInstallation == "0"
      StrCpy $isForceCurrentInstall "1"
    ${elseif} $hasPerMachineInstallation == "1"
    ${andIf} $hasPerUserInstallation == "0"
      StrCpy $isForceMachineInstall "1"
    ${endif}
  !endif
!macroend
