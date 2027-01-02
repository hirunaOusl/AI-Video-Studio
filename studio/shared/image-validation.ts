import type {StudioImageFormat} from './studio-document';

/**
 * Browser-safe structural image validation with no Node.js or native image
 * dependencies. Parses PNG, JPEG, and WebP headers/chunk structure to verify
 * the actual content, format, and dimensions before an asset is stored.
 */

export const STUDIO_IMAGE_VALIDATION_MAX_BYTES = 16 * 1024 * 1024;
export const STUDIO_IMAGE_VALIDATION_MIN_DIMENSION = 16;
export const STUDIO_IMAGE_VALIDATION_MAX_DIMENSION = 8192;
export const STUDIO_IMAGE_VALIDATION_MAX_PIXELS = 33_554_432;
export const STUDIO_IMAGE_REQUEST_MAX_DIMENSION = 4096;
export const STUDIO_IMAGE_REQUEST_MAX_PIXELS = 16_777_216;

export type StudioImageValidationFailureCode =
  | 'IMAGE_INVALID'
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_UNSUPPORTED_FORMAT'
  | 'IMAGE_DIMENSIONS_INVALID';

export type StudioImageValidationResult =
  | {
      readonly ok: true;
      readonly format: StudioImageFormat;
      readonly mimeType: string;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly ok: false;
      readonly code: StudioImageValidationFailureCode;
      readonly message: string;
    };

export type StudioImageValidationOptions = {
  readonly maxBytes?: number;
  readonly minDimension?: number;
  readonly maxDimension?: number;
  readonly maxPixels?: number;
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const getStudioImageMimeType = (format: StudioImageFormat): string => {
  if (format === 'png') {
    return 'image/png';
  }
  if (format === 'jpg') {
    return 'image/jpeg';
  }
  return 'image/webp';
};

const toBytes = (bytes: Buffer | Uint8Array): Uint8Array => {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
};

export const detectStudioImageFormat = (
  bytes: Buffer | Uint8Array,
): StudioImageFormat | null => {
  const data = toBytes(bytes);
  if (
    data.length >= 12 &&
    PNG_SIGNATURE.every((value, index) => data[index] === value)
  ) {
    return 'png';
  }
  if (
    data.length >= 4 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff
  ) {
    return 'jpg';
  }
  if (
    data.length >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
};

const readUInt32BE = (data: Uint8Array, offset: number): number => {
  return (
    ((data[offset] ?? 0) * 0x1000000 +
      ((data[offset + 1] ?? 0) << 16) +
      ((data[offset + 2] ?? 0) << 8) +
      (data[offset + 3] ?? 0)) >>>
    0
  );
};

const readUInt32LE = (data: Uint8Array, offset: number): number => {
  return (
    ((data[offset] ?? 0) |
      ((data[offset + 1] ?? 0) << 8) |
      ((data[offset + 2] ?? 0) << 16) |
      ((data[offset + 3] ?? 0) << 24)) >>>
    0
  );
};

const readUInt16BE = (data: Uint8Array, offset: number): number => {
  return (((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0)) >>> 0;
};

const readUInt16LE = (data: Uint8Array, offset: number): number => {
  return ((data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8)) >>> 0;
};

const parsePngDimensions = (
  data: Uint8Array,
): {width: number; height: number} | null => {
  if (data.length < 33 || detectStudioImageFormat(data) !== 'png') {
    return null;
  }
  let offset = 8;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  let width = 0;
  let height = 0;
  while (offset + 12 <= data.length) {
    const chunkLength = readUInt32BE(data, offset);
    const chunkType = String.fromCharCode(
      data[offset + 4] ?? 0,
      data[offset + 5] ?? 0,
      data[offset + 6] ?? 0,
      data[offset + 7] ?? 0,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLength;
    const crcEnd = dataEnd + 4;
    if (crcEnd > data.length) {
      return null;
    }
    if (!sawIhdr) {
      if (chunkType !== 'IHDR' || chunkLength !== 13) {
        return null;
      }
      width = readUInt32BE(data, dataStart);
      height = readUInt32BE(data, dataStart + 4);
      const bitDepth = data[dataStart + 8] ?? 0;
      const colorType = data[dataStart + 9] ?? 0;
      const compression = data[dataStart + 10] ?? 0;
      const filter = data[dataStart + 11] ?? 0;
      const interlace = data[dataStart + 12] ?? 0;
      if (
        width <= 0 ||
        height <= 0 ||
        ![1, 2, 4, 8, 16].includes(bitDepth) ||
        ![0, 2, 3, 4, 6].includes(colorType) ||
        compression !== 0 ||
        filter !== 0 ||
        (interlace !== 0 && interlace !== 1)
      ) {
        return null;
      }
      sawIhdr = true;
    } else if (chunkType === 'IDAT') {
      if (chunkLength === 0) {
        return null;
      }
      sawIdat = true;
    } else if (chunkType === 'IEND') {
      if (chunkLength !== 0) {
        return null;
      }
      sawIend = true;
      offset = crcEnd;
      break;
    }
    offset = crcEnd;
  }
  if (!sawIhdr || !sawIdat || !sawIend) {
    return null;
  }
  return {width, height};
};

const parseJpegDimensions = (
  data: Uint8Array,
): {width: number; height: number} | null => {
  if (
    data.length < 4 ||
    data[0] !== 0xff ||
    data[1] !== 0xd8 ||
    data[2] !== 0xff
  ) {
    return null;
  }
  let offset = 2;
  let width = 0;
  let height = 0;
  let sawSos = false;
  while (offset + 1 < data.length) {
    if (data[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < data.length && data[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= data.length) {
      break;
    }
    const marker = data[offset] ?? 0;
    offset += 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xd9) {
      break;
    }
    if (offset + 2 > data.length) {
      return null;
    }
    const segmentLength = readUInt16BE(data, offset);
    if (segmentLength < 2 || offset + segmentLength > data.length) {
      return null;
    }
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLength < 7) {
        return null;
      }
      const segmentData = offset + 2;
      const precision = data[segmentData] ?? 0;
      const segmentHeight = readUInt16BE(data, segmentData + 1);
      const segmentWidth = readUInt16BE(data, segmentData + 3);
      const components = data[segmentData + 5] ?? 0;
      if (
        precision < 8 ||
        precision > 16 ||
        segmentWidth <= 0 ||
        segmentHeight <= 0 ||
        components < 1 ||
        components > 4
      ) {
        return null;
      }
      width = segmentWidth;
      height = segmentHeight;
    }
    if (marker === 0xda) {
      sawSos = true;
      break;
    }
    offset += segmentLength;
  }
  if (width <= 0 || height <= 0 || !sawSos) {
    return null;
  }
  // Require an end-of-image marker after the scan data.
  let foundEoi = false;
  for (let index = data.length - 2; index >= offset; index -= 1) {
    if (data[index] === 0xff && data[index + 1] === 0xd9) {
      foundEoi = true;
      break;
    }
  }
  if (!foundEoi) {
    return null;
  }
  return {width, height};
};

const parseWebpDimensions = (
  data: Uint8Array,
): {width: number; height: number} | null => {
  if (
    data.length < 20 ||
    detectStudioImageFormat(data) !== 'webp'
  ) {
    return null;
  }
  const riffSize = readUInt32LE(data, 4);
  if (riffSize < 12 || riffSize + 8 > data.length) {
    return null;
  }
  const chunkSize = readUInt32LE(data, 16);
  const dataStart = 20;
  if (dataStart + chunkSize > data.length) {
    return null;
  }
  const fourCc = String.fromCharCode(
    data[12] ?? 0,
    data[13] ?? 0,
    data[14] ?? 0,
    data[15] ?? 0,
  );
  if (fourCc === 'VP8X') {
    if (chunkSize < 10) {
      return null;
    }
    const width =
      1 +
      ((data[dataStart + 4] ?? 0) |
        ((data[dataStart + 5] ?? 0) << 8) |
        ((data[dataStart + 6] ?? 0) << 16));
    const height =
      1 +
      ((data[dataStart + 7] ?? 0) |
        ((data[dataStart + 8] ?? 0) << 8) |
        ((data[dataStart + 9] ?? 0) << 16));
    return width > 0 && height > 0 ? {width, height} : null;
  }
  if (fourCc === 'VP8 ') {
    if (
      chunkSize < 10 ||
      data[dataStart + 3] !== 0x9d ||
      data[dataStart + 4] !== 0x01 ||
      data[dataStart + 5] !== 0x2a
    ) {
      return null;
    }
    const width = readUInt16LE(data, dataStart + 6) & 0x3fff;
    const height = readUInt16LE(data, dataStart + 8) & 0x3fff;
    return width > 0 && height > 0 ? {width, height} : null;
  }
  if (fourCc === 'VP8L') {
    if (chunkSize < 5 || data[dataStart] !== 0x2f) {
      return null;
    }
    const bits = readUInt32LE(data, dataStart + 1);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? {width, height} : null;
  }
  return null;
};

export const parseStudioImageDimensions = (
  bytes: Buffer | Uint8Array,
  format?: StudioImageFormat,
): {readonly width: number; readonly height: number; readonly format: StudioImageFormat} | null => {
  const data = toBytes(bytes);
  const detected = format ?? detectStudioImageFormat(data);
  if (detected === null) {
    return null;
  }
  const dims =
    detected === 'png'
      ? parsePngDimensions(data)
      : detected === 'jpg'
        ? parseJpegDimensions(data)
        : parseWebpDimensions(data);
  if (dims === null) {
    return null;
  }
  return {...dims, format: detected};
};

export const validateStudioImageBytes = (
  bytes: Buffer | Uint8Array,
  options: StudioImageValidationOptions = {},
): StudioImageValidationResult => {
  const data = toBytes(bytes);
  const maxBytes = options.maxBytes ?? STUDIO_IMAGE_VALIDATION_MAX_BYTES;
  if (data.length === 0) {
    return {ok: false, code: 'IMAGE_INVALID', message: 'Image data is empty.'};
  }
  if (data.length > maxBytes) {
    return {
      ok: false,
      code: 'IMAGE_TOO_LARGE',
      message: 'Image data exceeds the safe size limit.',
    };
  }
  const format = detectStudioImageFormat(data);
  if (format === null) {
    return {
      ok: false,
      code: 'IMAGE_UNSUPPORTED_FORMAT',
      message: 'Image must be a valid PNG, JPEG, or WebP file.',
    };
  }
  const parsed = parseStudioImageDimensions(data, format);
  if (parsed === null) {
    return {
      ok: false,
      code: 'IMAGE_INVALID',
      message: 'Image content is malformed or truncated.',
    };
  }
  const minDimension =
    options.minDimension ?? STUDIO_IMAGE_VALIDATION_MIN_DIMENSION;
  const maxDimension =
    options.maxDimension ?? STUDIO_IMAGE_VALIDATION_MAX_DIMENSION;
  const maxPixels = options.maxPixels ?? STUDIO_IMAGE_VALIDATION_MAX_PIXELS;
  if (
    parsed.width < minDimension ||
    parsed.height < minDimension ||
    parsed.width > maxDimension ||
    parsed.height > maxDimension ||
    parsed.width * parsed.height > maxPixels
  ) {
    return {
      ok: false,
      code: 'IMAGE_DIMENSIONS_INVALID',
      message: 'Image dimensions are outside the supported safe range.',
    };
  }
  return {
    ok: true,
    format: parsed.format,
    mimeType: getStudioImageMimeType(parsed.format),
    width: parsed.width,
    height: parsed.height,
  };
};
