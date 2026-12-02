import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

type PrismaGlobal = typeof globalThis & { schoolDeskPrisma?: PrismaClient };
const globalForPrisma = globalThis as PrismaGlobal;

function getClient(): PrismaClient {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured. Copy .env.example to .env and set a PostgreSQL URL.");
  }

  if (!globalForPrisma.schoolDeskPrisma) {
    const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
    globalForPrisma.schoolDeskPrisma = new PrismaClient({
      adapter,
      log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    });
  }

  return globalForPrisma.schoolDeskPrisma;
}

/**
 * Lazy initialization keeps public/marketing routes and production builds usable
 * before a database URL is configured. Database-backed routes fail with a clear
 * configuration error instead of failing during module import.
 */
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = getClient();
    const value = Reflect.get(client, property, client) as unknown;
    return typeof value === "function" ? value.bind(client) : value;
  },
});
