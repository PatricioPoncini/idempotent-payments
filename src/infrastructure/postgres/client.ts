import postgres from "postgres";

export type Sql = postgres.Sql;
export type Db = postgres.ISql;

export function createSql(url: string, max = 20): Sql {
  return postgres(url, {
    max,
    onnotice: () => {},
    types: {
      int8: {
        to: 20,
        from: [20],
        serialize: (v: number) => String(v),
        parse: (raw: string) => Number(raw),
      },
    },
  });
}
