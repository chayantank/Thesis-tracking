// Invented people and documents. Everything goes through the same functions as real use,
// with a clock that starts some weeks ago and then runs on real time.
import { randomBytes } from 'node:crypto'
import { pdf } from './pdf.js'

const HOUR = 3600_000
let past
export const clock = () => past ?? Date.now()

export async function fill(store) {
  const start = new Date().setHours(9, 12, 0, 0)
  const at = (daysAgo, hours = 0) => { past = start - daysAgo * 24 * HOUR + hours * HOUR }
  const inDays = days => new Date(start + days * 24 * HOUR).toLocaleDateString('en-CA')
  const accounts = []
  async function open(id, person) {
    const password = randomBytes(12).toString('base64url')
    await store.changePassword(id, person.password, password, 'demo')
    accounts.push({ name: person.name, email: person.email, role: person.role, password })
    return id
  }
  at(40)
  const office = { name: 'Odalys Fennimore', email: 'odalys@demo.example', role: 'coordinator' }
  office.password = await store.addCoordinator(office.name, office.email)
  const odalys = await open(1, office)
  const add = async (name, role) => {
    const person = { name, role, email: `${name.split(' ')[0].toLowerCase()}@demo.example` }
    const made = await store.addPerson(odalys, person)
    return open(made.id, { ...person, password: made.password })
  }
  const tamsin = await add('Tamsin Okoro-Vale', 'author')
  const bram = await add('Bram Lindqvarn', 'author')
  const quill = await add('Quillon Marsh', 'reviewer')
  const ines = await add('Inesca Thorburn', 'reviewer')
  const file = (title, version) => ({ name: `${title.toLowerCase().split(/[^a-z]+/).slice(0, 4).join('-')}-v${version}.pdf`, data: pdf(title, `Version ${version}`, 'Sample document of the Thesis tracking demo.') })
  const submit = (author, title) => store.submit(author, title, file(title, 1))

  at(38)
  const lichen = submit(tamsin, 'Lichen on tram stops as a cheap map of city air')
  at(38, 3); store.assign(odalys, lichen, quill); store.assign(odalys, lichen, ines); store.setTag(odalys, lichen, '4021')
  at(30); store.decide(quill, lichen, 1, 'accept', 'Clear and careful. The sampling map is the best part.')
  at(29); store.decide(ines, lichen, 1, 'accept', '')

  at(26)
  const tide = submit(tamsin, 'A tide clock for harbours without a gauge')
  at(26, 4); store.assign(odalys, tide, quill); store.assign(odalys, tide, ines); store.setTag(odalys, tide, '4022'); store.setDue(odalys, tide, inDays(-14))
  at(19); store.decide(quill, tide, 1, 'changes', 'Chapter 3 compares two harbours with different tidal ranges.\nPlease show the error as a share of the range, not only in centimetres.')
  at(18, 2); store.comment(ines, tide, 'Which station do the reference readings on page 12 come from?')
  at(16); store.decide(ines, tide, 1, 'accept', 'Fine with me once the reference station is named.')
  at(5); store.addVersion(tamsin, tide, 1, file('A tide clock for harbours without a gauge', 2))
  store.comment(tamsin, tide, 'Table 3.2 now has the relative error, and the reference station is named in section 2.1.')
  at(5, 5); store.setDue(odalys, tide, inDays(6))
  at(2); store.decide(quill, tide, 2, 'accept', 'The new table answers my question.')

  at(17)
  const bus = submit(bram, 'Why the last bus is always late: queues at a rural terminus')
  at(17, 1); store.assign(odalys, bus, ines); store.setTag(odalys, bus, '4025')
  at(9); store.decide(ines, bus, 1, 'changes', 'The model assumes that passengers arrive evenly. Use the counts you already have in appendix B.')
  at(8); store.setDue(odalys, bus, inDays(12))

  at(12)
  const knots = submit(bram, 'Teaching knots with a rope that lights up')
  at(12, 2); store.assign(odalys, knots, quill); store.setDue(odalys, knots, inDays(-2)); store.setTag(odalys, knots, '4027')

  at(10)
  const poster = submit(bram, 'Poster draft, first attempt')
  at(9, 5); store.closeDocument(odalys, poster, 'Posters are handed in at the front desk and need no review.')

  at(1)
  submit(tamsin, 'Reading old weather diaries with a scanner and patience')
  past = undefined
  return accounts
}
