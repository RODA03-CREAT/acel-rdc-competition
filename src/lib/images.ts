const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_EDGE = 1600;

export async function compressProfilePhoto(file: File): Promise<File> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choisissez une image JPG, PNG ou WebP.");
  }
  if (file.size === 0 || file.size > MAX_SOURCE_BYTES) {
    throw new Error("La photo source doit faire moins de 10 Mo.");
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Ce fichier image ne peut pas être décodé.");
  }
  try {
    if (bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) {
      throw new Error("La résolution de cette image est trop élevée.");
    }

    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Impossible de préparer la photo.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error("La compression de la photo a échoué."))),
        "image/jpeg",
        0.84,
      );
    });
    if (blob.size > MAX_OUTPUT_BYTES) {
      throw new Error("La photo compressée dépasse la limite de 5 Mo.");
    }
    return new File([blob], "profil.jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
