// Faithful local D1 binding mock backed by real SQLite (node:sqlite).
// Implements the documented Cloudflare D1 Worker Binding API:
//   prepare(sql).bind(...values).first([columnName])
//   prepare(sql).bind(...values).all()   -> D1Result
//   prepare(sql).bind(...values).run()   -> D1Result
//   batch(statements)                    -> D1Result[] in one SQLite transaction
//
// Reference: https://developers.cloudflare.com/d1/worker-api/
// Limitations vs real D1/Miniflare are documented in docs/p5.3.3-orders-api.md.

import { DatabaseSync } from 'node:sqlite';

const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;

function toD1Result(sql, bound, sqliteDb) {
  const start = performance.now();
  const isWrite = WRITE_SQL.test(sql);
  if (isWrite) {
    const info = sqliteDb.prepare(sql).run(...bound);
    return {
      success: true,
      meta: {
        served_by: 'local-sqlite-mock',
        duration: performance.now() - start,
        changes: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
        changed_db: Number(info.changes) > 0,
        rows_read: 0,
        rows_written: Number(info.changes),
      },
      results: [],
    };
  }
  const results = sqliteDb.prepare(sql).all(...bound);
  return {
    success: true,
    meta: {
      served_by: 'local-sqlite-mock',
      duration: performance.now() - start,
      changes: 0,
      last_row_id: 0,
      changed_db: false,
      rows_read: results.length,
      rows_written: 0,
    },
    results,
  };
}

export function createD1Binding(sqliteDb, options = {}) {
  function makeStatement(sql) {
    let bound = [];
    const statement = {
      bind(...values) {
        bound = values;
        return statement;
      },
      async first(columnName) {
        const rows = sqliteDb.prepare(sql).all(...bound);
        if (rows.length === 0) return null;
        const row = rows[0];
        return columnName === undefined ? row : (row[columnName] ?? null);
      },
      async all() {
        return toD1Result(sql, bound, sqliteDb);
      },
      async run() {
        return toD1Result(sql, bound, sqliteDb);
      },
      // Internal handle consumed by batch(); equivalent to D1PreparedStatement.
      __d1Statement: true,
      __sql: sql,
      __bound: () => bound,
    };
    return statement;
  }

  return {
    prepare: makeStatement,
    async batch(statements) {
      if (!Array.isArray(statements) || statements.some((s) => !s?.__d1Statement)) {
        throw new Error('D1_ERROR: batch expects D1PreparedStatement instances');
      }
      if (options.beforeBatch) await options.beforeBatch(statements);

      // Real SQLite transaction: D1 batch is all-or-nothing.
      sqliteDb.exec('BEGIN IMMEDIATE');
      const results = [];
      try {
        for (const statement of statements) {
          results.push(toD1Result(statement.__sql, statement.__bound(), sqliteDb));
        }
        sqliteDb.exec('COMMIT');
        return results;
      } catch (error) {
        sqliteDb.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
