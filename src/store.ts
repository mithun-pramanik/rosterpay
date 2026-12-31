// ============ LOCAL STORAGE KEYS ============
const WS_KEY = "rosterpay_workspace"
const MONTHS_KEY = "rosterpay_months"
const PAYMENTS_KEY = "rosterpay_payments"

// ============ TYPES ============
export type Shift = {
  id: string
  in: string // HH:MM or ""
  out: string // HH:MM or ""
  note?: string
}

export type RosterMonth = {
  days: Record<string, Record<string, Shift[]>> // empId -> dayIdx -> shifts (multiple per day)
  version: number
  updatedAt: Date
}

export type Employee = {
  id: string
  name: string
  code: string
  hourlyRate: number | null // null = rate not set
  active: boolean
  joined: string // YYYY-MM-DD
  deactivatedOn: string | null // YYYY-MM-DD the employee was deactivated; null = active or never deactivated
}

export type WorkspaceSettings = {
  otMultiplier: number
  currency: string
  payCycle: "monthly" | "weekly" | "biweekly"
  payWeekStart: number // 0=Sunday .. 6=Saturday — start day for weekly/biweekly pay windows
  // Bi-weekly only: any date (YYYY-MM-DD) inside the cycle's starting week. The
  // 14-day pay windows count from that week, so the schedule is fixed instead
  // of floating with today. Undefined = fall back to the week of the viewing date.
  payAnchorDate?: string
  pinHash: string // salted hash
  salt?: string
  // PIN recovery: the question is stored in plaintext (it's shown on the lock
  // screen during "Forgot PIN?"); only the answer is hashed.
  securityQuestion?: string
  securityAnswerHash?: string
  securityAnswerSalt?: string
}

export type Workspace = {
  id: string
  settings: WorkspaceSettings
  employees: Employee[]
  version: number
  updatedAt: Date
}

// How the payment was entered on the form — all other figures are derived from it.
//   cashAmt: user typed the Cash amount   |  cashHrs: user typed Cash hours (× rate = $)
//   acctAmt: user typed the Account amount|  acctHrs: user typed Account hours (× rate = $)
export type PaymentInputMode = "cashAmt" | "cashHrs" | "acctAmt" | "acctHrs"

// A payment adjustment saved from the Report page, keyed by pay window.
// Cash and Account are entered separately by the user; Paid Hours is derived as
// (Total Payment - Cash - Account) / Rate. The stored fields are the canonical
// cashPaid, accountPaid, and recalcRate. paidOnTotal records the Total Payment
// the figures were based on: when shifts are later added/edited/deleted the
// Total changes, the stored figures become stale, and status flips to not ready
// until the user re-applies. Optional fields keep older saved payments (without
// them) loading unchanged, but since they carry no stamp they are treated as
// not ready until re-applied once.
export type PaymentAdjustment = {
  cashPaid: number // canonical cash amount ($)
  accountPaid: number // canonical account/online pay amount ($)
  recalcRate: number // entered Rate ($/hr)
  paidOnTotal?: number // Total Payment ($, hours × actual rate) at the time of saving
  savedAt: string // ISO timestamp of when it was saved
}

// ============ STORAGE HELPERS ============
function getStorage<T>(key: string, defaultValue: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : defaultValue
  } catch {
    return defaultValue
  }
}

function setStorage<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // quota exceeded or private mode — swallow
  }
}

// ============ STATE (singleton) ============
let workspace: Workspace | null = null

// ============ INIT / LOAD ============
export function initStore(): Workspace {
  const saved = getStorage<Workspace>(WS_KEY, createEmptyWorkspace())
  if (saved && saved.id && saved.employees) {
    workspace = saved
    // A workspace persisted by an older/partial build can be missing `settings`
    // (or hold a non-object there); migrateSettings would throw on it and take
    // the whole app down at startup. Repair in place instead.
    if (!workspace.settings || typeof workspace.settings !== "object") {
      workspace.settings = createEmptyWorkspace().settings
    }
    if (!Array.isArray(workspace.employees)) {
      workspace.employees = []
    }
    migrateEmployees(workspace.employees)
    migrateSettings(workspace.settings)
  } else {
    workspace = createEmptyWorkspace()
    saveWorkspace()
  }
  // Self-heal legacy roster data (non-array day values) once at startup, before
  // any UI code can iterate it.
  migrateMonthsData()
  return workspace
}

// Migration: older builds lacked payWeekStart or used only monthly/weekly cycles.
function migrateSettings(settings: WorkspaceSettings): void {
  let changed = false
  if (typeof settings.payWeekStart !== "number" || settings.payWeekStart < 0 || settings.payWeekStart > 6) {
    settings.payWeekStart = 0
    changed = true
  }
  if (settings.payCycle !== "monthly" && settings.payCycle !== "weekly" && settings.payCycle !== "biweekly") {
    settings.payCycle = "monthly"
    changed = true
  }
  if (changed) saveWorkspace()
}

// Migration: older builds stored hourlyRate as a number; new model allows null ("rate not set").
// Also defaults the deactivation date (added with Employee Management) so older
// backups/workspaces load cleanly.
function migrateEmployees(employees: Employee[]): void {
  let changed = false
  for (const emp of employees) {
    if (emp.hourlyRate === undefined || emp.hourlyRate === null) {
      if ((emp as any).hourlyRate !== null) changed = true
      emp.hourlyRate = null
    }
    if ((emp as any).deactivatedOn === undefined) {
      ;(emp as any).deactivatedOn = null
      changed = true
    }
  }
  if (changed) saveWorkspace()
}

function createEmptyWorkspace(): Workspace {
  const now = new Date()
  return {
    id: crypto.randomUUID(),
    settings: {
      otMultiplier: 1.5,
      currency: "USD",
      payCycle: "monthly",
      payWeekStart: 0,
      pinHash: "",
      salt: "",
    },
    employees: [],
    version: 0,
    updatedAt: now,
  }
}

function saveWorkspace(): void {
  if (!workspace) return
  setStorage(WS_KEY, workspace)
}

// ============ EXPORT API ============
export function getWorkspace(): Workspace | null { return workspace }
export function getWorkspaceId(): string | null { return workspace?.id ?? null }
export function getSettings(): WorkspaceSettings | null { return workspace?.settings ?? null }
export function getEmployees(): Employee[] { return workspace?.employees ?? [] }
export function getMonth(ym: string): RosterMonth | null {
  const months = getStorage<Record<string, RosterMonth>>(MONTHS_KEY, {})
  return months[ym] ?? null
}
export function getAllMonths(): Record<string, RosterMonth> {
  return getStorage<Record<string, RosterMonth>>(MONTHS_KEY, {})
}

// ============ EMPLOYEE CRUD ============
export function addEmployee(emp: Omit<Employee, "id">): string {
  if (!workspace) throw new Error("Workspace not initialized")
  const id = crypto.randomUUID()
  const newEmp: Employee = { ...emp, id }
  workspace.employees = [...workspace.employees, newEmp]
  workspace.version++
  workspace.updatedAt = new Date()
  saveWorkspace()
  return id
}

export function updateEmployee(id: string, partial: Partial<Employee>): void {
  if (!workspace) return
  const emp = workspace.employees.find((e: any) => e.id === id)
  if (emp) Object.assign(emp, partial)
  workspace.version++
  workspace.updatedAt = new Date()
  saveWorkspace()
}

export function removeEmployee(id: string): void {
  if (!workspace) return
  workspace.employees = workspace.employees.filter((e: any) => e.id !== id)
  workspace.version++
  workspace.updatedAt = new Date()
  saveWorkspace()
}

// ============ PAYMENT ADJUSTMENTS (per pay window, persisted) ============
// Shape: Record<payWindowKey, Record<empId, PaymentAdjustment>>
export function getPayments(): Record<string, Record<string, PaymentAdjustment>> {
  return getStorage<Record<string, Record<string, PaymentAdjustment>>>(PAYMENTS_KEY, {})
}

export function getPaymentsForWindow(windowKey: string): Record<string, PaymentAdjustment> {
  return getPayments()[windowKey] ?? {}
}

export function savePaymentForWindow(windowKey: string, empId: string, adj: Omit<PaymentAdjustment, "savedAt">): void {
  const all = getPayments()
  if (!all[windowKey]) all[windowKey] = {}
  all[windowKey][empId] = { ...adj, savedAt: new Date().toISOString() }
  setStorage(PAYMENTS_KEY, all)
}

export function removePaymentForWindow(windowKey: string, empId: string): void {
  const all = getPayments()
  if (!all[windowKey]) return
  delete all[windowKey][empId]
  setStorage(PAYMENTS_KEY, all)
}

// ============ PIN ============
export function hashPin(pin: string, salt: string): string {
  return btoa(salt + pin)
}

export function verifyPin(pin: string, storedHash: string, salt: string): boolean {
  return hashPin(pin, salt) === storedHash
}

export function setPin(pin: string): void {
  if (!workspace) return
  const salt = crypto.randomUUID().slice(0, 8)
  workspace.settings.pinHash = hashPin(pin, salt)
  workspace.settings.salt = salt
  workspace.version++
  workspace.updatedAt = new Date()
  saveWorkspace()
}

export function checkPin(pin: string): boolean {
  if (!workspace?.settings?.pinHash) return true
  return verifyPin(pin, workspace.settings.pinHash, workspace.settings.salt ?? "")
}

// ===== Security question (PIN recovery) =====
// A standard list offered in the UI; the user can also type a custom question.
export const SECURITY_QUESTIONS = [
  "What is your mother's maiden name?",
  "What was the name of your first pet?",
  "What city were you born in?",
  "What was the make of your first car?",
  "What was the name of your first school?",
  "What is your favourite food?",
]

export function setSecurityQuestion(question: string, answer: string): void {
  if (!workspace) return
  const salt = crypto.randomUUID().slice(0, 8)
  workspace.settings.securityQuestion = question.trim()
  workspace.settings.securityAnswerSalt = salt
  // Answers are compared case-insensitively and whitespace-collapsed so "Foo Bar" matches "foo  bar".
  workspace.settings.securityAnswerHash = hashPin(answer.trim().toLowerCase().replace(/\s+/g, " "), salt)
  workspace.version++
  workspace.updatedAt = new Date()
  saveWorkspace()
}

export function getSecurityQuestion(): string | null {
  return workspace?.settings?.securityQuestion?.trim() || null
}

export function checkSecurityAnswer(answer: string): boolean {
  const { securityAnswerHash, securityAnswerSalt } = workspace?.settings ?? {}
  if (!securityAnswerHash) return false
  return hashPin(answer.trim().toLowerCase().replace(/\s+/g, " "), securityAnswerSalt ?? "") === securityAnswerHash
}

// ============ ROSTER MONTH ============
export function saveMonth(ym: string, data: RosterMonth): void {
  if (!workspace) return
  const months = getStorage<Record<string, RosterMonth>>(MONTHS_KEY, {})
  months[ym] = data
  setStorage(MONTHS_KEY, months)
  workspace.version++
  workspace.updatedAt = new Date()
  saveWorkspace()
}

export function loadMonth(ym: string): RosterMonth {
  const months = getStorage<Record<string, RosterMonth>>(MONTHS_KEY, {})
  if (!months[ym]) {
    months[ym] = { days: {}, version: 0, updatedAt: new Date() }
    setStorage(MONTHS_KEY, months)
  }
  return months[ym]
}

export function deleteMonth(ym: string): void {
  const months = getStorage<Record<string, RosterMonth>>(MONTHS_KEY, {})
  delete months[ym]
  setStorage(MONTHS_KEY, months)
  if (workspace) {
    workspace.version++
    workspace.updatedAt = new Date()
    saveWorkspace()
  }
}

// ============ SETTINGS ============
export function updateSettings(partial: Partial<Omit<WorkspaceSettings, "pinHash" | "salt">>): void {
  if (!workspace) return
  Object.assign(workspace.settings, partial)
  workspace.updatedAt = new Date()
  saveWorkspace()
}

// ============ SHIFT CRUD (multiple shifts per employee per day) ============
function getMonthsMap(): Record<string, RosterMonth> {
  return getStorage<Record<string, RosterMonth>>(MONTHS_KEY, {})
}

// Legacy builds of the app stored ONE shift object per employee-day instead of a
// Shift[] array; other stale/corrupt states can hold anything. Iterating a raw
// stored value with for...of / .map throws "TypeError: object is not iterable"
// and unmounts the whole React tree — the packaged exe's black screen after
// login. Normalize every read: arrays pass through, a lone shift object is
// wrapped, anything else (null, a string, a number) becomes an empty list.
function asShiftList(value: unknown): Shift[] {
  if (Array.isArray(value)) return value.filter(Boolean) as Shift[]
  if (value && typeof value === "object" && (("in" in (value as object)) || ("out" in (value as object)))) {
    return [value as Shift] // legacy single-shift-per-day shape
  }
  return []
}

export function getShifts(ym: string, empId: string, day: string): Shift[] {
  return asShiftList(getMonthsMap()[ym]?.days?.[empId]?.[day])
}

export function addShift(ym: string, empId: string, day: string, sin: string, sout: string, note = ""): Shift | null {
  if (!workspace) return null
  const months = getMonthsMap()
  if (!months[ym]) months[ym] = { days: {}, version: 0, updatedAt: new Date() }
  const month = months[ym]
  if (!month.days[empId]) month.days[empId] = {}
  // Normalize a legacy non-array day value (e.g. a single shift object) into a
  // fresh array so push() can't throw "push is not a function" and the old
  // entries aren't silently replaced by an object the UI can't iterate.
  month.days[empId][day] = asShiftList(month.days[empId][day])
  const shift: Shift = { id: crypto.randomUUID(), in: sin, out: sout, note }
  month.days[empId][day].push(shift)
  month.updatedAt = new Date()
  setStorage(MONTHS_KEY, months)
  return shift
}

export function updateShift(ym: string, empId: string, day: string, shiftId: string, patch: Partial<Omit<Shift, "id">>): boolean {
  const months = getMonthsMap()
  const list = asShiftList(months[ym]?.days?.[empId]?.[day])
  if (!list.length) return false
  const shift = list.find((s: Shift) => s.id === shiftId)
  if (!shift) return false
  Object.assign(shift, patch)
  months[ym].updatedAt = new Date()
  setStorage(MONTHS_KEY, months)
  return true
}

export function removeShift(ym: string, empId: string, day: string, shiftId: string): boolean {
  const months = getMonthsMap()
  const list = asShiftList(months[ym]?.days?.[empId]?.[day])
  if (!list.length) return false
  const idx = list.findIndex((s: Shift) => s.id === shiftId)
  if (idx === -1) return false
  // Find the raw stored value: a plain splice only works when it was an array.
  const raw = months[ym]?.days?.[empId]?.[day]
  if (Array.isArray(raw)) {
    raw.splice(idx, 1)
    if (raw.length === 0) delete months[ym].days[empId][day]
  } else {
    // Legacy single-object day: removing its only shift clears the day.
    delete months[ym].days[empId][day]
  }
  months[ym].updatedAt = new Date()
  setStorage(MONTHS_KEY, months)
  return true
}

// Replace all shifts for one employee-day with a fresh list (used by the Timesheet
// Entry form, which loads the existing day into the form and saves it back whole).
export function replaceShifts(ym: string, empId: string, day: string, shifts: { in: string; out: string }[]): void {
  if (!workspace) return
  const months = getMonthsMap()
  if (!months[ym]) months[ym] = { days: {}, version: 0, updatedAt: new Date() }
  const month = months[ym]
  if (!month.days[empId]) month.days[empId] = {}
  month.days[empId][day] = shifts.map(s => ({ id: crypto.randomUUID(), in: s.in, out: s.out, note: "" }))
  month.updatedAt = new Date()
  setStorage(MONTHS_KEY, months)
}

// Duration in hours (decimal) for one shift; overnight (out < in) crosses midnight.
export function shiftHours(sin: string, sout: string): number {
  if (!sin || !sout) return 0
  const [hi, mi] = sin.split(":").map(Number)
  const [ho, mo] = sout.split(":").map(Number)
  let mins = (ho * 60 + mo) - (hi * 60 + mi)
  if (mins < 0) mins += 24 * 60
  return mins / 60
}

// Sum hours across a date range (inclusive), day keys "1".."31" within a month
export function hoursInRange(
  ym: string,
  empId: string,
  fromDay: number,
  toDay: number
): { hours: number; shifts: { day: string; in: string; out: string; hours: number }[] } {
  const days = getMonthsMap()[ym]?.days?.[empId] ?? {}
  let hours = 0
  const shifts: { day: string; in: string; out: string; hours: number }[] = []
  for (let d = fromDay; d <= toDay; d++) {
    const key = String(d)
    for (const s of asShiftList(days[key])) {
      const h = shiftHours(s.in, s.out)
      hours += h
      shifts.push({ day: key, in: s.in, out: s.out, hours: h })
    }
  }
  return { hours, shifts }
}

// All shifts for every employee within an inclusive calendar date range (e.g. a pay window
// that spans two months). Returns per-employee, per-day shift lists.
export function getShiftsBetween(fromISO: string, toISO: string): {
  empId: string
  day: string // YYYY-MM-DD
  shift: Shift
  hours: number
}[] {
  const months = getMonthsMap()
  const out: { empId: string; day: string; shift: Shift; hours: number }[] = []
  const cursor = new Date(fromISO + "T00:00:00")
  const end = new Date(toISO + "T00:00:00")
  while (cursor <= end) {
    const y = cursor.getFullYear()
    const m = cursor.getMonth() + 1
    const d = cursor.getDate()
    const ym = `${y}-${String(m).padStart(2, "0")}`
    const dayKey = String(d)
    const iso = `${ym}-${String(d).padStart(2, "0")}`
    const empDays = months[ym]?.days ?? {}
    for (const empId of Object.keys(empDays)) {
      for (const shift of asShiftList(empDays[empId]?.[dayKey])) {
        out.push({ empId, day: iso, shift, hours: shiftHours(shift.in, shift.out) })
      }
    }
    cursor.setDate(cursor.getDate() + 1)
  }
  return out
}

// ============ BACKUP EXPORT & IMPORT (Cross-machine Windows ⇄ Mac) ============
export function exportBackupJson(): string {
  const ws = getStorage(WS_KEY, null)
  const months = getStorage(MONTHS_KEY, {})
  const payments = getStorage(PAYMENTS_KEY, {})
  const backup = {
    version: 3, // v3: includes payment adjustments per pay window
    exportedAt: new Date().toISOString(),
    workspace: ws,
    months: months,
    payments: payments,
  }
  return JSON.stringify(backup, null, 2)
}

export function importBackupJson(jsonString: string): boolean {
  try {
    const data = JSON.parse(jsonString)
    if (!data || typeof data !== "object" || !data.workspace) return false
    setStorage(WS_KEY, data.workspace)
    if (data.months && typeof data.months === "object") {
      setStorage(MONTHS_KEY, data.months)
    }
    if (data.payments && typeof data.payments === "object") {
      setStorage(PAYMENTS_KEY, data.payments)
    }
    workspace = data.workspace
    if (workspace?.settings) migrateSettings(workspace.settings)
    if (workspace?.employees) migrateEmployees(workspace.employees)
    return true
  } catch {
    return false
  }
}

// ============ FACTORY RESET ============
// Wipes every persisted key — the workspace (employees, PIN hash, security
// question), all roster months, all payment adjustments and the sound-effect
// preference — and re-initializes an empty in-memory workspace. The app
// returns to its first-run state: the next launch asks for a new PIN. There is
// no undo.
export function factoryReset(): void {
  try {
    localStorage.removeItem(WS_KEY)
    localStorage.removeItem(MONTHS_KEY)
    localStorage.removeItem(PAYMENTS_KEY)
    localStorage.removeItem("rosterpay_sound")
  } catch {
    // storage unavailable — nothing more we can do
  }
  workspace = createEmptyWorkspace()
  saveWorkspace()
}

// ============ SYNC / QUEUE (No-op desktop mode) ============
export function queueWrite() {}
export function flushQueue() {}
export function setupOnlineTracker() {}

// One-time data migration: rewrite any legacy month entries whose day values are
// not arrays (older builds stored a single shift object per day) into the current
// Shift[] shape. Runs after initStore so the packaged exe — whose file:// origin
// carries data from a previous GitHub-sourced build — self-heals on first launch
// instead of relying on read-time normalization forever.
function migrateMonthsData(): void {
  const months = getStorage<Record<string, RosterMonth>>(MONTHS_KEY, {})
  let changed = false
  for (const ym of Object.keys(months)) {
    const month = months[ym]
    if (!month || typeof month !== "object" || !month.days || typeof month.days !== "object") continue
    for (const empId of Object.keys(month.days)) {
      const empDays = month.days[empId]
      if (!empDays || typeof empDays !== "object") continue
      for (const day of Object.keys(empDays)) {
        const raw = empDays[day]
        if (Array.isArray(raw)) continue
        empDays[day] = asShiftList(raw)
        changed = true
      }
    }
  }
  if (changed) setStorage(MONTHS_KEY, months)
}

// ============ EXCEL EXPORT ============
export type DetailRow = {
  Employee: string
  Date: string
  "Shift Start": string
  "Shift End": string
  "Hours (h)": number | string
  "Hourly Rate": number | string
  "Total $": number | string
}

export type SummaryRow = {
  Employee: string
  "Total Hours": number | string
  "Total $": number | string
  Note?: string
}

/**
 * Standard colors for eye-catching report
 */
const COLORS = {
  headerBg: "1E293B", // Slate 800
  headerText: "FFFFFF",
  titleText: "1E293B",
  metaText: "475569", // Slate 600
  alternateBg: "F1F5F9", // Slate 100
  totalBg: "E2E8F0", // Slate 200
  border: "CBD5E1", // Slate 300
}

/**
 * Common styles
 */
const STYLES = {
  title: {
    font: { bold: true, size: 16, color: { rgb: COLORS.titleText } },
    alignment: { horizontal: "center" as const, vertical: "center" as const },
  },
  meta: {
    font: { size: 10, color: { rgb: COLORS.metaText } },
    alignment: { horizontal: "center" as const, vertical: "center" as const },
  },
  header: {
    fill: { fgColor: { rgb: COLORS.headerBg } },
    font: { bold: true, color: { rgb: COLORS.headerText } },
    alignment: { horizontal: "center" as const, vertical: "center" as const },
    border: {
      top: { style: "thin", color: { rgb: COLORS.border } },
      bottom: { style: "thin", color: { rgb: COLORS.border } },
      left: { style: "thin", color: { rgb: COLORS.border } },
      right: { style: "thin", color: { rgb: COLORS.border } },
    },
  },
  cell: {
    alignment: { vertical: "center" as const },
    border: {
      top: { style: "thin", color: { rgb: COLORS.border } },
      bottom: { style: "thin", color: { rgb: COLORS.border } },
      left: { style: "thin", color: { rgb: COLORS.border } },
      right: { style: "thin", color: { rgb: COLORS.border } },
    },
  },
  cellAlt: {
    fill: { fgColor: { rgb: COLORS.alternateBg } },
    alignment: { vertical: "center" as const },
    border: {
      top: { style: "thin", color: { rgb: COLORS.border } },
      bottom: { style: "thin", color: { rgb: COLORS.border } },
      left: { style: "thin", color: { rgb: COLORS.border } },
      right: { style: "thin", color: { rgb: COLORS.border } },
    },
  },
  total: {
    fill: { fgColor: { rgb: COLORS.totalBg } },
    font: { bold: true },
    alignment: { vertical: "center" as const },
    border: {
      top: { style: "thin", color: { rgb: COLORS.border } },
      bottom: { style: "thin", color: { rgb: COLORS.border } },
      left: { style: "thin", color: { rgb: COLORS.border } },
      right: { style: "thin", color: { rgb: COLORS.border } },
    },
  },
}

function applyTableStyles(sheet: any, startRow: number, numCols: number) {
  const range = (sheet["!ref"] || "A1:A1") as string
  const lastRowNum = parseInt(range.split(":")[1].replace(/[^0-9]/g, ""), 10)

  for (let r = startRow; r <= lastRowNum; r++) {
    for (let c = 0; c < numCols; c++) {
      const cellRef = String.fromCharCode(65 + c) + r
      if (!sheet[cellRef]) continue

      if (r === startRow) {
        sheet[cellRef].s = STYLES.header
      } else if (r === lastRowNum && (sheet[cellRef].v === "Total" || sheet[cellRef].v === "TOTAL")) {
        // Apply total style to the whole row if it's a total row
        for (let tc = 0; tc < numCols; tc++) {
          const tCellRef = String.fromCharCode(65 + tc) + r
          if (sheet[tCellRef]) sheet[tCellRef].s = STYLES.total
        }
        break
      } else {
        const isAlt = (r - startRow) % 2 === 0
        sheet[cellRef].s = isAlt ? STYLES.cellAlt : STYLES.cell
      }
    }
  }
}

export async function exportExcel(
  detailRows: Record<string, any>[],
  summaryRows: Record<string, any>[],
  filename: string,
  title: string,
  meta: string,
  detailSheetName = "Shift Detail",
  summarySheetName = "Employee Summary"
): Promise<void> {
  const mod = await import("xlsx-js-style")
  const XLSX: any = (mod as any).default ?? mod
  const workbook = XLSX.utils.book_new()

  // Helper to create styled sheet with title block
  const createStyledSheet = (dataRows: Record<string, any>[], sheetTitle: string) => {
    const keys = dataRows.length ? Object.keys(dataRows[0]) : ["—"]
    const header = keys
    const data = dataRows.map(row => keys.map(k => row[k]))

    const aoa = [[title], [meta], [], [sheetTitle], header, ...data]
    const sheet = XLSX.utils.aoa_to_sheet(aoa)

    const numCols = header.length
    sheet["!merges"] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: numCols - 1 } }, // Title
      { s: { r: 1, c: 0 }, e: { r: 1, c: numCols - 1 } }, // Meta
      { s: { r: 3, c: 0 }, e: { r: 3, c: numCols - 1 } }, // Sheet Subtitle
    ]

    // Title & Meta styles
    sheet["A1"].s = STYLES.title
    sheet["A2"].s = STYLES.meta
    sheet["A4"].s = { ...STYLES.header, fill: { fgColor: { rgb: "475569" } } } // Darker gray for subtitle

    // Table styles (starting at row 5)
    applyTableStyles(sheet, 5, numCols)

    sheet["!cols"] = header.map(h => ({ wch: Math.max(12, String(h).length + 4) }))
    return sheet
  }

  const detailSheet = createStyledSheet(detailRows, "Detailed Shift Log")
  const summarySheet = createStyledSheet(summaryRows, "Employee Totals Summary")

  XLSX.utils.book_append_sheet(workbook, detailSheet, detailSheetName)
  XLSX.utils.book_append_sheet(workbook, summarySheet, summarySheetName)

  const out = XLSX.write(workbook, { bookType: "xlsx", type: "array" })
  const blob = new Blob([out], { type: "application/octet-stream" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `${filename}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}

// Report export: single sheet with a title block (title + generated timestamp),
// then the user-selected columns as header + data rows.
export async function exportReportExcel(
  header: string[],
  rows: (string | number)[][],
  filename: string,
  title: string,
  meta: string
): Promise<void> {
  const mod = await import("xlsx-js-style")
  const XLSX: any = (mod as any).default ?? mod
  const workbook = XLSX.utils.book_new()

  // Row 1: title, Row 2: generated timestamp, Row 3: blank spacer, Row 4: header, then data
  const aoa: (string | number)[][] = [[title], [meta], [], header, ...rows]
  const sheet = XLSX.utils.aoa_to_sheet(aoa)
  const numCols = header.length

  if (numCols > 1) {
    sheet["!merges"] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: numCols - 1 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: numCols - 1 } },
    ]
  }

  // Styles
  if (sheet["A1"]) sheet["A1"].s = STYLES.title
  if (sheet["A2"]) sheet["A2"].s = STYLES.meta

  // Table styles (starting at row 4)
  applyTableStyles(sheet, 4, numCols)

  sheet["!cols"] = header.map(h => ({ wch: Math.max(14, String(h).length + 4) }))

  XLSX.utils.book_append_sheet(workbook, sheet, "Report")
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "array" })
  const blob = new Blob([out], { type: "application/octet-stream" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `${filename}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}
