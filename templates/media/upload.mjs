function kindOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image';
  if ([137,80,78,71,13,10,26,10].every((value, i) => bytes[i] === value)) return 'image';
  const ascii = (i, n) => String.fromCharCode(...bytes.subarray(i, i+n));
  if (bytes.length >= 16 && ascii(4,4) === 'ftyp') {
    const end = Math.min(bytes.length, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0));
    const brands = [ascii(8,4)];
    for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(i,4));
    if (brands.some(b => ['avif','avis'].includes(b))) return;
    if (brands.some(b => ['heic','heix','hevc','hevx','heim','heis','hevm','hevs','mif1'].includes(b))) return 'image';
    if (brands.some(b => /^(qt  |isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(b))) return 'movie';
  }
}

// Pass an optional movie processor from ./private-movie.ts. Only the returned new file may be uploaded.
export async function makeShareCopy(file, { movie, maxBytes = 48 * 1024 * 1024 } = {}) {
  if (!(file instanceof Blob) || !file.size || file.size > maxBytes) throw new Error('Unsupported file size.');
  const kind = kindOf(new Uint8Array(await file.slice(0, 256).arrayBuffer()));
  if (kind === 'movie' && movie) {
    const copy = await movie(file);
    if (!(copy instanceof Blob) || copy === file || copy.size === 0 || copy.type !== 'video/quicktime') {
      throw new Error('No clean video copy was produced.');
    }
    return new File([copy], 'video.mov', { type: copy.type, lastModified: 0 });
  }
  if (kind !== 'image') throw new Error('No cleaner is available for this format.');
  const image = new Image();
  const canvas = document.createElement('canvas');
  const temporaryURL = URL.createObjectURL(file);
  try {
    image.src = temporaryURL;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 60_000_000) {
      throw new Error('Unsupported image dimensions.');
    }
    const scale = Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not draw the sharing copy.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.94));
    if (!result?.size || result.type !== 'image/jpeg') throw new Error('No clean photo copy was produced.');
    return new File([result], 'photo.jpg', { type: result.type, lastModified: 0 });
  } finally {
    URL.revokeObjectURL(temporaryURL);
    canvas.width = canvas.height = 0;
  }
}
