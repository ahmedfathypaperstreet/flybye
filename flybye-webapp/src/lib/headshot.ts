const MAX_SIDE = 1600; // same as the mobile app
/** Smaller photos look blurred on a Discover card. */
export const MIN_SIDE = 400;

export class PhotoTooSmall extends Error {}

/**
 * Redraws a photo as a JPEG, so nothing hidden in the file (GPS position,
 * camera, date) is uploaded. The browser applies the photo's orientation when
 * drawing. Rejects when the file isn't an image the browser can read, and with
 * PhotoTooSmall when it has too few pixels.
 */
export async function toHeadshot(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const short = Math.min(img.naturalWidth, img.naturalHeight);
    if (short < MIN_SIDE) throw new PhotoTooSmall();
    // A very long or tall photo keeps enough pixels on its short side.
    const scale = Math.min(1, Math.max(MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight), MIN_SIDE / short));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff"; // JPEG has no transparency
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("empty image"))), "image/jpeg", 0.9),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
