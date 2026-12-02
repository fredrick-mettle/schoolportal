import { accraDateKey, dateOnlyUtc, dayKeysEndingAt } from "@/lib/format";
import { withTenantContext } from "@/lib/tenancy/context";

function decimalToCents(value: { toString(): string } | string | number) {
  const raw = typeof value === "object" ? value.toString() : String(value);
  const negative = raw.startsWith("-");
  const normalized = negative ? raw.slice(1) : raw;
  const [whole = "0", fraction = ""] = normalized.split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
  return negative ? -cents : cents;
}

function toSafeNumber(cents: bigint) {
  return Number(cents) / 100;
}

type DecimalLike = { toString(): string };
type RecentPaymentRow = {
  id: string;
  student: { fullName: string; admissionNumber: string };
  amount: DecimalLike;
  method: string;
  receiptNumber: string;
  paidAt: Date;
};
type RecentStudentRow = {
  id: string;
  fullName: string;
  admissionNumber: string;
  status: string;
  createdAt: Date;
  enrollments: Array<{ schoolClass: { name: string; stream: string } }>;
};
type DashboardQueryResults = [
  number,
  number,
  number,
  Array<{ status: string }>,
  Array<{ amount: DecimalLike }>,
  Array<{ totalAmount: DecimalLike; amountPaid: DecimalLike }>,
  { name: string; academicYear: { name: string } } | null,
  RecentPaymentRow[],
  RecentStudentRow[],
  Array<{ attendanceDate: Date; status: string }>,
  Array<{ paidAt: Date; amount: DecimalLike }>,
  Array<{ id: string; title: string; startsAt: Date }>,
  Array<{ id: string; title: string; publishedAt: Date | null }>,
];

export async function getDashboardData(schoolId: string) {
  return withTenantContext(schoolId, async (tx) => {
    const todayKey = accraDateKey();
    const dayKeys = dayKeysEndingAt(todayKey, 7);
    const startDate = dateOnlyUtc(dayKeys[0]);
    const endDate = dateOnlyUtc(todayKey);
    const startTimestamp = new Date(`${dayKeys[0]}T00:00:00.000Z`);
    const endTimestamp = new Date(`${todayKey}T23:59:59.999Z`);

    const queryResults = (await Promise.all([
      tx.student.count({ where: { schoolId, status: "ACTIVE" } }),
      tx.schoolMembershipRole.count({ where: { schoolId, role: "TEACHER", membership: { status: "ACTIVE" } } }),
      tx.schoolClass.count({ where: { schoolId, isActive: true } }),
      tx.attendanceRecord.findMany({ where: { schoolId, attendanceDate: endDate }, select: { status: true } }),
      tx.feePayment.findMany({ where: { schoolId }, select: { amount: true } }),
      tx.studentInvoice.findMany({ where: { schoolId, status: { not: "VOID" } }, select: { totalAmount: true, amountPaid: true } }),
      tx.term.findFirst({ where: { schoolId, status: "ACTIVE" }, include: { academicYear: { select: { name: true } } }, orderBy: { startsOn: "desc" } }),
      tx.feePayment.findMany({ where: { schoolId }, orderBy: { paidAt: "desc" }, take: 5, include: { student: { select: { fullName: true, admissionNumber: true } } } }),
      tx.student.findMany({ where: { schoolId }, orderBy: { createdAt: "desc" }, take: 5, include: { enrollments: { where: { isCurrent: true }, take: 1, include: { schoolClass: { select: { name: true, stream: true } } } } } }),
      tx.attendanceRecord.findMany({ where: { schoolId, attendanceDate: { gte: startDate, lte: endDate } }, select: { attendanceDate: true, status: true } }),
      tx.feePayment.findMany({ where: { schoolId, paidAt: { gte: startTimestamp, lte: endTimestamp } }, select: { paidAt: true, amount: true } }),
      tx.calendarEvent.findMany({ where: { schoolId, startsAt: { gte: new Date() } }, orderBy: { startsAt: "asc" }, take: 3 }),
      tx.announcement.findMany({ where: { schoolId, status: "PUBLISHED", publishedAt: { not: null } }, orderBy: { publishedAt: "desc" }, take: 3, select: { id: true, title: true, publishedAt: true } }),
    ])) as unknown as DashboardQueryResults;

    const [
      totalStudents,
      totalTeachers,
      activeClasses,
      todayAttendance,
      payments,
      invoices,
      currentTerm,
      recentPayments,
      recentStudents,
      recentAttendance,
      recentCollections,
      upcomingEvents,
      announcements,
    ] = queryResults;

    const collectedCents = payments.reduce((sum, payment) => sum + decimalToCents(payment.amount), 0n);
    const outstandingCents = invoices.reduce((sum, invoice) => {
      const due = decimalToCents(invoice.totalAmount) - decimalToCents(invoice.amountPaid);
      return sum + (due > 0n ? due : 0n);
    }, 0n);

    const attendanceByDate = new Map<string, { present: number; absent: number; late: number; excused: number }>();
    const collectionByDate = new Map<string, bigint>();
    for (const key of dayKeys) attendanceByDate.set(key, { present: 0, absent: 0, late: 0, excused: 0 });
    for (const record of recentAttendance) {
      const key = record.attendanceDate.toISOString().slice(0, 10);
      const row = attendanceByDate.get(key);
      if (!row) continue;
      if (record.status === "PRESENT") row.present += 1;
      if (record.status === "ABSENT") row.absent += 1;
      if (record.status === "LATE") row.late += 1;
      if (record.status === "EXCUSED") row.excused += 1;
    }
    for (const payment of recentCollections) {
      const key = accraDateKey(payment.paidAt);
      collectionByDate.set(key, (collectionByDate.get(key) ?? 0n) + decimalToCents(payment.amount));
    }

    const attendanceTrend = dayKeys.map((key) => ({
      dateKey: key,
      label: new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Accra", weekday: "short" }).format(dateOnlyUtc(key)),
      present: attendanceByDate.get(key)?.present ?? 0,
      absent: attendanceByDate.get(key)?.absent ?? 0,
      late: attendanceByDate.get(key)?.late ?? 0,
    }));
    const collectionTrend = dayKeys.map((key) => ({
      dateKey: key,
      label: new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Accra", day: "2-digit", month: "short" }).format(dateOnlyUtc(key)),
      amount: toSafeNumber(collectionByDate.get(key) ?? 0n),
    }));

    return {
      totalStudents,
      totalTeachers,
      activeClasses,
      presentToday: todayAttendance.filter((row) => row.status === "PRESENT").length,
      absentToday: todayAttendance.filter((row) => row.status === "ABSENT").length,
      lateToday: todayAttendance.filter((row) => row.status === "LATE").length,
      collectedTotal: toSafeNumber(collectedCents),
      outstandingTotal: toSafeNumber(outstandingCents > 0n ? outstandingCents : 0n),
      currentTerm: currentTerm
        ? `${currentTerm.name} · ${currentTerm.academicYear.name}`
        : "Not set up",
      attendanceTrend,
      collectionTrend,
      recentPayments: recentPayments.map((payment) => ({
        id: payment.id,
        studentName: payment.student.fullName,
        admissionNumber: payment.student.admissionNumber,
        amount: payment.amount.toString(),
        method: payment.method,
        receiptNumber: payment.receiptNumber,
        paidAt: payment.paidAt,
      })),
      recentStudents: recentStudents.map((student) => ({
        id: student.id,
        fullName: student.fullName,
        admissionNumber: student.admissionNumber,
        status: student.status,
        className: student.enrollments[0]?.schoolClass.name ?? "Class not assigned",
        stream: student.enrollments[0]?.schoolClass.stream ?? "",
        createdAt: student.createdAt,
      })),
      upcomingEvents,
      announcements,
    };
  });
}

export type BursarDashboardData = {
  collectedTotal: number;
  outstandingTotal: number;
  openInvoices: number;
  recentPayments: Array<{ id: string; studentName: string; admissionNumber: string; amount: string; method: string; receiptNumber: string; paidAt: Date }>;
};

export async function getBursarDashboardData(schoolId: string): Promise<BursarDashboardData> {
  return withTenantContext<BursarDashboardData>(schoolId, async (tx) => {
    const [paymentRows, invoiceRows, recentRows] = (await Promise.all([
      tx.feePayment.findMany({ where: { schoolId }, select: { amount: true } }),
      tx.studentInvoice.findMany({ where: { schoolId, status: { not: "VOID" } }, select: { totalAmount: true, amountPaid: true, status: true } }),
      tx.feePayment.findMany({ where: { schoolId }, orderBy: { paidAt: "desc" }, take: 8, include: { student: { select: { fullName: true, admissionNumber: true } } } }),
    ])) as unknown as [Array<{ amount: DecimalLike }>, Array<{ totalAmount: DecimalLike; amountPaid: DecimalLike; status: string }>, RecentPaymentRow[]];
    const collectedCents = paymentRows.reduce((sum, payment) => sum + decimalToCents(payment.amount), 0n);
    const outstandingCents = invoiceRows.reduce((sum, invoice) => {
      const due = decimalToCents(invoice.totalAmount) - decimalToCents(invoice.amountPaid);
      return sum + (due > 0n ? due : 0n);
    }, 0n);
    return {
      collectedTotal: toSafeNumber(collectedCents),
      outstandingTotal: toSafeNumber(outstandingCents > 0n ? outstandingCents : 0n),
      openInvoices: invoiceRows.filter((invoice) => invoice.status === "UNPAID" || invoice.status === "PARTIAL").length,
      recentPayments: recentRows.map((payment) => ({
        id: payment.id,
        studentName: payment.student.fullName,
        admissionNumber: payment.student.admissionNumber,
        amount: payment.amount.toString(),
        method: payment.method,
        receiptNumber: payment.receiptNumber,
        paidAt: payment.paidAt,
      })),
    };
  });
}

export type TeacherDashboardData = {
  classes: Array<{ id: string; className: string; stream: string; subject: string; academicYear: string; studentCount: number }>;
};

export async function getTeacherDashboardData(schoolId: string, membershipId: string): Promise<TeacherDashboardData> {
  return withTenantContext<TeacherDashboardData>(schoolId, async (tx) => {
    type Assignment = {
      id: string;
      classId: string;
      academicYearId: string;
      schoolClass: { name: string; stream: string };
      subject: { name: string };
      academicYear: { name: string };
    };
    const profile = await tx.teacherProfile.findFirst({
      where: { schoolId, membershipId },
      include: { assignments: { where: { academicYear: { status: "ACTIVE" } }, include: { schoolClass: true, subject: true, academicYear: true }, orderBy: { createdAt: "asc" } } },
    }) as { assignments: Assignment[] } | null;
    const assignments = profile?.assignments ?? [];
    if (!assignments.length) return { classes: [] };

    const enrollmentRows = await tx.studentEnrollment.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        isCurrent: true,
        OR: assignments.map((assignment) => ({ classId: assignment.classId, academicYearId: assignment.academicYearId })),
      },
      select: { classId: true, academicYearId: true },
    }) as Array<{ classId: string; academicYearId: string }>;
    const counts = new Map<string, number>();
    for (const row of enrollmentRows) {
      const key = `${row.classId}:${row.academicYearId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return {
      classes: assignments.map((assignment) => ({
        id: assignment.id,
        className: assignment.schoolClass.name,
        stream: assignment.schoolClass.stream,
        subject: assignment.subject.name,
        academicYear: assignment.academicYear.name,
        studentCount: counts.get(`${assignment.classId}:${assignment.academicYearId}`) ?? 0,
      })),
    };
  });
}
