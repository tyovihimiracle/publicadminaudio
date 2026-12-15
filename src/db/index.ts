import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(
    process.env.SQL_HOST ||
      process.env.DATABASE_URL ||
      process.env.POSTGRES_URL ||
      process.env.POSTGRES_PRISMA_URL ||
      process.env.DATABASE_URL_UNPOOLED ||
      process.env.POSTGRES_URL_NON_POOLING
  );
}

export const createPool = () => {
  if (!global._postgresPool) {
    const connectionString =
      process.env.DATABASE_URL ||
      process.env.POSTGRES_URL ||
      process.env.POSTGRES_PRISMA_URL ||
      process.env.DATABASE_URL_UNPOOLED ||
      process.env.POSTGRES_URL_NON_POOLING;

    const isServerless = Boolean(process.env.VERCEL);

    const connectionConfig =
      connectionString && !process.env.SQL_HOST
        ? {
            connectionString,
            ssl:
              process.env.DATABASE_SSL === 'false'
                ? false
                : { rejectUnauthorized: false },
            max: isServerless ? 5 : 10,
            idleTimeoutMillis: isServerless ? 10000 : 30000,
            connectionTimeoutMillis: 15000,
          }
        : {
            host: process.env.SQL_HOST,
            user: process.env.SQL_USER,
            password: process.env.SQL_PASSWORD,
            database: process.env.SQL_DB_NAME,
            max: isServerless ? 5 : 10,
            idleTimeoutMillis: isServerless ? 10000 : 30000,
            connectionTimeoutMillis: 15000,
          };

    global._postgresPool = new Pool(connectionConfig);

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
