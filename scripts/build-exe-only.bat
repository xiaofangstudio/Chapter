@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
set LIBCLANG_PATH=D:\20533\deskbox\fangwork\Chapter\.tools\libclang\clang\native
set CARGO_BUILD_JOBS=2
cd /d D:\20533\deskbox\fangwork\Chapter
cargo build --release --manifest-path src-tauri\Cargo.toml > "%TEMP%\fastbuild.log" 2>&1
echo EXITCODE=%ERRORLEVEL% >> "%TEMP%\fastbuild.log"
