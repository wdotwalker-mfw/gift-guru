const sharp = require('sharp');

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_INPUT_PIXELS = 40000000;
const MAX_DIMENSION = 1200;
const JPEG_QUALITY = 85;

const ALLOWED_FORMATS = new Set([
  'jpeg',
  'png',
  'webp'
]);

function photoError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function detectImageFormat(buffer) {
  if (buffer.length < 12) {
    return null;
  }

  if (
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'jpeg';
  }

  if (buffer.subarray(0, 8).equals(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  )) {
    return 'png';
  }

  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }

  return null;
}

function validatePngChunks(buffer) {
  let offset = 8;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString(
      'ascii', offset + 4, offset + 8
    );

    const nextOffset = offset + 12 + length;

    if (nextOffset > buffer.length) {
      throw photoError('Invalid PNG structure');
    }

    if (
      type === 'acTL' ||
      type === 'fcTL' ||
      type === 'fdAT'
    ) {
      throw photoError(
        'Animated images are not supported'
      );
    }

    if (type === 'IEND') {
      if (
        length !== 0 ||
        nextOffset !== buffer.length
      ) {
        throw photoError('Invalid PNG structure');
      }

      return;
    }

    offset = nextOffset;
  }

  throw photoError('Invalid PNG structure');
}

async function processPhoto(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw photoError('A valid image is required');
  }

  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw photoError('Image exceeds the 10 MB limit', 413);
  }

  const detectedFormat = detectImageFormat(buffer);

  if (!detectedFormat) {
    throw photoError('Unsupported image format');
  }

  if (detectedFormat === 'png') {
    validatePngChunks(buffer);
  }

  try {
    const image = sharp(buffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'warning'
    });

    const metadata = await image.metadata();

    if (
      !ALLOWED_FORMATS.has(metadata.format) ||
      metadata.format !== detectedFormat
    ) {
      throw photoError('Unsupported image format');
    }

    if (!metadata.width || !metadata.height) {
      throw photoError('Invalid image dimensions');
    }

    if (metadata.width * metadata.height > MAX_INPUT_PIXELS) {
      throw photoError('Image dimensions are too large');
    }

    if ((metadata.pages || 1) > 1) {
      throw photoError('Animated images are not supported');
    }

    const result = await image
      .rotate()
      .resize(MAX_DIMENSION, MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true
      })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .jpeg({ quality: JPEG_QUALITY })
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: result.data,
      contentType: 'image/jpeg',
      width: result.info.width,
      height: result.info.height,
      size: result.data.length
    };

  } catch (error) {
    if (error.status) {
      throw error;
    }

    throw photoError('Unable to process image');
  }
}

module.exports = {
  processPhoto,
  MAX_UPLOAD_BYTES,
  MAX_INPUT_PIXELS,
  MAX_DIMENSION,
  JPEG_QUALITY
};
