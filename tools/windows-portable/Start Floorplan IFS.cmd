@echo off
setlocal
if exist "%~dp0ifs-workspace.local.json" (
  "%~dp0runtime\node.exe" "%~dp0ifs\workbench.mjs" --config "%~dp0ifs-workspace.local.json" --cache-dir "%~dp0cache" --open
) else (
  "%~dp0runtime\node.exe" "%~dp0ifs\workbench.mjs" --setup --cache-dir "%~dp0cache" --open
)
if errorlevel 1 pause
