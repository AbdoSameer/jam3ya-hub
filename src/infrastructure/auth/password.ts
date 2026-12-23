import { randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import type { PasswordHasher } from '../../application/ports/PasswordHasher';

const scrypt = promisify(nodeScrypt);
const KEY_LENGTH = 64;
const SCHEME = 'scrypt';

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scrypt(password, salt, KEY_LENGTH)) as Buffer;
  return `${SCHEME}$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 3) {
    return false;
  }
  const [scheme, salt, value] = parts;
  if (scheme !== SCHEME || !salt || !value || !/^[0-9a-f]+$/i.test(value)) {
    return false;
  }
  const expected = Buffer.from(value, 'hex');
  if (expected.length !== KEY_LENGTH) {
    return false;
  }
  const actual = (await scrypt(password, salt, expected.length)) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export class ScryptPasswordHasher implements PasswordHasher {
  hash(password: string): Promise<string> {
    return hashPassword(password);
  }

  verify(password: string, encodedHash: string): Promise<boolean> {
    return verifyPassword(password, encodedHash);
  }
}
