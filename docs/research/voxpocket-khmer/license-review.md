# VoxPocket research · provenance and distribution review

Review date 2026-12-13. The owner has established the [kator-app Hugging Face organization](https://huggingface.co/kator-app). Creation of the proposed `kator-app/VoxPocket-Khmer-GGUF` model repository remains unconfirmed. The publication package is prepared locally. Redistribution clearance is pending. **Neither a private upload nor a public release is authorized.**

## Weights and references

- [Ing Muyleang’s VoxPocket checkpoint](https://huggingface.co/muyleanging/VoxPocket-TTS-Khmer/tree/7c4390ed1813b56a5b4c36d5ec29ee6d12eccbcb) declares Apache-2.0 in the model card. The pinned root tree had no standalone LICENSE or NOTICE. The author credits [OpenBMB VoxCPM 1.5](https://huggingface.co/openbmb/VoxCPM1.5) and VoxCPM2 for synthetic training speech. The exact precursor commits, tokenizer lineage, private training corpus rights and consents were not independently established. Retain the original attribution. Kator's work here covers conversion, quantization and measurement only.
- [Publisher demo](https://huggingface.co/spaces/muyleanging/VoxPocket-TTS-Demo/tree/91c9f9741fa7d927961111f6fc2397e3ad3a4a63/voices) supplied the two reference pairs. Space metadata declares Apache-2.0. There is no separate performer consent record in this experiment. Restrict recordings, transcripts, derived features and synthesized samples to authorized private research. Obtain documented rights before further voice use or sharing. No samples belong in a weights release.
- [Khmer ASR evaluator](https://huggingface.co/seanghay/Qwen3-ASR-0.6B-Khmer/tree/351f1cc594f084e4899ef6cf7bbb17ec64484080) declares Apache-2.0. Evaluation only. No evaluator weights or decoded text are included here.

## Code and binaries

| Input examined | Finding and boundary |
| --- | --- |
| [VoxCPM.cpp](https://github.com/bluryar/VoxCPM.cpp/tree/e5b89534e379c79b923c9969b79c3858d140bedb) | Apache-2.0, copyright 2026 bluryar. Preserve [license](../../../tools/benchmarks/voxpocket/LICENSE.Apache-2.0) and [NOTICE](../../../tools/benchmarks/voxpocket/NOTICE) with the [modified source excerpts](../../../tools/benchmarks/voxpocket/windows.patch). Local MSVC flags, C++20, Unicode CLI and fixed seeds are Kator research changes. |
| [OpenBMB VoxCPM](https://github.com/OpenBMB/VoxCPM) | Installed Python 2.0.3 metadata and license declare Apache-2.0. The pinned converter credits OpenBMB, copyright 2025. No Python source commit was recorded. |
| Vendored ggml 0.9.7 and cpp-httplib 0.38.0 | MIT in ggml LICENSE and httplib header. Keep copyright and permission texts for any future runtime distribution. Verify the complete httplib notice separately before bundling. |
| miniaudio 0.11.25 | Header offers public domain or MIT-0. Preserve the header and record the selected terms before shipping binaries. |
| nlohmann/json 3.11.3 | CMake download, MIT. Archive hash recorded in the manifest. |
| CUDA 13.2, cuBLAS, MSVC, OpenMP, Python packages | Build or execution dependencies. No redistributable DLLs, executables, Python packages or installers are proposed here. A binary release needs separate runtime and transitive dependency review. |

The software repository remains MIT with the upstream notices above for third-party material. Preserve the Apache-2.0 text, relevant attribution and notices, identify the changes prominently and confirm the complete upstream chain before any redistribution. See [Apache-2.0 section 4](https://www.apache.org/licenses/LICENSE-2.0#redistribution). A license declaration alone does not establish rights to identities, training recordings, trademarks or endorsements.

## Proposed package and remaining decisions

The local draft contains one renamed, byte-identical Q8_0 artifact, README model card, manifest, LICENSE, NOTICE, BENCHMARK.md and SHA256SUMS. No other archive contents are publication inputs. Recheck hashes, applicable notices, upstream rights, output examples and model-card limitations with a human reviewer. Obtain explicit owner approval for the exact artifact and destination before any upload. Author outreach remains a separate decision.

## VoxCPM2 Q8_0 conversion review

[OpenBMB's pinned model card](https://huggingface.co/openbmb/VoxCPM2/blob/7936080b41163874f38610f46f438e2c0757f9fd/README.md) declares Apache-2.0 for the weights. All nine files in the local conversion source matched the pinned repository blobs. The source tree carried no separate LICENSE or NOTICE. The conversion uses the [recorded VoxCPM.cpp revision and procedure](nextgen-khmer-benchmark.md). The resulting single GGUF is 2,637,762,784 bytes with SHA-256 `20bd0220d9be0240ca7f723baf458e16ce8756c8012a7f19ae8f615d1a36c3e3`.

The distribution package includes Apache-2.0, OpenBMB attribution, links to the upstream revision and citation, and a change notice describing the GGUF conversion, Q8_0 quantization and F16 AudioVAE. Only this model and its documentation are in scope. No recordings, voice presets, runtime binaries or reference transcripts are included. This review does not establish voice permissions or production quality acceptance.
