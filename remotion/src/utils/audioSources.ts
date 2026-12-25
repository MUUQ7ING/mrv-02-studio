const unsupportedAudioExtension = /\.(flac|ape|wma|alac)(\?.*)?$/i;

export function canDecodeAudioUrl(src?: string): boolean {
  const trimmed = src?.trim();
  return Boolean(trimmed && !unsupportedAudioExtension.test(trimmed));
}
