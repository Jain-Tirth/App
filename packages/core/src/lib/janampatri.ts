import type { Horoscope, JanampatriTicket } from '../types';

/** What the server accepts (spec/03 section 11); checked here first so a wrong file never leaves the device. */
export const JANAMPATRI_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export const JANAMPATRI_MAX_BYTES = 10 * 1024 * 1024;
export const JANAMPATRI_ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';

/** A plain-words reason the file cannot be used, or null when it can. */
export function janampatriFileProblem(file: { type: string; size: number }): string | null {
  if (!(JANAMPATRI_TYPES as readonly string[]).includes(file.type)) return 'Please upload your janampatri as a PDF, JPEG or PNG file.';
  if (file.size === 0) return 'That file is empty. Please choose the janampatri file again.';
  if (file.size > JANAMPATRI_MAX_BYTES) return 'That file is too large. Please choose a file under 10 MB.';
  return null;
}

export interface JanampatriUploadDeps {
  requestUpload(payload: { contentType: string; sizeBytes: number }): Promise<JanampatriTicket>;
  putToStorage(url: string, headers: Record<string, string>, body: Blob): Promise<void>;
  sha256Hex(blob: Blob): Promise<string>;
  complete(checksum: string): Promise<Horoscope>;
}

/**
 * Ticket, PUT the bytes straight to storage, SHA-256, complete. The server checks the stored bytes
 * and discards a bad upload itself; an unfinished ticket is replaced by the next attempt.
 */
export async function uploadJanampatri(deps: JanampatriUploadDeps, file: File): Promise<Horoscope> {
  const ticket = await deps.requestUpload({
    contentType: file.type,
    sizeBytes: file.size,
  });
  await deps.putToStorage(ticket.uploadUrl, ticket.headers, file);
  const checksum = await deps.sha256Hex(file);
  return deps.complete(checksum);
}

export function janampatriKindLabel(contentType: string): string {
  return contentType === 'application/pdf' ? 'PDF' : contentType === 'image/png' ? 'PNG image' : 'JPEG image';
}
