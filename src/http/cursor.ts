export interface Cursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

// Returns null on a malformed token; callers turn that into a 400.
export function decodeCursor(token: string): Cursor | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(token, 'base64url').toString('utf8'),
    ) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as Cursor).createdAt === 'string' &&
      typeof (parsed as Cursor).id === 'string' &&
      /^\d+$/.test((parsed as Cursor).id) &&
      !Number.isNaN(Date.parse((parsed as Cursor).createdAt))
    ) {
      return parsed as Cursor;
    }
    return null;
  } catch {
    return null;
  }
}
