
export type CutoutMode = "quick" | "hd";

export const cutoutModeLabels = { quick: "Quick", hd: "HD" } as const;

export const cutoutModels = {
  hdGpu: {
    label: "BiRefNet Lite · WebGPU",
    url: "https://huggingface.co/wonfy/BiRefNet_lite-ONNX-webgpu/resolve/c40eaa22fb1af9edcf75c7b79d25ed8a8e901140/onnx/model_fp16.onnx",
    bytes: 123210389, size: 1024, provider: "webgpu",
  },
  hdCpu: {
    label: "BiRefNet Lite · CPU",
    url: "https://huggingface.co/h143N/birefnet-lite-512-chunked/resolve/d0b0c299a1d10b0a57b04d0f1f6088d5c0d6ebf2/onnx/model.onnx",
    bytes: 193268476, size: 512, provider: "wasm",
  },
} as const;

export type CutoutModel = (typeof cutoutModels)[keyof typeof cutoutModels];
export type CutoutProgress = { text: string; fraction?: number };
export type CutoutWorkerReply =
  | { type: "progress"; progress: CutoutProgress; notice?: string }
  | { type: "result"; mask: string; model: string; inferenceMs: number; notice?: string }
  | { type: "error"; message: string };
