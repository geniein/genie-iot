Unicode true
Name "Flow Device Agent"
OutFile "${OUT}"
RequestExecutionLevel admin
InstallDir "$PROGRAMFILES64\FlowAgent"
SetCompressor /SOLID lzma
Page instfiles
Section
  IfFileExists "$INSTDIR\*" failed
  IfFileExists "$INSTDIR" failed
  SetOutPath "$INSTDIR"
  File /r "${ROOT}\*"
  IfErrors failed
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -File "$INSTDIR\install.ps1"' $0
  IfErrors failed
  IntCmp $0 0 done
failed:
  MessageBox MB_ICONSTOP "Setup failed. Check the installed files and service before retrying."
  SetErrorLevel 1
  Abort
done:
SectionEnd
