import { base64UrlDecodeString, base64UrlEncodeString } from './encoding';
import { ApiError } from './errors';

/** Keyset cursor over (created_at DESC, id DESC). */
export interface Cursor {
  createdAt: number;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return base64UrlEncodeString(`${c.createdAt}:${c.id}`);
}

export function decodeCursor(raw: string | undefined): Cursor | undefined {
  if (!raw) return undefined;
  try {
    const decoded = base64UrlDecodeString(raw);
    const match = /^(\d{1,15}):([a-z0-9_]{1,64})$/.exec(decoded);
    if (match) return { createdAt: Number(match[1]), id: match[2]! };
  } catch {
    // fall through
  }
  throw new ApiError('INVALID_REQUEST', 'cursor is invalid');
}
