@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
set LIBCLANG_PATH=D:\20533\deskbox\fangwork\Chapter\.tools\libclang\clang\native
cd /d D:\20533\deskbox\fangwork\Chapter
npx tauri build
