// The small helper models the Images page downloads the first time a tool needs them (0.30).
// Every one of them allows selling (Lotus is sold): Real-ESRGAN is BSD-3-Clause and BiRefNet is MIT.
// BRIA's background remover was left out on purpose: its licence doesn't allow commercial use.
//
// 0.31 guides and fixes add more, all allowed for selling too: MediaPipe's face, hand and body finders
// (Apache-2.0, Google), Depth Anything V2 Small (Apache-2.0; Base and Large are non-commercial), and
// the guide models (ControlNet) for SD 1.5 (CreativeML OpenRAIL-M, like SD 1.5 itself) and SDXL
// (xinsir's union model, Apache-2.0). Left out on purpose: the original OpenPose finder, CodeFormer
// and InsightFace (non-commercial) and YOLO face finders (AGPL).

export type ImageToolId = 'esrgan-photo' | 'esrgan-drawing' | 'birefnet'
  | 'mp-face' | 'mp-hand' | 'mp-pose' | 'depth-small'
  | 'cn-sd15-pose' | 'cn-sd15-depth' | 'cn-sd15-sketch' | 'cn-sd15-edges' | 'cn-sdxl-union';
export type ImageToolFolder = 'upscale_models' | 'tools' | 'controlnet';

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
const MP = (path: string) => `https://storage.googleapis.com/mediapipe-models/${path}`;
const CN15 = (file: string) => [HF('comfyanonymous/ControlNet-v1-1_fp16_safetensors', file), HF('lllyasviel/ControlNet-v1-1', file.replace('_fp16', '').replace('.safetensors', '.pth'))];
const CN15_MAKER = 'Lvmin Zhang (ControlNet 1.1)';
const OPENRAIL = 'CreativeML OpenRAIL-M';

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
  // ── 0.31: finders for faces, hands and bodies, and the depth reader ──
  'mp-face': {
    id: 'mp-face', title: 'MediaPipe face finder', purpose: 'the face finder', folder: 'tools', file: 'blaze_face_short_range.tflite',
    urls: [MP('face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite')], mb: 0.3, maker: 'Google (MediaPipe)', licence: 'Apache-2.0',
  },
  'mp-hand': {
    id: 'mp-hand', title: 'MediaPipe hand finder', purpose: 'the hand finder', folder: 'tools', file: 'hand_landmarker.task',
    urls: [MP('hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task')], mb: 8, maker: 'Google (MediaPipe)', licence: 'Apache-2.0',
  },
  'mp-pose': {
    id: 'mp-pose', title: 'MediaPipe body finder', purpose: 'the pose finder', folder: 'tools', file: 'pose_landmarker_full.task',
    urls: [MP('pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task'), MP('pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task')], mb: 9, maker: 'Google (MediaPipe)', licence: 'Apache-2.0',
  },
  'depth-small': {
    id: 'depth-small', title: 'Depth Anything V2 Small', purpose: 'the depth reader', folder: 'tools', file: 'depth_anything_v2_vits.onnx',
    urls: ['https://github.com/fabio-sim/Depth-Anything-ONNX/releases/download/v2.0.0/depth_anything_v2_vits.onnx', HF('onnx-community/depth-anything-v2-small', 'onnx/model.onnx')], mb: 99, maker: 'Lihe Yang et al. (TikTok)', licence: 'Apache-2.0',
  },
  // ── 0.31: guide models (ControlNet), one per kind of guide for SD 1.5, one for all kinds for SDXL ──
  'cn-sd15-pose': { id: 'cn-sd15-pose', title: 'Pose guide for SD 1.5', purpose: 'the pose guide', folder: 'controlnet', file: 'control_v11p_sd15_openpose_fp16.safetensors', urls: CN15('control_v11p_sd15_openpose_fp16.safetensors'), mb: 723, maker: CN15_MAKER, licence: OPENRAIL },
  'cn-sd15-depth': { id: 'cn-sd15-depth', title: 'Depth guide for SD 1.5', purpose: 'the depth guide', folder: 'controlnet', file: 'control_v11f1p_sd15_depth_fp16.safetensors', urls: CN15('control_v11f1p_sd15_depth_fp16.safetensors'), mb: 723, maker: CN15_MAKER, licence: OPENRAIL },
  'cn-sd15-sketch': { id: 'cn-sd15-sketch', title: 'Sketch guide for SD 1.5', purpose: 'the sketch guide', folder: 'controlnet', file: 'control_v11p_sd15_scribble_fp16.safetensors', urls: CN15('control_v11p_sd15_scribble_fp16.safetensors'), mb: 723, maker: CN15_MAKER, licence: OPENRAIL },
  'cn-sd15-edges': { id: 'cn-sd15-edges', title: 'Outline guide for SD 1.5', purpose: 'the outline guide', folder: 'controlnet', file: 'control_v11p_sd15_canny_fp16.safetensors', urls: CN15('control_v11p_sd15_canny_fp16.safetensors'), mb: 723, maker: CN15_MAKER, licence: OPENRAIL },
  'cn-sdxl-union': {
    id: 'cn-sdxl-union', title: 'Guides for SDXL (all kinds)', purpose: 'the SDXL guide model', folder: 'controlnet', file: 'controlnet-union-sdxl-promax.safetensors',
    urls: [HF('xinsir/controlnet-union-sdxl-1.0', 'diffusion_pytorch_model_promax.safetensors'), HF('xinsir/controlnet-union-sdxl-1.0', 'diffusion_pytorch_model.safetensors')], mb: 2510, maker: 'xinsir (Qi Xin)', licence: 'Apache-2.0',
  },
};

export const IMAGE_TOOL_IDS = Object.keys(IMAGE_TOOLS) as ImageToolId[];
export const isImageTool = (id: string): id is ImageToolId => (IMAGE_TOOL_IDS as string[]).includes(id);
/** Where a tool lives under Lotus Studio/Models. */
export const imageToolPath = (t: ImageTool) => `image/${t.folder}/${t.file}`;
