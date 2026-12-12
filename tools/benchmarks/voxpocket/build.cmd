@echo off
call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
set "PATH=%CD%\.venv\Scripts;%PATH%"
cmake -S cpp -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DVOXCPM_BUILD_TESTS=OFF -DVOXCPM_BUILD_BENCHMARK=OFF -DVOXCPM_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=86 -DVOXCPM_ENABLE_MP3=OFF -DVOXCPM_ENABLE_OPUS=OFF -DGGML_CCACHE=OFF || exit /b 1
cmake --build build --target voxcpm_quantize voxcpm_tts voxcpm-server -j 4
