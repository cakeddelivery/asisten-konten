export async function renderLocalVideo(scenes: {text: string; background?: File}[]) {
  const mimeType = ['video/mp4;codecs=avc1.42001f', 'video/webm;codecs=vp8', 'video/webm'].find(type => globalThis.MediaRecorder?.isTypeSupported(type));
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  const context = canvas.getContext('2d');
  if (!mimeType || !context || !canvas.captureStream) throw new Error('Browser tidak mendukung render WebM.');
  const images: ImageBitmap[] = [];
  try {
    const frames: { text: string; image?: ImageBitmap }[] = [];
    for (const scene of scenes) {
      const image = scene.background ? await createImageBitmap(scene.background) : undefined;
      if (image) images.push(image);
      frames.push({...scene, image});
    }
    const stream = canvas.captureStream(24);
    try {
      const recorder = new MediaRecorder(stream, {mimeType});
      const output = new Promise<Blob>((resolve, reject) => {
        const chunks: Blob[] = [];
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = () => reject(new Error('Render video gagal.'));
        recorder.onstop = () => chunks.length ? resolve(new Blob(chunks, {type:mimeType.split(';')[0]})) : reject(new Error('Video kosong.'));
      });
      recorder.start();
      const draw = async () => {
        for (const frame of frames) {
          context.fillStyle = '#141812';
          context.fillRect(0, 0, 720, 1280);
          if (frame.image) {
            const scale = Math.min(720 / frame.image.width, 1280 / frame.image.height);
            const width = frame.image.width * scale;
            const height = frame.image.height * scale;
            context.drawImage(frame.image, (720-width)/2, (1280-height)/2, width, height);
          }
          context.fillStyle = 'rgba(0,0,0,.8)';
          context.fillRect(0, 980, 720, 300);
          context.font = 'bold 38px sans-serif';
          context.fillStyle = '#fff';
          const lines = frame.text.match(/.{1,30}(?:\s|$)|.{1,30}/gu) ?? [];
          lines.slice(0, 4).forEach((line, index) => context.fillText(line.trim(), 40, 1040+index*46, 640));
          context.font = '24px sans-serif';
          context.fillText('ASIKO', 600, 1240);
          await new Promise(resolve => setTimeout(resolve, 5000));
          if (recorder.state === 'inactive') return;
        }
        recorder.stop();
      };
      return await Promise.all([output, draw()]).then(([video]) => video);
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  } finally {
    images.forEach(image => image.close());
  }
}
