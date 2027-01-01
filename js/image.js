import { LIMITS } from './config.js';

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    image.src = url;
  });
}

function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('No se pudo procesar la imagen.'));
      },
      'image/jpeg',
      quality
    );
  });
}

function drawScaledCanvas(source, sourceWidth, sourceHeight, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('El navegador no permite procesar imágenes.');
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

// Codifica en JPEG. Si la foto supera el límite del bucket, baja la calidad por
// etapas sobre el mismo canvas: nunca reencoda una copia ya comprimida.
async function encodeUnderLimit(canvas, quality, maxBytes, qualityFloor) {
  let current = quality;
  let blob = await canvasToJpeg(canvas, current);
  while (blob.size > maxBytes && current > qualityFloor) {
    current = Math.max(qualityFloor, current - 0.08);
    blob = await canvasToJpeg(canvas, current);
  }
  if (blob.size > maxBytes) {
    throw new Error(
      'La foto sigue superando el límite de subida aun comprimida. Probá con otra foto.'
    );
  }
  return blob;
}

function encodeOptions(options) {
  return {
    maxEdge: options.maxEdge ?? LIMITS.maxImageEdge,
    quality: options.quality ?? LIMITS.jpegQuality,
    maxBytes: options.maxBytes ?? LIMITS.maxUploadBytes,
    qualityFloor: options.qualityFloor ?? LIMITS.uploadQualityFloor,
  };
}

// Reduce y recomprime la imagen a JPEG. No lee ni escribe EXIF: la ubicación
// siempre viene del GPS del dispositivo, nunca de la foto.
export async function processImageFile(file, options = {}) {
  if (!file) {
    throw new Error('No se seleccionó ninguna imagen.');
  }
  if (file.type && !/^image\//.test(file.type)) {
    throw new Error('El archivo seleccionado no es una imagen.');
  }
  const opts = encodeOptions(options);

  const url = URL.createObjectURL(file);
  try {
    const image = await loadImageElement(url);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('La imagen está vacía.');
    const canvas = drawScaledCanvas(image, width, height, opts.maxEdge);
    return await encodeUnderLimit(canvas, opts.quality, opts.maxBytes, opts.qualityFloor);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Captura el fotograma actual del video de cámara en vivo.
export async function captureVideoFrame(video, options = {}) {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) throw new Error('La cámara todavía no está lista.');
  const opts = encodeOptions(options);
  const canvas = drawScaledCanvas(video, width, height, opts.maxEdge);
  return encodeUnderLimit(canvas, opts.quality, opts.maxBytes, opts.qualityFloor);
}
