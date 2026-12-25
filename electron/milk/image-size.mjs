// Pixel size of an image from its header bytes. Presets read it through texsize_<texture>.

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** JPEG start-of-frame markers; 0xc4, 0xc8 and 0xcc share the range but mean something else. */
const isStartOfFrame = (marker) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
/** Markers that stand alone, without a length field. */
const isStandalone = (marker) => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9);

function pngSize(bytes) {
  if (bytes.length < 24 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return null;
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function bmpSize(bytes) {
  if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  // A negative height marks a top-down bitmap.
  return [Math.abs(bytes.readInt32LE(18)), Math.abs(bytes.readInt32LE(22))];
}

function jpegSize(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
    } else if (isStandalone(marker)) {
      offset += 2;
    } else if (isStartOfFrame(marker)) {
      if (offset + 8 >= bytes.length) return null;
      return [bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5)];
    } else {
      offset += 2 + bytes.readUInt16BE(offset + 2);
    }
  }
  return null;
}

/**
 * @param {Buffer} bytes the file, or at least everything up to its first frame header
 * @returns {[number, number] | null} [width, height], or null when the format is not PNG, JPEG or BMP
 */
export function imageSize(bytes) {
  const size = pngSize(bytes) ?? bmpSize(bytes) ?? jpegSize(bytes);
  return size && size[0] > 0 && size[1] > 0 ? size : null;
}
