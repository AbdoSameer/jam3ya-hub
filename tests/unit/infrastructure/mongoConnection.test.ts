import { EventEmitter } from 'node:events';
import type mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';

import { MongoConnection } from '../../../src/infrastructure/db/mongoConnection';
import { createTestLogger } from '../../helpers/testLogger';

class FakeConnection extends EventEmitter {
  readyState = 0;
}

function createFakeClient() {
  const connection = new FakeConnection();

  const client = {
    connection,
    connect: vi.fn(async () => {
      connection.readyState = 1;
      connection.emit('connected');
    }),
    disconnect: vi.fn(async () => {
      connection.readyState = 0;
      connection.emit('disconnected');
    }),
  };

  return { client: client as unknown as typeof mongoose, rawClient: client, connection };
}

describe('MongoConnection', () => {
  it('connects with the configured URI and timeout and logs the connection', async () => {
    const { client, rawClient } = createFakeClient();
    const { logger, entries } = createTestLogger();
    const mongo = new MongoConnection(
      {
        uri: 'mongodb://127.0.0.1:27017/jam3ya_hub',
        logger,
        serverSelectionTimeoutMS: 5000,
      },
      client,
    );

    expect(mongo.isConnected()).toBe(false);

    await mongo.connect();

    expect(rawClient.connect).toHaveBeenCalledWith('mongodb://127.0.0.1:27017/jam3ya_hub', {
      serverSelectionTimeoutMS: 5000,
    });
    expect(mongo.isConnected()).toBe(true);
    expect(entries()).toContainEqual(
      expect.objectContaining({ level: 'info', message: 'MongoDB connected' }),
    );
  });

  it('uses a 10 second server selection timeout by default', async () => {
    const { client, rawClient } = createFakeClient();
    const { logger } = createTestLogger();
    const mongo = new MongoConnection(
      { uri: 'mongodb://127.0.0.1:27017/jam3ya_hub', logger },
      client,
    );

    await mongo.connect();

    expect(rawClient.connect).toHaveBeenCalledWith('mongodb://127.0.0.1:27017/jam3ya_hub', {
      serverSelectionTimeoutMS: 10_000,
    });
  });

  it('passes autoIndex to the driver when it is configured', async () => {
    const { client, rawClient } = createFakeClient();
    const { logger } = createTestLogger();
    const mongo = new MongoConnection(
      {
        uri: 'mongodb://127.0.0.1:27017/jam3ya_hub',
        logger,
        serverSelectionTimeoutMS: 5000,
        autoIndex: false,
      },
      client,
    );

    await mongo.connect();

    expect(rawClient.connect).toHaveBeenCalledWith('mongodb://127.0.0.1:27017/jam3ya_hub', {
      serverSelectionTimeoutMS: 5000,
      autoIndex: false,
    });
  });

  it('logs intentional disconnects at info level and updates connection state', async () => {
    const { client, rawClient } = createFakeClient();
    const { logger, entries } = createTestLogger();
    const mongo = new MongoConnection(
      { uri: 'mongodb://127.0.0.1:27017/jam3ya_hub', logger },
      client,
    );
    await mongo.connect();

    await mongo.disconnect();

    expect(rawClient.disconnect).toHaveBeenCalledTimes(1);
    expect(mongo.isConnected()).toBe(false);
    expect(entries()).toContainEqual(
      expect.objectContaining({ level: 'info', message: 'MongoDB disconnected' }),
    );
    expect(entries()).not.toContainEqual(
      expect.objectContaining({ message: 'MongoDB disconnected unexpectedly' }),
    );
  });

  it('warns when the database disconnects unexpectedly', async () => {
    const { client, connection } = createFakeClient();
    const { logger, entries } = createTestLogger();
    const mongo = new MongoConnection(
      { uri: 'mongodb://127.0.0.1:27017/jam3ya_hub', logger },
      client,
    );
    await mongo.connect();

    connection.readyState = 0;
    connection.emit('disconnected');

    expect(mongo.isConnected()).toBe(false);
    expect(entries()).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'MongoDB disconnected unexpectedly' }),
    );
  });

  it('logs connection errors and reconnects', async () => {
    const { client, connection } = createFakeClient();
    const { logger, entries } = createTestLogger();
    new MongoConnection({ uri: 'mongodb://127.0.0.1:27017/jam3ya_hub', logger }, client);

    connection.emit('error', new Error('connection reset'));
    connection.emit('reconnected');

    expect(entries()).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'MongoDB connection error',
        error: expect.objectContaining({ message: 'connection reset' }),
      }),
    );
    expect(entries()).toContainEqual(
      expect.objectContaining({ level: 'info', message: 'MongoDB reconnected' }),
    );
  });
});
