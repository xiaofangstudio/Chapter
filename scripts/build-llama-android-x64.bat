@echo off
set SRC=%TEMP%\llama\llama.cpp
set NDK=D:\Android\sdk\ndk\27.0.12077973
set BUILD=%SRC%\build-android-x64
cmake -S "%SRC%" -B "%BUILD%" -G Ninja ^
 -DCMAKE_TOOLCHAIN_FILE="%NDK%\build\cmake\android.toolchain.cmake" ^
 -DANDROID_ABI=x86_64 -DANDROID_PLATFORM=android-24 ^
 -DCMAKE_BUILD_TYPE=Release ^
 -DBUILD_SHARED_LIBS=OFF -DGGML_OPENMP=OFF -DGGML_LLAMAFILE=OFF -DLLAMA_CURL=OFF ^
 -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_SERVER=ON ^
 -DGGML_NATIVE=OFF -DCMAKE_CXX_FLAGS="-static-libstdc++" > "%TEMP%\androidbuild.log" 2>&1
if errorlevel 1 (echo CMAKE_FAIL >> "%TEMP%\androidbuild.log" & exit /b 1)
cmake --build "%BUILD%" --target llama-server -j 6 >> "%TEMP%\androidbuild.log" 2>&1
echo EXITCODE=%ERRORLEVEL% >> "%TEMP%\androidbuild.log"
