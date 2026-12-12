@echo off
call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
set "PATH=%CD%\.venv\Scripts;%PATH%"
cmake -S cpp -B cpu -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DVOXCPM_BUILD_TESTS=OFF -DVOXCPM_BUILD_BENCHMARK=OFF -DVOXCPM_CUDA=OFF "-DFETCHCONTENT_SOURCE_DIR_JSON=%CD%/build/_deps/json-src" -DVOXCPM_ENABLE_MP3=OFF -DVOXCPM_ENABLE_OPUS=OFF -DGGML_CCACHE=OFF || exit /b 1
cmake --build cpu --target voxcpm_quantize voxcpm_tts voxcpm-server -j 3
