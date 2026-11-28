// The small helper models the Images page downloads the first time a tool needs them (0.30).
// Every one of them allows selling (Lotus is sold): Real-ESRGAN is BSD-3-Clause and BiRefNet is MIT.
// BRIA's background remover was left out on purpose: its licence doesn't allow commercial use.

export type ImageToolId = 'esrgan-photo' | 'esrgan-drawing' | 'birefnet';
export type ImageToolFolder = 'upscale_models' | 'tools';

export interface ImageTool {
  id: ImageToolId;
  title: string;
  /** What it does, in plain words, for the download note. */
  purpose: string;
  folder: ImageToolFolder;
  file: string;
  /** Tried in order; the second is a fallback copy. */
  urls: string[];
  /** Rough download size, for "Downloading 64 MB once". */
  mb: number;
  maker: string;
  licence: string;
}

const HF = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/main/${file}`;

export const IMAGE_TOOLS: Record<ImageToolId, ImageTool> = {
  'esrgan-photo': {
    id: 'esrgan-photo', title: 'Real-ESRGAN (photos)', purpose: 'the AI upscaler for photos', folder: 'upscale_models', file: 'RealESRGAN_x4plus.pth',
    urls: ['https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth'], mb: 64, maker: 'Xintao Wang (Tencent ARC)', licence: 'BSD-3-Clause',
  },
  'esrgan-drawing': {
    id: 'esrgan-drawing', title: 'Real-ESRGAN (drawings)', purpose: 'the AI upscaler for drawings and anime', folder: 'upscale_models', file: 'RealESRGAN_x4plus_anime_6B.pth',
    urls: ['https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth'], mb: 18, maker: 'Xintao Wang (Tencent ARC)', licence: 'BSD-3-Clause',
  },
  birefnet: {
    id: 'birefnet', title: 'BiRefNet', purpose: 'the background remover', folder: 'tools', file: 'birefnet.onnx',
    urls: [HF('onnx-community/BiRefNet_lite-ONNX', 'onnx/model.onnx'), HF('onnx-community/BiRefNet-ONNX', 'onnx/model_fp16.onnx')], mb: 224, maker: 'Peng Zheng et al.', licence: 'MIT',
  },
};

export const IMAGE_TOOL_IDS = Object.keys(IMAGE_TOOLS) as ImageToolId[];
export const isImageTool = (id: string): id is ImageToolId => (IMAGE_TOOL_IDS as string[]).includes(id);
/** Where a tool lives under Lotus Studio/Models. */
export const imageToolPath = (t: ImageTool) => `image/${t.folder}/${t.file}`;
