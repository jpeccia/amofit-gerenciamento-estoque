#!/usr/bin/env node
/**
 * Backup do banco em arquivos (só LEITURA: não altera nada no banco).
 *
 * Uso:  npm run backup
 * Saída: backups/AAAA-MM-DD_HHhMM/<tabela>.json + schema.json + manifest.json
 *
 * - Lê o DATABASE_URL do .env (ou da variável de ambiente).
 * - Tudo numa transação READ ONLY + REPEATABLE READ: as tabelas saem do mesmo instante.
 * - Sessões de login e códigos de verificação ficam de fora (são temporários).
 * - A pasta backups/ está no .gitignore: os dados (nomes e telefones de clientes)
 *   nunca vão para o GitHub. Guarde a pasta num lugar seguro.
 */
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const SKIP = new Set(['session', 'verification'])

function readDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const envFile = path.join(process.cwd(), '.env')
  if (!fs.existsSync(envFile)) return null
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.*)\s*$/)
    if (m) return m[1].replace(/^['"]|['"]$/g, '')
  }
  return null
}

function stamp(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d)
  const get = (t) => parts.find((p) => p.type === t)?.value
  return `${get('year')}-${get('month')}-${get('day')}_${get('hour')}h${get('minute')}`
}

const url = readDatabaseUrl()
if (!url) {
  console.error('DATABASE_URL não encontrado (.env ou variável de ambiente).')
  process.exit(1)
}

const TABLES_SQL = `select table_name from information_schema.tables
  where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
const COLUMNS_SQL = `select table_name, column_name, data_type, is_nullable, column_default, ordinal_position
  from information_schema.columns where table_schema = 'public' order by table_name, ordinal_position`
const selectAll = (name) => `select * from "${name.replace(/"/g, '""')}"`

/** Caminho 1: conexão Postgres normal (porta 5432), numa transação só de leitura. */
async function viaPostgres() {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10000 })
  await client.connect()
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const tables = (await client.query(TABLES_SQL)).rows.map((r) => r.table_name)
    const columns = (await client.query(COLUMNS_SQL)).rows
    const data = {}
    for (const name of tables) if (!SKIP.has(name)) data[name] = (await client.query(selectAll(name))).rows
    await client.query('COMMIT')
    return { tables, columns, data }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    await client.end()
  }
}

/**
 * Caminho 2: API HTTPS do Neon (porta 443), para redes que bloqueiam a 5432.
 * As consultas vão num lote só, só de leitura e no mesmo instante (RepeatableRead).
 */
async function viaNeonHttp() {
  const host = new URL(url).hostname
  const run = async (queries) => {
    const res = await fetch(`https://${host}/sql`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Neon-Connection-String': url,
        'Neon-Raw-Text-Output': 'false',
        'Neon-Array-Mode': 'false',
        'Neon-Batch-Isolation-Level': 'RepeatableRead',
        'Neon-Batch-Read-Only': 'true',
      },
      body: JSON.stringify({ queries: queries.map((query) => ({ query, params: [] })) }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
    const json = await res.json()
    return json.results.map((r) => r.rows)
  }
  const [tableRows, columns] = await run([TABLES_SQL, COLUMNS_SQL])
  const tables = tableRows.map((r) => r.table_name)
  const wanted = tables.filter((t) => !SKIP.has(t))
  const results = await run(wanted.map(selectAll))
  const data = {}
  wanted.forEach((name, i) => (data[name] = results[i]))
  return { tables, columns, data }
}

let snapshot
let via = 'Postgres (5432)'
try {
  snapshot = await viaPostgres()
} catch (err) {
  console.log(`Conexão Postgres falhou (${err?.code || (err instanceof Error ? err.message : err)}). Tentando pela API HTTPS do Neon…`)
  via = 'Neon HTTPS (443)'
  try {
    snapshot = await viaNeonHttp()
  } catch (err2) {
    console.error('Falha no backup:', err2 instanceof Error ? err2.message : err2)
    process.exit(1)
  }
}

const outDir = path.join(process.cwd(), 'backups', stamp())
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'schema.json'), JSON.stringify(snapshot.columns, null, 2))
const manifest = { createdAt: new Date().toISOString(), via, tables: {}, skipped: [...SKIP].filter((t) => snapshot.tables.includes(t)) }
for (const [name, rows] of Object.entries(snapshot.data)) {
  fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(rows, null, 2))
  manifest.tables[name] = rows.length
  console.log(`  ${name.padEnd(22)} ${String(rows.length).padStart(6)} linhas`)
}
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
console.log(`\nBackup salvo em: ${path.relative(process.cwd(), outDir)} (via ${via})`)
