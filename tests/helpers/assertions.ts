import { expect } from 'vitest';

interface ExpectedAppError {
  statusCode: number;
  code: string;
  message?: string;
}

export async function expectAppError(
  action: Promise<unknown>,
  expected: ExpectedAppError,
): Promise<void> {
  await expect(action).rejects.toMatchObject(expected);
}
