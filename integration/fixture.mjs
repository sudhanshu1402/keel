import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { PostgresStore } from '../dist/store/postgres.js';

export function connect(host) {
  const pool = new pg.Pool({
    host, port: 5432, user: 'keel_test', database: 'postgres',
    ssl: false, connectionTimeoutMillis: 3000, statement_timeout: 5000,
  });
  return { pool, store: new PostgresStore(pool) };
}

export async function isolated(fn) {
  const host = mkdtempSync('/tmp/keel-pg-');
  const dir = join(host, 'data');
  const run = (bin, ...args) => execFileSync(bin, args, { stdio: ['ignore', 'ignore', 'inherit'] });
  run('initdb', '-D', dir, '-U', 'keel_test', '-A', 'trust', '--no-locale', '-E', 'UTF8');
  run('pg_ctl', '-D', dir, '-l', join(host, 'server.log'), '-o',
    `-c listen_addresses='' -c unix_socket_permissions=0700 -k ${host} -p 5432`, '-w', 'start');
  const { pool, store } = connect(host);
  try {
    await store.initialize();
    return await fn({ pool, store, host });
  } finally {
    try {
      await pool.end();
    } finally {
      run('pg_ctl', '-D', dir, '-m', 'fast', '-w', 'stop');
      console.error('Stopped temporary cluster at ' + host);
    }
  }
}
