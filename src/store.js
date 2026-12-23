// All rules live here: every function that touches a document loads the person and the document
// again inside one transaction and checks what this person may do before it reads or writes.
import { DatabaseSync } from 'node:sqlite'
import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { isIPv6 } from 'node:net'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
export const MAX_FILE = 20 * 1024 * 1024
export const MAX_PER_AUTHOR = 500 * 1024 * 1024
export const LIST_LIMIT = 200
const SESSION_MS = 12 * 3600_000
const ATTEMPT_WINDOW_MS = 15 * 60_000

export class Refused extends Error {
  constructor(status, message) { super(message); this.status = status }
}
const refuse = (status, message) => { throw new Refused(status, message) }
const notFound = () => refuse(404, 'There is no such page, or it is not yours to see.')

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('author', 'reviewer', 'coordinator')),
  password TEXT NOT NULL, temporary INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS attempts (key TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS attempts_key ON attempts (key, at);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, author INTEGER NOT NULL REFERENCES users,
  status TEXT NOT NULL CHECK (status IN ('submitted', 'in_review', 'changes', 'accepted', 'closed')),
  version INTEGER NOT NULL, tag TEXT UNIQUE, due TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS documents_author ON documents (author);
CREATE TABLE IF NOT EXISTS versions (
  doc INTEGER NOT NULL REFERENCES documents, n INTEGER NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL,
  sha256 TEXT NOT NULL, at INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (doc, n)
) STRICT;
CREATE TABLE IF NOT EXISTS reviewers (
  doc INTEGER NOT NULL REFERENCES documents, user INTEGER NOT NULL REFERENCES users, PRIMARY KEY (doc, user)
) STRICT;
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, doc INTEGER REFERENCES documents, n INTEGER, who INTEGER REFERENCES users,
  kind TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS events_doc ON events (doc, id);
CREATE UNIQUE INDEX IF NOT EXISTS one_decision ON events (doc, n, who) WHERE kind IN ('accept', 'changes');
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS versions_no_update BEFORE UPDATE ON versions BEGIN SELECT RAISE(ABORT, 'versions are append-only'); END;
CREATE TRIGGER IF NOT EXISTS versions_no_delete BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'versions are append-only'); END;
`

// Control characters and the marks that reverse text direction can disguise a name.
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu
function line(value, max, what) {
  const clean = typeof value === 'string' ? value.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim() : ''
  if (!clean) refuse(400, `${what} is missing.`)
  if (clean.length > max) refuse(400, `${what} is too long: at most ${max} characters.`)
  return clean
}
function paragraph(value, what, required = true) {
  const clean = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(HIDDEN, c => c === '\n' ? c : ' ').trim() : ''
  if (!clean && required) refuse(400, `${what} is missing.`)
  if (clean.length > 5000) refuse(400, `${what} is too long: at most 5000 characters.`)
  return clean
}

export function checkPdf(file) {
  if (!file?.data?.length) refuse(400, 'Choose a PDF file.')
  if (file.data.length > MAX_FILE) refuse(413, 'The file is larger than 20 MB.')
  const data = Buffer.from(file.data)
  if (!/\.pdf$/i.test(file.name) || data.subarray(0, 5).toString('latin1') !== '%PDF-') refuse(400, 'Only PDF files are accepted.')
  const end = data.subarray(-1024).toString('latin1')
  if (!end.includes('startxref') || !end.includes('%%EOF')) refuse(400, 'This PDF is damaged or was cut off. Export it again and retry.')
  const name = file.name.split(/[\\/]/).pop().replace(HIDDEN, '').trim()
  return { data, name: name.length > 120 ? name.slice(0, 116) + '.pdf' : name, sha256: createHash('sha256').update(data).digest('hex') }
}

const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
async function hashPassword(password) {
  const salt = randomBytes(16)
  return `${salt.toString('base64')}$${(await scrypt(password, salt, 32, COST)).toString('base64')}`
}
async function verifyPassword(password, stored) {
  const [salt, hash] = stored.split('$').map(part => Buffer.from(part, 'base64'))
  return timingSafeEqual(hash, await scrypt(password, salt, 32, COST))
}
// One household or office usually holds a whole /64 of IPv6 addresses, so those count as one.
function network(ip) {
  if (!isIPv6(ip) || ip.includes('.')) return ip
  const [left, right] = ip.split('%')[0].split('::').map(part => part ? part.split(':') : [])
  const groups = right ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':')
}
const NOBODY = await hashPassword(randomBytes(16).toString('hex'))
const tokenHash = token => createHash('sha256').update(token).digest('hex')
export const csrfFor = token => createHmac('sha256', token).update('csrf').digest('base64url')

const isFinished = doc => doc.status === 'accepted' || doc.status === 'closed'
const ROLE_FOR = {
  version: 'author', decide: 'reviewer',
  assign: 'coordinator', unassign: 'coordinator', due: 'coordinator', tag: 'coordinator', close: 'coordinator',
}

// The one permission table. Returns undefined when allowed, otherwise [status, reason].
export function refusal(person, doc, action) {
  if (ROLE_FOR[action] && person.role !== ROLE_FOR[action]) return [403, 'Your role does not allow this.']
  if (action === 'tag') return
  if (isFinished(doc)) return [409, 'This document is finished and can no longer change.']
  const decided = doc.reviews.filter(r => r.n === doc.version)
  if (action === 'version' && doc.status === 'in_review' && decided.length) {
    return [409, 'A reviewer has already decided on this version. You can upload the next one when all reviews are in.']
  }
  if (action === 'decide') {
    if (doc.status !== 'in_review') return [409, 'This version is no longer in review.']
    if (decided.some(r => r.who === person.id)) return [409, 'You have already decided on this version.']
  }
}

export function openStore(path, now = Date.now) {
  const db = new DatabaseSync(path, { timeout: 5000 })
  // With recursive triggers, INSERT OR REPLACE cannot replace a history entry either.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA recursive_triggers = ON;')
  // The lower() of SQLite only knows English letters.
  db.function('fold', { deterministic: true }, text => text.toLowerCase())
  db.exec(SCHEMA)
  const cache = new Map()
  const sql = text => cache.get(text) ?? cache.set(text, db.prepare(text)).get(text)

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }

  const today = () => new Date(now()).toLocaleDateString('en-CA')
  const record = (who, kind, text = '', doc = null, n = null) =>
    sql('INSERT INTO events (doc, n, who, kind, text, at) VALUES (?, ?, ?, ?, ?, ?)').run(doc, n, who, kind, text, now())

  function activePerson(id, role) {
    const person = sql('SELECT id, name, email, role, temporary FROM users WHERE id = ? AND active = 1').get(id)
    if (!person || person.temporary) refuse(403, 'Your account cannot do this now.')
    if (role && person.role !== role) refuse(403, 'Your role does not allow this.')
    return person
  }

  // The only way to a document: people who may not see it get the same answer as for one that does not exist.
  function visible(person, id) {
    const doc = sql(`SELECT d.*, u.name AS author_name, u.active AS author_active FROM documents d JOIN users u ON u.id = d.author WHERE d.id = :id AND
      (:role = 'coordinator' OR (:role = 'author' AND d.author = :person) OR
       (:role = 'reviewer' AND EXISTS (SELECT 1 FROM reviewers r WHERE r.doc = d.id AND r.user = :person)))`)
      .get({ id, role: person.role, person: person.id }) ?? notFound()
    doc.reviewers = sql('SELECT u.id, u.name, u.active FROM reviewers r JOIN users u ON u.id = r.user WHERE r.doc = ? ORDER BY u.name').all(id)
    doc.reviews = sql(`SELECT e.n, e.who, u.name, e.kind, e.text, e.at FROM events e JOIN users u ON u.id = e.who
      WHERE e.doc = ? AND e.kind IN ('accept', 'changes') ORDER BY e.id`).all(id)
    return doc
  }

  function change(personId, docId, action, work) {
    return transaction(() => {
      const person = activePerson(personId)
      const doc = visible(person, docId)
      const no = refusal(person, doc, action)
      if (no) refuse(...no)
      return work(doc, person)
    })
  }

  const setStatus = (doc, status) => sql('UPDATE documents SET status = ? WHERE id = ?').run(status, doc)

  // Moves a document on once nobody's review is missing. Runs inside the transaction of the last change.
  function settle(person, id) {
    const doc = visible({ role: 'coordinator', id: null }, id)
    if (doc.status !== 'in_review') return
    const decided = doc.reviews.filter(r => r.n === doc.version)
    if (!doc.reviewers.length) return setStatus(id, 'submitted')
    if (doc.reviewers.some(r => !decided.some(d => d.who === r.id))) return
    const status = decided.some(d => d.kind === 'changes') ? 'changes' : 'accepted'
    sql('UPDATE documents SET status = ?, due = NULL WHERE id = ?').run(status, id)
    if (status === 'accepted') record(person.id, 'accepted', '', id, doc.version)
  }

  function saveVersion(person, doc, n, pdf) {
    const used = sql('SELECT coalesce(sum(v.size), 0) AS total FROM versions v JOIN documents d ON d.id = v.doc WHERE d.author = ?').get(person.id).total
    if (used + pdf.data.length > MAX_PER_AUTHOR) refuse(413, 'Your documents already use the 500 MB each author has.')
    sql('INSERT INTO versions (doc, n, name, size, sha256, at, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(doc, n, pdf.name, pdf.data.length, pdf.sha256, now(), pdf.data)
    record(person.id, n === 1 ? 'submitted' : 'version', pdf.name, doc, n)
  }
  // Also catches a form that was sent twice.
  function refuseSameFile(person, pdf) {
    if (sql(`SELECT 1 FROM documents d JOIN versions v ON v.doc = d.id AND v.n = d.version
      WHERE d.author = ? AND v.sha256 = ? AND d.status NOT IN ('accepted', 'closed')`).get(person.id, pdf.sha256)) {
      refuse(409, 'You have already submitted this exact file.')
    }
  }

  async function newUser({ email, name, role }) {
    email = line(email, 200, 'The email address').toLowerCase()
    name = line(name, 100, 'The name')
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) refuse(400, 'This is not an email address.')
    if (!['author', 'reviewer', 'coordinator'].includes(role)) refuse(400, 'Choose a role.')
    const password = randomBytes(12).toString('base64url')
    return { email, name, role, password, hash: await hashPassword(password) }
  }
  function insertUser(user, by) {
    if (sql('SELECT 1 FROM users WHERE email = ?').get(user.email)) refuse(409, 'There is already an account with this email address.')
    const { lastInsertRowid } = sql('INSERT INTO users (email, name, role, password) VALUES (?, ?, ?, ?)').run(user.email, user.name, user.role, user.hash)
    record(by, 'account_created', `${user.name}, ${user.role}`)
    return Number(lastInsertRowid)
  }
  const endSessions = user => sql('DELETE FROM sessions WHERE user = ?').run(user)
  function startSession(user) {
    const token = randomBytes(32).toString('base64url')
    sql('DELETE FROM sessions WHERE expires <= ?').run(now())
    sql('INSERT INTO sessions (token_hash, user, expires) VALUES (?, ?, ?)').run(tokenHash(token), user, now() + SESSION_MS)
    return token
  }

  // The attempt is counted before the password is checked, so parallel guesses cannot slip past the limit.
  function countAttempt(email, ip) {
    const since = now() - ATTEMPT_WINDOW_MS
    ip = network(ip)
    // An address that has not failed yet always gets one attempt, so strangers cannot lock the owner of an account out.
    const fresh = !sql('SELECT 1 FROM attempts WHERE key = ? AND at > ?').get(`pair ${email} ${ip}`, since)
    const keys = [[`pair ${email} ${ip}`, 5], [`ip ${ip}`, 30], [`email ${email}`, fresh ? Infinity : 50]]
    transaction(() => {
      sql('DELETE FROM attempts WHERE at <= ?').run(since)
      for (const [key, limit] of keys) {
        if (sql('SELECT count(*) AS n FROM attempts WHERE key = ?').get(key).n >= limit) {
          refuse(429, 'Too many attempts. Wait 15 minutes and try again.')
        }
      }
      for (const [key] of keys) sql('INSERT INTO attempts (key, at) VALUES (?, ?)').run(key, now())
    })
    return () => { for (const [key] of keys) sql('DELETE FROM attempts WHERE rowid = (SELECT max(rowid) FROM attempts WHERE key = ?)').run(key) }
  }

  return {
    db, today,
    close: () => db.close(),

    async signIn(email, password, ip) {
      email = typeof email === 'string' ? email.trim().toLowerCase().slice(0, 200) : ''
      password = typeof password === 'string' ? password.slice(0, 200) : ''
      const forgive = countAttempt(email, ip)
      const user = sql('SELECT id, password FROM users WHERE email = ? AND active = 1').get(email)
      const right = await verifyPassword(password, user?.password ?? NOBODY)
      if (!user || !right) refuse(401, 'Email address or password is wrong.')
      return transaction(() => {
        // The account may have changed while the password was being checked.
        if (!sql('SELECT 1 FROM users WHERE id = ? AND active = 1 AND password = ?').get(user.id, user.password)) refuse(401, 'Email address or password is wrong.')
        forgive()
        return startSession(user.id)
      })
    },
    session: token => sql(`SELECT u.id, u.name, u.email, u.role, u.temporary FROM sessions s JOIN users u ON u.id = s.user
      WHERE s.token_hash = ? AND s.expires > ? AND u.active = 1`).get(tokenHash(token), now()),
    signOut: token => sql('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token)),

    async changePassword(personId, current, next, ip) {
      if (typeof next !== 'string' || next.length < 12 || next.length > 200) refuse(400, 'The new password needs 12 to 200 characters.')
      if (next === current) refuse(400, 'The new password is the same as the current one.')
      const user = sql('SELECT email, password FROM users WHERE id = ? AND active = 1').get(personId) ?? refuse(403, 'Your account cannot do this now.')
      const forgive = countAttempt(user.email.toLowerCase(), ip)
      if (!await verifyPassword(String(current ?? '').slice(0, 200), user.password)) refuse(400, 'The current password is wrong.')
      const hash = await hashPassword(next)
      return transaction(() => {
        const { changes } = sql('UPDATE users SET password = ?, temporary = 0 WHERE id = ? AND active = 1 AND password = ?').run(hash, personId, user.password)
        if (!changes) refuse(409, 'The password was changed in the meantime.')
        forgive()
        endSessions(personId)
        record(personId, 'password_changed')
        return startSession(personId)
      })
    },

    // For the command line only: the first coordinator is created by whoever runs the server.
    async addCoordinator(name, email) {
      const user = await newUser({ name, email, role: 'coordinator' })
      transaction(() => insertUser(user, null))
      return user.password
    },
    async addPerson(personId, fields) {
      activePerson(personId, 'coordinator')
      const user = await newUser(fields)
      const id = transaction(() => { activePerson(personId, 'coordinator'); return insertUser(user, personId) })
      return { id, name: user.name, email: user.email, password: user.password }
    },
    async resetPassword(personId, userId) {
      activePerson(personId, 'coordinator')
      if (personId === userId) refuse(409, 'Change your own password on the password page.')
      const password = randomBytes(12).toString('base64url')
      const hash = await hashPassword(password)
      return transaction(() => {
        activePerson(personId, 'coordinator')
        const user = sql('SELECT name, email FROM users WHERE id = ?').get(userId) ?? notFound()
        sql('UPDATE users SET password = ?, temporary = 1 WHERE id = ?').run(hash, userId)
        endSessions(userId)
        record(personId, 'password_reset', user.name)
        return { ...user, password }
      })
    },
    setActive: (personId, userId, active) => transaction(() => {
      activePerson(personId, 'coordinator')
      if (personId === userId) refuse(409, 'You cannot close your own account.')
      const user = sql('SELECT name FROM users WHERE id = ?').get(userId) ?? notFound()
      sql('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, userId)
      if (!active) endSessions(userId)
      record(personId, active ? 'account_opened' : 'account_closed', user.name)
    }),
    people(personId) {
      activePerson(personId, 'coordinator')
      return {
        users: sql('SELECT id, name, email, role, active, temporary FROM users ORDER BY active DESC, name').all(),
        events: sql('SELECT e.kind, e.text, e.at, u.name FROM events e LEFT JOIN users u ON u.id = e.who WHERE e.doc IS NULL ORDER BY e.id DESC LIMIT 50').all(),
      }
    },

    // Unfinished documents first, the earliest due date on top. `waiting` names whoever has to act next.
    list(personId, query = '') {
      const person = activePerson(personId)
      return sql(`SELECT d.id, d.title, d.status, d.version, d.tag, d.due, a.name AS author_name,
          CASE d.status WHEN 'submitted' THEN 'the coordinator' WHEN 'changes' THEN a.name
            WHEN 'in_review' THEN (SELECT group_concat(u.name, ', ') FROM reviewers r JOIN users u ON u.id = r.user WHERE r.doc = d.id
              AND NOT EXISTS (SELECT 1 FROM events e WHERE e.doc = d.id AND e.n = d.version AND e.who = r.user AND e.kind IN ('accept', 'changes')))
          END AS waiting,
          CASE :role WHEN 'coordinator' THEN d.status = 'submitted' OR (d.status = 'in_review' AND EXISTS (SELECT 1 FROM reviewers r
              JOIN users u ON u.id = r.user WHERE r.doc = d.id AND u.active = 0)) OR (d.status = 'changes' AND a.active = 0)
            WHEN 'author' THEN d.status = 'changes'
            ELSE d.status = 'in_review' AND NOT EXISTS (SELECT 1 FROM events e WHERE e.doc = d.id AND e.n = d.version AND e.who = :person AND e.kind IN ('accept', 'changes'))
          END AS mine
        FROM documents d JOIN users a ON a.id = d.author
        WHERE (:role = 'coordinator' OR (:role = 'author' AND d.author = :person) OR
          (:role = 'reviewer' AND EXISTS (SELECT 1 FROM reviewers r WHERE r.doc = d.id AND r.user = :person)))
          AND (:query = '' OR d.tag = :query OR instr(fold(d.title), fold(:query)) OR instr(fold(a.name), fold(:query)))
        ORDER BY d.tag IS :query DESC, d.status IN ('accepted', 'closed'), mine DESC, d.due IS NULL, d.due, d.id DESC LIMIT ${LIST_LIMIT + 1}`)
        .all({ role: person.role, person: person.id, query: String(query).trim().slice(0, 200) })
    },
    byTag(personId, tag) {
      const row = sql('SELECT id FROM documents WHERE tag = ?').get(String(tag)) ?? notFound()
      return visible(activePerson(personId), row.id).id
    },
    document(personId, id) {
      const person = activePerson(personId)
      const doc = visible(person, id)
      doc.versions = sql('SELECT n, name, size, at FROM versions WHERE doc = ? ORDER BY n DESC').all(id)
      doc.events = sql('SELECT e.n, e.kind, e.text, e.at, u.name, u.role FROM events e JOIN users u ON u.id = e.who WHERE e.doc = ? ORDER BY e.id DESC').all(id)
      if (person.role === 'coordinator') {
        doc.candidates = sql(`SELECT id, name FROM users WHERE role = 'reviewer' AND active = 1
          AND id NOT IN (SELECT user FROM reviewers WHERE doc = ?) ORDER BY name`).all(id)
      }
      return doc
    },
    file(personId, id, n) {
      visible(activePerson(personId), id)
      return sql('SELECT data FROM versions WHERE doc = ? AND n = ?').get(id, n)?.data ?? notFound()
    },

    // Asked before a large upload is read; the upload itself checks again.
    mayUpload(personId, docId) {
      const person = activePerson(personId, 'author')
      if (docId === undefined) return
      const no = refusal(person, visible(person, docId), 'version')
      if (no) refuse(...no)
    },
    submit(personId, title, file) {
      const pdf = checkPdf(file)
      title = line(title, 200, 'The title')
      return transaction(() => {
        const person = activePerson(personId, 'author')
        refuseSameFile(person, pdf)
        const id = Number(sql(`INSERT INTO documents (title, author, status, version) VALUES (?, ?, 'submitted', 1)`).run(title, person.id).lastInsertRowid)
        saveVersion(person, id, 1, pdf)
        return id
      })
    },
    addVersion(personId, docId, after, file) {
      const pdf = checkPdf(file)
      return change(personId, docId, 'version', (doc, person) => {
        if (after !== doc.version) refuse(409, 'There is already a newer version. Reload the page first.')
        refuseSameFile(person, pdf)
        saveVersion(person, docId, doc.version + 1, pdf)
        // The author's own due date is met. A replaced file does not move the due date of the reviewers.
        sql('UPDATE documents SET version = ?, status = ?, due = ? WHERE id = ?')
          .run(doc.version + 1, doc.reviewers.length ? 'in_review' : 'submitted', doc.status === 'changes' ? null : doc.due, docId)
      })
    },
    comment: (personId, docId, text) => change(personId, docId, 'comment', (doc, person) => {
      record(person.id, 'comment', paragraph(text, 'The comment'), docId, doc.version)
    }),
    decide: (personId, docId, n, verdict, note) => change(personId, docId, 'decide', (doc, person) => {
      if (n !== doc.version) refuse(409, 'A newer version has arrived. Read it before you decide.')
      if (!['accept', 'changes'].includes(verdict)) refuse(400, 'Choose a decision.')
      note = paragraph(note, 'The note', false)
      if (verdict === 'changes' && !note) refuse(400, 'Write what should change.')
      record(person.id, verdict, note, docId, n)
      settle(person, docId)
    }),
    assign: (personId, docId, reviewer) => change(personId, docId, 'assign', (doc, person) => {
      const user = sql(`SELECT name FROM users WHERE id = ? AND role = 'reviewer' AND active = 1`).get(reviewer) ?? refuse(400, 'Choose a reviewer.')
      if (doc.reviewers.some(r => r.id === reviewer)) refuse(409, `${user.name} already reviews this document.`)
      sql('INSERT INTO reviewers (doc, user) VALUES (?, ?)').run(docId, reviewer)
      if (doc.status === 'submitted') setStatus(docId, 'in_review')
      record(person.id, 'assigned', user.name, docId, doc.version)
    }),
    unassign: (personId, docId, reviewer) => change(personId, docId, 'unassign', (doc, person) => {
      const user = doc.reviewers.find(r => r.id === reviewer) ?? refuse(409, 'This person does not review the document.')
      if (doc.status === 'in_review' && doc.reviews.some(r => r.n === doc.version && r.who === reviewer)) {
        refuse(409, `${user.name} has already decided on this version.`)
      }
      sql('DELETE FROM reviewers WHERE doc = ? AND user = ?').run(docId, reviewer)
      record(person.id, 'unassigned', user.name, docId, doc.version)
      settle(person, docId)
    }),
    setDue: (personId, docId, due) => change(personId, docId, 'due', (doc, person) => {
      due ||= null
      if (due !== null) {
        const time = typeof due === 'string' && /^\d{4}-\d\d-\d\d$/.test(due) ? Date.parse(due) : NaN
        if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== due) refuse(400, 'This is not a date.')
        if (due < today()) refuse(400, 'The due date is in the past.')
      }
      sql('UPDATE documents SET due = ? WHERE id = ?').run(due, docId)
      record(person.id, 'due', due ?? '', docId, doc.version)
    }),
    setTag: (personId, docId, tag) => change(personId, docId, 'tag', (doc, person) => {
      tag = typeof tag === 'string' ? tag.trim() || null : null
      if (tag !== null && !/^\d{1,24}$/.test(tag)) refuse(400, 'A tag is a number with up to 24 digits.')
      if (tag !== null && sql('SELECT 1 FROM documents WHERE tag = ? AND id <> ?').get(tag, docId)) refuse(409, 'Another document already has this tag.')
      sql('UPDATE documents SET tag = ? WHERE id = ?').run(tag, docId)
      record(person.id, 'tag', tag ?? '', docId, doc.version)
    }),
    closeDocument: (personId, docId, reason) => change(personId, docId, 'close', (doc, person) => {
      record(person.id, 'closed', paragraph(reason, 'The reason'), docId, doc.version)
      sql(`UPDATE documents SET status = 'closed', due = NULL WHERE id = ?`).run(docId)
    }),
  }
}
