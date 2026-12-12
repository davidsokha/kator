# Run in an empty external research directory after the CPU build.
$ErrorActionPreference = 'Stop'
$python = '.venv/Scripts/python.exe'
foreach ($path in 'base.gguf', 'base_info.json', 'Q4_K.gguf', 'Q8_0.gguf') {
    if (Test-Path -LiteralPath $path) { throw "Existing output $path" }
}
& $python inputs.py checkpoint
if ($LASTEXITCODE) { throw 'Checkpoint verification failed' }
& $python cpp/scripts/convert_voxcpm_to_gguf.py model -o base.gguf
if ($LASTEXITCODE) { throw 'Conversion failed' }
foreach ($q in 'Q4_K','Q8_0') {
    & ./cpu/examples/voxcpm_quantize.exe --input base.gguf --output "$q.gguf" --type $q --audio-vae-mode f16 --threads 8
    if ($LASTEXITCODE) { throw "Quantization failed for $q" }
}
& $python inputs.py base.gguf Q4_K.gguf Q8_0.gguf
if ($LASTEXITCODE) { throw 'Output differs from the archived run. Investigate before benchmarking.' }
