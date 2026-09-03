@echo off
REM build\publish.bat — Windows entry point for build/publish.ps1.
REM
REM   publish 0.1.0 "fix: foo"
REM   publish 0.1.0 "fix: foo" -Mandatory
REM
REM Forwards all args to the pwsh script.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0publish.ps1" %*
