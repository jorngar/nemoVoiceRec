; Chromium's GPU process runs in an AppContainer sandbox that must be able to read the app's
; files. A per-user install (AppData\Local\Programs) doesn't grant that, and on some PCs Voices
; then shows a white window and closes ("GPU process isn't usable"). Grant read and execute
; to app containers (S-1-15-2-1) and restricted app containers (S-1-15-2-2).
!macro customInstall
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-1:(OI)(CI)(RX)" /grant "*S-1-15-2-2:(OI)(CI)(RX)" /T /C /Q'
  Pop $0
!macroend
