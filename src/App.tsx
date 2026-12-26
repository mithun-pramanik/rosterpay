import { useState, useEffect, useRef } from "react"
import {
  initStore,
  getWorkspace,
  addEmployee,
  updateEmployee,
  removeEmployee,
  setPin as setStorePin,
  checkPin,
  loadMonth,
  saveMonth,
  exportExcel,
  exportBackupJson,
  importBackupJson,
} from "./store"
import type { Employee, RosterDay } from "./store"
import "./index.css"

type SalaryRow = {
  Employee: string
  Code: string
  RegularHrs: number
  OTHrs: number
  Rate: number
  Gross: number
}

export default function App() {
  // ===== All hooks at top — Rules of Hooks =====
  const [ready, setReady] = useState(false)
  const [pinValid, setPinValid] = useState(false)
  const [pin, setPinInput] = useState("")
  const [message, setMessage] = useState<string | null>(null)

  const [employees, setEmployeesState] = useState<Employee[]>([])
  const [currentMonth, setCurrentMonth] = useState<string>(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
  })
  const [roster, setRoster] = useState<Record<string, Record<string, RosterDay>>>({})
  const [salaryRows, setSalaryRows] = useState<SalaryRow[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Add-employee modal state (Electron does NOT support window.prompt — it throws)
  const [showAddModal, setShowAddModal] = useState(false)
  const [newName, setNewName] = useState("")
  const [newRate, setNewRate] = useState("25")

  // Init store once on mount
  useEffect(() => {
    initStore()
    setReady(true)
  }, [])

  // Load employees + current month roster when unlocked
  useEffect(() => {
    if (!pinValid) return
    const ws = getWorkspace()
    if (ws) setEmployeesState(ws.employees)
    setRoster(loadMonth(currentMonth).days)
  }, [pinValid, currentMonth])

  // ===== PIN gate handlers =====
  const handleSetPin = (entered: string) => {
    if (!/^\d{4}$/.test(entered)) {
      setMessage("PIN must be exactly 4 digits.")
      return
    }
    setStorePin(entered)
    setPinValid(true)
    setMessage(null)
  }

  const handleVerify = (entered: string) => {
    if (checkPin(entered)) {
      setPinValid(true)
      setMessage(null)
    } else {
      setMessage("Invalid PIN. Try again.")
      setPinInput("")
    }
  }

  // ===== Employee handlers =====
  const openAddModal = () => {
    setNewName("")
    setNewRate("25")
    setShowAddModal(true)
  }

  const submitAddEmployee = () => {
    const name = newName.trim()
    if (!name) {
      setMessage("Employee name is required.")
      return
    }
    const rate = Number(newRate)
    addEmployee({
      name,
      code: `E${(getWorkspace()?.employees.length ?? 0) + 1}`,
      hourlyRate: isNaN(rate) ? 25 : rate,
      active: true,
      joined: new Date().toISOString().slice(0, 10),
    })
    setEmployeesState(getWorkspace()?.employees ?? [])
    setShowAddModal(false)
    setMessage(`Added ${name}.`)
  }

  const handleRemoveEmployee = (id: string) => {
    if (!window.confirm("Remove this employee?")) return
    removeEmployee(id)
    setEmployeesState(getWorkspace()?.employees ?? [])
  }

  const handleRateChange = (id: string, rate: number) => {
    updateEmployee(id, { hourlyRate: rate })
    setEmployeesState(getWorkspace()?.employees ?? [])
  }

  // ===== Roster handlers =====
  const EMPTY_DAY: RosterDay = { shift: "", in: "", out: "", note: "" }
  const setDay = (empId: string, day: string, patch: Partial<RosterDay>) => {
    setRoster(prev => {
      const existing: RosterDay = { ...EMPTY_DAY, ...(prev[empId]?.[day] ?? {}) }
      const next = {
        ...prev,
        [empId]: {
          ...prev[empId],
          [day]: { ...existing, ...patch },
        },
      }
      saveMonth(currentMonth, { days: next, version: 0, updatedAt: new Date() })
      return next
    })
  }

  const shiftPresets: Record<string, { in: string; out: string }> = {
    Day: { in: "09:00", out: "17:00" },
    Night: { in: "21:00", out: "05:00" },
  }

  const applyPreset = (empId: string, day: string, shift: string) => {
    if (shift === "Day" || shift === "Night") {
      const t = shiftPresets[shift]
      setDay(empId, day, { shift, in: t.in, out: t.out })
    } else if (shift === "Off" || shift === "Leave") {
      setDay(empId, day, { shift, in: "", out: "" })
    } else {
      setDay(empId, day, { shift: "", in: "", out: "" })
    }
  }

  // ===== Salary computation =====
  const computeHours = (d: RosterDay): { reg: number; ot: number } => {
    if (!d.in || !d.out) return { reg: 0, ot: 0 }
    const [hi, mi] = d.in.split(":").map(Number)
    const [ho, mo] = d.out.split(":").map(Number)
    let mins = (ho * 60 + mo) - (hi * 60 + mi)
    if (mins < 0) mins += 24 * 60 // overnight shift
    const reg = Math.min(mins / 60, 8)
    const ot = Math.max(mins / 60 - 8, 0)
    return { reg, ot }
  }

  const handleExport = () => {
    const otMult = getWorkspace()?.settings.otMultiplier ?? 1.5
    const rows: SalaryRow[] = employees.filter(e => e.active).map(emp => {
      let reg = 0, ot = 0
      const days = roster[emp.id] ?? {}
      for (const k of Object.keys(days)) {
        const h = computeHours(days[k])
        reg += h.reg
        ot += h.ot
      }
      return {
        Employee: emp.name,
        Code: emp.code,
        RegularHrs: Number(reg.toFixed(2)),
        OTHrs: Number(ot.toFixed(2)),
        Rate: emp.hourlyRate,
        Gross: Number((reg * emp.hourlyRate + ot * emp.hourlyRate * otMult).toFixed(2)),
      }
    })
    setSalaryRows(rows)
    exportExcel(rows, `roster-${currentMonth}`)
    setMessage(`Exported ${rows.length} employees to Excel.`)
  }

  const handleExportBackup = () => {
    const json = exportBackupJson()
    const blob = new Blob([json], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `rosterpay-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    setMessage("Backup JSON exported successfully.")
  }

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = event => {
      const content = event.target?.result as string
      if (importBackupJson(content)) {
        const ws = getWorkspace()
        if (ws) setEmployeesState(ws.employees)
        setRoster(loadMonth(currentMonth).days)
        setMessage("Backup restored successfully!")
      } else {
        setMessage("Failed to import backup: invalid format.")
      }
    }
    reader.readAsText(file)
    e.target.value = ""
  }

  const daysInMonth = () => {
    const [y, m] = currentMonth.split("-").map(Number)
    return new Date(y, m, 0).getDate()
  }

  // ===== Render =====
  if (!ready) return null

  const hasPin = !!getWorkspace()?.settings?.pinHash

  // --- Animated Liquid Glass backdrop ---
  const backdrop = (
    <div className="backdrop-scene">
      <div className="blob blob-indigo" />
      <div className="blob blob-cyan" />
      <div className="blob blob-pink" />
      <div className="blob blob-teal" />
    </div>
  )

  // --- PIN gate ---
  if (!pinValid) {
    return (
      <div className="relative min-h-screen flex items-center justify-center p-4">
        {backdrop}
        <div className="relative z-10 glass-panel p-8 max-w-sm w-full text-center">
          <div className="w-12 h-12 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-cyan-400/30 to-indigo-500/30 border border-white/20 flex items-center justify-center shadow-lg">
            <span className="text-xl">🔒</span>
          </div>
          <h1 className="text-2xl font-bold text-title mb-1">RosterPay</h1>
          <p className="text-subtle text-xs mb-6">
            {hasPin ? "Enter your 4-digit security PIN" : "Set a 4-digit PIN for your local workspace"}
          </p>
          {message && <p className="mb-4 text-red-400 text-xs">{message}</p>}
          <input
            value={pin}
            onChange={e => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
            type="password"
            inputMode="numeric"
            className="glass-input w-full text-center text-2xl tracking-[0.6em] mb-4"
            placeholder="••••"
            autoFocus
          />
          <button
            onClick={() => { hasPin ? handleVerify(pin) : handleSetPin(pin); setPinInput("") }}
            className="glass-btn glass-btn-accent w-full justify-center py-2.5 text-sm font-semibold"
          >
            {hasPin ? "Unlock Workspace" : "Set PIN & Start"}
          </button>
        </div>
      </div>
    )
  }

  // --- Main app ---
  const ndays = daysInMonth()
  const otMult = getWorkspace()?.settings.otMultiplier ?? 1.5
  const monthOptions: string[] = []
  const now = new Date()
  for (let i = -3; i <= 3; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1)
    monthOptions.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`)
  }

  return (
    <div className="relative min-h-screen p-4 sm:p-6">
      {backdrop}
      <div className="relative z-10 max-w-7xl mx-auto space-y-6">
        {/* Header toolbar */}
        <header className="glass-panel px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-400/30 to-indigo-500/30 border border-white/20 flex items-center justify-center text-sm font-bold shadow">
              RP
            </div>
            <div>
              <h1 className="text-xl font-bold text-title">RosterPay</h1>
              <p className="text-[11px] text-subtle">Desktop Edition • Local Workspace</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={currentMonth}
              onChange={e => setCurrentMonth(e.target.value)}
              className="glass-input py-1.5 px-3 text-xs cursor-pointer"
            >
              {monthOptions.map(ym => (
                <option key={ym} value={ym} className="bg-[#121218] text-white">
                  Month: {ym}
                </option>
              ))}
            </select>

            <button onClick={openAddModal} className="glass-btn glass-btn-accent text-xs">
              + Employee
            </button>

            <button onClick={handleExport} className="glass-btn text-xs">
              📊 Export Excel
            </button>

            <button onClick={handleExportBackup} className="glass-btn text-xs" title="Export backup JSON to transfer to Mac/Windows">
              💾 Export Backup
            </button>

            <button onClick={() => fileInputRef.current?.click()} className="glass-btn text-xs" title="Restore backup JSON from another device">
              📂 Import Backup
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              onChange={handleImportBackup}
              className="hidden"
            />

            <button
              onClick={() => { setPinValid(false); setPinInput("") }}
              className="glass-btn glass-btn-danger text-xs ml-auto"
            >
              Lock
            </button>
          </div>
        </header>

        {message && (
          <div className="glass-panel px-4 py-3 text-xs flex items-center justify-between border-cyan-500/30 bg-cyan-500/10">
            <span>{message}</span>
            <button onClick={() => setMessage(null)} className="text-cyan-300 hover:text-white font-bold ml-2">✕</button>
          </div>
        )}

        {/* Add Employee modal */}
        {showAddModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <div className="glass-panel p-6 w-full max-w-sm">
              <h2 className="text-base font-semibold text-title mb-4">Add Employee</h2>
              <label className="block text-[11px] text-subtle mb-1">Name</label>
              <input
                autoFocus
                value={newName}
                onChange={e => setNewName(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") submitAddEmployee() }}
                className="glass-input w-full mb-4"
                placeholder="e.g. Rahul Sharma"
              />
              <label className="block text-[11px] text-subtle mb-1">Hourly rate</label>
              <input
                type="number"
                min={0}
                value={newRate}
                onChange={e => setNewRate(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") submitAddEmployee() }}
                className="glass-input w-full mb-5 font-mono-num"
              />
              <div className="flex justify-end gap-2">
                <button onClick={() => setShowAddModal(false)} className="glass-btn text-xs">
                  Cancel
                </button>
                <button onClick={submitAddEmployee} className="glass-btn glass-btn-accent text-xs">
                  Add
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Roster Grid Panel */}
        <div className="glass-panel overflow-hidden p-1">
          <div className="overflow-x-auto max-h-[62vh]">
            <table className="glass-table">
              <thead>
                <tr>
                  <th className="sticky-col text-left pl-3">Employee</th>
                  <th>Rate</th>
                  {Array.from({ length: ndays }, (_, i) => (
                    <th key={i} className="w-8 text-center text-[11px] font-mono-num">{i + 1}</th>
                  ))}
                  <th className="px-2">Reg</th>
                  <th className="px-2">OT</th>
                  <th className="px-3">Gross</th>
                </tr>
              </thead>
              <tbody>
                {employees.filter(e => e.active).map(emp => {
                  let reg = 0, ot = 0
                  const days = roster[emp.id] ?? {}
                  for (const k of Object.keys(days)) {
                    const h = computeHours(days[k])
                    reg += h.reg
                    ot += h.ot
                  }
                  const gross = reg * emp.hourlyRate + ot * emp.hourlyRate * otMult
                  return (
                    <tr key={emp.id}>
                      <td className="sticky-col pl-3 font-medium whitespace-nowrap">
                        <div className="flex items-center justify-between gap-2 py-1">
                          <span className="text-white text-xs">{emp.name}</span>
                          <button
                            onClick={() => handleRemoveEmployee(emp.id)}
                            className="text-red-400/70 hover:text-red-300 text-xs px-1"
                            title="Remove"
                          >
                            ✕
                          </button>
                        </div>
                      </td>
                      <td className="p-1">
                        <input
                          type="number"
                          value={emp.hourlyRate}
                          onChange={e => handleRateChange(emp.id, Number(e.target.value))}
                          className="glass-input w-16 text-center text-xs py-1 px-1 font-mono-num"
                          min={0}
                        />
                      </td>
                      {Array.from({ length: ndays }, (_, i) => {
                        const dkey = String(i + 1)
                        const d = days[dkey]
                        const shiftClass =
                          d?.shift === "Day" ? "shift-day"
                          : d?.shift === "Night" ? "shift-night"
                          : d?.shift === "Off" ? "shift-off"
                          : d?.shift === "Leave" ? "shift-leave"
                          : ""
                        return (
                          <td key={i} className={`p-0 border-l border-white/5 text-center ${shiftClass}`}>
                            <select
                              value={d?.shift ?? ""}
                              onChange={e => applyPreset(emp.id, dkey, e.target.value)}
                              className="day-select font-semibold"
                              title={d?.shift ? `${d.shift} (${d.in || '09:00'}-${d.out || '17:00'})` : "Click to select shift"}
                            >
                              <option value=""></option>
                              <option value="Day">D</option>
                              <option value="Night">N</option>
                              <option value="Off">O</option>
                              <option value="Leave">L</option>
                            </select>
                          </td>
                        )
                      })}
                      <td className="p-2 text-center font-mono-num text-xs">{reg.toFixed(1)}</td>
                      <td className="p-2 text-center font-mono-num text-xs">{ot.toFixed(1)}</td>
                      <td className="p-2 text-center font-mono-num text-xs font-bold text-cyan-300">
                        {gross.toFixed(2)}
                      </td>
                    </tr>
                  )
                })}
                {employees.filter(e => e.active).length === 0 && (
                  <tr>
                    <td colSpan={ndays + 5} className="py-12 text-center text-subtle text-xs">
                      No active employees yet. Click <span className="text-cyan-400 font-medium">+ Employee</span> above to get started.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Salary summary table if exported or available */}
        {salaryRows.length > 0 && (
          <div className="glass-panel p-5">
            <h2 className="text-sm font-semibold mb-3 text-title">Salary Summary (Latest Export: {currentMonth})</h2>
            <div className="overflow-x-auto">
              <table className="glass-table text-xs">
                <thead>
                  <tr>
                    <th className="text-left pl-2">Employee</th>
                    <th>Code</th>
                    <th>Regular Hrs</th>
                    <th>OT Hrs</th>
                    <th>Rate</th>
                    <th>Gross Pay</th>
                  </tr>
                </thead>
                <tbody>
                  {salaryRows.map((r, i) => (
                    <tr key={i}>
                      <td className="text-left pl-2 font-medium">{r.Employee}</td>
                      <td className="text-subtle font-mono-num">{r.Code}</td>
                      <td className="font-mono-num">{r.RegularHrs}</td>
                      <td className="font-mono-num">{r.OTHrs}</td>
                      <td className="font-mono-num">{r.Rate}</td>
                      <td className="font-mono-num font-bold text-cyan-300">{r.Gross}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
