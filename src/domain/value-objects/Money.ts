import { BadRequestError } from '../errors/AppError';

export class Money {
  private constructor(readonly piasters: number) {
    Object.freeze(this);
  }

  static fromPiasters(value: number): Money {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new BadRequestError('Amount must be a positive integer in piasters');
    }
    return new Money(value);
  }

  add(other: Money): Money {
    const sum = this.piasters + other.piasters;
    if (!Number.isSafeInteger(sum)) {
      throw new BadRequestError('Amount exceeds the maximum supported value');
    }
    return new Money(sum);
  }

  multiply(factor: number): Money {
    if (!Number.isSafeInteger(factor) || factor <= 0) {
      throw new BadRequestError('Multiplier must be a positive integer');
    }
    const product = this.piasters * factor;
    if (!Number.isSafeInteger(product)) {
      throw new BadRequestError('Amount exceeds the maximum supported value');
    }
    return new Money(product);
  }

  equals(other: Money): boolean {
    return this.piasters === other.piasters;
  }
}
