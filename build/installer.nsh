; Own steps of the Windows installer. electron-builder picks this file up by its name.
;
; After SUBGRID has closed, Windows clears its processes away at a low priority. On a busy computer that takes
; minutes. The files stay in use for as long, but the installer no longer sees a running program, so replacing
; the old version failed with "Failed to uninstall old application files". The steps here give the closing
; processes a high priority, which ends them within a second or two, and wait until the files are free. They ask
; Windows directly, because every start of PowerShell or tasklist takes many seconds on such a computer.

!include "LogicLib.nsh"

; How long SUBGRID may take to save its settings and close before it is stopped.
!ifndef CLOSING_SECONDS
  !define CLOSING_SECONDS 10
!endif
!ifndef OLD_PROGRAM_WAIT_SECONDS
  !ifdef BUILD_UNINSTALLER
    !define OLD_PROGRAM_WAIT_SECONDS 60
  !else
    !define OLD_PROGRAM_WAIT_SECONDS 600
  !endif
!endif

!define ERROR_SHARING_VIOLATION 32
!define TH32CS_SNAPPROCESS 2
; The size of PROCESSENTRY32W in a 32-bit program, which the installer is.
!define PROCESS_ENTRY_BYTES 556
; PROCESS_TERMINATE, PROCESS_SET_INFORMATION and PROCESS_QUERY_LIMITED_INFORMATION
!define PROCESS_RIGHTS 0x1201
!define STILL_ACTIVE 259
!define NORMAL_PRIORITY_CLASS 0x20
!define ABOVE_NORMAL_PRIORITY_CLASS 0x8000
!define HIGH_PRIORITY_CLASS 0x80
!define GENERIC_READ_WRITE 0xC0000000
!define DELETE_ACCESS 0x00010000
!define SHARE_WITH_ALL 7
!define OPEN_EXISTING 3
!define WM_CLOSE_MESSAGE 0x10

Var oldProgramsRunning
; What a visit does: "look", "hurry" the ones that are closing, or "stop" them.
Var visit
Var oldFileInUse

; NSIS keeps the functions of an uninstaller apart by the prefix "un.".
!macro oldProgramFunctions UN
  ; Counts the running SUBGRID processes of this folder and hurries them and the ended ones along. A SUBGRID that
  ; runs in another folder, such as the portable one, is left alone.
  Function ${UN}visitOldPrograms
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    StrCpy $oldProgramsRunning 0
    System::Call 'kernel32::CreateToolhelp32Snapshot(i ${TH32CS_SNAPPROCESS}, i 0) p .r0'
    ${If} $0 != -1
      System::Alloc 1024
      Pop $1
      System::Call '*$1(i ${PROCESS_ENTRY_BYTES})'
      System::Call 'kernel32::Process32FirstW(p r0, p r1) i .r2'
      ${DoWhile} $2 != 0
        System::Call '*$1(i, i, i .r3, p, i, i, i, i, i, &w260 .r4)'
        ${If} $4 == "${APP_EXECUTABLE_FILENAME}"
          System::Call 'kernel32::OpenProcess(i ${PROCESS_RIGHTS}, i 0, i r3) p .r5'
          ${If} $5 != 0
            System::Call 'kernel32::GetExitCodeProcess(p r5, *i .r4)'
            ${If} $4 != ${STILL_ACTIVE}
              ; Windows lowers the last thread of an ending process itself. Only a change of class lifts it again.
              System::Call 'kernel32::SetPriorityClass(p r5, i ${NORMAL_PRIORITY_CLASS})'
              System::Call 'kernel32::SetPriorityClass(p r5, i ${HIGH_PRIORITY_CLASS})'
            ${Else}
              StrCpy $6 ""
              StrCpy $7 ${NSIS_MAX_STRLEN}
              System::Call 'kernel32::QueryFullProcessImageNameW(p r5, i 0, w .r6, *i r7r7)'
              StrLen $7 "$INSTDIR\"
              StrCpy $6 $6 $7
              ${If} $6 == "$INSTDIR\"
                IntOp $oldProgramsRunning $oldProgramsRunning + 1
                ${If} $visit != "look"
                  System::Call 'kernel32::SetPriorityClass(p r5, i ${HIGH_PRIORITY_CLASS})'
                ${EndIf}
                ${If} $visit == "stop"
                  System::Call 'kernel32::TerminateProcess(p r5, i 1)'
                ${EndIf}
              ${EndIf}
            ${EndIf}
            System::Call 'kernel32::CloseHandle(p r5)'
          ${EndIf}
        ${EndIf}
        System::Call 'kernel32::Process32NextW(p r0, p r1) i .r2'
      ${Loop}
      System::Free $1
      System::Call 'kernel32::CloseHandle(p r0)'
    ${EndIf}
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Asks every window of the running SUBGRID to close, as its close button does.
  Function ${UN}askToClose
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    StrCpy $0 0
    ${Do}
      FindWindow $0 "Chrome_WidgetWin_1" "" 0 $0
      ${If} $0 = 0
        ${ExitDo}
      ${EndIf}
      System::Call 'user32::IsWindowVisible(p r0) i .r1'
      System::Call 'user32::GetWindowThreadProcessId(p r0, *i .r2)'
      System::Call 'kernel32::OpenProcess(i ${PROCESS_RIGHTS}, i 0, i r2) p .r3'
      ${If} $3 != 0
        StrCpy $4 ""
        StrCpy $2 ${NSIS_MAX_STRLEN}
        System::Call 'kernel32::QueryFullProcessImageNameW(p r3, i 0, w .r4, *i r2r2)'
        System::Call 'kernel32::CloseHandle(p r3)'
        ${If} $1 != 0
        ${AndIf} $4 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
          System::Call 'user32::PostMessageW(p r0, i ${WM_CLOSE_MESSAGE}, p 0, p 0)'
        ${EndIf}
      ${EndIf}
    ${Loop}
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Windows refuses these ways of opening a file until the last process that uses it is gone. Any other refusal, a
  ; missing file or missing rights, does not get better by waiting.
  Function ${UN}checkOldFiles
    Push $0
    Push $1
    StrCpy $oldFileInUse 0
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i ${GENERIC_READ_WRITE}, i ${SHARE_WITH_ALL}, p 0, i ${OPEN_EXISTING}, i 0, p 0) p .r0 ?e'
    Pop $1
    ${If} $0 != -1
      System::Call 'kernel32::CloseHandle(p r0)'
    ${ElseIf} $1 == ${ERROR_SHARING_VIOLATION}
      StrCpy $oldFileInUse 1
    ${EndIf}
    ; The uninstaller moves this one away, which needs the right to delete it.
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\resources\app.asar", i ${DELETE_ACCESS}, i ${SHARE_WITH_ALL}, p 0, i ${OPEN_EXISTING}, i 0, p 0) p .r0 ?e'
    Pop $1
    ${If} $0 != -1
      System::Call 'kernel32::CloseHandle(p r0)'
    ${ElseIf} $1 == ${ERROR_SHARING_VIOLATION}
      StrCpy $oldFileInUse 1
    ${EndIf}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd

  Function ${UN}waitForOldProgram
    Push $0
    Push $1
    StrCpy $visit "hurry"
    ; Somebody is waiting for this, also when other programs keep the processor busy.
    System::Call 'kernel32::GetCurrentProcess() p .r0'
    System::Call 'kernel32::SetPriorityClass(p r0, i ${ABOVE_NORMAL_PRIORITY_CLASS})'
    System::Call 'kernel32::GetTickCount() i .r0'
    ${Do}
      ; A running program always holds its own file, so free files also mean that nothing runs any more.
      Call ${UN}checkOldFiles
      ${If} $oldFileInUse == 0
        ${ExitDo}
      ${EndIf}
      Call ${UN}visitOldPrograms
      System::Call 'kernel32::GetTickCount() i .r1'
      IntOp $1 $1 - $0
      IntOp $1 $1 / 1000
      ${If} $1 >= ${OLD_PROGRAM_WAIT_SECONDS}
        ${ExitDo}
      ${EndIf}
      ${If} $1 >= ${CLOSING_SECONDS}
        StrCpy $visit "stop"
      ${EndIf}
      Sleep 500
    ${Loop}
    Pop $1
    Pop $0
  FunctionEnd
!macroend

!macro customHeader
  !ifdef BUILD_UNINSTALLER
    !insertmacro oldProgramFunctions "un."
  !else
    !insertmacro oldProgramFunctions ""

    ; An update from inside SUBGRID runs without the installer's window. Without a sign of life it looks as if
    ; SUBGRID had just closed.
    Function showUpdateNote
      ${If} ${Silent}
      ${AndIf} ${isUpdated}
        ; 76 is the upper line of the small window. Each line holds about 30 letters.
        Banner::show /set 76 "Updating ${PRODUCT_NAME}..." "It opens again by itself."
      ${EndIf}
    FunctionEnd

    Function hideUpdateNote
      ${If} ${Silent}
      ${AndIf} ${isUpdated}
        Banner::destroy
      ${EndIf}
    FunctionEnd
  !endif
!macroend

!macro closeOldProgram UN
  StrCpy $visit "look"
  Call ${UN}visitOldPrograms
  ${If} $oldProgramsRunning > 0
    ${IfNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK closeIt
      Quit
      closeIt:
    ${EndIf}
    DetailPrint "$(appClosing)"
    Call ${UN}askToClose
  ${EndIf}
  Call ${UN}waitForOldProgram
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    !insertmacro closeOldProgram "un."
  !else
    Call showUpdateNote
    !insertmacro closeOldProgram ""
  !endif
!macroend

; Runs after the attempt to remove the old version. $R0 is 0 when that worked.
!macro customUnInstallCheck
  checkRemoval:
  ${If} ${Errors}
    DetailPrint "The old version has no working uninstaller. Installing over it."
    Return
  ${EndIf}
  ${If} $R0 != 0
    Call hideUpdateNote
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Windows is still using files of the old ${PRODUCT_NAME}, so it could not be replaced. The old version is still there and still works.$\r$\n$\r$\nClose ${PRODUCT_NAME} if it is open and press Retry. If that does not help, restart the computer and try again." IDRETRY removeAgain
    SetErrorLevel 2
    Quit
    removeAgain:
    Call showUpdateNote
    Call waitForOldProgram
    Push "SHELL_CONTEXT"
    Call uninstallOldVersion
    Goto checkRemoval
  ${EndIf}
!macroend

!macro customInstall
  Call hideUpdateNote
!macroend
