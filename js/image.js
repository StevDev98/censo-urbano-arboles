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

function drawScaled(source, sourceWidth, sourceHeight, maxEdge, quality) {
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('El navegador no permite procesar imágenes.');
  ctx.drawImage(source, 0, 0, width, height);
  return canvasToJpeg(canvas, quality);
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
  const maxEdge = options.maxEdge ?? LIMITS.maxImageEdge;
  const quality = options.quality ?? LIMITS.jpegQuality;

  const url = URL.createObjectURL(file);
  try {
    const image = await loadImageElement(url);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('La imagen está vacía.');
    return await drawScaled(image, width, height, maxEdge, quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Captura el fotograma actual del video de cámara en vivo.
export async function captureVideoFrame(video, options = {}) {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) throw new Error('La cámara todavía no está lista.');
  const maxEdge = options.maxEdge ?? LIMITS.maxImageEdge;
  const quality = options.quality ?? LIMITS.jpegQuality;
  return drawScaled(video, width, height, maxEdge, quality);
}
