export const computeAudioEnvelope = (
  frame: number,
  durationInFrames: number,
  audioInFrames: number,
  audioOutFrames: number,
): number => {
  let gain = 1;
  if (audioInFrames > 0 && frame < audioInFrames) {
    const t = Math.max(0, Math.min(1, frame / audioInFrames));
    gain *= Math.sin((t * Math.PI) / 2);
  }
  const remaining = durationInFrames - 1 - frame;
  if (audioOutFrames > 0 && remaining < audioOutFrames) {
    const t = Math.max(0, Math.min(1, remaining / audioOutFrames));
    gain *= Math.sin((t * Math.PI) / 2);
  }
  return gain;
};

export const createAudioEnvelope =
  (durationInFrames: number, audioInFrames: number, audioOutFrames: number) =>
  (frame: number): number =>
    computeAudioEnvelope(frame, durationInFrames, audioInFrames, audioOutFrames);
