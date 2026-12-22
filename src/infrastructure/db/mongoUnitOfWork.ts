import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose, { type Connection } from 'mongoose';

import type { UnitOfWork } from '../../application/ports/UnitOfWork';

const TRANSACTION_OPTIONS = {
  readConcern: { level: 'snapshot' as const },
  writeConcern: { w: 'majority' as const },
};

/**
 * Mongoose transaction wrapper. `transactionAsyncLocalStorage` makes every
 * Mongoose operation inside the callback join the active session, so
 * repositories do not accept a session parameter.
 */
export class MongoUnitOfWork implements UnitOfWork {
  private readonly active = new AsyncLocalStorage<true>();
  private readonly connection: Connection;

  constructor(connection: Connection = mongoose.connection) {
    this.connection = connection;
    connection.base.set('transactionAsyncLocalStorage', true);
  }

  async runInTransaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.active.getStore()) {
      return work();
    }

    return this.active.run(true, () =>
      this.connection.transaction(() => work(), TRANSACTION_OPTIONS),
    );
  }
}
