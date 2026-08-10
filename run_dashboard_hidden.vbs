' Launches run_dashboard.bat with its console window hidden. Unlike the
' collector's wrapper, this does NOT wait for completion (wait=False) -
' node server.js runs forever, so Task Scheduler should just fire-and-forget.
Set objShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
batPath = scriptDir & "\run_dashboard.bat"
objShell.Run Chr(34) & batPath & Chr(34), 0, False
