// Local-storage-only mode — no Firebase dependency
// If you later want to re-enable online sync, import the real SDK here.

// Export no-op stubs (all statements, no arrow defaults that confuse TS)
export function signInAnonIfNeeded(): void { }

// Export empty object so property access doesn't fail
export const createWorkspace = {} as any

export function loadWorkspace(): any { return null }

export function updateWorkspace(): void { }

// Listen returns an unsubscribe function
export function listenToWorkspace(): () => void { return () => {} }

// Excel export
export function exportExcel(salaryRows: any[], filename = "roster"): void {
  import("xlsx").then(({ default: XLSX }) => {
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
  })
}

// Dummy month ref
export function getMonthRef(): any { return null }

// Dummy load
export function loadRosterMonth(): any { return { days: {}, version: 0, updatedAt: new Date() } }

// Dummy save
export function saveRosterMonth(): void { }

// PIN helpers (also in store.ts — keep in sync)
export const hashPin = (pin: string, salt: string): string => btoa(salt + pin)
export const verifyPin = (pin: string, storedHash: string, salt: string): boolean => hashPin(pin, salt) === storedHash