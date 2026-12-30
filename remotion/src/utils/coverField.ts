/** So few that only patches of color survive, yet enough for something to appear when the focus pulls in. */
const COVER_TEXELS = 20;

/** A center-cropped square miniature of the cover, ready to upload as a texture. */
export type CoverField = HTMLCanvasElement;

const fields = new Map<string, Promise<CoverField>>();

async function readCover(url: string): Promise<CoverField> {
  const image = new Image();
  // Without CORS approval the load fails here instead of tainting the WebGL canvas later.
  image.crossOrigin = 'anonymous';
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = COVER_TEXELS;
  canvas.height = COVER_TEXELS;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas unavailable');
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    image,
    (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side,
    0, 0, COVER_TEXELS, COVER_TEXELS,
  );
  return canvas;
}

export function loadCoverField(url: string): Promise<CoverField> {
  const known = fields.get(url);
  if (known) return known;
  const pending = readCover(url);
  fields.set(url, pending);
  pending.catch(() => fields.delete(url));
  return pending;
}
