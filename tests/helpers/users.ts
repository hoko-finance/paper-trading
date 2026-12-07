import { type SQL, sql } from 'drizzle-orm';
import { userCloudFields } from './cloud-fixtures';

export interface TestUser {
  id: string;
  privyDid: string;
  termsVersion?: string;
  email?: string;
}

export function testUsersInsert(...users: TestUser[]): SQL {
  const rows = users.map((u) => ({
    id: u.id,
    privy_did: u.privyDid,
    ...(u.termsVersion === undefined ? {} : { terms_version: u.termsVersion }),
    ...(u.email === undefined ? {} : { email: u.email }),
    ...userCloudFields(u.id),
  }));
  const first = rows[0];
  if (!first) throw new Error('testUsersInsert: no rows');
  const cols = Object.keys(first) as (keyof typeof first)[];
  for (const r of rows) {
    if (Object.keys(r).join() !== cols.join()) {
      throw new Error('testUsersInsert: rows must share the same columns');
    }
  }
  return sql`insert into hoko.users (${sql.join(
    cols.map((c) => sql.identifier(c)),
    sql`, `,
  )}) values ${sql.join(
    rows.map(
      (r) =>
        sql`(${sql.join(
          cols.map((c) => sql`${r[c]}`),
          sql`, `,
        )})`,
    ),
    sql`, `,
  )}`;
}
