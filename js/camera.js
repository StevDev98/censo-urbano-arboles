// Cámara en vivo (getUserMedia). Si el navegador no la permite, la UI ofrece el
// input de archivo con capture="environment" como fallback (abre la cámara nativa).

export class LiveCamera {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.facingMode = 'environment';
  }

  get isActive() {
    return Boolean(this.stream);
  }

  async start(facingMode = this.facingMode) {
    this.stop();
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      const error = new Error('Cámara en vivo no soportada');
      error.name = 'NotSupportedError';
      throw error;
    }
    this.facingMode = facingMode;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1440 },
        height: { ideal: 1440 },
      },
    });
    this.stream = stream;
    this.video.srcObject = stream;
    try {
      await this.video.play();
    } catch {
      // En algunos WebViews el autoplay muted se resuelve con el primer toque.
    }
    await this.waitUntilReady();
  }

  waitUntilReady(timeoutMs = 7000) {
    if (this.video.readyState >= 2 && this.video.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let finished = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.video.removeEventListener('loadeddata', check);
        this.video.removeEventListener('playing', check);
        this.video.removeEventListener('resize', check);
      };
      const check = () => {
        if (finished) return;
        if (this.video.readyState >= 2 && this.video.videoWidth > 0) {
          finished = true;
          cleanup();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        cleanup();
        reject(Object.assign(new Error('La cámara tardó demasiado en iniciar.'), { name: 'TimeoutError' }));
      }, timeoutMs);
      this.video.addEventListener('loadeddata', check);
      this.video.addEventListener('playing', check);
      this.video.addEventListener('resize', check);
      check();
    });
  }

  stop() {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.video) this.video.srcObject = null;
  }
}

export function cameraErrorMessage(error) {
  const name = error?.name || '';
  if (name === 'NotSupportedError' || name === 'TypeError') {
    return 'Este navegador no permite cámara en vivo. Usá la cámara del dispositivo.';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Permiso de cámara denegado. Habilitalo en los ajustes del navegador o usá la cámara del dispositivo.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No se encontró una cámara en este dispositivo.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'La cámara está siendo usada por otra aplicación.';
  }
  if (name === 'TimeoutError') {
    return 'La cámara tardó demasiado en iniciar. Probá de nuevo o usá la cámara del dispositivo.';
  }
  return error?.message || 'No se pudo abrir la cámara.';
}
