import type { NoticeAttachment } from '@/db';

const ALLOWED_IMAGE_OUTPUT_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const EXTENSION_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  csv: 'text/csv',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
};

const ALLOWED_DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv'
]);

export const MAX_DOCUMENT_RAW_BYTES = 2 * 1024 * 1024; // 2 MB raw (~2.67 MB base64)
export const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB pre-compression safety cap
export const MAX_NOTICE_ATTACHMENTS = 6;

export const NOTICE_ATTACHMENT_ACCEPT =
  'image/jpeg,image/png,image/webp,image/gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv';

export interface CompressedImageResult {
  dataUrl: string;
  mimeType: 'image/webp' | 'image/jpeg';
  size: number;
  width: number;
  height: number;
  originalSize: number;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return 0;
  const b64Len = dataUrl.length - commaIdx - 1;
  return Math.max(0, Math.floor((b64Len * 3) / 4));
}

export function isSafeImageDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(value.trim());
}

export async function compressImageFile(
  file: File,
  options?: {
    maxWidth?: number;
    maxHeight?: number;
    maxDataUrlChars?: number;
    initialQuality?: number;
  }
): Promise<CompressedImageResult> {
  const lowerType = (file.type || '').toLowerCase();
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (lowerType === 'image/svg+xml' || ext === 'svg') {
    throw new Error('SVG files are not permitted for security reasons. Please upload a JPEG, PNG, or WebP image.');
  }
  if (!lowerType.startsWith('image/') && !['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].includes(ext)) {
    throw new Error('Selected file is not a supported image format.');
  }
  if (file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error('Image is larger than 15 MB. Please choose a smaller image.');
  }

  const maxWidth = options?.maxWidth ?? 1280;
  const maxHeight = options?.maxHeight ?? 900;
  const maxDataUrlChars = options?.maxDataUrlChars ?? 280_000; // ~210 KB binary
  const initialQuality = options?.initialQuality ?? 0.82;

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('Could not read image dimensions.'));
          return;
        }

        const ratio = Math.min(1, maxWidth / srcW, maxHeight / srcH);
        let width = Math.max(1, Math.round(srcW * ratio));
        let height = Math.max(1, Math.round(srcH * ratio));

        const canvas = document.createElement('canvas');
        const render = (w: number, h: number, mime: 'image/webp' | 'image/jpeg', quality: number) => {
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Image compression canvas is unavailable.');
          if (mime === 'image/jpeg') {
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, w, h);
          } else {
            ctx.clearRect(0, 0, w, h);
          }
          ctx.drawImage(img, 0, 0, w, h);
          return canvas.toDataURL(mime, quality);
        };

        let mimeType: 'image/webp' | 'image/jpeg' = 'image/webp';
        let quality = initialQuality;
        let dataUrl = render(width, height, mimeType, quality);

        if (!dataUrl.startsWith('data:image/webp;base64,')) {
          mimeType = 'image/jpeg';
          dataUrl = render(width, height, mimeType, quality);
        }

        // Step down quality first to maintain crisp resolution
        while (dataUrl.length > maxDataUrlChars && quality > 0.42) {
          quality = Math.max(0.4, quality - 0.1);
          dataUrl = render(width, height, mimeType, quality);
        }

        // Gently scale dimensions if still above target payload size
        let scaleAttempts = 0;
        while (dataUrl.length > maxDataUrlChars && scaleAttempts < 4 && Math.max(width, height) > 360) {
          width = Math.max(200, Math.round(width * 0.78));
          height = Math.max(140, Math.round(height * 0.78));
          dataUrl = render(width, height, mimeType, Math.max(0.45, quality));
          scaleAttempts++;
        }

        URL.revokeObjectURL(objectUrl);
        resolve({
          dataUrl,
          mimeType,
          size: estimateDataUrlBytes(dataUrl),
          width,
          height,
          originalSize: file.size
        });
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err instanceof Error ? err : new Error('Failed to compress image.'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Unsupported or corrupted image file.'));
    };
    img.src = objectUrl;
  });
}

function readFileAsBase64Body(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Failed to encode file attachment.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

export async function prepareNoticeAttachment(file: File): Promise<NoticeAttachment> {
  const safeName = file.name.replace(/[/\\<>:"|?*\x00-\x1f]/g, '_').trim().slice(0, 140) || 'attachment';
  const ext = (safeName.split('.').pop() || '').toLowerCase();
  const rawMime = (file.type || '').toLowerCase().split(';')[0].trim();

  if (rawMime === 'image/svg+xml' || ext === 'svg' || rawMime === 'text/html' || ext === 'html' || ext === 'htm') {
    throw new Error(`"${safeName}" cannot be attached. Only compressed images and standard documents are allowed.`);
  }

  const isBitmapImage =
    (rawMime.startsWith('image/') && rawMime !== 'image/svg+xml') ||
    ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].includes(ext);

  if (isBitmapImage) {
    const compressed = await compressImageFile(file, {
      maxWidth: 1100,
      maxHeight: 900,
      maxDataUrlChars: 240_000, // ~180 KB compressed binary
      initialQuality: 0.8
    });
    const baseName = safeName.replace(/\.[^.]+$/, '');
    const outExt = compressed.mimeType === 'image/webp' ? 'webp' : 'jpg';
    return {
      id: crypto.randomUUID(),
      name: `${baseName}.${outExt}`,
      mimeType: compressed.mimeType,
      size: compressed.size,
      kind: 'image',
      dataUrl: compressed.dataUrl
    };
  }

  const canonicalMime = ALLOWED_DOCUMENT_MIMES.has(rawMime)
    ? rawMime
    : EXTENSION_TO_MIME[ext] && ALLOWED_DOCUMENT_MIMES.has(EXTENSION_TO_MIME[ext])
      ? EXTENSION_TO_MIME[ext]
      : '';

  if (!canonicalMime) {
    throw new Error(
      `"${safeName}" is not a supported file type. Allowed: PDF, Word, Excel, PowerPoint, TXT, CSV, JPEG, PNG, or WebP.`
    );
  }

  if (file.size > MAX_DOCUMENT_RAW_BYTES) {
    throw new Error(`"${safeName}" exceeds the 2 MB document attachment limit.`);
  }

  const base64Body = await readFileAsBase64Body(file);
  return {
    id: crypto.randomUUID(),
    name: safeName,
    mimeType: canonicalMime,
    size: file.size,
    kind: 'document',
    dataUrl: `data:${canonicalMime};base64,${base64Body}`
  };
}

export function downloadNoticeAttachment(att: NoticeAttachment): boolean {
  const mime = (att.mimeType || '').toLowerCase().split(';')[0].trim();
  if (!ALLOWED_IMAGE_OUTPUT_MIMES.has(mime) && !ALLOWED_DOCUMENT_MIMES.has(mime)) {
    return false;
  }
  const raw = typeof att.dataUrl === 'string' ? att.dataUrl.trim() : '';
  const expectedPrefix = `data:${mime};base64,`;
  if (!raw.toLowerCase().startsWith(expectedPrefix)) {
    return false;
  }

  try {
    const base64 = raw.slice(expectedPrefix.length);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mime });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = att.name.replace(/[/\\<>:"|?*\x00-\x1f]/g, '_').trim() || 'attachment';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    return true;
  } catch {
    return false;
  }
}
