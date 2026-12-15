import { createHash, timingSafeEqual } from 'node:crypto';

export function cronAuthorized(authorizationHeader, secret) {
    if (!secret) return false;
    const received = createHash('sha256').update(String(authorizationHeader ?? '')).digest();
    const expected = createHash('sha256').update(`Bearer ${secret}`).digest();
    return timingSafeEqual(received, expected);
}
