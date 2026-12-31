import { useState, useEffect, useMemo, useRef } from "react"
import {
  initStore,
  getWorkspace,
  getSettings,
  updateSettings,
  addEmployee,
  updateEmployee,
  setPin as setStorePin,
  checkPin,
  setSecurityQuestion,
  getSecurityQuestion,
  checkSecurityAnswer,
  SECURITY_QUESTIONS,
  replaceShifts,
  getShifts,
  shiftHours,
  getShiftsBetween,
  exportExcel,
  exportReportExcel,
  exportBackupJson,
  importBackupJson,
  factoryReset,
  getPaymentsForWindow,
  savePaymentForWindow,
} from "./store"
import type { Employee, Shift, PaymentAdjustment } from "./store"
import type { DetailRow, SummaryRow } from "./store"
import "./index.css"

type DashboardEntry = {
  empId: string
  empName: string
  ym: string
  day: string
  shift: Shift
  hours: number
}

// Sortable dashboard columns. Times are "HH:MM" strings, which order correctly
// as plain string comparison; dates sort by the full YYYY-MM-DD (ym + day),
// not day-of-month alone.
type DashboardSortKey = "empName" | "date" | "in" | "out" | "hours"

const DASHBOARD_SORT_GETTERS: Record<DashboardSortKey, (d: DashboardEntry) => string | number> = {
  empName: d => d.empName.toLowerCase(),
  date: d => `${d.ym}-${d.day.padStart(2, "0")}`,
  in: d => d.shift.in || "",
  out: d => d.shift.out || "",
  hours: d => d.hours,
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

// ===== UI sounds (Web Audio API — no audio files needed) =====
// Synthesized micro-sounds following modern desktop/mobile UX conventions:
// a soft tick on every press, a distinct chime/buzz for results, and small
// rise/fall cues for navigation, sorting, toggles and modals.
// A shared AudioContext is created lazily on first playback (browsers require
// a user gesture before audio can start).
let toastAudioCtx: AudioContext | null = null
let uiSoundsEnabled = true

type UiSoundKind =
  | "click" | "tab" | "sort"
  | "toggleOn" | "toggleOff"
  | "modalOpen" | "modalClose"
  | "success" | "error"

// Per-kind sound spec: waveform, peak gain, note sequence (freq Hz, start
// offset s, duration s). Keep cues short and quiet — they're confirmation
// signals, not announcements.
const UI_SOUNDS: Record<UiSoundKind, { wave: OscillatorType; gain: number; notes: [number, number, number][] }> = {
  click:      { wave: "sine",     gain: 0.05, notes: [[1800, 0, 0.025]] },                 // soft tick
  tab:        { wave: "sine",     gain: 0.07, notes: [[520, 0, 0.05], [780, 0.05, 0.07]] }, // rising blip
  sort:       { wave: "sine",     gain: 0.06, notes: [[950, 0, 0.04]] },                   // small pop
  toggleOn:   { wave: "sine",     gain: 0.08, notes: [[660, 0, 0.05], [880, 0.05, 0.08]] },
  toggleOff:  { wave: "sine",     gain: 0.08, notes: [[880, 0, 0.05], [660, 0.05, 0.08]] },
  modalOpen:  { wave: "sine",     gain: 0.06, notes: [[440, 0, 0.05], [660, 0.05, 0.08]] },
  modalClose: { wave: "sine",     gain: 0.06, notes: [[660, 0, 0.05], [440, 0.05, 0.08]] },
  success:    { wave: "sine",     gain: 0.18, notes: [[880, 0, 0.09], [1318.5, 0.09, 0.16]] }, // A5 → E6 bright rise
  error:      { wave: "triangle", gain: 0.18, notes: [[440, 0, 0.12], [277.2, 0.12, 0.2]] },   // A4 → C#4 falling dull
}

const playUiSound = (kind: UiSoundKind) => {
  if (!uiSoundsEnabled) return
  try {
    if (!toastAudioCtx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      toastAudioCtx = new Ctx()
    }
    if (toastAudioCtx.state === "suspended") void toastAudioCtx.resume()

    const ctx = toastAudioCtx
    const now = ctx.currentTime
    const spec = UI_SOUNDS[kind]
    for (const [freq, at, dur] of spec.notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = spec.wave
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, now + at)
      gain.gain.exponentialRampToValueAtTime(spec.gain, now + at + 0.012) // fast attack
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + dur) // smooth decay
      osc.connect(gain).connect(ctx.destination)
      osc.start(now + at)
      osc.stop(now + at + dur + 0.02)
    }
  } catch {
    // Audio must never block the action itself (e.g. unsupported API)
  }
}

// Format a Date as a local YYYY-MM-DD string.
// toISOString() converts to UTC and can shift the date a day off in non-UTC timezones
// (e.g. local Monday 00:00 in UTC+5:30 becomes Sunday), which caused the
// report label vs Excel "Period:" date mismatch.
const toLocalISO = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`

export default function App() {
  const [ready, setReady] = useState(false)
  const [pinValid, setPinValid] = useState(false)
  const [pin, setPinInput] = useState("")

  // Security Question / PIN Recovery state
  const [pinMode, setPinMode] = useState<"login" | "reset" | "setupQuestion">("login")
  const [resetStep, setResetStep] = useState<1 | 2>(1) // 1=Answer Question, 2=New PIN
  const [secQuestion, setSecQuestion] = useState("")
  const [isCustomQuestion, setIsCustomQuestion] = useState(false)
  const [secAnswer, setSecAnswer] = useState("")

  // Floating toast message. `kind` drives the color: success (green) / error (red).
  // Auto-dismisses 10 seconds after the most recent message (effect below).
  const [message, setMessage] = useState<{ text: string; kind: "success" | "error" } | null>(null)
  const notifySuccess = (text: string) => setMessage({ text, kind: "success" })
  const notifyError = (text: string) => setMessage({ text, kind: "error" })

  // Sound effects on/off. Persisted so the choice survives restarts; the module
  // flag is kept in sync here so both toast and click helpers check one place.
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => localStorage.getItem("rosterpay_sound") !== "off")
  useEffect(() => {
    uiSoundsEnabled = soundEnabled
    localStorage.setItem("rosterpay_sound", soundEnabled ? "on" : "off")
  }, [soundEnabled])

  // Play the toast sound, then auto-dismiss the toast 10 seconds after the
  // latest message arrives.
  useEffect(() => {
    if (!message) return
    playUiSound(message.kind)
    const t = setTimeout(() => setMessage(null), 10_000)
    return () => clearTimeout(t)
  }, [message])

  // Navigation tab: "dashboard" vs "report"
  const [activeTab, setActiveTab] = useState<"dashboard" | "report">("dashboard")

  const [employees, setEmployeesState] = useState<Employee[]>([])
  const [settings, setSettingsState] = useState(() => getSettings() ?? { payCycle: "monthly" as const, payWeekStart: 0, otMultiplier: 1.5, currency: "USD", pinHash: "" })
  const [rosterVersion, setRosterVersion] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // ===== Pay window navigation state =====
  const [anchorDate, setAnchorDate] = useState<string>(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  })

  // ===== Timesheet entry form state =====
  const [entryDate, setEntryDate] = useState<string>(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  })
  const [entryEmpId, setEntryEmpId] = useState<string>("")
  // Each shift row stores canonical start/end times. The Hours/Minutes inputs are
  // an alternative way to fill the same row ("OR"): typing a duration derives the
  // start/end times — shift 1 from 12:00 noon, shift 2 from 3:00 PM, shift 3 from
  // 6:00 PM, ... — and typing times updates the duration in return.
  const [entryShifts, setEntryShifts] = useState<{ in: string; out: string }[]>([
    { in: "", out: "" },
  ])
  const [entryDayTotal, setEntryDayTotal] = useState<number>(0)
  const [dashboardSort, setDashboardSort] = useState<{ key: DashboardSortKey; dir: "asc" | "desc" }>({
    key: "date",
    dir: "asc",
  })

  // ===== Report Page Form State =====
  const [reportEmpId, setReportEmpId] = useState<string>("")
  const [recalcRate, setRecalcRate] = useState<string>("")
  const [cashPaidInput, setCashPaidInput] = useState<string>("")
  // Employee row selected in the report table (highlights the row)
  const [selectedRowId, setSelectedRowId] = useState<string>("")

  // Payment adjustments for the CURRENT pay window, keyed by employee.
  // Persisted in localStorage (per pay window) via store.ts; includes cashPaid, accountPaid, and recalcRate.
  const [cashAdjustments, setCashAdjustments] = useState<Record<string, PaymentAdjustment>>({})

  // Column checklist for report export (all checked by default)
  const [exportColumns, setExportColumns] = useState<Record<string, boolean>>({
    employee: true,
    totalHours: true,
    actualRate: true,
    totalPayment: true,
    cashPayment: true,
    accountPayment: true,
    rate: true,
    paidHours: true,
    status: true,
  })

  // ===== Modals =====
  // Employee Management modal: holds an add form plus a per-employee edit
  // draft (name + rate + deactivate date) so nothing is committed until Save.
  const [showEmpModal, setShowEmpModal] = useState(false)
  const [newEmpName, setNewEmpName] = useState("")
  const [newEmpRate, setNewEmpRate] = useState("")
  type EmpEditDraft = { name: string; rate: string; deactivateDate: string }
  const [empEdits, setEmpEdits] = useState<Record<string, EmpEditDraft>>({})

  const [showSettingsModal, setShowSettingsModal] = useState(false)
  const [stCycle, setStCycle] = useState<"monthly" | "weekly" | "biweekly">("monthly")
  const [stWeekStart, setStWeekStart] = useState<number>(0)
  // Bi-weekly anchor: a date inside the cycle's starting week, edited in Settings.
  const [stAnchorDate, setStAnchorDate] = useState<string>("")
  // Factory reset: two-step arm/confirm so a stray click can't wipe the workspace.
  const [confirmFactoryReset, setConfirmFactoryReset] = useState(false)

  // ===== Australian Formatting Helpers =====
  const formatDateAU = (ymd: string) => {
    const [y, m, d] = ymd.split("-")
    if (!y || !m || !d) return ymd
    return `${d}/${m}/${y}`
  }

  const formatTime12h = (time24: string) => {
    if (!time24) return "—"
    const [h, m] = time24.split(":").map(Number)
    if (isNaN(h) || isNaN(m)) return time24
    const suffix = h >= 12 ? "PM" : "AM"
    const h12 = h % 12 || 12
    return `${h12}:${String(m).padStart(2, "0")} ${suffix}`
  }

  // Init store
  useEffect(() => {
    initStore()
    const st = getSettings()
    if (st) setSettingsState(st)
    setReady(true)
  }, [])

  // Load employees and defaults when unlocked
  useEffect(() => {
    if (!pinValid) return
    const ws = getWorkspace()
    if (ws) {
      setEmployeesState(ws.employees)
      const st = getSettings()
      if (st) setSettingsState(st)
      const firstActive = ws.employees.find(e => e.active)
      if (firstActive) {
        setEntryEmpId(prev => prev || firstActive.id)
        setReportEmpId(prev => prev || firstActive.id)
      }
    }
  }, [pinValid])

  useEffect(() => {
    if (employees.length === 0) {
      setEntryEmpId("")
      setReportEmpId("")
    } else {
      if (!employees.some(e => e.id === entryEmpId && e.active)) {
        const firstActive = employees.find(e => e.active)
        if (firstActive) setEntryEmpId(firstActive.id)
      }
      if (!employees.some(e => e.id === reportEmpId && e.active)) {
        const firstActive = employees.find(e => e.active)
        if (firstActive) setReportEmpId(firstActive.id)
      }
    }
  }, [employees])

  useEffect(() => {
    const total = entryShifts.reduce((sum, s) => sum + shiftHours(s.in, s.out), 0)
    setEntryDayTotal(total)
  }, [entryShifts])

  // Select an employee for the timesheet form (used by the dropdown, table rows
  // and summary cards so all three stay in sync, like the report page).
  const selectEntryEmployee = (empId: string) => {
    playUiSound("click")
    // If clicking the already selected employee card, deselect them
    setEntryEmpId(prev => (prev === empId ? "" : empId))
  }

  // When the entry employee or date changes, auto-fetch that employee's saved
  // shifts for the day into the form. If none are saved, reset to one blank row.
  useEffect(() => {
    if (!pinValid || !entryDate) return
    if (!entryEmpId) {
      setEntryShifts([{ in: "", out: "" }])
      return
    }
    const saved = getShifts(ymOf(entryDate), entryEmpId, dayOf(entryDate))
    setEntryShifts(saved.length > 0 ? saved.map(s => ({ in: s.in, out: s.out })) : [{ in: "", out: "" }])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryEmpId, entryDate, rosterVersion, pinValid])

  // When report employee changes (or their saved payment / actual rate changes),
  // auto-fetch their data into the form: restore the saved Rate + cash/account paid
  // if a payment was recorded, otherwise defaults — blank entry, Rate = actual rate.
  // Account Pay is not stored in form state at all — it is always derived as
  // Total Payment − Cash Paid (see accountPay below), so it reflects instantly
  // on row selection even before the user types anything.
  useEffect(() => {
    if (!reportEmpId) {
      setCashPaidInput("")
      setRecalcRate("")
      return
    }
    const adj = cashAdjustments[reportEmpId]
    if (adj) {
      setRecalcRate(String(adj.recalcRate))
      setCashPaidInput(String(adj.cashPaid))
      return
    }
    setCashPaidInput("")
    const emp = employees.find(e => e.id === reportEmpId)
    setRecalcRate(emp?.hourlyRate != null ? String(emp.hourlyRate) : "")
  }, [reportEmpId, cashAdjustments, employees])

  // ===== Pay window date range calculator =====
  const currentPayWindow = useMemo(() => {
    const d = new Date(anchorDate + "T00:00:00")
    if (isNaN(d.getTime())) {
      const now = new Date()
      return { startISO: `${now.getFullYear()}-01-01`, endISO: `${now.getFullYear()}-12-31`, label: "Full Year" }
    }
    const cycle = settings.payCycle
    const weekStart = settings.payWeekStart ?? 0

    if (cycle === "monthly") {
      const y = d.getFullYear()
      const m = d.getMonth()
      const start = new Date(y, m, 1)
      const end = new Date(y, m + 1, 0)
      const startISO = toLocalISO(start)
      const endISO = toLocalISO(end)
      const label = start.toLocaleString("default", { month: "long", year: "numeric" })
      return { startISO, endISO, label }
    } else if (cycle === "biweekly" && settings.payAnchorDate) {
      // Fixed 14-day schedule counted from the anchor week: snap the anchor to
      // the week containing the anchor date, then find the window index that
      // CONTAINS the viewed date (floor, not round — rounding would push the
      // second half of each window into the next one). Day counts use
      // Math.round over ms to absorb DST hour drift; window starts are built
      // with setDate so the calendar arithmetic stays DST-correct too.
      const a = new Date(settings.payAnchorDate + "T00:00:00")
      if (isNaN(a.getTime())) {
        // Invalid stored anchor — fall through to the floating-week behaviour.
      } else {
        const aDow = a.getDay()
        const aDiff = (aDow < weekStart ? 7 : 0) + aDow - weekStart
        const anchorWeekStart = new Date(a)
        anchorWeekStart.setDate(anchorWeekStart.getDate() - aDiff)
        const DAY_MS = 24 * 60 * 60 * 1000
        const dayDiff = Math.round((d.getTime() - anchorWeekStart.getTime()) / DAY_MS)
        const n = Math.floor(dayDiff / 14)
        const start = new Date(anchorWeekStart)
        start.setDate(start.getDate() + n * 14)
        const end = new Date(start)
        end.setDate(end.getDate() + 13)
        const startISO = toLocalISO(start)
        const endISO = toLocalISO(end)
        const fmt = (dt: Date) => dt.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
        const label = `${fmt(start)} – ${fmt(end)} (Bi-Weekly)`
        return { startISO, endISO, label }
      }
    }
    // Weekly, or bi-weekly without an anchor: windows float with the viewed date.
    {
      const dayOfWeek = d.getDay()
      const diff = (dayOfWeek < weekStart ? 7 : 0) + dayOfWeek - weekStart
      const start = new Date(d)
      start.setDate(start.getDate() - diff)

      const numDays = cycle === "biweekly" ? 14 : 7
      const end = new Date(start)
      end.setDate(end.getDate() + numDays - 1)

      const startISO = toLocalISO(start)
      const endISO = toLocalISO(end)
      const fmt = (dt: Date) => dt.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
      const label = `${fmt(start)} – ${fmt(end)} (${cycle === "biweekly" ? "Bi-Weekly" : "Weekly"})`
      return { startISO, endISO, label }
    }
  }, [anchorDate, settings.payCycle, settings.payWeekStart, settings.payAnchorDate])

  // Unique key for the current pay window — used to scope persisted payment adjustments
  const payWindowKey = `${currentPayWindow.startISO}..${currentPayWindow.endISO}`

  // Load persisted payment adjustments whenever the pay window changes (‹ › navigation)
  useEffect(() => {
    if (!pinValid) return
    setCashAdjustments(getPaymentsForWindow(payWindowKey))
  }, [payWindowKey, pinValid])

  const shiftPayWindow = (dir: number) => {
    playUiSound("click")
    const d = new Date(anchorDate + "T00:00:00")
    if (isNaN(d.getTime())) return
    const cycle = settings.payCycle
    if (cycle === "monthly") {
      d.setMonth(d.getMonth() + dir)
    } else if (cycle === "biweekly") {
      d.setDate(d.getDate() + dir * 14)
    } else {
      d.setDate(d.getDate() + dir * 7)
    }
    setAnchorDate(toLocalISO(d))
  }

  // Jump the pay window back to the one containing today. Used on every login
  // (and by the "today" button) so the app always opens on the current period
  // instead of wherever the user last navigated.
  const resetPayWindowToToday = () => {
    const now = new Date()
    setAnchorDate(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`)
  }

  // ===== PIN gate handlers =====
  const handleSetPin = (entered: string) => {
    if (!/^\d{4}$/.test(entered)) {
      notifyError("PIN must be exactly 4 digits.")
      return
    }
    setStorePin(entered)
    // If setting PIN for the first time, force security question setup
    if (!getSecurityQuestion()) {
      setPinMode("setupQuestion")
    } else {
      // Fresh login: land on Dashboard, current period.
      setActiveTab("dashboard")
      resetPayWindowToToday()
      setPinValid(true)
    }
    setMessage(null)
  }

  const handleVerify = (entered: string) => {
    if (checkPin(entered)) {
      if (!getSecurityQuestion()) {
        // Logged in successfully but needs recovery setup
        setPinMode("setupQuestion")
      } else {
        // Fresh login: always land on the Dashboard tab viewing the current period.
        setActiveTab("dashboard")
        resetPayWindowToToday()
        setPinValid(true)
        setMessage(null)
      }
    } else {
      notifyError("Invalid PIN. Try again.")
      setPinInput("")
    }
  }

  const handleResetAnswer = () => {
    playUiSound("click")
    if (checkSecurityAnswer(secAnswer)) {
      setResetStep(2)
      setSecAnswer("")
      setMessage(null)
    } else {
      notifyError("Incorrect answer. Please try again.")
    }
  }

  const handleFinishReset = (newPin: string) => {
    if (!/^\d{4}$/.test(newPin)) {
      notifyError("New PIN must be exactly 4 digits.")
      return
    }
    setStorePin(newPin)
    // Fresh login via PIN recovery: land on Dashboard, current period.
    setActiveTab("dashboard")
    resetPayWindowToToday()
    setPinValid(true)
    setPinMode("login")
    setResetStep(1)
    setPinInput("")
    notifySuccess("PIN reset successfully.")
  }

  const handleSetupQuestion = () => {
    playUiSound("click")
    const q = secQuestion.trim()
    const a = secAnswer.trim()
    if (!q) {
      notifyError("Security question is required.")
      return
    }
    if (!a) {
      notifyError("Answer is required.")
      return
    }
    setSecurityQuestion(q, a)
    // Fresh login after first-time setup: land on Dashboard, current period.
    setActiveTab("dashboard")
    resetPayWindowToToday()
    setPinValid(true)
    setPinMode("login")
    notifySuccess("Security question set successfully.")
  }

  // ===== Employee Management handlers =====
  const openEmpModal = () => {
    playUiSound("modalOpen")
    setNewEmpName("")
    setNewEmpRate("")
    const drafts: Record<string, EmpEditDraft> = {}
    for (const emp of employees) {
      drafts[emp.id] = {
        name: emp.name,
        rate: emp.hourlyRate != null ? String(emp.hourlyRate) : "",
        deactivateDate: new Date().toISOString().slice(0, 10), // default: today
      }
    }
    setEmpEdits(drafts)
    setShowEmpModal(true)
  }

  const setEmpEdit = (empId: string, patch: Partial<EmpEditDraft>) => {
    setEmpEdits(prev => ({ ...prev, [empId]: { ...prev[empId], ...patch } }))
  }

  const addEmployeeFromModal = () => {
    playUiSound("click")
    const name = newEmpName.trim()
    if (!name) {
      notifyError("Employee name is required.")
      return
    }
    const rateStr = newEmpRate.trim()
    const rate = rateStr === "" ? null : Number(rateStr)
    if (rate !== null && (isNaN(rate) || rate < 0)) {
      notifyError("Hourly rate must be a valid non-negative number.")
      return
    }
    addEmployee({
      name,
      code: `E${(getWorkspace()?.employees.length ?? 0) + 1}`,
      hourlyRate: rate,
      active: true,
      joined: new Date().toISOString().slice(0, 10),
      deactivatedOn: null,
    })
    setEmployeesState(getWorkspace()?.employees ?? [])
    setNewEmpName("")
    setNewEmpRate("")
    setRosterVersion(v => v + 1)
    notifySuccess(`Added ${name}.`)
  }

  const saveEmployeeChanges = () => {
    playUiSound("click")
    let changed = 0
    for (const emp of employees) {
      const draft = empEdits[emp.id]
      if (!draft) continue
      const name = draft.name.trim()
      if (!name) {
        notifyError("Employee name cannot be empty.")
        return
      }
      const rateStr = draft.rate.trim()
      const rate = rateStr === "" ? null : Number(rateStr)
      if (rate !== null && (isNaN(rate) || rate < 0)) {
        notifyError(`Hourly rate for ${emp.name} must be a valid non-negative number.`)
        return
      }
      const nameChanged = name !== emp.name
      const rateChanged = (rate === null ? null : rate) !== emp.hourlyRate
      if (nameChanged || rateChanged) {
        updateEmployee(emp.id, { name, hourlyRate: rate })
        changed++
      }
    }
    setEmployeesState(getWorkspace()?.employees ?? [])
    if (changed > 0) {
      setRosterVersion(v => v + 1)
      notifySuccess(changed === 1 ? "Employee updated." : `${changed} employees updated.`)
    }
    setShowEmpModal(false)
  }

  const deactivateEmployee = (empId: string) => {
    playUiSound("click")
    const emp = employees.find(e => e.id === empId)
    if (!emp) return
    const date = empEdits[empId]?.deactivateDate || new Date().toISOString().slice(0, 10)
    updateEmployee(empId, { active: false, deactivatedOn: date })
    setEmployeesState(getWorkspace()?.employees ?? [])
    setRosterVersion(v => v + 1)
    notifySuccess(`Deactivated ${emp.name} (from ${formatDateAU(date)}).`)
  }

  const reactivateEmployee = (empId: string) => {
    playUiSound("click")
    const emp = employees.find(e => e.id === empId)
    if (!emp) return
    updateEmployee(empId, { active: true, deactivatedOn: null })
    setEmployeesState(getWorkspace()?.employees ?? [])
    setRosterVersion(v => v + 1)
    notifySuccess(`Reactivated ${emp.name}.`)
  }

  // ===== Settings modal handlers =====
  const openSettingsModal = () => {
    playUiSound("modalOpen")
    setStCycle(settings.payCycle)
    setStWeekStart(settings.payWeekStart ?? 0)
    setStAnchorDate(settings.payAnchorDate ?? "")
    setShowSettingsModal(true)
  }

  const saveSettingsModal = () => {
    playUiSound("click")
    updateSettings({
      payCycle: stCycle,
      payWeekStart: stWeekStart,
      // Only meaningful for bi-weekly; blank input clears the anchor so the
      // window falls back to floating with the viewed week.
      payAnchorDate: stCycle === "biweekly" && stAnchorDate ? stAnchorDate : undefined,
    })
    setSettingsState(getSettings() ?? settings)
    setShowSettingsModal(false)
    setRosterVersion(v => v + 1)
    notifySuccess("Settings saved successfully.")
  }

  // ===== Factory reset =====
  // Wipes all data AND credentials (PIN + security question) from storage and
  // reloads. The app comes back at the first-run "Set a 4-digit PIN" screen.
  const handleFactoryReset = () => {
    playUiSound("toggleOff")
    factoryReset()
    // Reset all local UI state so nothing stale survives the reload.
    setConfirmFactoryReset(false)
    setShowSettingsModal(false)
    setPinValid(false)
    setPinMode("login")
    // A fresh page load re-reads the (now empty) storage: the PIN gate will
    // show "Set a 4-digit PIN" because pinHash is gone.
    window.location.reload()
  }

  // ===== Timesheet entry =====
  const ymOf = (date: string) => date.slice(0, 7)
  const dayOf = (date: string) => String(Number(date.slice(8, 10)))

  const setEntryShift = (idx: number, patch: Partial<{ in: string; out: string }>) => {
    setEntryShifts(prev => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)))
  }

  const addEntryShiftRow = () => {
    playUiSound("click")
    setEntryShifts(prev => [...prev, { in: "", out: "" }])
  }

  const removeEntryShiftRow = (idx: number) => {
    playUiSound("click")
    setEntryShifts(prev => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev))
  }

  // Each shift row also has Hours/Minutes inputs ("OR" the times): typing a
  // duration derives the row's start/end. Start is anchored per row — row 1 from
  // 12:00 noon, row 2 from 3:00 PM, row 3 from 6:00 PM — and end = start + duration.
  const shiftStartAnchorMins = (idx: number) => (12 + 3 * idx) * 60 // 12:00, 15:00, 18:00, ...
  const minsToTime = (mm: number) => `${String(Math.floor(mm / 60) % 24).padStart(2, "0")}:${String(mm % 60).padStart(2, "0")}`

  // Inverse of minsToTime: "HH:MM" → minutes since midnight (for overlap checks)
  const timeToMins = (t: string) => {
    const [h, m] = t.split(":").map(Number)
    return (h || 0) * 60 + (m || 0)
  }

  // "OR" path: the user types a duration for one shift row → derive that row's
  // start/end times. Start is anchored (row 1 → 12:00, row 2 → 15:00, row 3 →
  // 18:00); end = start + duration.
  const setEntryShiftDuration = (idx: number, hours: string, minutes: string) => {
    // If both inputs are cleared, also clear the times for this row
    if (hours === "" && minutes === "") {
      setEntryShift(idx, { in: "", out: "" })
      return
    }
    const h = Math.max(0, Number(hours) || 0)
    const m = Math.max(0, Number(minutes) || 0)
    const totalMin = Math.min(24 * 60, Math.round(h * 60 + m))

    // If the user cleared the inputs (totalMin <= 0 but they had values before),
    // still clear the times
    if (totalMin <= 0 && (hours !== "" || minutes !== "")) {
      setEntryShift(idx, { in: "", out: "" })
      return
    }

    const start = shiftStartAnchorMins(idx)
    setEntryShift(idx, { in: minsToTime(start), out: minsToTime(start + totalMin) })
  }

  const saveTimesheet = () => {
    playUiSound("click")
    if (!entryEmpId) {
      notifyError("Pick an employee first.")
      return
    }
    const valid = entryShifts.filter(s => s.in && s.out)
    if (valid.length === 0) {
      notifyError("Enter at least one shift (times, or hours & minutes).")
      return
    }
    // Overlap validation: two shifts on the same day must not overlap in time.
    // Overnight shifts (out < in, e.g. 22:00 → 06:00) wrap past midnight, so
    // expand each shift into up to two minute-intervals before checking.
    const intervals: { start: number; end: number; row: number }[] = []
    for (let i = 0; i < valid.length; i++) {
      const s = valid[i]
      const start = timeToMins(s.in)
      let end = timeToMins(s.out)
      if (end <= start) {
        // Overnight: wraps past midnight. A zero-length shift (out == in) spans
        // a full 24h and overlaps everything.
        end += 24 * 60
        intervals.push({ start, end: Math.min(end, 24 * 60), row: i + 1 })
        if (end > 24 * 60) intervals.push({ start: 0, end: end - 24 * 60, row: i + 1 })
      } else {
        intervals.push({ start, end, row: i + 1 })
      }
    }
    for (let a = 0; a < intervals.length; a++) {
      for (let b = a + 1; b < intervals.length; b++) {
        const x = intervals[a]
        const y = intervals[b]
        if (y.start < x.end && y.end > x.start) {
          const fmt = (t: string) => formatTime12h(t)
          notifyError(
            `Shifts ${x.row} and ${y.row} overlap (${fmt(valid[x.row - 1].in)}–${fmt(valid[x.row - 1].out)} vs ${fmt(valid[y.row - 1].in)}–${fmt(valid[y.row - 1].out)}). Adjust the times.`
          )
          return
        }
      }
    }
    const ym = ymOf(entryDate)
    const day = dayOf(entryDate)
    // The form represents the whole day, so save it wholesale (replacing any
    // previously saved shifts for that employee-day) — matching the report form,
    // where Apply overwrites the employee's saved payment.
    replaceShifts(ym, entryEmpId, day, valid)
    setEntryShifts([{ in: "", out: "" }])
    setRosterVersion(v => v + 1)
    const emp = employees.find(e => e.id === entryEmpId)
    const hrs = valid.reduce((sum, s) => sum + shiftHours(s.in, s.out), 0)
    notifySuccess(`Saved ${valid.length} shift${valid.length > 1 ? "s" : ""} for ${emp?.name} on ${formatDateAU(entryDate)} (${hrs.toFixed(2)}h) — replaces previous entries for the day.`)
  }

  // ===== Dashboard shifts =====
  const dashboard = useMemo<DashboardEntry[]>(() => {
    if (!ready || !pinValid) return []
    let raw = getShiftsBetween(currentPayWindow.startISO, currentPayWindow.endISO)

    const entries = raw.map(r => {
      const emp = employees.find(e => e.id === r.empId)
      return {
        empId: r.empId,
        empName: emp?.name ?? "Unknown",
        ym: r.day.slice(0, 7),
        day: String(Number(r.day.slice(8, 10))),
        shift: r.shift,
        hours: r.hours,
      }
    })

    // Sorting
    const getter = DASHBOARD_SORT_GETTERS[dashboardSort.key]
    return entries.sort((a, b) => {
      const valA = getter(a)
      const valB = getter(b)

      let cmp = 0
      if (typeof valA === "string" && typeof valB === "string") {
        cmp = valA.localeCompare(valB)
      } else if (typeof valA === "number" && typeof valB === "number") {
        cmp = valA - valB
      }

      return dashboardSort.dir === "asc" ? cmp : -cmp
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pinValid, currentPayWindow.startISO, currentPayWindow.endISO, employees, rosterVersion, dashboardSort])

  const empTotals = useMemo(
    () =>
      employees
        .filter(e => e.active)
        .map(emp => {
          const total = dashboard
            .filter(d => d.empId === emp.id)
            .reduce((sum, d) => sum + d.hours, 0)
          return { emp, total }
        }),
    [employees, dashboard]
  )

  // Rows shown in the dashboard TABLE: filtered to the selected employee card
  // (if any). The summary cards always compute from the full `dashboard`, so
  // every employee's totals stay visible no matter what is selected.
  const dashboardRows = useMemo(
    () => (entryEmpId ? dashboard.filter(d => d.empId === entryEmpId) : dashboard),
    [dashboard, entryEmpId]
  )

  // Read-only figures for the Timesheet Entry form's row 1: the selected
  // employee's saved shifts/hours for the entry date, and their total hours in
  // the current pay window. Recomputed with rosterVersion so saves reflect.
  const entryDayShifts = useMemo(() => {
    if (!entryEmpId || !entryDate) return []
    return getShifts(ymOf(entryDate), entryEmpId, dayOf(entryDate))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryEmpId, entryDate, rosterVersion, pinValid])

  const entryDaySavedTotal = useMemo(
    () => entryDayShifts.reduce((sum, s) => sum + shiftHours(s.in, s.out), 0),
    [entryDayShifts]
  )

  const entryWindowHours = useMemo(() => {
    const t = empTotals.find(({ emp }) => emp.id === entryEmpId)
    return t?.total ?? 0
  }, [empTotals, entryEmpId])
  // Sorting toggle helper
  const toggleSort = (key: DashboardSortKey) => {
    playUiSound("sort")
    setDashboardSort(prev => ({
      key,
      dir: prev.key === key && prev.dir === "asc" ? "desc" : "asc",
    }))
  }

  const grandTotalHours = empTotals.reduce((sum, t) => sum + t.total, 0)
  const grandTotalPay = empTotals.reduce((sum, t) => sum + (t.emp.hourlyRate != null ? t.total * t.emp.hourlyRate : 0), 0)
  const anyRateUnset = empTotals.some(({ emp, total }) => total > 0 && emp.hourlyRate == null)

  // ===== Report Calculations =====
  const saveCashAdjustment = () => {
    playUiSound("click")
    if (!reportEmpId) {
      notifyError("Select an employee.")
      return
    }
    const rate = Number(recalcRate)
    const cashVal = cashPaidInput.trim() === "" ? 0 : Number(cashPaidInput)
    if (isNaN(rate) || rate <= 0) {
      notifyError("Please enter a valid Rate ($/hr).")
      return
    }
    if (isNaN(cashVal) || cashVal < 0) {
      notifyError("Please enter a valid Cash Paid value.")
      return
    }
    const cashPaid = cashVal
    // Account Pay is always Total Payment − Cash Paid (never below 0)
    const accountPaid = Math.max(0, (selectedRow?.grossPay ?? 0) - cashPaid)
    const savedAdj: PaymentAdjustment = {
      cashPaid,
      accountPaid,
      recalcRate: rate,
      paidOnTotal: selectedRow?.grossPay ?? 0,
      savedAt: new Date().toISOString(),
    }
    setCashAdjustments(prev => ({
      ...prev,
      [reportEmpId]: savedAdj,
    }))
    // Persist per pay window so it survives app restarts and is included in backups
    savePaymentForWindow(payWindowKey, reportEmpId, {
      cashPaid,
      accountPaid,
      recalcRate: rate,
      paidOnTotal: selectedRow?.grossPay ?? 0,
    })
    const emp = employees.find(e => e.id === reportEmpId)
    setSelectedRowId(reportEmpId)
    notifySuccess(`Payment saved for ${emp?.name} — marked Payment Ready.`)
  }

  // Clicking a report table row loads that employee's data into the Payment Form
  // Account Pay derives itself from Total − Cash as soon as the row loads
  const selectReportRow = (empId: string) => {
    playUiSound("click")
    setReportEmpId(empId)
    setSelectedRowId(empId)
    // Auto-populate form from saved adjustment for this employee & pay window
    const adj = cashAdjustments[empId]
    if (adj) {
      setCashPaidInput(adj.cashPaid.toString())
      setRecalcRate(adj.recalcRate.toString())
    } else {
      // No saved adjustment: reset form fields to empty (Rate falls back to
      // the employee's actual rate via the sync effect)
      setCashPaidInput("")
      setRecalcRate("")
    }
  }

  const reportRows = useMemo(() => {
  return employees
    .filter(e => e.active)
    .map(emp => {
      const empDashboard = dashboard.filter(d => d.empId === emp.id)
      const totalHours = empDashboard.reduce((sum, d) => sum + d.hours, 0)
      const baseRate = emp.hourlyRate ?? 0
      const grossPay = totalHours * baseRate
      const adj = cashAdjustments[emp.id] ?? { cashPaid: 0, accountPaid: 0, recalcRate: baseRate }
      const cash = adj.cashPaid ?? 0
      const accountPaid = adj.accountPaid ?? 0
      const rate = adj.recalcRate ?? baseRate
      const paidHours = rate > 0 ? accountPaid / rate : 0
      return {
        empId: emp.id,
        empName: emp.name,
        workedHours: totalHours,
        baseRate,
        cashPaid: cash,
        accountPaid,
        grossPay,
        recalcRate: rate,
        paidHours,
      }
    })
}, [employees, dashboard, cashAdjustments])

  // The report row of the employee currently selected in the form (null if none)
  const selectedRow = reportRows.find(r => r.empId === reportEmpId) ?? null

  // ===== Live form preview =====
  // Parses the user's entry; blank/invalid counts as 0 so the form stays responsive.
  const parseNum = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? 0 : Number(s))
  const liveCash = parseNum(cashPaidInput)
  const liveRate = parseNum(recalcRate)

  // Account Pay is derived, never typed: Total Payment − Cash Paid (min 0).
  // Because it needs no state, it is correct the instant a row is selected —
  // including when Cash Paid is blank or 0 (Account Pay then equals the full
  // Total Payment) — and updates live as Cash Paid is typed.
  const accountPay = selectedRow ? Math.max(0, selectedRow.grossPay - liveCash) : 0

  // Everything derived from the user's entries + rate, recalculated as they type
  // (before "Apply to Employee" is clicked). null figures when no employee selected.
  const preview = useMemo(() => {
    if (!selectedRow) return null
    const rate = liveRate > 0 ? liveRate : 0
    const cash = liveCash
    const acct = accountPay
    const cashHrs = rate > 0 ? cash / rate : 0
    const acctHrs = rate > 0 ? acct / rate : 0
    const paidHours = rate > 0 ? acct / rate : 0
    return { cash, acct, cashHrs, acctHrs, paidHours }
  }, [selectedRow, liveCash, liveRate, accountPay])

  // An employee is "Payment Ready" for this pay window only while their saved
  // payment figures still match the current Total Payment. Adding/editing/deleting
  // shifts changes the Total, so the saved figures become stale and the status
  // automatically flips to "not ready" until the user re-applies the payment.
  const isPaymentReady = (empId: string) => {
    const adj = cashAdjustments[empId]
    if (!adj) return false
    // Payments saved before stale-detection existed have no stamp, so we cannot
    // verify they match the current Total — treat them as not ready. Re-applying
    // the payment once stamps paidOnTotal and enables stale tracking from then on.
    if (adj.paidOnTotal == null) return false
    const row = reportRows.find(r => r.empId === empId)
    return !!row && Math.abs(row.grossPay - adj.paidOnTotal) < 0.005
  }

  // Column definitions for the report table / export checklist
  const REPORT_COLUMNS: { key: string; label: string; get: (r: (typeof reportRows)[number]) => string | number }[] = [
    { key: "employee", label: "Employee", get: r => r.empName ?? "-" },
    { key: "totalHours", label: "Total Hours", get: r => Number((r.workedHours ?? 0).toFixed(2)) },
    { key: "actualRate", label: "Actual Rate", get: r => Number((r.baseRate ?? 0).toFixed(2)) },
    { key: "totalPayment", label: "Total Payment", get: r => Number((r.grossPay ?? 0).toFixed(2)) },
    { key: "cashPayment", label: "Cash Payment", get: r => Number((r.cashPaid ?? 0).toFixed(2)) },
    { key: "accountPayment", label: "Account Payment", get: r => Number((r.accountPaid ?? 0).toFixed(2)) },
    { key: "rate", label: "Rate", get: r => Number((r.recalcRate ?? 0).toFixed(2)) },
    { key: "paidHours", label: "Paid Hours", get: r => Number((r.paidHours ?? 0).toFixed(2)) },
    { key: "status", label: "Payment Ready", get: r => (isPaymentReady(r.empId) ? "Ready" : "Not ready") },
  ]

  // Generated timestamp for the report title block
  const reportGeneratedAt = useMemo(
    () =>
      new Date().toLocaleString("en-AU", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      }),
    // Recompute whenever the pay window changes so a fresh timestamp accompanies each view
    [currentPayWindow.startISO, currentPayWindow.endISO]
  )

  const toAUDate = (iso: string) => {
    const [y, m, d] = iso.split("-")
    return `${d}/${m}/${y}`
  }
  const toAUFilenameDate = (iso: string) => {
    const [y, m, d] = iso.split("-")
    return `${d}-${m}-${y}`
  }

  // Export report to Excel (selected columns, with title + generated timestamp)
  const handleExportReport = () => {
    playUiSound("click")
    const selected = REPORT_COLUMNS.filter(c => exportColumns[c.key])
    if (selected.length === 0) {
      notifyError("Select at least one column to export.")
      return
    }
    const header = selected.map(c => c.label)
    const rows: (string | number)[][] = reportRows.map(r => selected.map(c => {
      const val = c.get(r)
      if (typeof val === "number" && (c.key.includes("Rate") || c.key.includes("$") || c.key === "totalPayment" || c.key === "cash" || c.key === "account" || c.key === "grossPay")) {
        return `$${val.toFixed(2)}`
      }
      return val
    }))
    // Total row: sum numeric columns, label in the first column if Employee is exported
    const totalRow = selected.map((c, i) => {
      if (c.key === "employee") return "TOTAL"
      if (i === 0) return "TOTAL"
      if (c.key === "actualRate" || c.key === "rate" || c.key === "status") return ""
      const sum = reportRows.reduce((s, r) => s + (Number(c.get(r)) || 0), 0)
      const val = Number((sum || 0).toFixed(2))
      return c.key.includes("Rate") || c.key.includes("$") || c.key === "totalPayment" || c.key === "cash" || c.key === "account" || c.key === "grossPay" ? `$${val}` : val
    })

    const from = toAUFilenameDate(currentPayWindow.startISO)
    const to = toAUFilenameDate(currentPayWindow.endISO)
    const filename = `RosterPay Payment Report ${from} To ${to}`
    const title = "RosterPay Payment Report"
    const meta = `Pay Period: ${toAUDate(currentPayWindow.startISO)} to ${toAUDate(currentPayWindow.endISO)} • Exported: ${reportGeneratedAt}`

    exportReportExcel(header, [...rows, totalRow], filename, title, meta)
    notifySuccess("Exported Payment Report to Excel.")
  }

  // ===== Edit / Delete Shift =====

  // ===== Export Dashboard =====
  const handleExport = () => {
    playUiSound("click")
    const detailRows: DetailRow[] = dashboard.map(d => {
      const emp = employees.find(e => e.id === d.empId)
      const rate = emp?.hourlyRate
      return {
        Employee: d.empName,
        Date: toAUDate(`${d.ym}-${String(d.day).padStart(2, "0")}`),
        "Shift Start": d.shift.in || "—",
        "Shift End": d.shift.out || "—",
        "Hours (h)": Number(d.hours.toFixed(2)),
        "Hourly Rate": rate == null ? "—" : `$${rate.toFixed(2)}`,
        "Total $": rate == null ? "—" : `$${(d.hours * rate).toFixed(2)}`,
      }
    })
    const summaryRows: SummaryRow[] = empTotals.map(({ emp, total }) => ({
      Employee: emp.name,
      "Total Hours": Number(total.toFixed(2)),
      "Total $": emp.hourlyRate == null ? "—" : `$${(total * emp.hourlyRate).toFixed(2)}`,
      Note: emp.hourlyRate == null ? "Hourly rate not set; set it in the Employees window." : undefined,
    }))

    const from = toAUFilenameDate(currentPayWindow.startISO)
    const to = toAUFilenameDate(currentPayWindow.endISO)
    const filename = `RosterPay Timesheet Report ${from} To ${to}`
    const title = "RosterPay Timesheet & Summary Report"
    const meta = `Pay Period: ${toAUDate(currentPayWindow.startISO)} to ${toAUDate(currentPayWindow.endISO)} • Exported: ${reportGeneratedAt}`

    exportExcel(detailRows, summaryRows, filename, title, meta)
    notifySuccess(`Exported ${detailRows.length} shifts / ${summaryRows.length} employees to Excel.`)
  }

  const handleExportBackup = () => {
    playUiSound("click")
    const json = exportBackupJson()
    const blob = new Blob([json], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `rosterpay-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    notifySuccess("Backup JSON exported successfully.")
  }

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    playUiSound("click")
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = event => {
      const content = event.target?.result as string
      if (importBackupJson(content)) {
        const ws = getWorkspace()
        if (ws) {
          setEmployeesState(ws.employees)
          const st = getSettings()
          if (st) setSettingsState(st)
        }
        setRosterVersion(v => v + 1)
        notifySuccess("Backup restored successfully!")
      } else {
        notifyError("Failed to import backup: invalid format.")
      }
    }
    reader.readAsText(file)
    e.target.value = ""
  }

  if (!ready) return null

  const hasPin = !!getWorkspace()?.settings?.pinHash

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
    const renderSetupQuestion = () => (
      <div className="relative z-10 glass-panel p-8 max-w-md w-full">
        <div className="w-12 h-12 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-emerald-400/30 to-teal-500/30 border border-white/20 flex items-center justify-center shadow-lg">
          <span className="text-xl">🛡️</span>
        </div>
        <h1 className="text-xl font-bold text-title mb-1 text-center">Security Setup</h1>
        <p className="text-subtle text-[11px] mb-6 text-center">
          Select a security question to help you reset your PIN if you forget it.
        </p>

        <div className="space-y-4">
          <div>
            <label className="block text-[11px] text-subtle mb-1 ml-1">Security Question</label>
            {!isCustomQuestion ? (
              <select
                value={secQuestion}
                onChange={e => {
                  if (e.target.value === "__custom__") {
                    setIsCustomQuestion(true)
                    setSecQuestion("")
                  } else {
                    setSecQuestion(e.target.value)
                  }
                }}
                className="glass-input w-full text-xs cursor-pointer"
              >
                <option value="" disabled className="bg-[#121218] text-subtle">Select a question...</option>
                {SECURITY_QUESTIONS.map(q => (
                  <option key={q} value={q} className="bg-[#121218] text-white">{q}</option>
                ))}
                <option value="__custom__" className="bg-[#121218] text-cyan-300 font-semibold">Type my own question...</option>
              </select>
            ) : (
              <div className="space-y-2">
                <input
                  autoFocus
                  value={secQuestion}
                  onChange={e => setSecQuestion(e.target.value)}
                  className="glass-input w-full text-xs"
                  placeholder="Type your security question here..."
                />
                <button
                  onClick={() => { setIsCustomQuestion(false); setSecQuestion("") }}
                  className="text-[10px] text-cyan-400 hover:text-cyan-300 ml-1"
                >
                  ← Use standard questions
                </button>
              </div>
            )}
          </div>

          <div>
            <label className="block text-[11px] text-subtle mb-1 ml-1">Your Answer</label>
            <input
              value={secAnswer}
              onChange={e => setSecAnswer(e.target.value)}
              className="glass-input w-full text-xs"
              placeholder="Case doesn't matter — e.g. Fluffy"
            />
          </div>

          <button
            onClick={handleSetupQuestion}
            className="glass-btn glass-btn-accent w-full justify-center py-2.5 text-sm font-semibold mt-2"
          >
            Save & Start
          </button>
        </div>
      </div>
    )

    const renderResetPin = () => (
      <div className="relative z-10 glass-panel p-8 max-w-sm w-full text-center">
        <div className="w-12 h-12 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-orange-400/30 to-red-500/30 border border-white/20 flex items-center justify-center shadow-lg">
          <span className="text-xl">🔑</span>
        </div>
        <h1 className="text-xl font-bold text-title mb-1">Reset PIN</h1>
        <p className="text-subtle text-[11px] mb-6">
          {resetStep === 1 ? "Answer your security question to reset PIN." : "Choose a new 4-digit security PIN."}
        </p>

        {resetStep === 1 ? (
          <div className="space-y-4 text-left">
            <div className="bg-white/5 p-3 rounded-xl border border-white/10 mb-4">
              <p className="text-[10px] text-subtle mb-1">Security Question:</p>
              <p className="text-xs font-medium text-white">{getSecurityQuestion()}</p>
            </div>
            <div>
              <label className="block text-[11px] text-subtle mb-1 ml-1">Your Answer</label>
              <input
                autoFocus
                value={secAnswer}
                onChange={e => setSecAnswer(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") handleResetAnswer() }}
                className="glass-input w-full text-xs"
                placeholder="Case doesn't matter — e.g. Fluffy"
              />
            </div>
            <div className="flex gap-2 pt-2">
              <button
                onClick={() => { setPinMode("login"); setSecAnswer("") }}
                className="glass-btn flex-1 justify-center py-2 text-xs"
              >
                Cancel
              </button>
              <button
                onClick={handleResetAnswer}
                className="glass-btn glass-btn-accent flex-1 justify-center py-2 text-xs font-semibold"
              >
                Verify
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <input
              autoFocus
              value={pin}
              onChange={e => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
              type="password"
              inputMode="numeric"
              className="glass-input w-full text-center text-2xl tracking-[0.6em] mb-4"
              placeholder="••••"
            />
            <button
              onClick={() => handleFinishReset(pin)}
              className="glass-btn glass-btn-accent w-full justify-center py-2.5 text-sm font-semibold"
            >
              Set New PIN
            </button>
          </div>
        )}
      </div>
    )

    const renderLogin = () => (
      <div className="relative z-10 glass-panel p-8 max-w-sm w-full text-center">
        <div className="w-12 h-12 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-cyan-400/30 to-indigo-500/30 border border-white/20 flex items-center justify-center shadow-lg">
          <span className="text-xl">🔒</span>
        </div>
        <h1 className="text-2xl font-bold text-title mb-1">RosterPay</h1>
        <p className="text-subtle text-xs mb-6">
          {hasPin ? "Enter your 4-digit security PIN" : "Set a 4-digit PIN for your local workspace"}
        </p>

        {message && <p className={"mb-4 text-xs " + (message.kind === "error" ? "text-red-400" : "text-emerald-400")}>{message.text}</p>}

        <input
          value={pin}
          onChange={e => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 4))}
          onKeyDown={e => {
            if (e.key === "Enter") {
              playUiSound("click")
              hasPin ? handleVerify(pin) : handleSetPin(pin)
              setPinInput("")
            }
          }}
          type="password"
          inputMode="numeric"
          className="glass-input w-full text-center text-2xl tracking-[0.6em] mb-4"
          placeholder="••••"
          autoFocus
        />

        <button
          onClick={() => { playUiSound("click"); hasPin ? handleVerify(pin) : handleSetPin(pin); setPinInput("") }}
          className="glass-btn glass-btn-accent w-full justify-center py-2.5 text-sm font-semibold"
        >
          {hasPin ? "Login" : "Set PIN & Start"}
        </button>

        {hasPin && (
          <button
            onClick={() => {
              playUiSound("click")
              if (getSecurityQuestion()) {
                setPinMode("reset")
              } else {
                notifyError("No security question set. Contact admin or restore from backup.")
              }
            }}
            className="mt-6 text-[10px] text-subtle hover:text-cyan-400 transition-colors underline underline-offset-4"
          >
            Forgot your PIN? Reset using security question
          </button>
        )}
      </div>
    )

    return (
      <div className="relative min-h-screen flex items-center justify-center p-4">
        {backdrop}
        {pinMode === "setupQuestion" ? renderSetupQuestion() : pinMode === "reset" ? renderResetPin() : renderLogin()}
      </div>
    )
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
            {/* Tab switch */}
            <div className="flex items-center bg-white/5 p-1 rounded-xl border border-white/10">
              <button
                onClick={() => { playUiSound("tab"); setActiveTab("dashboard") }}
                className={`px-3 py-1 text-xs rounded-lg font-medium transition ${activeTab === "dashboard" ? "bg-cyan-500/30 text-white shadow" : "text-subtle hover:text-white"}`}
              >
                🏠 Dashboard
              </button>
              <button
                onClick={() => { playUiSound("tab"); setActiveTab("report") }}
                className={`px-3 py-1 text-xs rounded-lg font-medium transition ${activeTab === "report" ? "bg-cyan-500/30 text-white shadow" : "text-subtle hover:text-white"}`}
              >
                📈 Report
              </button>
            </div>

            {/* Pay window navigator — arrows step by cycle period; the calendar
                jumps straight to the window containing the chosen date */}
            <div className="flex items-center glass-input py-1 px-2 text-xs gap-2 bg-white/5">
              <button onClick={() => shiftPayWindow(-1)} className="text-subtle hover:text-white px-1 font-bold" title="Go to previous pay window">‹</button>
              <span className="font-medium text-white">{currentPayWindow.label}</span>
              <button onClick={() => shiftPayWindow(1)} className="text-subtle hover:text-white px-1 font-bold" title="Go to next pay window">›</button>
              <input
                type="date"
                className="window-date-picker"
                title="Pick any date — the pay window containing it is shown"
                value={anchorDate}
                onChange={e => { if (e.target.value) { playUiSound("click"); setAnchorDate(e.target.value) } }}
              />
            </div>

            <button onClick={openSettingsModal} className="glass-btn text-xs" title="Configure Pay Cycle, Week Start & Sounds">
              ⚙️ Settings
            </button>

            <button onClick={openEmpModal} className="glass-btn glass-btn-accent text-xs" title="Add, update, deactivate or reactivate employees">
              👥 Employees
            </button>

            <button
              onClick={() => { playUiSound("click"); setPinValid(false); setPinInput("") }}
              className="glass-btn glass-btn-danger text-xs ml-auto"
            >
              Logout
            </button>
          </div>
        </header>

        {/* Floating toast — fixed top-center, above all panels; green on success, red on error */}
        {message && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 toast-container">
            <div className={"toast " + (message.kind === "success" ? "toast-success" : "toast-error")}>
              <span>{message.text}</span>
              <button onClick={() => { playUiSound("click"); setMessage(null) }} className="toast-close" title="Dismiss">✕</button>
            </div>
          </div>
        )}

        {/* ==================== DASHBOARD TAB ==================== */}
        {activeTab === "dashboard" && (
          <>
            {/* Timesheet Entry Form — row 1: employee + saved-day figures; row 2: shift entry */}
            <div className="glass-panel p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-semibold text-title">📝 Timesheet Entry</h2>
                <span className="text-[11px] text-subtle">
                  Window: <span className="text-white font-medium">{currentPayWindow.label}</span>
                </span>
              </div>

              {/* Row 1 — employee, date + read-only saved-day figures */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-4 p-3 rounded-lg bg-white/[0.04] border border-white/10">
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Employee</label>
                  <select
                    value={entryEmpId}
                    onChange={e => selectEntryEmployee(e.target.value)}
                    className="glass-input py-1.5 px-2 text-xs cursor-pointer w-full"
                  >
                    {employees.filter(e => e.active).length === 0 && (
                      <option value="">— no employees —</option>
                    )}
                    {employees.filter(e => e.active).map(emp => (
                      <option key={emp.id} value={emp.id} className="bg-[#121218] text-white">
                        {emp.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Date</label>
                  <input
                    type="date"
                    value={entryDate}
                    onChange={e => setEntryDate(e.target.value)}
                    className="glass-input py-1.5 text-xs w-full"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Saved Shifts</label>
                  <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                    {entryDayShifts.length}
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Saved Hours</label>
                  <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                    {entryDaySavedTotal.toFixed(2)}
                  </div>
                </div>
                <div className="flex flex-col justify-end">
                  <label className="block text-[11px] text-subtle mb-1">Window Hours</label>
                  <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                    {entryWindowHours.toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Row 2 — shift rows: Start & End, OR Hours & Minutes worked */}
              <div className="space-y-2">
                {entryShifts.map((s, i) => {
                  const totalMin = Math.round(shiftHours(s.in, s.out) * 60)
                  const hasTime = !!(s.in && s.out)
                  const dH = hasTime ? String(Math.floor(totalMin / 60)) : ""
                  const dM = hasTime ? String(totalMin % 60) : ""
                  return (
                    <div key={i} className="flex flex-wrap items-end gap-2">
                      <span className="text-[11px] text-subtle w-14 pb-2">Shift {i + 1}</span>
                      <div>
                        <label className="block text-[11px] text-subtle mb-1">Start</label>
                        <input
                          type="time"
                          value={s.in}
                          onChange={e => setEntryShift(i, { in: e.target.value })}
                          className="glass-input py-1.5 text-xs font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-subtle mb-1">End</label>
                        <input
                          type="time"
                          value={s.out}
                          onChange={e => setEntryShift(i, { out: e.target.value })}
                          className="glass-input py-1.5 text-xs font-mono-num"
                        />
                      </div>
                      <span className="text-[11px] font-semibold text-cyan-300/80 pb-2 px-1">OR</span>
                      <div>
                        <label className="block text-[11px] text-subtle mb-1">Hours</label>
                        <input
                          type="number"
                          min={0}
                          step="1"
                          value={dH}
                          onChange={e => setEntryShiftDuration(i, e.target.value, dM)}
                          placeholder="—"
                          className="glass-input py-1.5 text-xs font-mono-num w-20"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-subtle mb-1">Minutes</label>
                        <input
                          type="number"
                          min={0}
                          max={59}
                          step="1"
                          value={dM}
                          onChange={e => setEntryShiftDuration(i, dH, e.target.value)}
                          placeholder="—"
                          className="glass-input py-1.5 text-xs font-mono-num w-20"
                        />
                      </div>
                      <div className="text-[11px] text-subtle pb-2 font-mono-num w-14">
                        {hasTime ? `${(totalMin / 60).toFixed(2)}h` : "—"}
                      </div>
                      {entryShifts.length > 1 && (
                        <button
                          onClick={() => removeEntryShiftRow(i)}
                          className="glass-btn glass-btn-danger text-xs px-2 py-1.5"
                          title="Remove this shift row"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-3 border-t border-white/10">
                <div className="flex items-center gap-2">
                  <button onClick={addEntryShiftRow} className="glass-btn text-xs">
                    + Add Shift
                  </button>
                  <span className="text-[11px] text-subtle">Saving replaces all shifts for this day</span>
                </div>
                <div className="flex items-center gap-4">
                  <div className="text-right">
                    <div className="text-[10px] text-subtle">Day total</div>
                    <div className="text-lg font-bold text-cyan-300 font-mono-num">{entryDayTotal.toFixed(2)}h</div>
                  </div>
                  <button onClick={saveTimesheet} className="glass-btn glass-btn-accent text-xs" title="Save all shift rows for the selected employee and date">
                    💾 Save Day
                  </button>
                </div>
              </div>

              <p className="text-[11px] text-subtle mt-3">
                Pick an employee and date — their saved shifts for the day load automatically. Enter <span className="text-white font-medium">Start &amp; End Time</span> for each shift, or if you don't remember the times, enter <span className="text-white font-medium">Hours &amp; Minutes</span> worked instead: shift 1 is calculated from 12:00 noon, shift 2 from 3:00 PM, shift 3 from 6:00 PM, and so on. Both paths fill the same shift.
              </p>
            </div>

            {/* Per-employee summary cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              {empTotals.map(({ emp, total }) => {
                const pay = emp.hourlyRate != null ? total * emp.hourlyRate : null
                return (
                  <div
                    key={emp.id}
                    onClick={() => selectEntryEmployee(emp.id)}
                    className={"glass-panel p-3 text-center cursor-pointer transition-colors " + (entryEmpId === emp.id ? "emp-card-selected" : "hover:bg-white/[0.04]")}
                    title="Click to load this employee into the Timesheet Entry form"
                  >
                    <div className="text-xs font-medium text-white truncate" title={emp.name}>{emp.name}</div>
                    <div className="text-lg font-bold text-cyan-300 font-mono-num">{total.toFixed(1)}h</div>
                    <div className="text-[10px] text-subtle font-mono-num">
                      {pay == null ? "$—" : `$${pay.toFixed(2)}`}
                    </div>
                    {emp.hourlyRate == null && total > 0 && (
                      <div className="text-[9px] text-amber-400/80 mt-0.5" title="Set this employee's rate in the Employees window">Rate not set</div>
                    )}
                  </div>
                )
              })}
              {empTotals.length > 0 && (
                <div
                  onClick={() => selectEntryEmployee(entryEmpId)}
                  className={"glass-panel p-3 text-center cursor-pointer transition-colors " + (entryEmpId === "" ? "emp-card-selected" : "hover:bg-white/[0.04]")}
                  title="Click to show all employees in the table"
                >
                  <div className="text-xs font-semibold text-title">Window Total</div>
                  <div className="text-[10px] text-subtle mb-1">{currentPayWindow.label}</div>
                  <div className="text-lg font-bold text-white font-mono-num">{grandTotalHours.toFixed(1)}h</div>
                  <div className="text-[10px] text-cyan-200 font-mono-num font-semibold">
                    {anyRateUnset ? `$${grandTotalPay.toFixed(2)}*` : `$${grandTotalPay.toFixed(2)}`}
                  </div>
                </div>
              )}
            </div>

            {/* Dashboard table with title block + export button (mirrors Report tab) */}
            <div className="glass-panel overflow-hidden p-1">
              <div className="px-4 pt-4 pb-3">
                <h2 className="text-sm font-semibold text-title">Shifts — {currentPayWindow.label}</h2>
                <p className="text-[11px] text-subtle mt-0.5">Generated: {reportGeneratedAt}</p>
              </div>
              <div className="px-4 pb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <button onClick={handleExport} className="glass-btn glass-btn-accent text-xs py-1.5 px-4 whitespace-nowrap">
                  ⬇ Export Excel
                </button>
                {entryEmpId !== "" && (
                  <div className="text-[11px] text-cyan-200/80">
                    Filtered: showing <span className="font-semibold">{employees.find(e => e.id === entryEmpId)?.name ?? "employee"}</span> only —
                    click <span className="font-semibold">Window Total</span> to show everyone
                  </div>
                )}
              </div>
              <div className="overflow-x-auto max-h-[55vh]">
                <table className="glass-table">
                  <thead>
                    <tr>
                      <th
                        className="text-left pl-3 cursor-pointer select-none"
                        onClick={() => toggleSort("empName")}
                      >
                        Employee {dashboardSort.key === "empName" ? (dashboardSort.dir === "asc" ? "▲" : "▼") : ""}
                      </th>
                      <th
                        className="cursor-pointer select-none"
                        onClick={() => toggleSort("date")}
                      >
                        Date {dashboardSort.key === "date" ? (dashboardSort.dir === "asc" ? "▲" : "▼") : ""}
                      </th>
                      <th
                        className="cursor-pointer select-none"
                        onClick={() => toggleSort("in")}
                      >
                        Shift Start {dashboardSort.key === "in" ? (dashboardSort.dir === "asc" ? "▲" : "▼") : ""}
                      </th>
                      <th
                        className="cursor-pointer select-none"
                        onClick={() => toggleSort("out")}
                      >
                        Shift End {dashboardSort.key === "out" ? (dashboardSort.dir === "asc" ? "▲" : "▼") : ""}
                      </th>
                      <th
                        className="cursor-pointer select-none"
                        onClick={() => toggleSort("hours")}
                      >
                        Hours {dashboardSort.key === "hours" ? (dashboardSort.dir === "asc" ? "▲" : "▼") : ""}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboardRows.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-12 text-center text-subtle text-xs">
                          {dashboard.length === 0
                            ? `No shifts recorded in this pay window (${currentPayWindow.label}). Use the Timesheet Entry form above.`
                            : "No shifts for the selected employee in this pay window."}
                        </td>
                      </tr>
                    )}
                    {dashboardRows.map((d, i) => (
                      <tr
                        key={`${d.empId}-${d.day}-${d.shift.id}-${i}`}
                        onClick={() => {
                          selectEntryEmployee(d.empId)
                          setEntryDate(`${d.ym}-${String(d.day).padStart(2, "0")}`)
                        }}
                        className={"cursor-pointer transition-colors " + (entryEmpId === d.empId && entryDate === `${d.ym}-${String(d.day).padStart(2, "0")}` ? "bg-cyan-400/10" : "hover:bg-white/[0.03]")}
                        title="Click to load this shift's day into the Timesheet Entry form"
                      >
                        <td className="text-left pl-3 font-medium text-xs whitespace-nowrap">
                          {d.empName}
                        </td>
                        <td className="font-mono-num text-xs">
                          {formatDateAU(`${d.ym}-${String(d.day).padStart(2, "0")}`)}
                        </td>
                        <td className="font-mono-num text-xs">
                          {formatTime12h(d.shift.in)}
                        </td>
                        <td className="font-mono-num text-xs">
                          {formatTime12h(d.shift.out)}
                        </td>
                        <td className="font-mono-num text-xs font-semibold text-cyan-300">
                          {d.hours.toFixed(1)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* ==================== REPORT TAB ==================== */}
        {activeTab === "report" && (
          <div className="space-y-6">
            {/* Report Form — row 1: read-only employee figures; row 2: single payment entry */}
            <div className="glass-panel p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-semibold text-title">📈 Payment Form</h2>
                <span className="text-[11px] text-subtle">
                  Window: <span className="text-white font-medium">{currentPayWindow.label}</span>
                </span>
              </div>

              {/* Row 1 — non-editable summary + Payment Ready flag */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-4 p-3 rounded-lg bg-white/[0.04] border border-white/10">
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Employee</label>
                  <select
                    value={reportEmpId}
                    onChange={e => selectReportRow(e.target.value)}
                    className="glass-input py-1.5 px-2 text-xs cursor-pointer w-full"
                  >
                    {employees.filter(e => e.active).length === 0 && (
                      <option value="">— no employees —</option>
                    )}
                    {employees.filter(e => e.active).map(emp => (
                      <option key={emp.id} value={emp.id} className="bg-[#121218] text-white">
                        {emp.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Actual Rate ($/hr)</label>
                  <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                    {selectedRow ? Number(selectedRow.baseRate.toFixed(2)) : "—"}
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Total Hours</label>
                  <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                    {selectedRow ? Number(selectedRow.workedHours.toFixed(2)) : "—"}
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Total Payment ($)</label>
                  <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                    {selectedRow ? Number(selectedRow.grossPay.toFixed(2)) : "—"}
                  </div>
                </div>
                <div className="flex flex-col justify-end">
                  <label className="block text-[11px] text-subtle mb-1">Status</label>
                  {reportEmpId && isPaymentReady(reportEmpId) ? (
                    <span className="status-pill status-pill-ready text-xs">✓ Payment Ready</span>
                  ) : (
                    <span className="status-pill status-pill-notready text-xs">○ Payment not ready</span>
                  )}
                </div>
              </div>

              {/* Row 2 — enter Rate + Cash Paid + Account Paid; everything else auto-calculated */}
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Rate ($/hr)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.5"
                    value={recalcRate}
                    onChange={e => setRecalcRate(e.target.value)}
                    placeholder="e.g. 30"
                    className="glass-input py-1.5 text-xs font-mono-num w-28"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-subtle mb-1">Cash Paid ($)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.5"
                    value={cashPaidInput}
                    onChange={e => setCashPaidInput(e.target.value)}
                    placeholder="e.g. 500"
                    className="glass-input py-1.5 text-xs font-mono-num w-32"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-subtle mb-1">Account Pay ($)</label>
                  <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                    {selectedRow ? accountPay.toFixed(2) : "—"}
                  </div>
                </div>

                <button onClick={saveCashAdjustment} className="glass-btn glass-btn-accent text-xs py-1.5 px-4" title="Save this payment breakdown for the selected employee">
                  Apply to Employee
                </button>
              </div>

              {/* Auto-calculated figures — update live as the user types */}
              {preview && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
                  <div>
                    <label className="block text-[11px] text-subtle mb-1">Cash Pay ($)</label>
                    <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                      {Number(preview.cash.toFixed(2))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-subtle mb-1">Cash Pay (Hrs)</label>
                    <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                      {Number(preview.cashHrs.toFixed(2))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-subtle mb-1">Paid Hours</label>
                    <div className="glass-input py-1.5 text-xs font-mono-num opacity-70">
                      {Number(preview.paidHours.toFixed(2))}
                    </div>
                  </div>
                </div>
              )}

              <p className="text-[11px] text-subtle mt-3">
                Enter <span className="text-white font-medium">Rate</span> and one payment value — Cash or Account, in $ or hours. All other figures are calculated automatically. Cash + Account = Total Payment.
              </p>
            </div>

            {/* Report Table with title block, export button & column checklist */}
            <div className="glass-panel overflow-hidden p-1">
              <div className="px-4 pt-4 pb-3">
                <h2 className="text-sm font-semibold text-title">Payment Report — {currentPayWindow.label}</h2>
                <p className="text-[11px] text-subtle mt-0.5">Generated: {reportGeneratedAt}</p>
              </div>
              <div className="px-4 pb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <button onClick={handleExportReport} className="glass-btn glass-btn-accent text-xs py-1.5 px-4 whitespace-nowrap">
                  ⬇ Export Excel
                </button>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {REPORT_COLUMNS.map(c => (
                    <label key={c.key} className="flex items-center gap-1 text-[11px] text-subtle cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={!!exportColumns[c.key]}
                        onChange={e => setExportColumns(prev => ({ ...prev, [c.key]: e.target.checked }))}
                        className="accent-cyan-400 cursor-pointer"
                      />
                      {c.label}
                    </label>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="glass-table">
                  <thead>
                    <tr>
                      {REPORT_COLUMNS.map((c, i) => (
                        <th
                          key={c.key}
                          className={(i === 0 ? "text-left pl-4" : c.key === "status" ? "text-center pr-4" : "text-right pr-4") + " whitespace-nowrap"}
                        >
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {reportRows.length === 0 && (
                      <tr>
                        <td colSpan={REPORT_COLUMNS.length} className="py-12 text-center text-subtle text-xs">
                          No active employees found.
                        </td>
                      </tr>
                    )}
                    {reportRows.map(r => (
                      <tr
                        key={r.empId}
                        onClick={() => selectReportRow(r.empId)}
                        className={"cursor-pointer transition-colors " + (selectedRowId === r.empId ? "bg-cyan-400/10" : "hover:bg-white/[0.03]")}
                        title="Click to load this row into the Payment Form"
                      >
                        {REPORT_COLUMNS.map((c, i) => {
                          const val = c.get(r)
                          const isMoney = ["actualRate", "totalPayment", "cashPayment", "accountPayment", "rate"].includes(c.key)
                          return (
                            <td
                              key={c.key}
                              className={
                                (i === 0 ? "text-left pl-4 font-medium" : c.key === "status" ? "text-center pr-4" : "text-right pr-4 font-mono-num") +
                                " text-xs py-3 " +
                                (c.key === "paidHours" ? "font-semibold text-cyan-300" : i === 0 ? "" : "text-white/90")
                              }
                            >
                              {c.key === "paidHours"
                                ? `${Number((r.paidHours ?? 0).toFixed(2))}h`
                                : c.key === "status"
                                ? isPaymentReady(r.empId)
                                  ? <span className="status-pill status-pill-ready">✓ Ready</span>
                                  : <span className="status-pill status-pill-notready">○ Not ready</span>
                                : isMoney
                                ? `$${val}`
                                : val}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Employee Management modal */}
        {showEmpModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <div className="glass-panel p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
              <h2 className="text-base font-semibold text-title mb-1">👥 Employee Management</h2>
              <p className="text-[11px] text-subtle mb-4">Add employees, update names and hourly rates, deactivate or reactivate.</p>

              {/* Add employee */}
              <div className="pt-2 pb-4 mb-4 border-b border-white/10">
                <h3 className="text-xs font-semibold text-title mb-2">Add Employee</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    autoFocus
                    value={newEmpName}
                    onChange={e => setNewEmpName(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") addEmployeeFromModal() }}
                    className="glass-input flex-1 min-w-[180px] text-xs"
                    placeholder="Name, e.g. Rahul Sharma"
                  />
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] text-subtle">$/hr</span>
                    <input
                      type="number"
                      min={0}
                      step="0.5"
                      value={newEmpRate}
                      onChange={e => setNewEmpRate(e.target.value)}
                      onKeyDown={e => { if (e.key === "Enter") addEmployeeFromModal() }}
                      className="glass-input py-1 px-2 text-xs w-24 text-right font-mono-num"
                      placeholder="Rate (optional)"
                    />
                  </div>
                  <button onClick={addEmployeeFromModal} className="glass-btn glass-btn-accent text-xs whitespace-nowrap">
                    + Add
                  </button>
                </div>
                <p className="text-[10px] text-subtle mt-1.5">Rate can be left blank and set later. New employees are active immediately.</p>
              </div>

              {/* Employee list */}
              <h3 className="text-xs font-semibold text-title mb-2">Employees ({employees.length})</h3>
              {employees.length === 0 && <p className="text-xs text-subtle mb-4">No employees yet — add the first one above.</p>}
              <div className="space-y-2 mb-5">
                {employees.map(emp => {
                  const draft = empEdits[emp.id] ?? { name: emp.name, rate: "", deactivateDate: new Date().toISOString().slice(0, 10) }
                  return (
                    <div
                      key={emp.id}
                      className={"rounded-xl p-3 bg-white/5 border " + (emp.active ? "border-white/10" : "border-red-400/20 opacity-70")}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex-1 min-w-[150px]">
                          <label className="block text-[11px] text-subtle mb-1">Name</label>
                          <input
                            value={draft.name}
                            onChange={e => setEmpEdit(emp.id, { name: e.target.value })}
                            className="glass-input py-1 px-2 text-xs w-full"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-subtle mb-1">Rate ($/hr)</label>
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] text-subtle">$</span>
                            <input
                              type="number"
                              min={0}
                              step="0.5"
                              placeholder="Rate not set"
                              value={draft.rate}
                              onChange={e => setEmpEdit(emp.id, { rate: e.target.value })}
                              className="glass-input py-1 px-2 text-xs w-24 text-right font-mono-num"
                            />
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1 min-w-[130px]">
                          <span className={"text-[10px] font-semibold " + (emp.active ? "text-emerald-300" : "text-red-300")}>
                            {emp.active ? "● Active" : "○ Inactive"}
                          </span>
                          <span className="text-[10px] text-subtle">
                            Joined {formatDateAU(emp.joined)}
                            {!emp.active && emp.deactivatedOn && <> • Inactive since {formatDateAU(emp.deactivatedOn)}</>}
                          </span>
                        </div>
                      </div>

                      {/* Deactivate / Reactivate controls */}
                      {emp.active ? (
                        <div className="flex flex-wrap items-center gap-2 mt-2 pt-2 border-t border-white/10">
                          <span className="text-[10px] text-subtle">Deactivate from:</span>
                          <input
                            type="date"
                            value={draft.deactivateDate}
                            onChange={e => setEmpEdit(emp.id, { deactivateDate: e.target.value })}
                            className="glass-input py-1 px-2 text-xs w-36"
                          />
                          <button
                            onClick={() => deactivateEmployee(emp.id)}
                            className="glass-btn glass-btn-danger text-[11px] py-1 px-3"
                            title="Deactivate — hidden from new entries and reports; history is kept"
                          >
                            ⏸ Deactivate
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2 mt-2 pt-2 border-t border-white/10">
                          <span className="text-[10px] text-subtle">
                            Deactivated {emp.deactivatedOn ? `since ${formatDateAU(emp.deactivatedOn)}` : ""} — not shown in new entries or reports.
                          </span>
                          <button
                            onClick={() => reactivateEmployee(emp.id)}
                            className="glass-btn text-[11px] py-1 px-3 ml-auto"
                            title="Reactivate — employee becomes available again everywhere"
                          >
                            ▶ Reactivate
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              <div className="flex justify-end gap-2">
                <button onClick={() => { playUiSound("modalClose"); setShowEmpModal(false) }} className="glass-btn text-xs">
                  Cancel
                </button>
                <button onClick={saveEmployeeChanges} className="glass-btn glass-btn-accent text-xs">
                  Save Changes
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Settings modal */}
        {showSettingsModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <div className="glass-panel p-6 w-full max-w-md max-h-[90vh] overflow-y-auto">
              <h2 className="text-base font-semibold text-title mb-4">⚙️ RosterPay Settings</h2>

              <div className="space-y-4 mb-6">
                <div>
                  <label className="block text-[11px] text-subtle mb-1">Pay Cycle / Dashboard Window</label>
                  <select
                    value={stCycle}
                    onChange={e => setStCycle(e.target.value as any)}
                    className="glass-input w-full text-xs cursor-pointer"
                  >
                    <option value="monthly" className="bg-[#121218] text-white">Monthly (Calendar Month)</option>
                    <option value="weekly" className="bg-[#121218] text-white">Weekly (7 Days)</option>
                    <option value="biweekly" className="bg-[#121218] text-white">Bi-Weekly (14 Days)</option>
                  </select>
                </div>

                {stCycle !== "monthly" && (
                  <div>
                    <label className="block text-[11px] text-subtle mb-1">Pay Window Starts On</label>
                    <select
                      value={stWeekStart}
                      onChange={e => setStWeekStart(Number(e.target.value))}
                      className="glass-input w-full text-xs cursor-pointer"
                    >
                      {DAY_NAMES.map((dName, idx) => (
                        <option key={idx} value={idx} className="bg-[#121218] text-white">
                          {dName}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {stCycle === "biweekly" && (
                  <div>
                    <label className="block text-[11px] text-subtle mb-1">Cycle Starting Week (pick any date in it)</label>
                    <input
                      type="date"
                      value={stAnchorDate}
                      onChange={e => setStAnchorDate(e.target.value)}
                      className="glass-input w-full text-xs cursor-pointer"
                    />
                    <p className="text-[10px] text-subtle mt-1">
                      {stAnchorDate
                        ? "14-day pay windows count from the week containing this date."
                        : "Optional — leave empty to use the currently viewed week as the cycle start."}
                    </p>
                  </div>
                )}

                <div className="pt-2 border-t border-white/10">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-xs font-semibold text-title">🔊 Sound Effects</h3>
                      <p className="text-[10px] text-subtle mt-0.5">Clicks, navigation and notification sounds</p>
                    </div>
                    <button
                      onClick={() => {
                        // Play the cue before flipping the flag so turning ON
                        // gives immediate feedback; turning OFF goes silent.
                        if (!soundEnabled) playUiSound("toggleOn")
                        else playUiSound("toggleOff")
                        setSoundEnabled(!soundEnabled)
                      }}
                      role="switch"
                      aria-checked={soundEnabled}
                      className={"pill-toggle relative inline-flex h-5 w-9 shrink-0 items-center rounded-full " + (soundEnabled ? "pill-toggle-on" : "")}
                      title={soundEnabled ? "Sound on — click to turn off" : "Sound off — click to turn on"}
                    >
                      <span
                        className={"inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform " + (soundEnabled ? "translate-x-[19px]" : "translate-x-[3px]")}
                      />
                    </button>
                  </div>
                </div>

                <div className="pt-2 border-t border-white/10">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-xs font-semibold text-title">💾 Backup & Restore</h3>
                      <p className="text-[10px] text-subtle mt-0.5">Transfer your workspace between devices</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleExportBackup}
                        className="glass-btn text-[11px] py-1 px-3 whitespace-nowrap"
                        title="Export backup JSON to transfer to Mac/Windows"
                      >
                        ⬇ Export
                      </button>
                      <button
                        onClick={() => fileInputRef.current?.click()}
                        className="glass-btn text-[11px] py-1 px-3 whitespace-nowrap"
                        title="Restore backup JSON from another device"
                      >
                        ⬆ Import
                      </button>
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-white/10">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-xs font-semibold text-title">⚠️ Factory Reset</h3>
                      <p className="text-[10px] text-subtle mt-0.5">Erases ALL data and credentials — no undo</p>
                    </div>
                    {confirmFactoryReset ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={handleFactoryReset}
                          className="glass-btn glass-btn-danger text-[11px] py-1 px-3 whitespace-nowrap"
                          title="Final confirmation — wipe everything now"
                        >
                          🔥 Yes, Erase Everything
                        </button>
                        <button
                          onClick={() => { playUiSound("click"); setConfirmFactoryReset(false) }}
                          className="glass-btn text-[11px] py-1 px-3 whitespace-nowrap"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => { playUiSound("click"); setConfirmFactoryReset(true) }}
                        className="glass-btn glass-btn-danger text-[11px] py-1 px-3 whitespace-nowrap"
                        title="Wipe all employees, timesheets, payments, PIN and security question"
                      >
                        Reset Everything
                      </button>
                    )}
                  </div>
                  {confirmFactoryReset && (
                    <p className="text-[10px] text-red-300 mt-2">
                      This permanently deletes every employee, shift, payment record, your PIN and your security
                      question. The app will restart as if freshly installed. Consider exporting a backup first.
                    </p>
                  )}
                </div>

              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                onChange={handleImportBackup}
                className="hidden"
              />

              <div className="flex justify-end gap-2">
                <button onClick={() => { playUiSound("modalClose"); setShowSettingsModal(false) }} className="glass-btn text-xs">
                  Cancel
                </button>
                <button onClick={saveSettingsModal} className="glass-btn glass-btn-accent text-xs">
                  Save Settings
                </button>
              </div>
            </div>
          </div>
        )}

             </div>
    </div>
  )
}
