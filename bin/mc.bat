@echo off
rem Mission Control CLI launcher (Windows).
rem
rem Dispatches to scripts/cli.py with all arguments.
rem
rem This file is also used as the template that install.py copies into the
rem user's launcher directory (default %USERPROFILE%\AppData\Local\Programs\mission-control).
rem
rem `mc --help` for the command list.

setlocal

rem Resolve the repo root: this file lives in <repo>/bin, so the repo is one up.
set "REPO_ROOT=%~dp0.."

rem Prefer python3, fall back to python.
where python3 >nul 2>&1
if %ERRORLEVEL% equ 0 (
    set "MC_PYTHON=python3"
) else (
    set "MC_PYTHON=python"
)

%MC_PYTHON% "%REPO_ROOT%\scripts\cli.py" %*
exit /b %ERRORLEVEL%
