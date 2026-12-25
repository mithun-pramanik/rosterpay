import { useState, useEffect } from "react"
import {
  initStore,
  getWorkspace,
  addEmployee,
  removeEmployee,
  setPin as setStorePin,
  checkPin,
  loadMonth,
  exportExcel,
  getAllMonths,
} from "./store"
import "./index.css"

// NOTE: saveMonth and loadMonth are imported from store.ts for the data layer.
// They are available if we want to add month management UI later.

export default function App() {
  // Initialize local storage store on mount
  useEffect(() => {
    initStore()
  }, [])

  // PIN state - the entered PIN value
  const [pin, setPinInput] = useState("")
  // Whether PIN has been verified for this session
  const [pinValid, setPinValid] = useState(false)
  // Message to display in the PIN gate
  const [message, setMessage] = useState<string | null>(null)

  // Handler: set PIN (creates hash + salt in workspace)
  const handleSetPin = (entered: string) => {
    // Set PIN in the store (hash + salt)
    setStorePin(entered)
    // Mark PIN as valid for this session
    setPinValid(true)
    setMessage("PIN set. Enter it to access the app.")
  }

  // Handler: verify entered PIN
  const handleVerify = (entered: string) => {
    const valid = checkPin(entered)
    if (valid) {
      setPinValid(true)
      setMessage(null)
    } else {
      setMessage("Invalid PIN. Try again.")
    }
  }

  // ===== PIN GATE LOGIC =====
  // On first mount, check if workspace exists and whether PIN is set
  useEffect(() => {
    const ws = getWorkspace()
    const hasPin = !!(ws?.settings?.pinHash)
    // If workspace exists with a PIN set, show verification screen
    // If no PIN set yet, show PIN setup screen
    // If no workspace, initStore already created an empty one
    setMessage(
      hasPin
        ? "Enter your PIN to access RosterPay"
        : "Set a 4-digit PIN to protect your roster data"
    )
  }, [])

  // If PIN not yet verified, show gate screen
  if (!pinValid) {
    return (
      <div className="min-h-screen bg-gray-100 flex items-center justify-center p-4">
        {message && <p className="mb-4">{message}</p>}
        {getWorkspace()?.settings?.pinHash
          ? (
            <PinVerify onSubmit={handleVerify} />
          )
          : (
            <PinSet onSubmit={handleSetPin} />
          )
        }
      </div>
    )
  }

  // ===== APP MODE — PIN verified, show the roster app =====
  // Load data after PIN gate passes
  const [employees, setEmployeesState] = useState<Employee[]>([])
  const [currentMonth, setCurrentMonth] = useState<string | null>(null)
  const [months, setMonthsState] = useState<Record<string, RosterMonth>>({})
  const [salaryData, setSalaryData] = useState<SalaryRow[]>([])

  // Load data after PIN gate passes
  useEffect(() => {
    const ws = getWorkspace()
    if (!ws) return
    setEmployeesState(ws.employees)
    // Load current month (or most recent — default to current month)
    const now = new Date()
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
    setCurrentMonth(ym)
    const md = loadMonth(ym)
    setMonthsState(m => ({ ...m, [ym]: md }))
  }, [])

  // Load all months into state
  useEffect(() => {
    const all = getAllMonths()
    setMonthsState(all)
  }, [])

  // Handlers — closures capture state from component scope
  const handleAddEmployee = () => {
    try {
      const newEmp: Employee = {
        id: crypto.randomUUID(),
        name: `Employee ${employees.length + 1}`,
        code: `E${employees.length + 1}`,
        hourlyRate: 25,
        active: true,
        joined: new Date().toISOString().slice(0, 10),
      }
      addEmployee(newEmp)
      setEmployeesState([...employees, newEmp])
      setMessage("Employee added")
    } catch (e) {
      setMessage("Error adding employee")
    }
  }

  const handleRemoveEmployee = (id: string) => {
    removeEmployee(id)
    setEmployeesState(employees.filter((e: any) => e.id !== id))
    setMessage("Employee removed")
  }

  const handleMonthChange = (ym: string) => {
    setCurrentMonth(ym)
  }

  const handleExport = () => {
    // Build simple salary rows from current month + employees
    const empList = employees
    const monthData = months[currentMonth ?? ""]
    const rows: SalaryRow[] = []
    empList.forEach((emp: Employee) => {
      const dayData = monthData?.days?.[emp.id] || {}
      let regHrs = 0, otHrs = 0
      Object.values(dayData).forEach((d: any) => {
        // Simple: count hours from in/out times
        if (d.in && d.out) {
          const [hi, mi] = d.in.split(":").map(Number)
          const [ho, mo] = d.out.split(":").map(Number)
          const dur = (ho - hi) + (mo - mi) / 60
          regHrs += dur
        } else {
          regHrs += 8 // placeholder
        }
        if (d.shift === "Night") otHrs += 2
      })
      rows.push({
        Employee: emp.name,
        Code: emp.code,
        RegularHrs: regHrs.toFixed(2),
        OTHrs: otHrs,
        Rate: emp.hourlyRate,
        Gross: ((regHrs * emp.hourlyRate) + (otHrs * emp.hourlyRate * 1.5)).toFixed(2),
      })
    })
    setSalaryData(rows)
    // Export to Excel
    exportExcel(rows, `roster-${currentMonth ?? "current"}.xlsx`)
  }

  // Excel export component
  const ExportButton = () => (
    <button
      onClick={handleExport}
      className="bg-purple-600 text-white px-6 py-3 rounded mr-2 mb-4"
    >
      Export Salary to Excel
    </button>
  )

  return (
    <div className="min-h-screen bg-gray-100">
      {!pinValid ? (
        // PIN gate screen
        <div className="bg-white p-8 rounded-lg shadow max-w-md w-full mx-auto">
          <h2 className="text-xl font-bold mb-4">
            {getWorkspace()?.settings?.pinHash ? "Enter PIN" : "Set PIN"}
          </h2>
          {message && <p className="mb-4">{message}</p>}
          <input
            value={pin}
            onChange={e => setPinInput(e.target.value)}
            type="password"
            className="w-full px-3 py-2 border rounded mb-4"
            placeholder="4-digit PIN"
          />
          <button
            onClick={() => { handleSetPin(pin); setPinInput("") }}
            className="w-full bg-blue-600 text-white py-2 rounded"
          >
            {getWorkspace()?.settings?.pinHash ? "Verify" : "Set PIN"}
          </button>
        </div>
      ) : (
        // App body
        <div className="p-6">
          <h1 className="text-2xl font-bold mb-6">RosterPay</h1>

          <div className="mb-4">
            <label className="block mb-2">Month:</label>
            <select
              value={currentMonth ?? ""}
              onChange={e => { const ym = e.target.value; if (ym) handleMonthChange(ym); }}
              className="border rounded py-2 px-3"
            >
              <option value="">— Select Month —</option>
              <option value="2026-01">January 2026</option>
              <option value="2026-02">February 2026</option>
              <option value="2026-03">March 2026</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4 mb-6">
            <AddEmployeeButton onClick={handleAddEmployee} />
            <RemoveEmployeeButton onClick={() => { const id = window.prompt("Enter employee ID to remove:"); if (id) handleRemoveEmployee(id) } } />
          </div>

          <ExportButton />

          {/* Simple roster table */}
          <div className="mt-8 overflow-x-auto">
            <table className="w-full border border-gray-300 rounded">
              <thead>
                <tr className="border-b bg-gray-100">
                  <th className="p-2">Employee</th>
                  <th className="p-2">Code</th>
                  <th className="p-2">Regular</th>
                  <th className="p-2">OT</th>
                  <th className="p-2">Rate</th>
                  <th className="p-2">Gross</th>
                </tr>
              </thead>
              <tbody>
                {salaryData.map((row: SalaryRow, i: number) => (
                  <tr key={i} className="border-b">
                    <td className="p-2">{row.Employee}</td>
                    <td className="p-2">{row.Code}</td>
                    <td className="p-2">{row.RegularHrs}</td>
                    <td className="p-2">{row.OTHrs}</td>
                    <td className="p-2">{row.Rate}</td>
                    <td className="p-2">{row.Gross}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

// ===== Types =====
type Employee = {
  id: string
  name: string
  code: string
  hourlyRate: number
  active: boolean
  joined: string
}

type RosterDay = {
  shift: "Day" | "Night" | "Off" | "Leave" | ""
  in: string
  out: string
  note: string
}

type RosterMonth = {
  days: Record<string, Record<string, RosterDay>>
  version: number
  updatedAt: Date
}

type SalaryRow = {
  Employee: string
  Code: string
  RegularHrs: string
  OTHrs: number
  Rate: number
  Gross: string
}

// ===== PIN Component: Set PIN =====
function PinSet({ onSubmit }: { onSubmit: (pin: string) => void }) {
  const [attempt, setAttempt] = useState("")
  return (
    <div>
      <h2>Set 4-digit PIN</h2>
      <input value={attempt} onChange={e => setAttempt(e.target.value)} type="password" className="w-full mb-4" placeholder="PIN" />
      <button onClick={() => onSubmit(attempt)} className="bg-blue-600 text-white py-2 rounded w-full">Set PIN</button>
    </div>
  )
}

// ===== PIN Component: Verify PIN =====
function PinVerify({ onSubmit }: { onSubmit: (pin: string) => void }) {
  const [attempt, setAttempt] = useState("")
  return (
    <div>
      <h2>Enter PIN to access RosterPay</h2>
      <input value={attempt} onChange={e => setAttempt(e.target.value)} type="password" className="w-full mb-4" placeholder="PIN" />
      <button onClick={() => onSubmit(attempt)} className="bg-blue-600 text-white py-2 rounded w-full">Verify</button>
    </div>
  )
}

// Buttons helpers
function AddEmployeeButton({ onClick }: { onClick: () => void }) {
  return <button onClick={onClick} className="bg-green-500 text-white px-4 py-2 rounded">Add Employee</button>
}

function RemoveEmployeeButton({ onClick }: { onClick: () => void }) {
  return <button onClick={onClick} className="bg-red-500 text-white px-4 py-2 rounded">Remove</button>
}