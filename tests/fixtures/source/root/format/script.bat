@echo off
setlocal enabledelayedexpansion
REM batch fixture: list text files
for %%f in (*.txt) do (
  echo %%f
)
endlocal
