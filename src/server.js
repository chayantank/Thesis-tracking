import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createApp } from './app.js'
import { openStore } from './store.js'

process.umask(0o077) // the database holds every document: readable for its owner only
const port = Number(process.env.PORT ?? 4412)
let store, demo
if (process.argv.includes('--demo')) {
  // The demo lives in memory, so its accounts can never exist in a real database.
  const seed = await import('./demo.js')
  store = openStore(':memory:', seed.clock)
  demo = await seed.fill(store)
} else {
  const path = process.env.THESIS_DB ?? 'data/thesis.db'
  mkdirSync(dirname(path), { recursive: true })
  store = openStore(path)
}
const app = createApp(store, { demo, publicUrl: demo ? undefined : process.env.PUBLIC_URL })
const server = app.listen(port, '127.0.0.1', error => {
  if (error) throw error
  console.log(`Thesis tracking${demo ? ' demo' : ''}: http://localhost:${server.address().port}`)
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => { store.close(); process.exit(0) })
    setTimeout(() => process.exit(0), 3000).unref()
  })
}
