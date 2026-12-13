
# PaperFlow photo cutouts

Open a JPG or PNG in **Print layout**. Choose a removal mode, then select **Remove background**. The selected mode is HD when the editor opens. Compare the image to the original, refine the mask, choose a background, and export or use **Print with layout**. The size fields in Arrange set the selected photo’s size on paper in millimetres. Copy and Paste can place multiple copies on a sheet.

| Mode | Checkpoint | Input | Model download |
| --- | --- | --- | ---: |
| Quick | Google MediaPipe Selfie Segmentation | 256 × 256 | 249,537 bytes, served with PaperFlow |
| HD on WebGPU | BiRefNet Lite FP16, WebGPU graph | 1024 × 1024 | 123,210,389 bytes |
| HD on CPU | BiRefNet Lite FP32, low-memory chunked graph | 512 × 512 | 193,268,476 bytes |
| Portrait | MODNet photographic portrait matting FP32 | 512 × 512 | 25,888,640 bytes |

The standard BiRefNet ONNX and BiRefNet Portrait ONNX were evaluated as alternatives. Their FP16 downloads are approximately 490 MB each, and their FP32 files are approximately 973 MB. The selected Lite and MODNet checkpoints reduce the initial download and browser memory requirements.

HD tries a suitable WebGPU adapter first. It tries CPU BiRefNet on devices that can run it and uses Quick if neither path succeeds. Portrait uses WebAssembly and falls back to Quick if the worker or model fails. The editor displays the active model and the reason for a fallback. Models and initialized sessions are reused where the browser permits, and the worker releases its session when idle. The mode selector stays available on machines without WebGPU.

On a cold browser, the selected engine also loads a runtime served by PaperFlow. The MediaPipe and ONNX CPU WASM files are about 14.75 MB and 14.85 MB respectively. The ONNX WebGPU WASM file is about 28.75 MB before HTTP compression.

Photos are processed in the browser. The first run needs internet access to download the pinned ONNX weights from Hugging Face. The downloads contain model files only. Once cached, the weights can be reused from the browser’s Cache Storage. Printing uses the existing authenticated PaperFlow pipeline and sends the alpha mask and selected background along with the layout. Completed attempts clear those fields. No API key, cloud inference service, or per-image billing is involved.

PNG and JPEG exports retain the photo’s oriented source dimensions. A JPEG uses white beneath a transparent cutout. The server preserves source dimensions when preparing the print PDF. The editor limits source images to 60 megapixels for cutout output. Custom replacement images are compressed to fit inside the existing print-attempt record. The source photo and its opaque pixels retain their original detail. Existing order-level crop, positioning, copies, and QZ Tray printing remain available. This repository has no separate passport-photo wizard.

## Runtime and licenses

Run `bun install` followed by `bun run dev` or `bun run build`. The existing package scripts now prepare the browser worker and copy the installed runtime files into the deployment’s public assets. Keep the package build command in a deployment configuration that overrides the standard build command. No Firebase collection or environment variable is added.

- [BiRefNet Lite WebGPU export](https://huggingface.co/wonfy/BiRefNet_lite-ONNX-webgpu) and [BiRefNet Lite CPU export](https://huggingface.co/h143N/birefnet-lite-512-chunked) publish the selected checkpoints under MIT. The WebGPU publisher also notes separate commercial restrictions on the DIS5K training dataset. PaperFlow does not distribute that dataset. [Upstream BiRefNet](https://github.com/ZhengPeng7/BiRefNet)
- [MODNet](https://github.com/ZHKKKe/MODNet) explicitly releases its models under Apache-2.0. The selected [ONNX export](https://huggingface.co/Xenova/modnet/tree/fa2fa546052fba4c08921230a26cc69a333fca12) matches the published photographic checkpoint.
- ONNX Runtime Web and fflate use MIT. MediaPipe and the MediaPipe Selfie Segmentation model use Apache-2.0. License notices ship under `public/vision-models` and `public/vision-runtime`.

Modern Edge or Chrome with Web Workers, WebAssembly SIMD and OffscreenCanvas supports the advanced paths. WebGPU acceleration additionally needs a compatible adapter and driver. On Windows 7-era machines, Quick availability depends on the browser’s MediaPipe/WebAssembly and graphics support. The older Windows versions and physical printing have not been qualified for this update.

## Measured verification

Edge on Windows, Intel Core i5-12500H, Iris Xe, and 16 GiB of system RAM. Checkpoints were served from local test files of the exact sizes above, so the times exclude internet transfer. Browser working sets are before/after samples for the test browser process tree, including other browser work. They are not peak model memory.

| Inference path | Single model inference | Sampled browser working set |
| --- | ---: | ---: |
| Portrait WASM | 1.67 s | 983 → 1302 MiB in the separate full editor run |
| HD CPU without WebGPU | 12.37 s | 538 → 729 MiB |
| HD WebGPU | 14.76 s | 557 → 849 MiB |

On the submitted costume photo, Quick left approximately 5% average opacity in each of two sampled background regions above the mask and beside the shoulder. HD on CPU reduced both regions below 1% while keeping the sampled center of the subject fully opaque. Edge also exercised visible download-failure fallback, brush corrections, comparison, a solid replacement, and 3000 × 4000 PNG and JPEG exports. The Firebase emulator checks PDF transparency, replacement backgrounds, EXIF orientation, and full source dimensions. A repeated Portrait worker run processed six fixtures, including an indoor portrait, a light backdrop, a costume, a 120 px photo, reduced lighting, and a two-person composite. The browser test also confirmed model reuse, cancellation, and the Quick fallback with a simulated 1 GiB device. Dedicated fine-hair, matched clothing/background, and traditional-attire fixtures were not part of that run. These measurements do not establish performance on a shop PC or accuracy across every portrait.

## Files

- Added the photo controls in `src/components/PhotoBackgroundTools.tsx`, the worker and model integration in `src/lib/cutout-*.ts`, and photo compositing and export helpers in `src/lib/photo-*.ts`. Added third-party notices to `public/vision-models`.
- Updated `PrintLayoutDialog.tsx`, `PersonMaskBrush.tsx`, `person-background.ts`, `person-mask.ts`, `print-layout.ts`, `print-person-cutout.ts`, `laid-out-document.ts`, the print-attempt route, and `scripts/test-print-flow.ts`.
- Updated `scripts/prepare-vision-runtime.ts`, `package.json`, and `bun.lock` with `onnxruntime-web@1.31.1` and `fflate@0.8.4`.
