// A stand-in for sherpa-onnx-offline-speaker-diarization (0.32): logs its arguments and prints turns
// the way the real one does (stdout: "0.031 -- 8.536 speaker_01").
import { writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
if (process.env.FAKE_LOG) writeFileSync(process.env.FAKE_LOG, JSON.stringify(a));
console.error('Started');
console.log('Duration : 24.103 s');
console.log('0.031 -- 8.536 speaker_01');
console.log('8.536 -- 15.573 speaker_00');
console.log('15.573 -- 24.061 speaker_01');
