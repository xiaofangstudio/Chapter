@echo off
setlocal
set NDK=D:\Android\sdk\ndk\27.0.12077973
set TC=%NDK%\toolchains\llvm\prebuilt\windows-x86_64\bin
set ABI=%1
if "%ABI%"=="" set ABI=x86_64
if "%ABI%"=="x86_64" (
  set TRIPLE=x86_64-linux-android
) else (
  set TRIPLE=aarch64-linux-android
)
set CC_%TRIPLE%=%TC%\%TRIPLE%24-clang.cmd
set CXX_%TRIPLE%=%TC%\%TRIPLE%24-clang++.cmd
set AR_%TRIPLE%=%TC%\llvm-ar.exe
set CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER=%TC%\x86_64-linux-android24-clang.cmd
set CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=%TC%\aarch64-linux-android24-clang.cmd
set CARGO_BUILD_JOBS=2
set TAURI_ENV_DEBUG=false
set TAURI_ENV_PLATFORM=android
set TAURI_ENV_FAMILY=unix
set TAURI_ENV_TARGET_TRIPLE=%TRIPLE%
set TAURI_ENV_ARCH=%ABI%
cd /d D:\20533\deskbox\fangwork\Chapter\src-tauri
cargo build --release --target %TRIPLE% --features tauri/custom-protocol > "%TEMP%\rustandroid-%ABI%.log" 2>&1
echo EXITCODE=%ERRORLEVEL% >> "%TEMP%\rustandroid-%ABI%.log"
