import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // process.env (not env()) so `prisma generate` still works during `npm install`
  // when DATABASE_URL isn't set yet. Migrations still need it.
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
