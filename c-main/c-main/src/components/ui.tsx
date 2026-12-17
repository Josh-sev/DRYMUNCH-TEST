import type { OrgId } from "../data"
import { ORG_META } from "../data"

export function OrgBadge({ org }: { org: OrgId }) {
  const meta = ORG_META[org as OrgId] ?? { name: org, shortName: org, colorHex: '#64748B', inCharge: [], color: 'org-default' }
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold"
      style={{
        background: `${meta.colorHex}18`,
        color: meta.colorHex,
        border: `1px solid ${meta.colorHex}30`,
        fontFamily: "Inter",
        fontSize: 11.5,
        whiteSpace: "nowrap",
      }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full flex-shrink-0"
        style={{ background: meta.colorHex }}
      />
      {meta.shortName}
    </span>
  )
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    Active: ["#22C55E", "#22C55E18"],
    Inactive: ["#64748B", "#64748B18"],
    Archived: ["#64748B", "#64748B18"],
    Completed: ["#22C55E", "#22C55E18"],
    Processing: ["#2563EB", "#2563EB18"],
    Cancelled: ["#EF4444", "#EF444418"],
    "Low Stock": ["#F97316", "#F9731618"],
    "Out of Stock": ["#EF4444", "#EF444418"],
    "In Stock": ["#22C55E", "#22C55E18"],
  }
  const [color, bg] = map[status] ?? ["#94A3B8", "#94A3B818"]
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold"
      style={{
        background: bg,
        color,
        fontSize: 11.5,
        fontFamily: "Inter",
        border: `1px solid ${color}25`,
      }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ background: color }}
      />
      {status}
    </span>
  )
}

export function StatCard({
  label,
  value,
  sub,
  color = "#2563EB",
  icon,
  trend,
}: {
  label: string
  value: string | number
  sub?: string
  color?: string
  icon?: React.ReactNode
  trend?: { val: string; up: boolean }
}) {
  return (
    <div
      className="rounded-xl p-5 flex flex-col gap-3 transition-all duration-200 hover:translate-y-[-2px]"
      style={{
        background: "#FFFFFF",
        border: "1px solid #E2E8F0",
        boxShadow: "0 4px 14px rgba(37,99,235,0.06)",
      }}
    >
      <div className="flex items-start justify-between">
        <span
          style={{
            fontFamily: "Inter",
            fontSize: 12,
            color: "#64748B",
            fontWeight: 500,
            letterSpacing: "0.02em",
          }}
        >
          {label}
        </span>
        {icon && (
          <div
            className="rounded-lg flex items-center justify-center"
            style={{ width: 34, height: 34, background: `${color}15`, color }}
          >
            {icon}
          </div>
        )}
      </div>
      <div>
        <div
          style={{
            fontFamily: "Outfit",
            fontSize: 26,
            fontWeight: 700,
            color: "#0F172A",
            lineHeight: 1,
          }}
        >
          {value}
        </div>
        {sub && (
          <div
            style={{
              fontFamily: "Inter",
              fontSize: 11.5,
              color: "#64748B",
              marginTop: 4,
            }}
          >
            {sub}
          </div>
        )}
      </div>
      {trend && (
        <div
          className="flex items-center gap-1 text-xs font-medium"
          style={{
            color: trend.up ? "#22C55E" : "#EF4444",
            fontFamily: "Inter",
          }}
        >
          <span>{trend.up ? "↑" : "↓"}</span>
          <span>{trend.val} vs last month</span>
        </div>
      )}
    </div>
  )
}

export function PageHeader({
  title,
  sub,
  action,
}: {
  title: string
  sub?: string
  action?: React.ReactNode
}) {
  return (
    <div className="flex items-start justify-between mb-6">
      <div>
        <h2
          style={{
            fontFamily: "Outfit",
            fontSize: 20,
            fontWeight: 700,
            color: "#0F172A",
            margin: 0,
          }}
        >
          {title}
        </h2>
        {sub && (
          <p
            style={{
              fontFamily: "Inter",
              fontSize: 13,
              color: "#64748B",
              margin: "4px 0 0 0",
            }}
          >
            {sub}
          </p>
        )}
      </div>
      {action && <div>{action}</div>}
    </div>
  )
}

export function TableWrapper({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="rounded-xl overflow-hidden"
      style={{
        background: "#FFFFFF",
        border: "1px solid #E2E8F0",
      }}
    >
      <div className="overflow-x-auto">{children}</div>
    </div>
  )
}

export function Th({
  children,
  right,
}: {
  children: React.ReactNode
  right?: boolean
}) {
  return (
    <th
      style={{
        fontFamily: "Inter",
        fontSize: 11,
        fontWeight: 600,
        color: "#64748B",
        letterSpacing: "0.08em",
        textTransform: "uppercase",
        padding: "14px 16px",
        textAlign: right ? "right" : "left",
        borderBottom: "1px solid #E2E8F0",
        background: "#F8FAFC",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </th>
  )
}

export function Td({
  children,
  right,
  mono,
}: {
  children: React.ReactNode
  right?: boolean
  mono?: boolean
}) {
  return (
    <td
      style={{
        fontFamily: mono ? "JetBrains Mono" : "Inter",
        fontSize: mono ? 12 : 13,
        color: "#475569",
        padding: "13px 16px",
        textAlign: right ? "right" : "left",
        borderBottom: "1px solid #F8FAFC",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </td>
  )
}

export function Tr({
  children,
  onClick,
}: {
  children: React.ReactNode
  onClick?: () => void
}) {
  return (
    <tr
      onClick={onClick}
      style={{
        cursor: onClick ? "pointer" : "default",
        transition: "background 0.12s",
      }}
      onMouseEnter={(e) =>
        ((e.currentTarget as HTMLTableRowElement).style.background =
          "#F8FAFC")
      }
      onMouseLeave={(e) =>
        ((e.currentTarget as HTMLTableRowElement).style.background =
          "transparent")
      }
    >
      {children}
    </tr>
  )
}

export function SearchBar({
  value,
  onChange,
  placeholder = "Search...",
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
}) {
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="rounded-lg px-4 py-2 outline-none text-sm transition-all"
      style={{
        background: "#F8FAFC",
        border: "1px solid #DBEAFE",
        color: "#1E293B",
        fontFamily: "Inter",
        fontSize: 13,
        width: 240,
      }}
    />
  )
}

export function FilterSelect({
  value,
  onChange,
  options,
}: {
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="rounded-lg px-3 py-2 outline-none text-sm transition-all cursor-pointer"
      style={{
        background: "#F8FAFC",
        border: "1px solid #DBEAFE",
        color: "#1E293B",
        fontFamily: "Inter",
        fontSize: 13,
      }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value} style={{ background: "#FFFFFF" }}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export function ActionButton({
  label,
  variant = "ghost",
  onClick,
}: {
  label: string
  variant?: "ghost" | "primary" | "danger" | "outline"
  onClick?: () => void
}) {
  const styles: Record<string, React.CSSProperties> = {
    primary: {
      background: "linear-gradient(135deg, #2563EB, #1D4ED8)",
      color: "#F5F8FF",
      border: "none",
    },
    ghost: {
      background: "#F1F5F9",
      color: "#94A3B8",
      border: "1px solid #DBEAFE",
    },
    danger: {
      background: "rgba(239,68,68,0.12)",
      color: "#EF4444",
      border: "1px solid rgba(239,68,68,0.25)",
    },
    outline: {
      background: "transparent",
      color: "#2563EB",
      border: "1px solid rgba(37,99,235,0.4)",
    },
  }
  return (
    <button
      onClick={onClick}
      className="rounded-lg px-3 py-1.5 text-xs font-semibold transition-all"
      style={{ fontFamily: "Inter", fontSize: 12, ...styles[variant] }}
    >
      {label}
    </button>
  )
}

export function PrimaryBtn({
  children,
  onClick,
  full,
}: {
  children: React.ReactNode
  onClick?: () => void
  full?: boolean
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-lg px-5 py-2.5 font-semibold transition-all hover:opacity-90 active:scale-95 ${
        full ? "w-full" : ""
      }`}
      style={{
        background: "linear-gradient(135deg, #2563EB, #1D4ED8)",
        color: "#F5F8FF",
        fontFamily: "Outfit",
        fontSize: 14,
        fontWeight: 700,
      }}
    >
      {children}
    </button>
  )
}

export function SectionCard({
  children,
  className = "",
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={`rounded-xl p-5 ${className}`}
      style={{
        background: "#FFFFFF",
        border: "1px solid #E2E8F0",
      }}
    >
      {children}
    </div>
  )
}

export function fmt(n: number) {
  return "₱" + n.toLocaleString("en-PH")
}
