// Helper models the Voice page downloads the first time "who said what" is used (0.32). Both run in
// sherpa-onnx on the processor, on any PC, and both allow selling (Lotus is sold):
//   pyannote segmentation 3.0  finds where each voice talks          MIT (CNRS), via k2-fsa/sherpa-onnx
//   3D-Speaker CAM++           tells the voices apart (VoxCeleb)      Apache-2.0 (Alibaba 3D-Speaker)
// Left out on purpose: pyannote's newer "community-1" pipeline (needs a sign-in and agreeing to terms)
// and NVIDIA NeMo speaker models (licences that change per model).

export type VoiceToolId = 'speaker-seg' | 'speaker-emb';

export interface VoiceTool {
  id: VoiceToolId;
  title: string;
  purpose: string;
  /** Where it lives under Lotus Studio/Models. */
  path: string;
  /** Tried in order. An archive (.tar.bz2) is unpacked and `inside` is taken from it. */
  urls: string[];
  inside?: string;
  mb: number;
  maker: string;
  licence: string;
}

const SHERPA = (tag: string, file: string) => `https://github.com/k2-fsa/sherpa-onnx/releases/download/${tag}/${file}`;

export const VOICE_TOOLS: Record<VoiceToolId, VoiceTool> = {
  'speaker-seg': {
    id: 'speaker-seg', title: 'pyannote segmentation 3.0', purpose: 'the part that hears where each voice talks', path: 'voice/speakers/segmentation.int8.onnx',
    urls: [SHERPA('speaker-segmentation-models', 'sherpa-onnx-pyannote-segmentation-3-0.tar.bz2'), 'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.int8.onnx'],
    inside: 'model.int8.onnx', mb: 7, maker: 'CNRS (pyannote), converted by k2-fsa', licence: 'MIT',
  },
  'speaker-emb': {
    id: 'speaker-emb', title: '3D-Speaker CAM++', purpose: 'the part that tells voices apart', path: 'voice/speakers/campplus_en_voxceleb_16k.onnx',
    urls: [SHERPA('speaker-recongition-models', '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx')], mb: 30, maker: 'Alibaba (3D-Speaker)', licence: 'Apache-2.0',
  },
};
export const VOICE_TOOL_IDS = Object.keys(VOICE_TOOLS) as VoiceToolId[];
/** Download size of everything "who said what" needs, in MB. */
export const SPEAKER_TOOLS_MB = VOICE_TOOL_IDS.reduce((s, id) => s + VOICE_TOOLS[id].mb, 0);
