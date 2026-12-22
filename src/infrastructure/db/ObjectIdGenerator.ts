import { Types } from 'mongoose';

import type { IdGenerator } from '../../application/ports/IdGenerator';

export class ObjectIdGenerator implements IdGenerator {
  next(): string {
    return new Types.ObjectId().toHexString();
  }
}
