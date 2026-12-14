import type { RepositoryField } from './repositories'
import {
  emailFileName,
  emailNameFromField,
  fileNameField,
  uniqueFileName,
  formFields,
  mapOcrValues,
  namingFieldOf,
  missingRequired,
  parseOptions,
  rememberSaved,
  safeFileName,
  shortHash,
  toIsoDate,
  valuesFromEmail,
  wasSaved,
} from './save'

const field = (over: Partial<RepositoryField>): RepositoryField => ({
  id: over.name ?? 'f',
  name: 'Field',
  sqlColumnName: 'Field',
  dataType: 'SHORT_TEXT',
  level: 0,
  isMandatory: false,
  includeInFolderStructure: false,
  optionsJson: null,
  orderId: null,
  isReadOnly: false,
  ...over,
})

describe('formFields', () => {
  const fields = formFields([
    field({ name: 'Supplier', sqlColumnName: 'Supplier', includeInFolderStructure: true, level: 1 }),
    field({ name: 'Document Type', sqlColumnName: 'DocumentType', dataType: 'SINGLE_SELECT', optionsJson: '["Invoice","Contract"]', level: 0 }),
    field({ name: 'Received Date', sqlColumnName: 'ReceivedDate', dataType: 'DATE', isMandatory: true, level: 2 }),
    field({ name: 'Amount', sqlColumnName: 'Amount', dataType: 'CURRENCY_AMOUNT', level: 2, orderId: 9 }),
    field({ name: 'Total', dataType: 'CALCULATED' }),
    field({ name: 'Lines', dataType: 'TABLE' }),
    field({ name: 'Locked', isReadOnly: true }),
  ])

  it('keeps fillable fields in folder-level order and leaves out calculated, table and read-only ones', () => {
    expect(fields.map((f) => f.name)).toEqual(['Document Type', 'Supplier', 'Amount', 'Received Date'])
  })

  it('maps types to inputs and treats folder fields as required', () => {
    expect(fields.map((f) => [f.name, f.kind, f.required])).toEqual([
      ['Document Type', 'select', false],
      ['Supplier', 'text', true],
      ['Amount', 'number', false],
      ['Received Date', 'date', true],
    ])
    expect(fields[0]!.options).toEqual(['Invoice', 'Contract'])
  })

  it('lists required fields that are empty', () => {
    expect(missingRequired(fields, { Supplier: ' ', 'Received Date': '2026-12-02' }).map((f) => f.name)).toEqual(['Supplier'])
  })
})

describe('parseOptions', () => {
  it('reads lists of strings or objects, an {options} wrapper, or comma text', () => {
    expect(parseOptions('["A","B"]')).toEqual(['A', 'B'])
    expect(parseOptions('[{"label":"Open","value":"open"},{"name":"Closed"}]')).toEqual(['open', 'Closed'])
    expect(parseOptions('{"options":["X"]}')).toEqual(['X'])
    expect(parseOptions('Red, Green')).toEqual(['Red', 'Green'])
    expect(parseOptions(null)).toEqual([])
  })

  it('reads options the way the V6 web app does', () => {
    // JSON stored as text inside a JSON string: this left Document type empty before.
    expect(parseOptions(JSON.stringify(JSON.stringify(['Invoice', 'Credit note'])))).toEqual(['Invoice', 'Credit note'])
    expect(parseOptions('{"values":["Open","Closed"]}')).toEqual(['Open', 'Closed'])
    expect(parseOptions('[true, 3, " USD "]')).toEqual(['true', '3', 'USD'])
    expect(parseOptions('[{"id":7,"name":"Paid"},{"id":"x"}]')).toEqual(['Paid', 'x'])
    expect(parseOptions(JSON.stringify('Red, Green'))).toEqual(['Red', 'Green'])
    expect(parseOptions('   ')).toEqual([])
  })

  it('types into a dropdown field that has no options set up, as V6 does', () => {
    const [noOptions, withOptions] = formFields([
      { id: '1', name: 'Document Type', sqlColumnName: 'DocumentType', dataType: 'SINGLE_SELECT', level: 1, isMandatory: true, includeInFolderStructure: false, optionsJson: null, orderId: 1, isReadOnly: false },
      { id: '2', name: 'Currency', sqlColumnName: 'Currency', dataType: 'SINGLE_SELECT', level: 1, isMandatory: true, includeInFolderStructure: false, optionsJson: '"[\\"USD\\",\\"EUR\\"]"', orderId: 2, isReadOnly: false },
    ])
    expect(noOptions!.kind).toBe('text')
    expect(withOptions).toMatchObject({ kind: 'select', options: ['USD', 'EUR'] })
  })
})

describe('file names', () => {
  it('removes characters Windows does not allow and limits the length', () => {
    expect(safeFileName('RE: Invoice <123>/v2?')).toBe('RE Invoice 123 v2')
    expect(safeFileName('x'.repeat(200), 50)).toHaveLength(50)
    expect(safeFileName('...')).toBe('Email')
  })

  it('names the email by its date and subject, as V6 shows it', () => {
    const day = new Date('2026-12-02T09:14:00Z')
    expect(emailFileName('RE: Invoice', day)).toBe('2026-12-02 RE Invoice.eml')
    expect(emailFileName('', day)).toBe('2026-12-02 No subject.eml')
  })

  it('adds (2), (3)… only when the folder already has the name', () => {
    expect(uniqueFileName('Agreement.docx', ['Other.docx'])).toBe('Agreement.docx')
    expect(uniqueFileName('Agreement.docx', ['agreement.DOCX'])).toBe('Agreement (2).docx')
    expect(uniqueFileName('Agreement.docx', ['Agreement.docx', 'Agreement (2).docx'])).toBe('Agreement (3).docx')
    expect(uniqueFileName('README', ['README'])).toBe('README (2)')
  })

  it('hashes the same text the same way', () => {
    expect(shortHash('abc')).toBe(shortHash('abc'))
    expect(shortHash('abc')).not.toBe(shortHash('abd'))
  })
})

describe('values from the email and from OCR', () => {
  const fields = formFields([
    field({ name: 'Received Date', sqlColumnName: 'ReceivedDate', dataType: 'DATE' }),
    field({ name: 'From', sqlColumnName: 'From' }),
    field({ name: 'Subject', sqlColumnName: 'Subject' }),
    field({ name: 'Message ID', sqlColumnName: 'MessageId' }),
    field({ name: 'Invoice Date', sqlColumnName: 'InvoiceDate', dataType: 'DATE' }),
    field({ name: 'Supplier', sqlColumnName: 'Supplier' }),
  ])

  it('fills received date, sender, subject and Message-ID by field name', () => {
    expect(
      valuesFromEmail(fields, {
        subject: 'Invoice 5105663929',
        fromEmail: 'ap@velotics.example',
        fromName: 'Velotics',
        received: new Date('2026-12-02T09:14:00Z'),
        internetMessageId: '<x@example.com>',
      }),
    ).toEqual({
      'Received Date': '2026-12-02',
      From: 'ap@velotics.example',
      Subject: 'Invoice 5105663929',
      'Message ID': '<x@example.com>',
    })
  })

  it('matches OCR names to fields, converts dates and drops blanks', () => {
    expect(
      mapOcrValues(
        [
          { name: 'invoicedate', value: '31/12/2026' },
          { name: 'Supplier', value: 'Velotics Inc.' },
          { name: 'PoNumber', value: 'PO-1' },
          { name: 'Subject', value: 'null' },
        ],
        fields,
      ),
    ).toEqual({ 'Invoice Date': '2026-12-31', Supplier: 'Velotics Inc.' })
  })

  it('converts common date formats to yyyy-MM-dd', () => {
    expect(toIsoDate('2026-12-31T00:00:00')).toBe('2026-12-31')
    expect(toIsoDate('1-2-2026')).toBe('2026-02-01')
    expect(toIsoDate('Dec 31')).toBe('Dec 31')
  })
})

describe('already saved', () => {
  beforeEach(() => window.localStorage.clear())

  it('remembers saved emails per organisation', () => {
    rememberSaved('t1', '<m@example.com>', { at: '2026-12-04T10:00:00Z', repositoryName: 'Accounts Payable' })
    expect(wasSaved('t1', '<m@example.com>')?.repositoryName).toBe('Accounts Payable')
    expect(wasSaved('t2', '<m@example.com>')).toBeNull()
    expect(wasSaved('t1', '')).toBeNull()
  })

  it('keeps the saved item ids, for Ask AI about this email', () => {
    rememberSaved('t1', '<m2@example.com>', {
      at: '2026-12-05T10:00:00Z',
      repositoryName: 'AP',
      repositoryId: 'r1',
      items: [{ itemId: 'i1', name: 'mail.eml', isEmail: true }],
    })
    expect(wasSaved('t1', '<m2@example.com>')?.items).toEqual([{ itemId: 'i1', name: 'mail.eml', isEmail: true }])
  })

  it('stays under the original Outlook key', () => {
    rememberSaved('t1', '<m3@example.com>', { at: '2026-12-05T10:00:00Z', repositoryName: 'AP' })
    expect(Object.keys(window.localStorage)).toEqual(['ezofis.outlook.savedEmails'])
  })
})

describe('the repository\'s Filename field names the saved email', () => {
  const list = formFields([
    { id: '1', name: 'Filename', sqlColumnName: 'Filename', dataType: 'SHORT_TEXT', level: 1, isMandatory: true, includeInFolderStructure: false, optionsJson: null, orderId: 1, isReadOnly: false },
    { id: '2', name: 'Subject', sqlColumnName: 'Subject', dataType: 'SHORT_TEXT', level: 1, isMandatory: false, includeInFolderStructure: false, optionsJson: null, orderId: 2, isReadOnly: false },
  ])
  const email = { subject: 'RE: Invoice 51', fromEmail: 'ap@example.com', fromName: 'AP', received: new Date('2026-12-02T09:00:00Z'), internetMessageId: '<a@example.com>' }

  it('starts as the default name, and the subject field still gets the subject', () => {
    expect(fileNameField(list)?.name).toBe('Filename')
    expect(valuesFromEmail(list, email)).toEqual({ Filename: '2026-12-02 RE Invoice 51', Subject: 'RE: Invoice 51' })
  })

  it('uses what the field says, with .eml', () => {
    expect(emailNameFromField(list, { Filename: 'INV-51 Velotics' })).toBe('INV-51 Velotics.eml')
    expect(emailNameFromField(list, { Filename: 'INV-51.msg' })).toBe('INV-51.eml')
    expect(emailNameFromField(list, { Filename: 'a/b: c' })).toBe('a b c.eml')
    expect(emailNameFromField(list, { Filename: '  ' })).toBeNull()
    expect(emailNameFromField(formFields([]), {})).toBeNull()
  })
})

describe('the repository naming field (as EZOFIS names an archived file)', () => {
  const f = (name: string, level: number, inFolder: boolean, orderId = 1) =>
    ({ id: name, name, sqlColumnName: name, dataType: 'SHORT_TEXT', level, isMandatory: false, includeInFolderStructure: inFolder, optionsJson: null, orderId, isReadOnly: false }) as RepositoryField

  it('is the highest field outside the folder structure with a level above the folder levels', () => {
    expect(namingFieldOf([f('Type', 1, true), f('Supplier', 2, true), f('Reference', 3, false), f('PO', 4, false), f('Note', 1, false)])?.name).toBe('PO')
  })

  it('else the last folder-structure field; none when there are no fields', () => {
    expect(namingFieldOf([f('Type', 1, true), f('Supplier', 2, true), f('Note', 1, false)])?.name).toBe('Supplier')
    // With no folder fields at all, any field outside the folder structure is above them: the highest one names the file.
    expect(namingFieldOf([f('Note', 1, false)])?.name).toBe('Note')
    expect(namingFieldOf([])).toBeNull()
  })

  it('marks it on the form field, and names the email .eml from its value, else from a Filename field', () => {
    const list = formFields([f('Type', 1, true), f('Reference', 2, false), f('Filename', 1, false)])
    expect(list.find((x) => x.naming)?.name).toBe('Reference')
    expect(emailNameFromField(list, { Reference: 'INV/51: A', Filename: 'ignored' })).toBe('INV 51 A.eml')
    expect(emailNameFromField(list, { Reference: '', Filename: 'Fallback name' })).toBe('Fallback name.eml')
    expect(emailNameFromField(list, { Reference: '', Filename: '' })).toBeNull()
  })
})
