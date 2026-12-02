"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatGhs } from "@/lib/format";

type AttendancePoint = { dateKey: string; label: string; present: number; absent: number; late: number };
type CollectionPoint = { dateKey: string; label: string; amount: number };

function EmptyChart({ message }: { message: string }) {
  return <div className="flex h-[230px] items-center justify-center rounded-xl bg-slate-50 px-6 text-center text-sm text-slate-500">{message}</div>;
}

export function AttendanceChart({ data }: { data: AttendancePoint[] }) {
  const hasData = data.some((point) => point.present + point.absent + point.late > 0);
  return (
    <div className="h-[230px] w-full">
      {!hasData ? <EmptyChart message="Attendance trends will appear after teachers record attendance." /> : (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 10, right: 2, left: -22, bottom: 0 }} barGap={3}>
            <CartesianGrid vertical={false} stroke="#edf1f6" />
            <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8290a3", fontSize: 11 }} dy={8} />
            <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8290a3", fontSize: 10 }} allowDecimals={false} />
            <Tooltip cursor={{ fill: "#f5f8fc" }} contentStyle={{ borderRadius: 12, border: "1px solid #e6edf4", boxShadow: "0 8px 24px rgba(15,35,62,.08)", fontSize: 12 }} />
            <Bar dataKey="present" name="Present" fill="#2563eb" radius={[4, 4, 0, 0]} maxBarSize={18} />
            <Bar dataKey="absent" name="Absent" fill="#f97373" radius={[4, 4, 0, 0]} maxBarSize={18} />
            <Bar dataKey="late" name="Late" fill="#f5b942" radius={[4, 4, 0, 0]} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}

export function CollectionChart({ data }: { data: CollectionPoint[] }) {
  const hasData = data.some((point) => point.amount > 0);
  return (
    <div className="h-[230px] w-full">
      {!hasData ? <EmptyChart message="Fee collection trends will appear after payments are recorded." /> : (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 12, right: 8, left: -12, bottom: 0 }}>
            <defs><linearGradient id="collectionFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#14b8a6" stopOpacity={0.24} /><stop offset="95%" stopColor="#14b8a6" stopOpacity={0.02} /></linearGradient></defs>
            <CartesianGrid vertical={false} stroke="#edf1f6" />
            <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#8290a3", fontSize: 10 }} dy={8} />
            <YAxis axisLine={false} tickLine={false} tick={{ fill: "#8290a3", fontSize: 10 }} tickFormatter={(value: number) => value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)} />
            <Tooltip formatter={(value) => formatGhs(Number(value ?? 0))} contentStyle={{ borderRadius: 12, border: "1px solid #e6edf4", boxShadow: "0 8px 24px rgba(15,35,62,.08)", fontSize: 12 }} />
            <Area type="monotone" dataKey="amount" name="Collected" stroke="#0d9488" strokeWidth={2.5} fill="url(#collectionFill)" activeDot={{ r: 4, fill: "#0d9488", stroke: "white", strokeWidth: 2 }} />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
