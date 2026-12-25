import { useState, useEffect } from "react"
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
  // ===== All hooks at the top — never after a conditional return (Rules of Hooks) =====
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
  const handleAddEmployee = () => {
    const name = window.prompt("Employee name:")
    if (!name) return
    const rate = Number(window.prompt("Hourly rate:", "25") ?? "25")
    const id = addEmployee({
      name,
      code: `E${getWorkspace()?.employees.length ?? 0}1`,
      hourlyRate: isNaN(rate) ? 25 : rate,
      active: true,
      joined: new Date().toISOString().slice(0, 10),
    })
    setEmployeesState(getWorkspace()?.employees ?? [])
    setMessage(`Added ${name} (id ${id.slice(0, 6)}…)`)
  }

  const handleRemoveEmployee = (id: string) => {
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

  const daysInMonth = () => {
    const [y, m] = currentMonth.split("-").map(Number)
    return new Date(y, m, 0).getDate()
  }

  // ===== Render =====
  if (!ready) return null

  const hasPin = !!getWorkspace()?.settings?.pinHash

  // --- PIN gate ---
  if (!pinValid) {
    return (
      <div className="min-h-screen bg-gray-100 flex items-center justify-center p-4">
        <div className="bg-white p-8 rounded-lg shadow max-w-sm w-full">
          <h1 className="text-2xl font-bold mb-1 text-center">RosterPay</h1>
          <p className="text-gray-500 text-sm mb-6 text-center">
            {hasPin ? "Enter your PIN to continue" : "Set a 4-digit PIN to protect your data"}
          </p>
          {message && <p className="mb-4 text-red-600 text-sm text-center">{message}</p>}
          <input
            value={pin}
            onChange={e => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
            type="password"
            inputMode="numeric"
            className="w-full px-3 py-2 border rounded mb-4 text-center text-2xl tracking-[0.5em]"
            placeholder="••••"
            autoFocus
          />
          <button
            onClick={() => { hasPin ? handleVerify(pin) : handleSetPin(pin); setPinInput("") }}
            className="w-full bg-blue-600 text-white py-2 rounded hover:bg-blue-700"
          >
            {hasPin ? "Verify" : "Set PIN"}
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
    <div className="min-h-screen bg-gray-100 p-4 sm:p-6">
      <div className="max-w-7xl mx-auto">
        <header className="flex flex-wrap items-center gap-3 mb-6">
          <h1 className="text-2xl font-bold">RosterPay</h1>
          <select
            value={currentMonth}
            onChange={e => setCurrentMonth(e.target.value)}
            className="border rounded py-2 px-3 bg-white"
          >
            {monthOptions.map(ym => (
              <option key={ym} value={ym}>{ym}</option>
            ))}
          </select>
          <button
            onClick={handleExport}
            className="bg-purple-600 text-white px-4 py-2 rounded hover:bg-purple-700"
          >
            Export Excel
          </button>
          <button
            onClick={() => { setPinValid(false); setPinInput("") }}
            className="ml-auto bg-gray-300 text-gray-800 px-4 py-2 rounded hover:bg-gray-400"
          >
            Lock
          </button>
        </header>

        {message && (
          <p className="mb-4 text-green-700 bg-green-50 border border-green-200 rounded px-3 py-2 text-sm">
            {message}
          </p>
        )}

        <button
          onClick={handleAddEmployee}
          className="bg-green-600 text-white px-4 py-2 rounded hover:bg-green-700 mb-4"
        >
          + Add Employee
        </button>

        {/* Roster grid */}
        <div className="bg-white rounded-lg shadow overflow-x-auto mb-8">
          <table className="text-sm">
            <thead>
              <tr className="bg-gray-100">
                <th className="p-2 text-left sticky left-0 bg-gray-100">Employee</th>
                <th className="p-2">Rate</th>
                {Array.from({ length: ndays }, (_, i) => (
                  <th key={i} className="p-1 w-8 text-center">{i + 1}</th>
                ))}
                <th className="p-2">Reg</th>
                <th className="p-2">OT</th>
                <th className="p-2">Gross</th>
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
                  <tr key={emp.id} className="border-t">
                    <td className="p-2 sticky left-0 bg-white font-medium whitespace-nowrap">
                      {emp.name}
                      <button
                        onClick={() => handleRemoveEmployee(emp.id)}
                        className="ml-2 text-red-500 text-xs hover:underline"
                        title="Remove employee"
                      >
                        ✕
                      </button>
                    </td>
                    <td className="p-1">
                      <input
                        type="number"
                        value={emp.hourlyRate}
                        onChange={e => handleRateChange(emp.id, Number(e.target.value))}
                        className="w-16 border rounded px-1 py-0.5"
                        min={0}
                      />
                    </td>
                    {Array.from({ length: ndays }, (_, i) => {
                      const dkey = String(i + 1)
                      const d = days[dkey]
                      const bg =
                        d?.shift === "Day" ? "bg-green-100"
                        : d?.shift === "Night" ? "bg-indigo-100"
                        : d?.shift === "Off" ? "bg-gray-200"
                        : d?.shift === "Leave" ? "bg-yellow-100"
                        : ""
                      return (
                        <td key={i} className={`p-0 border-l text-center ${bg}`}>
                          <select
                            value={d?.shift ?? ""}
                            onChange={e => applyPreset(emp.id, dkey, e.target.value)}
                            className="w-8 text-[10px] bg-transparent cursor-pointer outline-none"
                            title={d ? `${d.in}-${d.out}` : "Set shift"}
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
                    <td className="p-2 text-center font-mono">{reg.toFixed(1)}</td>
                    <td className="p-2 text-center font-mono">{ot.toFixed(1)}</td>
                    <td className="p-2 text-center font-mono font-bold">
                      {gross.toFixed(2)}
                    </td>
                  </tr>
                )
              })}
              {employees.filter(e => e.active).length === 0 && (
                <tr>
                  <td colSpan={ndays + 5} className="p-6 text-center text-gray-400">
                    No employees yet — click "+ Add Employee"
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Salary summary */}
        {salaryRows.length > 0 && (
          <div className="bg-white rounded-lg shadow p-4">
            <h2 className="text-lg font-semibold mb-2">Salary Summary (last export)</h2>
            <table className="text-sm">
              <thead>
                <tr className="bg-gray-100">
                  <th className="p-2 text-left">Employee</th>
                  <th className="p-2">Regular</th>
                  <th className="p-2">OT</th>
                  <th className="p-2">Rate</th>
                  <th className="p-2">Gross</th>
                </tr>
              </thead>
              <tbody>
                {salaryRows.map((r, i) => (
                  <tr key={i} className="border-t">
                    <td className="p-2">{r.Employee}</td>
                    <td className="p-2 text-center font-mono">{r.RegularHrs}</td>
                    <td className="p-2 text-center font-mono">{r.OTHrs}</td>
                    <td className="p-2 text-center font-mono">{r.Rate}</td>
                    <td className="p-2 text-center font-mono font-bold">{r.Gross}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
