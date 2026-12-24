import mongoose, { type Connection } from 'mongoose';

import { serializeError, type Logger } from '../observability/logger';

export interface MongoConnectionOptions {
  uri: string;
  logger: Logger;
  serverSelectionTimeoutMS?: number;
  autoIndex?: boolean;
}

const DEFAULT_SERVER_SELECTION_TIMEOUT_MS = 10_000;

export class MongoConnection {
  private readonly client: typeof mongoose;
  private readonly connection: Connection;
  private readonly uri: string;
  private readonly logger: Logger;
  private readonly serverSelectionTimeoutMS: number;
  private readonly autoIndex: boolean | undefined;
  private closing = false;

  constructor(options: MongoConnectionOptions, client: typeof mongoose = mongoose) {
    this.client = client;
    this.connection = client.connection;
    this.uri = options.uri;
    this.logger = options.logger;
    this.serverSelectionTimeoutMS =
      options.serverSelectionTimeoutMS ?? DEFAULT_SERVER_SELECTION_TIMEOUT_MS;
    this.autoIndex = options.autoIndex;

    this.registerEventHandlers();
  }

  private registerEventHandlers(): void {
    this.connection.on('connected', () => {
      this.logger.info('MongoDB connected');
    });

    this.connection.on('reconnected', () => {
      this.logger.info('MongoDB reconnected');
    });

    this.connection.on('disconnected', () => {
      if (this.closing) {
        this.logger.info('MongoDB disconnected');
      } else {
        this.logger.warn('MongoDB disconnected unexpectedly');
      }
    });

    this.connection.on('error', (error) => {
      this.logger.error('MongoDB connection error', { error: serializeError(error) });
    });
  }

  async connect(): Promise<void> {
    this.closing = false;
    await this.client.connect(this.uri, {
      serverSelectionTimeoutMS: this.serverSelectionTimeoutMS,
      ...(this.autoIndex === undefined ? {} : { autoIndex: this.autoIndex }),
    });
  }

  async disconnect(): Promise<void> {
    this.closing = true;
    await this.client.disconnect();
  }

  isConnected(): boolean {
    return this.connection.readyState === 1;
  }

  get databaseName(): string {
    return this.connection.name;
  }
}
