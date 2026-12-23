import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import { syncAllIndexes } from '../../src/infrastructure/db/models';

export interface MongoTestDb {
  uri: string;
  clear(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Starts an isolated replica set for one test file. Indexes are synced
 * explicitly because autoIndex is disabled, which also verifies that the
 * schema index definitions are complete and finished building before tests.
 */
export async function setupMongoTestDb(): Promise<MongoTestDb> {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });

  await mongoose.connect(replSet.getUri('jam3ya_test'), { autoIndex: false });
  await syncAllIndexes();

  return {
    uri: replSet.getUri('jam3ya_test'),
    async clear(): Promise<void> {
      const db = mongoose.connection.db;
      if (!db) {
        throw new Error('MongoDB test connection is not ready');
      }
      const collections = await db.collections();
      await Promise.all(collections.map((collection) => collection.deleteMany({})));
    },
    async stop(): Promise<void> {
      await mongoose.disconnect();
      await replSet.stop();
    },
  };
}
