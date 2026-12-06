// What Chat may plan for a video (0.43): App keeps this up to date (can this card film AI footage, which
// voices are ready), and the chat request reads it for its instructions. Like imageChoices.ts.

import type { VideoChoices } from './videoProposal';

let choices: VideoChoices = { film: null, voices: [] };
export const setVideoChoices = (c: VideoChoices) => { choices = c; };
export const videoChoices = () => choices;
