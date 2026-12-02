import { hash } from "bcryptjs";
import { prisma } from "../src/lib/db/prisma";
import { withSchoolRegistration } from "../src/lib/tenancy/context";
import type { TransactionClient } from "../src/lib/tenancy/context";

const firstNames = [
  "Ama", "Kojo", "Abena", "Kofi", "Akosua", "Yaw", "Efua", "Kwame", "Adwoa", "Kweku",
  "Esi", "Kwabena", "Afia", "Nana", "Mawuli", "Selorm", "Akua", "Fiifi", "Mabel", "Ato",
  "Yaa", "Kwadwo", "Dela", "Nii", "Araba", "Kobina", "Serwaa", "Kwaku", "Enyonam", "Kweku",
];
const lastNames = [
  "Mensah", "Asare", "Owusu", "Boateng", "Osei", "Appiah", "Agyeman", "Tetteh", "Adjei", "Quaye",
  "Antwi", "Darko", "Bonsu", "Sarpong", "Amankwah", "Amoah", "Addo", "Frimpong", "Nkrumah", "Arthur",
  "Acheampong", "Nyarko", "Aidoo", "Kumi", "Badu", "Oppong", "Ansah", "Baffour", "Ofori", "Koomson",
];
const classNames = ["KG 1", "Basic 1", "Basic 2"];
const subjectNames = ["English Language", "Mathematics", "Integrated Science"];

async function ensureRole(tx: TransactionClient, schoolId: string, membershipId: string, role: "SCHOOL_ADMIN" | "HEADTEACHER" | "BURSAR" | "TEACHER" | "PARENT") {
  const exists = await tx.schoolMembershipRole.findFirst({ where: { schoolId, membershipId, role } });
  if (!exists) await tx.schoolMembershipRole.create({ data: { schoolId, membershipId, role } });
}

async function ensureMembership(
  tx: TransactionClient,
  schoolId: string,
  userId: string,
  role: "SCHOOL_ADMIN" | "HEADTEACHER" | "BURSAR" | "TEACHER" | "PARENT",
) {
  let membership = await tx.schoolMembership.findFirst({ where: { schoolId, userId } });
  if (!membership) {
    membership = await tx.schoolMembership.create({ data: { schoolId, userId, status: "ACTIVE" } });
  }
  await ensureRole(tx, schoolId, membership.id, role);
  return membership;
}

async function main() {
  const superEmail = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const superPassword = process.env.SUPER_ADMIN_PASSWORD;
  if (!superEmail || !superPassword || superPassword.length < 12) {
    throw new Error("Set SUPER_ADMIN_EMAIL and a 12+ character SUPER_ADMIN_PASSWORD before running the seed.");
  }
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED === "true") {
    throw new Error("Demo data seeding is blocked in production.");
  }

  const superPasswordHash = await hash(superPassword, 12);
  const superAdmin = await prisma.user.upsert({
    where: { email: superEmail },
    create: {
      fullName: process.env.SUPER_ADMIN_NAME?.trim() || "Platform Administrator",
      email: superEmail,
      passwordHash: superPasswordHash,
    },
    update: { status: "ACTIVE" },
  });
  const superGrant = await prisma.platformRoleAssignment.findFirst({ where: { userId: superAdmin.id, role: "SUPER_ADMIN" } });
  if (!superGrant) await prisma.platformRoleAssignment.create({ data: { userId: superAdmin.id, role: "SUPER_ADMIN" } });

  if (process.env.ALLOW_DEMO_SEED !== "true") {
    console.info("Super Admin account ensured. Demo data was skipped (set ALLOW_DEMO_SEED=true only in local development). ");
    return;
  }

  const adminEmail = process.env.DEMO_SCHOOL_ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.DEMO_SCHOOL_ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword || adminPassword.length < 12) {
    throw new Error("Set DEMO_SCHOOL_ADMIN_EMAIL and a 12+ character DEMO_SCHOOL_ADMIN_PASSWORD for demo seeding.");
  }

  const adminUser = await prisma.user.upsert({
    where: { email: adminEmail },
    create: {
      fullName: "Akua Mensah",
      email: adminEmail,
      phoneE164: "+233200000010",
      passwordHash: await hash(adminPassword, 12),
      privacyConsentAt: new Date(),
    },
    update: { status: "ACTIVE" },
  });

  const schoolId = await withSchoolRegistration(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;
    let school = await tx.school.findUnique({ where: { slug: "adom-academy-demo" } });
    if (!school) {
      school = await tx.school.create({
        data: {
          name: "Adom Academy · DEMO DATA",
          slug: "adom-academy-demo",
          status: "ACTIVE",
          timezone: "Africa/Accra",
          isDemo: true,
        },
      });
    }
    await tx.$queryRaw`SELECT set_config('app.current_school_id', ${school.id}, true)`;
    await tx.schoolSettings.upsert({
      where: { schoolId: school.id },
      create: { schoolId: school.id, address: "East Legon, Accra", phone: "+233302000010", motto: "Learn, lead, serve", headteacherName: "Akua Mensah" },
      update: { address: "East Legon, Accra", phone: "+233302000010", motto: "Learn, lead, serve", headteacherName: "Akua Mensah" },
    });

    const adminMembership = await ensureMembership(tx, school.id, adminUser.id, "SCHOOL_ADMIN");
    await ensureRole(tx, school.id, adminMembership.id, "HEADTEACHER");

    const startYear = new Date(Date.UTC(2026, 8, 1));
    const endYear = new Date(Date.UTC(2027, 6, 31));
    let academicYear = await tx.academicYear.findFirst({ where: { schoolId: school.id, name: "2026/2027" } });
    if (!academicYear) academicYear = await tx.academicYear.create({ data: { schoolId: school.id, name: "2026/2027", startsOn: startYear, endsOn: endYear, status: "ACTIVE" } });
    let term = await tx.term.findFirst({ where: { schoolId: school.id, academicYearId: academicYear.id, termNumber: 1 } });
    if (!term) {
      term = await tx.term.create({
        data: {
          schoolId: school.id,
          academicYearId: academicYear.id,
          termNumber: 1,
          name: "Term 1",
          startsOn: startYear,
          endsOn: new Date(Date.UTC(2026, 11, 18)),
          nextTermOpensOn: new Date(Date.UTC(2027, 0, 11)),
          status: "ACTIVE",
        },
      });
    }

    const classes = [];
    for (const [index, name] of classNames.entries()) {
      let schoolClass = await tx.schoolClass.findFirst({ where: { schoolId: school.id, name, stream: "" } });
      if (!schoolClass) schoolClass = await tx.schoolClass.create({ data: { schoolId: school.id, name, level: index, stream: "", isActive: true } });
      classes.push(schoolClass);
    }

    const subjects = [];
    for (const name of subjectNames) {
      let subject = await tx.subject.findFirst({ where: { schoolId: school.id, name } });
      if (!subject) subject = await tx.subject.create({ data: { schoolId: school.id, name, isActive: true } });
      subjects.push(subject);
    }

    const teacherProfiles = [];
    for (let index = 0; index < 3; index += 1) {
      const teacherEmail = `teacher${index + 1}@demo.schooldesk.test`;
      const teacherUser = await tx.user.findUnique({ where: { email: teacherEmail } });
      let account = teacherUser;
      if (!account) {
        account = await tx.user.create({
          data: {
            fullName: ["Kwame Owusu", "Esi Boateng", "Yaw Asare"][index],
            email: teacherEmail,
            phoneE164: `+2332000000${20 + index}`,
            passwordHash: await hash(adminPassword, 12),
          },
        });
      }
      const membership = await ensureMembership(tx, school.id, account.id, "TEACHER");
      let profile = await tx.teacherProfile.findFirst({ where: { schoolId: school.id, membershipId: membership.id } });
      if (!profile) profile = await tx.teacherProfile.create({ data: { schoolId: school.id, membershipId: membership.id, staffNumber: `TCH-${String(index + 1).padStart(3, "0")}`, jobTitle: "Class teacher" } });
      await tx.$executeRaw`UPDATE "User" SET "mustChangePassword" = true WHERE "id" = ${account.id}::uuid`;
      teacherProfiles.push(profile);
    }

    for (let classIndex = 0; classIndex < classes.length; classIndex += 1) {
      for (let subjectIndex = 0; subjectIndex < subjects.length; subjectIndex += 1) {
        const existing = await tx.classSubjectAssignment.findFirst({
          where: { schoolId: school.id, classId: classes[classIndex].id, subjectId: subjects[subjectIndex].id, academicYearId: academicYear.id },
        });
        if (!existing) {
          await tx.classSubjectAssignment.create({
            data: {
              schoolId: school.id,
              classId: classes[classIndex].id,
              subjectId: subjects[subjectIndex].id,
              teacherProfileId: teacherProfiles[(classIndex + subjectIndex) % teacherProfiles.length].id,
              academicYearId: academicYear.id,
            },
          });
        }
      }
    }

    const parentProfiles = [];
    for (let index = 0; index < 15; index += 1) {
      const parentEmail = `guardian${String(index + 1).padStart(2, "0")}@demo.schooldesk.test`;
      let parentUser = await tx.user.findUnique({ where: { email: parentEmail } });
      if (!parentUser) {
        parentUser = await tx.user.create({
          data: {
            fullName: `${firstNames[(index + 2) % firstNames.length]} ${lastNames[(index + 7) % lastNames.length]}`,
            email: parentEmail,
            phoneE164: `+2332000001${String(index + 1).padStart(2, "0")}`,
          },
        });
      }
      const membership = await ensureMembership(tx, school.id, parentUser.id, "PARENT");
      let profile = await tx.parentProfile.findFirst({ where: { schoolId: school.id, membershipId: membership.id } });
      if (!profile) profile = await tx.parentProfile.create({ data: { schoolId: school.id, membershipId: membership.id } });
      parentProfiles.push(profile);
    }

    const feeItems = [
      { name: "Tuition", amount: "850.00", isOptional: false },
      { name: "PTA levy", amount: "100.00", isOptional: false },
      { name: "Learning materials", amount: "250.00", isOptional: false },
    ];
    const structures = [];
    for (const schoolClass of classes) {
      let structure = await tx.feeStructure.findFirst({ where: { schoolId: school.id, classId: schoolClass.id, termId: term.id } });
      if (!structure) structure = await tx.feeStructure.create({ data: { schoolId: school.id, classId: schoolClass.id, termId: term.id, name: `${schoolClass.name} Term 1 fees` } });
      for (const item of feeItems) {
        const found = await tx.feeStructureItem.findFirst({ where: { schoolId: school.id, feeStructureId: structure.id, name: item.name } });
        if (!found) await tx.feeStructureItem.create({ data: { schoolId: school.id, feeStructureId: structure.id, ...item } });
      }
      structures.push(structure);
    }

    const studentData = [];
    for (let index = 0; index < 30; index += 1) {
      const admissionNumber = `AA-26-${String(index + 1).padStart(3, "0")}`;
      let student = await tx.student.findFirst({ where: { schoolId: school.id, admissionNumber } });
      const fullName = `${firstNames[index]} ${lastNames[index]}`;
      if (!student) {
        student = await tx.student.create({
          data: {
            schoolId: school.id,
            admissionNumber,
            fullName,
            dateOfBirth: new Date(Date.UTC(2015 + (index % 8), index % 12, 5 + (index % 20))),
            gender: index % 2 === 0 ? "FEMALE" : "MALE",
            status: "ACTIVE",
          },
        });
      }
      const classIndex = Math.floor(index / 10);
      let enrollment = await tx.studentEnrollment.findFirst({
        where: { schoolId: school.id, studentId: student.id, academicYearId: academicYear.id, classId: classes[classIndex].id },
      });
      if (!enrollment) {
        enrollment = await tx.studentEnrollment.create({
          data: {
            schoolId: school.id,
            studentId: student.id,
            classId: classes[classIndex].id,
            academicYearId: academicYear.id,
            startsOn: startYear,
            isCurrent: true,
            status: "ACTIVE",
          },
        });
      }
      const parent = parentProfiles[Math.floor(index / 2)];
      const guardian = await tx.studentGuardian.findFirst({ where: { schoolId: school.id, studentId: student.id, parentProfileId: parent.id } });
      if (!guardian) {
        await tx.studentGuardian.create({ data: { schoolId: school.id, studentId: student.id, parentProfileId: parent.id, relationship: index % 2 === 0 ? "Mother" : "Father", isPrimary: true } });
      }
      studentData.push({ student, schoolClass: classes[classIndex], structure: structures[classIndex], index });
    }

    const today = new Date();
    const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
      const date = new Date(todayUtc);
      date.setUTCDate(todayUtc.getUTCDate() - (6 - dayOffset));
      for (const row of studentData) {
        const variation = (row.index + dayOffset) % 17;
        const status = variation === 0 ? "ABSENT" : variation === 1 ? "LATE" : "PRESENT";
        await tx.attendanceRecord.upsert({
          where: { schoolId_studentId_attendanceDate: { schoolId: school.id, studentId: row.student.id, attendanceDate: date } },
          create: { schoolId: school.id, studentId: row.student.id, classId: row.schoolClass.id, attendanceDate: date, status },
          update: { classId: row.schoolClass.id, status },
        });
      }
    }

    for (const row of studentData) {
      const invoiceNumber = `INV-DEMO-${String(row.index + 1).padStart(4, "0")}`;
      const paidCents = [0, 0, 20000, 50000, 85000, 120000][row.index % 6];
      const totalAmount = "1200.00";
      let invoice = await tx.studentInvoice.findFirst({ where: { schoolId: school.id, studentId: row.student.id, termId: term.id } });
      const amountPaid = (paidCents / 100).toFixed(2);
      const status = paidCents === 0 ? "UNPAID" : paidCents >= 120000 ? "PAID" : "PARTIAL";
      if (!invoice) {
        invoice = await tx.studentInvoice.create({
          data: {
            schoolId: school.id,
            studentId: row.student.id,
            classId: row.schoolClass.id,
            termId: term.id,
            feeStructureId: row.structure.id,
            invoiceNumber,
            totalAmount,
            amountPaid,
            status,
            dueDate: new Date(Date.UTC(2026, 8, 30)),
          },
        });
        await tx.invoiceLineItem.createMany({
          data: feeItems.map((item) => ({ schoolId: school.id, invoiceId: invoice!.id, name: item.name, amount: item.amount })),
        });
      } else {
        invoice = await tx.studentInvoice.update({ where: { id: invoice.id }, data: { amountPaid, status } });
      }
      if (paidCents > 0) {
        const receiptNumber = `RCPT-DEMO-${String(row.index + 1).padStart(4, "0")}`;
        let payment = await tx.feePayment.findFirst({ where: { schoolId: school.id, receiptNumber } });
        if (!payment) {
          payment = await tx.feePayment.create({
            data: {
              schoolId: school.id,
              studentId: row.student.id,
              amount: amountPaid,
              method: row.index % 2 === 0 ? "MOMO" : "CASH",
              provider: row.index % 2 === 0 ? "MTN MoMo · demo record" : null,
              receiptNumber,
              paidAt: new Date(todayUtc.getTime() - ((row.index % 7) * 86_400_000) + 10 * 60 * 60 * 1000),
              note: "Seeded demonstration payment; no real money moved.",
            },
          });
        }
        const allocation = await tx.paymentAllocation.findFirst({ where: { schoolId: school.id, paymentId: payment.id, invoiceId: invoice.id } });
        if (!allocation) await tx.paymentAllocation.create({ data: { schoolId: school.id, paymentId: payment.id, invoiceId: invoice.id, amount: amountPaid } });
      }
    }

    return school.id;
  });

  console.info(`Seed complete. Super Admin: ${superEmail}; demo school id: ${schoolId}. Demo records are clearly marked and no external provider messages/payments were sent.`);
}

main()
  .catch((error) => {
    console.error("Seed failed.", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await prisma.$disconnect(); } catch { /* Prisma client may not have initialized */ }
  });
