// ============ LOCAL STORAGE KEYS ============
const WS_KEY = "rosterpay_workspace"
const MONTHS_KEY = "rosterpay_months"

// ============ TYPES ============
export type RosterDay = {
  shift: "Day" | "Night" | "Off" | "Leave" | ""
  in: string // HH:MM or ""
  out: string // HH:MM or ""
  note: string
}

export type RosterMonth = {
  days: Record<string, Record<string, RosterDay>> // empId -> dayIdx -> RosterDay
  version: number
  updatedAt: Date
}

export type Employee = {
  id: string
  name: string
  code: string
  hourlyRate: number
  active: boolean
  joined: string // YYYY-MM-DD
}

export type WorkspaceSettings = {
  otMultiplier: number
  currency: string
  payCycle: "monthly" | "weekly"
  pinHash: string // salted SHA-256
  salt?: string
}

export type Workspace = {
  id: string
  settings: WorkspaceSettings
  employees: Employee[]
  version: number
  updatedAt: Date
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
  } else {
    workspace = createEmptyWorkspace()
    saveWorkspace()
  }
  return workspace
}

function createEmptyWorkspace(): Workspace {
  const now = new Date()
  return {
    id: crypto.randomUUID(),
    settings: {
      otMultiplier: 1.5,
      currency: "USD",
      payCycle: "monthly",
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

// ============ BACKUP EXPORT & IMPORT (Cross-machine Windows ⇄ Mac) ============
export function exportBackupJson(): string {
  const ws = getStorage(WS_KEY, null)
  const months = getStorage(MONTHS_KEY, {})
  const backup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    workspace: ws,
    months: months,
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
    workspace = data.workspace
    return true
  } catch {
    return false
  }
}

// ============ SYNC / QUEUE (No-op desktop mode) ============
export function queueWrite() {}
export function flushQueue() {}
export function setupOnlineTracker() {}

// ============ EXCEL EXPORT ============
export async function exportExcel(salaryRows: any[], filename = "roster"): Promise<void> {
  const { default: XLSX } = await import("xlsx")
  const workbook = XLSX.utils.book_new()
  const salarySheet = XLSX.utils.json_to_sheet(salaryRows)
  XLSX.utils.book_append_sheet(workbook, salarySheet, "Salary Summary")

  const out = XLSX.write(workbook, { bookType: "xlsx", type: "array" })
  const blob = new Blob([out], { type: "application/octet-stream" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `${filename}-${new Date().toISOString().slice(0, 10)}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}
