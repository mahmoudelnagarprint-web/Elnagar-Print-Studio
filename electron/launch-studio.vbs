' Elnagar Print Laser Studio — hidden launcher shim.
' Runs launch-studio.cjs through node with no console window at all.
Option Explicit
Dim shell, fso, base
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = base
shell.Run "node """ & base & "\launch-studio.cjs""", 0, False
