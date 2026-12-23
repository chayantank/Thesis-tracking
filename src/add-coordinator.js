import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { openStore, Refused } from './store.js'

process.umask(0o077)
const [name, email] = process.argv.slice(2)
if (!name || !email) {
  console.error('Usage: npm run add-coordinator -- "Full name" email@address')
  process.exit(2)
}
const path = process.env.THESIS_DB ?? 'data/thesis.db'
mkdirSync(dirname(path), { recursive: true })
const store = openStore(path)
try {
  console.log(`Password for the first sign-in: ${await store.addCoordinator(name, email)}`)
} catch (error) {
  if (!(error instanceof Refused)) throw error
  console.error(error.message)
  process.exitCode = 1
}
store.close()
