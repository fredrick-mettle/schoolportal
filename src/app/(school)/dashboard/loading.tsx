export default function DashboardLoading() {
  return (
    <div className="animate-pulse space-y-5">
      <div className="h-16 rounded-2xl bg-slate-200" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 8 }, (_, index) => <div key={index} className="h-28 rounded-2xl bg-white shadow-sm" />)}</div>
      <div className="grid gap-4 xl:grid-cols-2"><div className="h-72 rounded-2xl bg-white shadow-sm" /><div className="h-72 rounded-2xl bg-white shadow-sm" /></div>
    </div>
  );
}
