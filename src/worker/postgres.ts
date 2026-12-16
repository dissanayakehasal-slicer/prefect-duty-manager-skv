type QueryResult = { rows: any[]; rowCount: number | null };
type Queryable = { query: (sql: string, values?: unknown[]) => Promise<QueryResult> };
type Client = Queryable & { release: () => void };
type Pool = Queryable & { connect: () => Promise<Client> };

function replaceFunction(sql: string, name: string, replacement: (args: string) => string) {
  const matcher = new RegExp(`\\b${name}\\s*\\(`, 'gi');
  let result = '', cursor = 0, match: RegExpExecArray | null;
  while ((match = matcher.exec(sql))) {
    const opening = sql.indexOf('(', match.index);
    let depth = 1, quote = '', close = opening + 1;
    for (; close < sql.length && depth; close++) {
      const char = sql[close];
      if (quote) {
        if (char === quote && sql[close + 1] === quote) close++;
        else if (char === quote) quote = '';
      } else if (char === "'" || char === '"') quote = char;
      else if (char === '(') depth++;
      else if (char === ')') depth--;
    }
    if (depth) break;
    result += sql.slice(cursor, match.index) + replacement(sql.slice(opening + 1, close - 1));
    cursor = close;
    matcher.lastIndex = close;
  }
  return result + sql.slice(cursor);
}

function replacePlaceholders(sql: string) {
  let result = '', state: 'sql' | 'single' | 'double' | 'line' | 'block' = 'sql', parameter = 0;
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i], next = sql[i + 1];
    if (state === 'single' || state === 'double') {
      result += char;
      const quote = state === 'single' ? "'" : '"';
      if (char === quote && next === quote) result += sql[++i];
      else if (char === quote) state = 'sql';
    } else if (state === 'line') {
      result += char;
      if (char === '\n') state = 'sql';
    } else if (state === 'block') {
      result += char;
      if (char === '*' && next === '/') { result += sql[++i]; state = 'sql'; }
    } else if (char === "'") {
      state = 'single'; result += char;
    } else if (char === '"') {
      state = 'double'; result += char;
    } else if (char === '-' && next === '-') {
      state = 'line'; result += char + sql[++i];
    } else if (char === '/' && next === '*') {
      state = 'block'; result += char + sql[++i];
    } else if (char === '?') result += `$${++parameter}`;
    else result += char;
  }
  return result;
}

export function toPostgresSql(source: string) {
  let sql = source
    .replace(/\bdatetime\s*\(\s*'now'\s*,\s*'([+-])(\d+)\s+(minutes|hours|days)'\s*\)/gi,
      (_all, sign: string, amount: string, unit: string) =>
        `to_char((CURRENT_TIMESTAMP ${sign} INTERVAL '${amount} ${unit}') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`)
    .replace(/\bdatetime\s*\(\s*'now'\s*\)/gi,
      "to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')")
    .replace(/\bIS\s+\?/gi, 'IS NOT DISTINCT FROM ?');
  sql = replaceFunction(sql, 'json_object', args => `jsonb_build_object(${args})::text`);
  return replacePlaceholders(sql);
}

class PostgresStatement {
  private values: unknown[] = [];

  constructor(private readonly pool: Pool, private readonly source: string) {}

  bind(...values: unknown[]) {
    const statement = new PostgresStatement(this.pool, this.source);
    statement.values = values;
    return statement;
  }

  async first() {
    const result = await this.pool.query(toPostgresSql(this.source), this.values);
    return result.rows[0] ?? null;
  }

  async all() {
    const result = await this.pool.query(toPostgresSql(this.source), this.values);
    return { results: result.rows };
  }

  async run(client?: Queryable) {
    const result = await (client ?? this.pool).query(toPostgresSql(this.source), this.values);
    return { success: true, meta: { changes: result.rowCount ?? 0 } };
  }
}

export function createPostgresDatabase(pool: Pool) {
  return {
    dialect: 'postgres',
    prepare: (sql: string) => new PostgresStatement(pool, sql),
    async batch(statements: PostgresStatement[]) {
      const client = await pool.connect();
      let transactionStarted = false;
      try {
        await client.query('BEGIN');
        transactionStarted = true;
        await client.query('SELECT pg_advisory_xact_lock(804215, 1)');
        const results = [];
        for (const statement of statements) results.push(await statement.run(client));
        await client.query('COMMIT');
        return results;
      } catch (error) {
        if (transactionStarted) {
          try { await client.query('ROLLBACK'); }
          catch (rollbackError) { console.error('Database rollback failed', rollbackError); }
        }
        throw error;
      } finally {
        client.release();
      }
    }
  };
}
