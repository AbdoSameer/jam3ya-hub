import { describe, expect, it } from 'vitest';

import { BadRequestError } from '../../../src/domain/errors/AppError';
import { Money } from '../../../src/domain/value-objects/Money';

const INVALID_AMOUNT_MESSAGE = 'Amount must be a positive integer in piasters';

const invalidAmounts: Array<[string, unknown]> = [
  ['zero', 0],
  ['a negative value', -1],
  ['a fractional value', 1.5],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['an unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ['a numeric string', '100'],
  ['null', null],
];

const invalidFactors: Array<[string, unknown]> = [
  ['zero', 0],
  ['a negative value', -2],
  ['a fractional value', 1.5],
  ['NaN', Number.NaN],
  ['an unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ['a numeric string', '3'],
];

describe('Money', () => {
  it('creates an immutable amount from positive integer piasters', () => {
    const money = Money.fromPiasters(15000);

    expect(money.piasters).toBe(15000);
    expect(Object.isFrozen(money)).toBe(true);
  });

  it('accepts Number.MAX_SAFE_INTEGER', () => {
    expect(Money.fromPiasters(Number.MAX_SAFE_INTEGER).piasters).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each(invalidAmounts)('rejects %s as an amount', (_label, value) => {
    expect(() => Money.fromPiasters(value as number)).toThrow(INVALID_AMOUNT_MESSAGE);
  });

  it('throws BadRequestError for invalid amounts', () => {
    expect(() => Money.fromPiasters(1.5)).toThrow(BadRequestError);
    expect(() => Money.fromPiasters(1.5)).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'BAD_REQUEST' }),
    );
  });

  it('adds amounts without mutating the operands', () => {
    const left = Money.fromPiasters(15000);
    const right = Money.fromPiasters(2500);

    const sum = left.add(right);

    expect(sum.piasters).toBe(17500);
    expect(left.piasters).toBe(15000);
    expect(right.piasters).toBe(2500);
  });

  it('compares amounts by value', () => {
    const amount = Money.fromPiasters(15000);

    expect(amount.equals(Money.fromPiasters(15000))).toBe(true);
    expect(amount.equals(Money.fromPiasters(15001))).toBe(false);
  });

  it('rejects addition that exceeds the safe integer range', () => {
    const almostMax = Money.fromPiasters(Number.MAX_SAFE_INTEGER - 1);

    expect(almostMax.add(Money.fromPiasters(1)).piasters).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => almostMax.add(Money.fromPiasters(2))).toThrow(
      'Amount exceeds the maximum supported value',
    );
  });

  it('multiplies by a positive integer without mutating the operand', () => {
    const contribution = Money.fromPiasters(15000);

    const pot = contribution.multiply(3);

    expect(pot.piasters).toBe(45000);
    expect(contribution.piasters).toBe(15000);
  });

  it.each(invalidFactors)('rejects %s as a multiplier', (_label, value) => {
    expect(() => Money.fromPiasters(15000).multiply(value as number)).toThrow(
      'Multiplier must be a positive integer',
    );
  });

  it('rejects multiplication that exceeds the safe integer range', () => {
    expect(() => Money.fromPiasters(Number.MAX_SAFE_INTEGER).multiply(2)).toThrow(
      'Amount exceeds the maximum supported value',
    );
  });
});
