/**
 * Generates the SQL for the hosted preview's demo workspace: one labeled demo
 * school ("Akosua Model Basic School (demo)", slug `akosua-demo`) with two
 * classes, a Michaelmas register, termly fees with waivers and receipts, and
 * guardian contacts with recorded consent.
 *
 * It exists so that dataset can be recreated on a fresh database instead of
 * living in an operator's shell history. Output is deterministic — no
 * randomness, no `now()` for data-bearing columns — so re-running the generator
 * produces a byte-identical file.
 *
 *   npm run demo:seed:sql -- --hash "$DEMO_PASSWORD_HASH" > /tmp/demo-seed.sql
 *   psql "$DIRECT_URL" -f /tmp/demo-seed.sql          # or paste into a SQL editor
 *
 * The password digest is never in this repository: pass `--hash` (or set
 * `DEMO_PASSWORD_HASH`) with a digest generated for the demo password, e.g.
 *
 *   node -e 'console.log(require("bcryptjs").hashSync(process.argv[1], 12))' 'the-password'
 *
 * Guardian accounts are seeded as invited users with no password at all, which
 * is all the product supports until a parent portal exists.
 *
 * `tests/integration/demo-seed.test.ts` applies this output to a real PostgreSQL
 * (PGlite) after running every migration, so a schema change that breaks the
 * dataset fails the suite rather than the next deploy.
 */

import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";

type ClassIndex = 1 | 2;
type PupilIndex = number;

/** Exported so `apply-seed.ts` can gate on the same value the seed guard uses. */
export const SCHOOL_SLUG = "akosua-demo";
const SCHOOL_NAME = "Akosua Model Basic School (demo)";
/** Every primary key lives in this block, so the whole dataset can be found and
 *  removed as one set. */
const ID_BLOCK = "5eed0000-0000-4000-8000-";
/** Register days are the first N weekdays on or after this date, which is also
 *  the Michaelmas start. */
const FIRST_SCHOOL_DAY = "2026-09-08";
const TERM_START = "2026-09-08";
const TERM_END = "2026-12-18";
const ATTENDANCE_ID_PREFIX = "5eed0700-0000-4000-8000-";
/** Basic 4 is deliberately left mostly unmarked so the coverage warning shows. */
const MARKED_DAYS: Record<ClassIndex, number> = { 1: 55, 2: 6 };

/** `5eed0000-0000-4000-8000-` + 12 hex digits, so ids stay in one block and any
 *  one of them can be hand-written into a query. */
function id(suffix: number): string {
  return `${ID_BLOCK}${suffix.toString(16).padStart(12, "0")}`;
}

/** Numbers are emitted with two decimals because every money column is
 *  `numeric(12,2)`. */
function lit(value: string | number | null): string {
  if (value === null) return "NULL";
  if (typeof value === "number") return value.toFixed(2);
  return `'${value.replace(/'/g, "''")}'`;
}

function ts(value: string): string {
  return `${lit(value)}::timestamp`;
}

function enumLit(value: string, type: string): string {
  return `'${value}'::"${type}"`;
}

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

function pad3(value: number): string {
  return value.toString().padStart(3, "0");
}

function pad4(value: number): string {
  return value.toString().padStart(4, "0");
}

/** The i-th weekday (Monday–Friday) counting from `FIRST_SCHOOL_DAY`, where i = 0
 *  is `FIRST_SCHOOL_DAY` itself when it is a weekday. This must mirror the
 *  `generate_series` + `isodow` scan in the attendance statement exactly, or an
 *  exception silently lands on a day the register does not cover and disappears:
 *  index 0 here must be ordinal 1 there. */
function schoolDay(index: number): string {
  const cursor = new Date(`${FIRST_SCHOOL_DAY}T00:00:00Z`);
  let remaining = index;
  for (;;) {
    const isoDay = cursor.getUTCDay();
    if (isoDay !== 0 && isoDay !== 6) {
      if (remaining === 0) break;
      remaining -= 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return cursor.toISOString().slice(0, 10);
}

/** `INSERT INTO table (cols) VALUES ...;` with one row per line, for readable diffs. */
function insert(table: string, columns: string[], values: string[]): string {
  const names = columns.map((column) => `"${column}"`).join(", ");
  return `INSERT INTO ${table} (${names})\nVALUES\n${values.join(",\n")};`;
}

type ConsentPlan = { method: string; reference: string | null; on: string };
type ContactPlan = { name: string; relationship: string; primary: boolean };
type Pupil = {
  index: PupilIndex;
  name: string;
  admission: string;
  classIndex: ClassIndex;
  dateOfBirth: string;
  gender: "FEMALE" | "MALE";
  contacts: ContactPlan[];
  consent: ConsentPlan | null;
};

/** Pupil name, gender, relationship label, and contact name. An empty contact
 *  name means the pupil has no guardian recorded at all. */
const PUPIL_SEED: Array<[string, "FEMALE" | "MALE", string, string]> = [
  ["Ama Serwaa Boateng", "FEMALE", "Mother", "Mrs Akua Boateng"],
  ["Kwame Osei Mensah", "MALE", "Father", "Mr Daniel Mensah"],
  ["Yaa Asantewaa Ofori", "FEMALE", "Mother", "Mrs Gifty Ofori"],
  ["Kofi Atta Anane", "MALE", "Father", "Mr Samuel Anane"],
  ["Abena Nyarko Amankwah", "FEMALE", "Mother", "Mrs Comfort Amankwah"],
  ["Nana Kwaku Duah", "MALE", "Guardian", "Mr Eric Duah"],
  ["Akosua Frimpong", "FEMALE", "Mother", "Mrs Lawrence Frimpong"],
  ["Nii Armah Quaye", "MALE", "Father", "Mr Tackie Quaye"],
  ["Efua Sarpong Owusu", "FEMALE", "Mother", "Mrs Adjoa Owusu"],
  ["Yaw Owusu Ansah", "MALE", "Mother", "Mrs Beatrice Ansah"],
  ["Adwoa Kyei Konadu", "FEMALE", "Aunt", "Mrs Mercy Konadu"],
  ["Kwabena Asare", "MALE", "", ""],
  ["Ama Darko Agyeman", "FEMALE", "Mother", "Mrs Patience Agyeman"],
  ["Kofi Nyame Adjei", "MALE", "Father", "Mr Isaac Adjei"],
  ["Esi Amoah Bediako", "FEMALE", "Mother", "Mrs Dorcas Bediako"],
  ["Kojo Baffour Antwi", "MALE", "Guardian", "Mr Felix Antwi"],
  ["Ama Tetteh Quartey", "FEMALE", "Mother", "Mrs Naa Quartey"],
  ["Kwesi Plange", "MALE", "Father", "Mr Moses Plange"],
  ["Akua Ampofo Danso", "FEMALE", "Mother", "Mrs Rebecca Danso"],
  ["Kwabena Otoo Larbi", "MALE", "Father", "Mr Solomon Larbi"],
  ["Adjoa Simms Amoako", "FEMALE", "Mother", "Mrs Sarah Amoako"],
  ["Fiifi Aggrey Eduah", "MALE", "Grandfather", "Mr John Eduah"],
  ["Efua Tetteh Lamptey", "FEMALE", "Mother", "Mrs Josephine Lamptey"],
  ["Kwaku Andoh Essikuah", "MALE", "Mother", "Mrs Sophia Andoh"],
];

/**
 * 24 pupils: Basic 3 is ADM-2026-001..011, Basic 4 is 012..024. Pupil 012 has no
 * guardian contact at all, 022 has two contacts with no primary, and 024 is
 * enrolled with no register entry — the incomplete states the screens warn
 * about. Consent is outstanding for 012 and 024.
 */
const PUPILS: Pupil[] = PUPIL_SEED.map(([name, gender, relationship, contactName], position) => {
  const index = position + 1;
  const classIndex: ClassIndex = index <= 11 ? 1 : 2;
  const birthYear = classIndex === 1 ? 2017 : 2015;
  // Pupil 024 has a contact on file but consent the office has not recorded yet,
  // which is the other state the pupil list warns about.
  const consent: ConsentPlan | null = contactName === "" || index === 24
    ? null
    : index === 9 || index === 19
      ? { method: "VERBAL", reference: "Verbal consent recorded at the admission meeting", on: `2026-09-${6 + (index % 4)}` }
      : index === 5 || index === 15
        ? { method: "WHATSAPP_OR_SMS_REPLY", reference: `WhatsApp reply to the office on ${schoolDay(2)}`, on: `2026-09-${6 + (index % 4)}` }
        : { method: "SIGNED_FORM", reference: `SF-2026-${pad3(index)}`, on: `2026-09-${3 + (index % 5)}` };
  const contacts: ContactPlan[] = contactName === ""
    ? []
    : [
        {
          name: contactName,
          relationship,
          // Pupil 22's contacts are both non-primary, on purpose.
          primary: index !== 22,
        },
        // A second contact for two pupils: one beside a primary (003) and one that
        // leaves the household with no primary at all (022).
        ...(index === 3 ? [{ name: "Mr Kwabena Ofori", relationship: "Father", primary: false }] : []),
        ...(index === 22 ? [{ name: "Aunt Adjoa Eduah", relationship: "Aunt", primary: false }] : []),
      ];
  return {
    index,
    name,
    admission: `ADM-2026-${pad3(index)}`,
    classIndex,
    dateOfBirth: `${birthYear}-${pad2(((index * 5) % 12) + 1)}-${pad2(((index * 3) % 27) + 1)}`,
    gender,
    contacts,
    consent,
  };
});

/** Register exceptions; every other covered day is PRESENT. Weekday indexes are
 *  relative to `FIRST_SCHOOL_DAY`. */
const ABSENCES: Array<{ pupil: PupilIndex; from: number; to: number; status: string; note: string | null }> = [
  { pupil: 8, from: 40, to: 45, status: "ABSENT", note: "Six consecutive days, no follow-up recorded" },
  { pupil: 3, from: 30, to: 34, status: "ABSENT", note: "Unexplained absence streak" },
  { pupil: 4, from: 20, to: 22, status: "ABSENT", note: null },
  { pupil: 5, from: 52, to: 53, status: "ABSENT", note: null },
  { pupil: 2, from: 9, to: 9, status: "ABSENT", note: null },
  { pupil: 7, from: 8, to: 8, status: "ABSENT", note: "Left early from the office" },
  { pupil: 7, from: 18, to: 18, status: "ABSENT", note: null },
  { pupil: 10, from: 21, to: 21, status: "ABSENT", note: null },
  { pupil: 11, from: 33, to: 33, status: "ABSENT", note: null },
  { pupil: 1, from: 36, to: 36, status: "ABSENT", note: null },
  { pupil: 1, from: 5, to: 5, status: "LATE", note: "Arrived after assembly" },
  { pupil: 2, from: 41, to: 41, status: "LATE", note: null },
  { pupil: 4, from: 50, to: 50, status: "LATE", note: null },
  { pupil: 6, from: 15, to: 15, status: "LATE", note: null },
  { pupil: 8, from: 50, to: 50, status: "LATE", note: null },
  { pupil: 9, from: 13, to: 13, status: "LATE", note: null },
  { pupil: 10, from: 27, to: 27, status: "LATE", note: null },
  { pupil: 3, from: 47, to: 47, status: "EXCUSED", note: "Clinic visit, note on file" },
  { pupil: 5, from: 12, to: 12, status: "EXCUSED", note: "Funeral, guardian informed the office" },
  { pupil: 6, from: 54, to: 54, status: "EXCUSED", note: null },
  { pupil: 9, from: 24, to: 25, status: "EXCUSED", note: null },
  { pupil: 11, from: 26, to: 26, status: "EXCUSED", note: null },
  { pupil: 14, from: 1, to: 3, status: "ABSENT", note: "Absence streak flagged for follow-up" },
  { pupil: 12, from: 3, to: 3, status: "ABSENT", note: null },
  { pupil: 13, from: 5, to: 5, status: "ABSENT", note: null },
  { pupil: 15, from: 1, to: 1, status: "ABSENT", note: null },
  { pupil: 16, from: 2, to: 2, status: "ABSENT", note: null },
  { pupil: 17, from: 4, to: 4, status: "ABSENT", note: null },
  { pupil: 19, from: 0, to: 0, status: "ABSENT", note: null },
  { pupil: 21, from: 5, to: 5, status: "ABSENT", note: null },
  { pupil: 13, from: 4, to: 4, status: "LATE", note: null },
  { pupil: 17, from: 1, to: 1, status: "LATE", note: null },
  { pupil: 18, from: 3, to: 3, status: "LATE", note: null },
  { pupil: 20, from: 0, to: 0, status: "LATE", note: null },
  { pupil: 22, from: 2, to: 2, status: "LATE", note: "No primary guardian on file" },
  { pupil: 19, from: 3, to: 3, status: "EXCUSED", note: null },
  { pupil: 23, from: 5, to: 5, status: "EXCUSED", note: null },
];

const CLASS_FEES: Record<ClassIndex, { tuition: number; levies: number }> = {
  1: { tuition: 600, levies: 360 },
  2: { tuition: 780, levies: 360 },
};
const PAID_PUPILS = new Set([1, 3, 4, 6, 7, 8, 9, 10, 11, 13, 14, 16, 17, 18, 20, 23]);
const PARTIAL_PUPILS: Partial<Record<PupilIndex, number>> = { 5: 384 };
const DISCOUNTS: Partial<Record<PupilIndex, [number, string]>> = {
  3: [120, "Sibling concession — second enrolled child"],
  7: [240, "Staff child waiver, statutory levies only"],
  19: [360, "PTSA hardship waiver for the Michaelmas term"],
};
/** Pupil 002's receipt is recorded and then reversed — the only way to make a
 *  reversal visible without an application write path. It becomes RCP-2026-0009. */
const REVERSED_PUPIL: PupilIndex = 2;
const REVERSED_RECEIPT_POSITION = 9;

/**
 * A school year's calendar: the holidays that close the school, the exam weeks, the staff
 * days, the meetings, one class's excursion and a sports day.
 *
 * Where a Ghanaian observance falls on a fixed day it is on that day — Farmers' Day is the
 * first Friday of December, Africa Day is 25 May, Independence Day is 6 March — and where
 * it is the school's own choice (a mid-term break, a speech day) the date is a plausible
 * one inside the term it belongs to. Eid dates move with the moon and the details say so,
 * because a calendar that states a moving date as a fact is a calendar the office has to
 * correct every year.
 *
 * One event deliberately falls in the Christmas vacation, inside no term at all: a real
 * calendar reaches that state, and the screen has to say *outside any term on record*
 * rather than quietly label it with the term on either side.
 */
type CalendarSeedEvent = {
  title: string;
  category: "HOLIDAY" | "EXAM" | "MEETING" | "INSET" | "SPORTS" | "OTHER";
  /** `YYYY-MM-DD`: the whole first day when `allDay`, otherwise the day a clock time falls on. */
  startsOn: string;
  /** `YYYY-MM-DD`, inclusive of the last day. Null for a single day. */
  endsOn: string | null;
  /** 24-hour clock, only for an event that is not a whole day. */
  startTime?: string;
  endTime?: string;
  /** One register rather than the whole school. */
  classIndex?: ClassIndex;
  details: string | null;
  createdAt: string;
};

const CALENDAR: CalendarSeedEvent[] = [
  { title: "Kwame Nkrumah Memorial Day", category: "HOLIDAY", startsOn: "2026-09-21", endsOn: null, details: "School closed. The founder's day assembly is held on the Friday before.", createdAt: "2026-08-19 09:15:00" },
  { title: "Staff inset day", category: "INSET", startsOn: "2026-10-05", endsOn: null, details: "Pupils off, staff in: marking, moderation, and the new attendance register.", createdAt: "2026-08-19 09:20:00" },
  { title: "Mid-term break", category: "HOLIDAY", startsOn: "2026-10-19", endsOn: "2026-10-23", details: "School closed. Boarders travel home on the Friday of the week before.", createdAt: "2026-08-19 09:22:00" },
  { title: "PTA meeting", category: "MEETING", startsOn: "2026-11-13", endsOn: null, startTime: "15:00", endTime: "17:00", details: "Second meeting of the term. Agenda: the assembly-hall roof and the Basic 4 levy.", createdAt: "2026-09-30 11:05:00" },
  { title: "Basic 3 excursion to Aburi Gardens", category: "OTHER", startsOn: "2026-11-20", endsOn: null, classIndex: 1, details: "Basic 3 only. The register is marked at the gate before the bus leaves, and two teachers go with the class.", createdAt: "2026-10-12 08:40:00" },
  { title: "Inter-houses sports day", category: "SPORTS", startsOn: "2026-11-27", endsOn: null, details: "Akosua, Nkrumah, Boateng and Prempeh houses. Lessons do not run; the register is marked on the field.", createdAt: "2026-10-12 08:45:00" },
  { title: "Farmers' Day", category: "HOLIDAY", startsOn: "2026-12-04", endsOn: null, details: "School closed. The first Friday in December.", createdAt: "2026-08-19 09:25:00" },
  { title: "Mock examinations", category: "EXAM", startsOn: "2026-12-07", endsOn: "2026-12-11", details: "Basic 3 to Basic 6. The timetable is on the board outside the examination office.", createdAt: "2026-10-20 14:10:00" },
  { title: "Speech and prize-giving day", category: "MEETING", startsOn: "2026-12-17", endsOn: null, startTime: "09:00", endTime: "12:00", details: "Parents welcome; the hall seats two hundred. The last day of term is Friday 18 December.", createdAt: "2026-10-20 14:15:00" },
  { title: "Staff return for the Lent term", category: "INSET", startsOn: "2027-01-07", endsOn: null, details: "Outside term time. The Lent term opens on 12 January; staff come in on the 7th to set registers and hand over marks.", createdAt: "2026-11-30 09:00:00" },
  { title: "Lent mid-term break", category: "HOLIDAY", startsOn: "2027-02-15", endsOn: "2027-02-19", details: "School closed.", createdAt: "2026-11-30 09:05:00" },
  { title: "Independence Day observance", category: "HOLIDAY", startsOn: "2027-03-05", endsOn: null, details: "School closed. The 6th falls on a Saturday this year, so the march past is on the Friday.", createdAt: "2026-11-30 09:10:00" },
  { title: "Eid al-Fitr", category: "HOLIDAY", startsOn: "2027-03-09", endsOn: null, details: "School closed. The date moves with the moon; the office confirms it in the week before.", createdAt: "2026-11-30 09:12:00" },
  { title: "Lent examinations", category: "EXAM", startsOn: "2027-03-22", endsOn: "2027-03-26", details: "End-of-term examinations for every class. The term ends on 2 April.", createdAt: "2026-11-30 09:15:00" },
  { title: "Eid al-Adha", category: "HOLIDAY", startsOn: "2027-05-17", endsOn: null, details: "School closed. The date moves with the moon; the office confirms it in the week before.", createdAt: "2026-12-01 10:00:00" },
  { title: "Africa Day", category: "HOLIDAY", startsOn: "2027-05-25", endsOn: null, details: "School closed. The cultural day is held on the Friday before.", createdAt: "2026-12-01 10:05:00" },
  { title: "Whitsun speech day", category: "MEETING", startsOn: "2027-07-16", endsOn: null, startTime: "09:00", endTime: "12:00", details: "The last week of the academic year. Reports and report cards go home with pupils on the 30th.", createdAt: "2026-12-01 10:10:00" },
];

const SCHOOL = id(1);
const SETTINGS = id(2);
const ACADEMIC_YEAR = id(3);
const TERMS = [id(11), id(12), id(13)];
const CLASSES = [id(21), id(22)];
const SUBJECTS = [id(31), id(32), id(33), id(34)];
const FEE_STRUCTURES = [id(41), id(42)];
const TEACHER_PROFILE = id(51);
const ASSIGNMENTS = [id(52), id(53), id(54)];
const STAFF = { head: id(61), teacher: id(62), bursar: id(63), platform: id(64) };
/** The catalogue, the demo school's entitlement, and the one payment recorded against it. */
const PLAN = id(6000);
const SUBSCRIPTION = id(6001);
const SUBSCRIPTION_PAYMENT = id(6002);
const STAFF_MEMBERSHIPS = { head: id(71), teacher: id(72), bursar: id(73) };

const pupilId = (index: PupilIndex) => id(100 + index);
const enrollmentId = (index: PupilIndex) => id(1000 + index);
const invoiceId = (index: PupilIndex) => id(1500 + index);
/** A block of its own, away from the pupils' and the invoices' thousands. */
const calendarEventId = (index: number) => id(5000 + index);

type Contact = {
  pupil: Pupil;
  plan: ContactPlan;
  userId: string;
  membershipId: string;
  roleId: string;
  profileId: string;
  linkId: string;
  phone: string;
};

/** Ghana mobile numbers are nine digits after the +233 country code, so a stored
 *  number is twelve digits in total — which is exactly what `normalizeGhanaPhone`
 *  in `src/lib/phone.ts` accepts and returns. Seeding anything longer makes the
 *  school-setup and staff forms reject a value they themselves displayed. */

/** Flattened guardian contacts. Each owns its own invited user, membership,
 *  PARENT role, parent profile, and link, because a parent profile is unique per
 *  membership and school. */
const CONTACTS: Contact[] = (() => {
  const list: Contact[] = [];
  for (const pupil of PUPILS) {
    for (const plan of pupil.contacts) {
      const position = list.length + 1;
      list.push({
        pupil,
        plan,
        userId: id(2000 + position),
        membershipId: id(2100 + position),
        roleId: id(2200 + position),
        profileId: id(2300 + position),
        linkId: id(2400 + position),
        phone: `+233${201400000 + position * 7}`,
      });
    }
  }
  return list;
})();

type Invoice = {
  pupil: Pupil;
  number: string;
  total: number;
  discount: number;
  reason: string | null;
  paid: number;
  status: string;
};

const INVOICES: Invoice[] = PUPILS.map((pupil) => {
  const fees = CLASS_FEES[pupil.classIndex];
  const total = fees.tuition + fees.levies;
  const discount = DISCOUNTS[pupil.index]?.[0] ?? 0;
  const net = total - discount;
  const paid = PAID_PUPILS.has(pupil.index) ? net : PARTIAL_PUPILS[pupil.index] ?? 0;
  return {
    pupil,
    number: `INV-2026-${pupil.index.toString().padStart(4, "0")}`,
    total,
    discount,
    reason: DISCOUNTS[pupil.index]?.[1] ?? null,
    paid,
    status: paid === 0 ? "UNPAID" : paid < net ? "PARTIAL" : "PAID",
  };
});

type Receipt = {
  pupil: Pupil;
  number: string;
  amount: number;
  method: string;
  reference: string | null;
  note: string | null;
  paidAt: string;
  reversed: boolean;
  id: string;
  allocationId: string;
};

/** One receipt per settled invoice, plus the reversal, numbered in date order. */
const RECEIPTS: Receipt[] = (() => {
  const settled = INVOICES.filter((invoice) => invoice.paid > 0).map((invoice, index) => ({
    pupil: invoice.pupil,
    amount: invoice.paid,
    method: index % 3 === 0 ? "CASH" : index % 3 === 1 ? "MOMO" : "BANK_TRANSFER",
    note: invoice.status === "PARTIAL" ? "Part-payment against the Michaelmas invoice" : null,
    paidAt: `2026-10-${pad2(5 + (index % 20))} 11:00:00`,
    reversed: false,
  }));
  const reversedPupil = PUPILS.find((pupil) => pupil.index === REVERSED_PUPIL)!;
  const reversedInvoice = INVOICES.find((invoice) => invoice.pupil === reversedPupil)!;
  settled.splice(REVERSED_RECEIPT_POSITION - 1, 0, {
    pupil: reversedPupil,
    amount: reversedInvoice.total,
    method: "CASH",
    note: "Receipt cancelled the same day; the office recorded the correction",
    paidAt: "2026-10-02 09:30:00",
    reversed: true,
  });
  return settled.map((receipt, index) => ({
    ...receipt,
    number: `RCP-2026-${pad4(index + 1)}`,
    reference: receipt.method === "CASH" ? null : `${receipt.method === "MOMO" ? "MP" : "DEP"}-2026-${pad4(index + 1)}`,
    id: id(3000 + index + 1),
    allocationId: id(3100 + index + 1),
  }));
})();

/**
 * What a run of this generator promises, with the money fields typed as text
 * because they are `numeric(12,2)` printed to two decimals. `apply-seed.ts`
 * compares a live census against exactly these keys, so adding a field here
 * without measuring it there fails the type check rather than a preview.
 */
export type DemoSeedExpectations = {
  schools: number;
  users: number;
  memberships: number;
  membershipRoles: number;
  parentProfiles: number;
  students: number;
  enrollments: number;
  guardianLinks: number;
  pupilsWithConsent: number;
  pupilsWithoutConsent: number;
  pupilsWithoutPrimaryGuardian: number;
  attendanceRows: number;
  markedPupils: number;
  absentDays: number;
  lateDays: number;
  excusedDays: number;
  presentDays: number;
  invoices: number;
  paidInvoices: number;
  partialInvoices: number;
  unpaidInvoices: number;
  discountedInvoices: number;
  invoiceLineItems: number;
  receipts: number;
  reversedReceipts: number;
  reversedReceiptNumber: string;
  allocations: number;
  feeStructures: number;
  feeStructureItems: number;
  teacherProfiles: number;
  classSubjectAssignments: number;
  terms: number;
  classes: number;
  subjects: number;
  calendarEvents: number;
  subscriptionPlans: number;
  subscriptions: number;
  subscriptionStatus: string;
  subscriptionPayments: number;
  subscriptionCollected: string;
  billed: string;
  waived: string;
  collected: string;
  outstanding: string;
};
export type GeneratedSeed = { sql: string; expected: DemoSeedExpectations };

function dayCount(status: string): number {
  return ABSENCES.filter((absence) => absence.status === status)
    .reduce((total, absence) => total + (absence.to - absence.from + 1), 0);
}

export function buildDemoSeed(options: { passwordHash: string }): GeneratedSeed {
  const { passwordHash } = options;
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(passwordHash)) {
    throw new Error(
      "passwordHash must be a bcrypt digest (60 characters, cost-prefixed). See the header comment of scripts/demo/generate-seed.ts.",
    );
  }

  const marked = (pupil: Pupil) => (pupil.classIndex === 1 ? MARKED_DAYS[1] : pupil.index === 24 ? 0 : MARKED_DAYS[2]);
  const attendanceRows = PUPILS.reduce((total, pupil) => total + marked(pupil), 0);
  const exceptionRows = ABSENCES.map((absence) => {
    const pupil = PUPILS.find((candidate) => candidate.index === absence.pupil)!;
    return `  (${lit(pupil.admission)}, ${lit(schoolDay(absence.from))}, ${lit(schoolDay(absence.to))},`
      + ` ${enumLit(absence.status, "AttendanceStatus")}, ${lit(absence.note)})`;
  });

  // A single statement for the whole register: one row per pupil per covered
  // school day, so `row_number()` can hand out unique ids across all of them.
  const markedPlan = PUPILS.filter((pupil) => marked(pupil) > 0).map((pupil) =>
    `  (${lit(pupil.admission)}, ${marked(pupil)})`,
  );
  const attendanceStatement = [
    `-- Every covered school day for every pupil with a register, PRESENT unless the day`,
    `-- appears in "demoAbsence". Pupil 024 is in neither table, which is the`,
    `-- "pupil with no register entry" state the class summary warns about.`,
    `-- Dropped first for the same reason as "demoAbsence" above: a local PGlite`,
    `-- server keeps one backend, so a scratch table outlives the session that made it.`,
    `DROP TABLE IF EXISTS "demoMarkedDays";`,
    `CREATE TEMP TABLE "demoMarkedDays" ("admission" text NOT NULL, "days" int NOT NULL);`,
    ``,
    insert(`"demoMarkedDays"`, ["admission", "days"], markedPlan),
    ``,
    `INSERT INTO "AttendanceRecord" ("id", "schoolId", "studentId", "classId", "attendanceDate", "status", "note", "markedAt")`,
    `SELECT ('${ATTENDANCE_ID_PREFIX}' || lpad(to_hex(row_number() OVER (ORDER BY "student"."id", "day"."day")), 12, '0'))::uuid,`,
    `       ${lit(SCHOOL)},`,
    `       "student"."id",`,
    `       "enrollment"."classId",`,
    `       "day"."day",`,
    `       COALESCE("exception"."status", 'PRESENT'::"AttendanceStatus"),`,
    `       "exception"."note",`,
    `       ("day"."day" + interval '8 hour 30 minute')::timestamp`,
    `FROM "demoMarkedDays" AS "plan"`,
    `JOIN "Student" AS "student" ON "student"."admissionNumber" = "plan"."admission"`,
    `JOIN "StudentEnrollment" AS "enrollment"`,
    `  ON "enrollment"."studentId" = "student"."id" AND "enrollment"."isCurrent"`,
    `CROSS JOIN LATERAL (`,
    `  SELECT "scan"."day"`,
    `  FROM (`,
    `    SELECT (${lit(FIRST_SCHOOL_DAY)}::date + ("g"."n" * interval '1 day'))::date AS "day",`,
    `           row_number() OVER (ORDER BY "g"."n") AS "ordinal"`,
    `    FROM generate_series(0, 200) AS "g" ("n")`,
    `    WHERE extract(isodow FROM (${lit(FIRST_SCHOOL_DAY)}::date + ("g"."n" * interval '1 day'))) <= 5`,
    `  ) AS "scan"`,
    `  WHERE "scan"."ordinal" <= "plan"."days"`,
    `) AS "day"`,
    `LEFT JOIN LATERAL (`,
    `  SELECT "demoAbsence"."status", "demoAbsence"."note"`,
    `  FROM "demoAbsence"`,
    `  WHERE "demoAbsence"."admission" = "plan"."admission"`,
    `    AND "day"."day" BETWEEN "demoAbsence"."from" AND "demoAbsence"."to"`,
    `  LIMIT 1`,
    `) AS "exception" ON true;`,
  ].join("\n");

  const totals = {
    billed: INVOICES.reduce((total, invoice) => total + invoice.total, 0),
    waived: INVOICES.reduce((total, invoice) => total + invoice.discount, 0),
    collected: INVOICES.reduce((total, invoice) => total + invoice.paid, 0),
  };

  const sql = [
    `-- Demo dataset for the hosted preview: ${SCHOOL_NAME}.`,
    `-- Generated by scripts/demo/generate-seed.ts — do not edit by hand.`,
    `-- Four staff accounts share one password (bcrypt cost 12 digest embedded below);`,
    `-- the ${CONTACTS.length} guardian contacts are invited users with no password.`,
    ``,
    `BEGIN;`,
    ``,
    `-- Run once per database. To start over:`,
    `--   DELETE FROM "School" WHERE "slug" = '${SCHOOL_SLUG}';   -- cascades to every row below`,
    `DO $guard$ BEGIN`,
    `  IF EXISTS (SELECT 1 FROM "School" WHERE "slug" = ${lit(SCHOOL_SLUG)}) THEN`,
    `    RAISE EXCEPTION 'the ${SCHOOL_SLUG} demo workspace already exists; refusing to seed twice'`,
    `      USING HINT = 'Delete it first, or restore the database from a pre-seed backup.';`,
    `  END IF;`,
    `END $guard$;`,
    ``,
    `-- Scratch inputs -----------------------------------------------------------`,
    ``,
    `-- Dropped first, and not only for tidiness. A temporary table belongs to a`,
    `-- session on PostgreSQL, so on a real database this is a no-op — but a local`,
    `-- \`prisma dev\` server is PGlite: one Postgres backend behind a socket, so a`,
    `-- scratch table outlives the connection that made it and a second apply in the`,
    `-- same server would fail on "already exists". Re-seeding a local preview is a`,
    `-- normal thing to do, so the seed clears its own scratch space.`,
    `DROP TABLE IF EXISTS "demoAbsence";`,
    ``,
    `CREATE TEMP TABLE "demoAbsence" (`,
    `  "admission" text NOT NULL,`,
    `  "from" date NOT NULL,`,
    `  "to" date NOT NULL,`,
    `  "status" "AttendanceStatus" NOT NULL,`,
    `  "note" text`,
    `);`,
    ``,
    insert(`"demoAbsence"`, ["admission", "from", "to", "status", "note"], exceptionRows),
    ``,
    `-- School, calendar, classes ------------------------------------------------`,
    ``,
    insert(`"School"`, ["id", "name", "slug", "status", "timezone", "isDemo", "createdAt", "updatedAt"], [
      `  (${lit(SCHOOL)}, ${lit(SCHOOL_NAME)}, ${lit(SCHOOL_SLUG)}, ${enumLit("ACTIVE", "SchoolStatus")}, 'Africa/Accra', true,`
      + ` ${ts("2026-08-17 09:00:00")}, ${ts("2026-08-17 09:00:00")})`,
    ]),
    ``,
    `-- absenceAlertDays is 3, so the three Basic 3 streaks and the Basic 4 one reach`,
    `-- the follow-up threshold while isolated absences do not.`,
    insert(`"SchoolSettings"`, [
      "id", "schoolId", "address", "phone", "motto", "headteacherName", "attendanceLockDays",
      "absenceAlertsEnabled", "absenceAlertDays", "onlinePaymentsEnabled", "createdAt", "updatedAt",
    ], [
      `  (${lit(SETTINGS)}, ${lit(SCHOOL)}, 'Adenta Housing Down, Accra', '+233302990011',`
      + ` 'Knowledge and Integrity', 'Mrs Eleanor Addo', 3, true, 3, false,`
      + ` ${ts("2026-08-17 09:00:00")}, ${ts("2026-08-17 09:00:00")})`,
    ]),
    ``,
    insert(`"AcademicYear"`, ["id", "schoolId", "name", "startsOn", "endsOn", "status", "createdAt"], [
      `  (${lit(ACADEMIC_YEAR)}, ${lit(SCHOOL)}, '2026/2027', '2026-09-01', '2027-07-30',`
      + ` ${enumLit("ACTIVE", "AcademicYearStatus")}, ${ts("2026-08-17 09:00:00")})`,
    ]),
    ``,
    `-- Exactly one term is ACTIVE: that is what the register lock, the term reports,`,
    `-- and the invoice term each resolve against.`,
    insert(`"Term"`, [
      "id", "schoolId", "academicYearId", "termNumber", "name", "startsOn", "endsOn",
      "nextTermOpensOn", "status", "createdAt",
    ], [
      `  (${lit(TERMS[0])}, ${lit(SCHOOL)}, ${lit(ACADEMIC_YEAR)}, 1, 'Michaelmas', ${lit(TERM_START)}, ${lit(TERM_END)},`
      + ` '2027-01-12', ${enumLit("ACTIVE", "TermStatus")}, ${ts("2026-08-17 09:10:00")})`,
      `  (${lit(TERMS[1])}, ${lit(SCHOOL)}, ${lit(ACADEMIC_YEAR)}, 2, 'Lent', '2027-01-12', '2027-04-02',`
      + ` '2027-04-20', ${enumLit("PLANNED", "TermStatus")}, ${ts("2026-08-17 09:10:00")})`,
      `  (${lit(TERMS[2])}, ${lit(SCHOOL)}, ${lit(ACADEMIC_YEAR)}, 3, 'Whitsun', '2027-04-20', '2027-07-30',`
      + ` NULL, ${enumLit("PLANNED", "TermStatus")}, ${ts("2026-08-17 09:10:00")})`,
    ]),
    ``,
    insert(`"SchoolClass"`, ["id", "schoolId", "name", "level", "stream", "isActive", "createdAt"], CLASSES.map(
      (classId, index) =>
        `  (${lit(classId)}, ${lit(SCHOOL)}, 'Basic ${3 + index}', ${3 + index}, 'A', true, ${ts("2026-08-18 09:00:00")})`,
    )),
    ``,
    insert(`"Subject"`, ["id", "schoolId", "name", "code", "isActive", "createdAt"], [
      ["English Language", "ENG"],
      ["Mathematics", "MTH"],
      ["Integrated Science", "SCI"],
      ["Ghanaian Language (Akan)", "GHL"],
    ].map(([name, code], index) =>
      `  (${lit(SUBJECTS[index])}, ${lit(SCHOOL)}, ${lit(name)}, ${lit(code)}, true, ${ts("2026-08-18 09:00:00")})`,
    )),
    ``,
    `-- Staff --------------------------------------------------------------------`,
    ``,
    insert(`"User"`, [
      "id", "fullName", "email", "phoneE164", "passwordHash", "mustChangePassword", "status",
      "createdAt", "updatedAt",
    ], [
      [STAFF.head, "Mrs Eleanor Addo", "head", "+233201000001"],
      [STAFF.teacher, "Mr Jonas Cudjoe", "teacher", "+233201000002"],
      [STAFF.bursar, "Mrs Gifty Amoah", "bursar", "+233201000003"],
      [STAFF.platform, "Platform Administrator", "platform", "+233201000004"],
    ].map(([userId, fullName, localPart, phone], index) =>
      `  (${lit(userId)}, ${lit(fullName)}, ${lit(`${localPart}@${SCHOOL_SLUG}.test`)}, ${lit(phone)},`
      + ` ${lit(passwordHash)}, false, ${enumLit("ACTIVE", "UserStatus")},`
      + ` ${ts(`2026-08-1${7 - index} 08:00:00`)}, ${ts(`2026-08-1${7 - index} 08:00:00`)})`,
    )),
    ``,
    `-- The head of school holds both administrator roles, which is what the`,
    `-- registration flow produces for a school's first staff member.`,
    insert(`"SchoolMembership"`, ["id", "schoolId", "userId", "status", "joinedAt", "createdAt"], [
      [STAFF_MEMBERSHIPS.head, STAFF.head],
      [STAFF_MEMBERSHIPS.teacher, STAFF.teacher],
      [STAFF_MEMBERSHIPS.bursar, STAFF.bursar],
    ].map(([membershipId, userId], index) =>
      `  (${lit(membershipId)}, ${lit(SCHOOL)}, ${lit(userId)}, ${enumLit("ACTIVE", "MembershipStatus")},`
      + ` ${ts(`2026-08-18 10:0${index * 5}:00`)}, ${ts(`2026-08-18 10:0${index * 5}:00`)})`,
    )),
    ``,
    insert(`"SchoolMembershipRole"`, ["id", "schoolId", "membershipId", "role", "grantedAt"], [
      [id(81), STAFF_MEMBERSHIPS.head, "SCHOOL_ADMIN"],
      [id(82), STAFF_MEMBERSHIPS.head, "HEADTEACHER"],
      [id(83), STAFF_MEMBERSHIPS.teacher, "TEACHER"],
      [id(84), STAFF_MEMBERSHIPS.bursar, "BURSAR"],
    ].map(([roleId, membershipId, role]) =>
      `  (${lit(roleId)}, ${lit(SCHOOL)}, ${lit(membershipId)}, ${enumLit(role, "SchoolRole")}, ${ts("2026-08-18 10:00:00")})`,
    )),
    ``,
    `-- A global grant with no membership: sign-in then takes the Super Admin branch`,
    `-- and lands on the platform screens instead of a school workspace.`,
    insert(`"PlatformRoleAssignment"`, ["id", "userId", "role", "grantedAt"], [
      `  (${lit(id(85))}, ${lit(STAFF.platform)}, ${enumLit("SUPER_ADMIN", "PlatformRole")}, ${ts("2026-08-17 09:00:00")})`,
    ]),
    ``,
    `-- The plan this demo school is on, its entitlement, and the one payment recorded`,
    `-- against it. Six months at 850 cedis is 5,100, which is why the payment, the period`,
    `-- it covers and the subscription's notes all say the same thing.`,
    `--`,
    `-- An upsert on the code rather than a plain INSERT: replacing the workspace truncates`,
    `-- the school, which cascades to the subscription and the payment, but a plan belongs`,
    `-- to the platform rather than to a school, so the row a previous run wrote is still`,
    `-- sitting there. The subscription then finds its plan by code, because the row that`,
    `-- survives keeps the id it was first given and that id is not this script's to assume.`,
    `INSERT INTO "SubscriptionPlan" (`,
    `  "id", "code", "name", "description", "monthlyAmount", "pupilLimit", "staffSeatLimit",`,
    `  "trialDays", "sortOrder", "isActive", "createdById", "createdAt", "updatedAt"`,
    `) VALUES (`,
    `  ${lit(PLAN)}, 'STANDARD', 'Standard',`,
    `  'Everything a basic school runs on: pupils, attendance, marks, report cards, fees and messages.',`,
    `  850.00, 600, 10, 30, 1, true, ${lit(STAFF.platform)},`,
    `  ${ts("2026-08-17 09:10:00")}, ${ts("2026-08-17 09:10:00")}`,
    `)`,
    `ON CONFLICT ("code") DO UPDATE SET`,
    `  "name" = EXCLUDED."name",`,
    `  "description" = EXCLUDED."description",`,
    `  "monthlyAmount" = EXCLUDED."monthlyAmount",`,
    `  "pupilLimit" = EXCLUDED."pupilLimit",`,
    `  "staffSeatLimit" = EXCLUDED."staffSeatLimit",`,
    `  "trialDays" = EXCLUDED."trialDays",`,
    `  "sortOrder" = EXCLUDED."sortOrder",`,
    `  "isActive" = EXCLUDED."isActive",`,
    `  "updatedAt" = EXCLUDED."updatedAt";`,
    ``,
    `-- ACTIVE rather than TRIAL: the demo school has been running since September and has`,
    `-- paid, so the workspace shows the state a school is in most of the time. The grace`,
    `-- ends when the period does, which is what an operator writes when they have given no`,
    `-- extra time -- it cannot end earlier, and the CHECK keeps it that way.`,
    insert(`"SchoolSubscription"`, [
      "id", "schoolId", "planId", "status", "startedAt", "currentPeriodEndsAt", "graceEndsAt",
      "notes", "createdById", "createdAt", "updatedAt",
    ], [
      `  (${lit(SUBSCRIPTION)}, ${lit(SCHOOL)}, (SELECT "id" FROM "SubscriptionPlan" WHERE "code" = 'STANDARD')`,
      ` ${enumLit("ACTIVE", "SubscriptionStatus")}, '2026-09-01', '2027-03-01', '2027-03-01'`,
      ` 'Paid six months to 1 March 2027.', ${lit(STAFF.platform)}`,
      ` ${ts("2026-09-08 09:30:00")}, ${ts("2026-09-08 09:30:00")})`,
    ]),
    ``,
    `-- The first payment of the year, so the ledger's own sequence starts at 0001 and the`,
    `-- next one an operator records is SUB-2026-0002. Recorded, not paid: nothing moves`,
    `-- money here, and the row says what the platform received and when.`,
    insert(`"SubscriptionPayment"`, [
      "id", "subscriptionId", "schoolId", "number", "amount", "method", "reference",
      "coversFrom", "coversTo", "note", "recordedAt", "recordedById", "createdAt", "updatedAt",
    ], [
      `  (${lit(SUBSCRIPTION_PAYMENT)}, ${lit(SUBSCRIPTION)}, ${lit(SCHOOL)}, 'SUB-2026-0001', 5100.00`,
      ` ${enumLit("BANK_TRANSFER", "SubscriptionPaymentMethod")}, 'GTB/2026-090841'`,
      ` '2026-09-01', '2027-03-01', 'Six months to 1 March 2027, cleared on the 8th.'`,
      ` ${ts("2026-09-08 09:30:00")}, ${lit(STAFF.platform)}`,
      ` ${ts("2026-09-08 09:30:00")}, ${ts("2026-09-08 09:30:00")})`,
    ]),
    ``,
    insert(`"TeacherProfile"`, ["id", "schoolId", "membershipId", "staffNumber", "jobTitle", "createdAt"], [
      `  (${lit(TEACHER_PROFILE)}, ${lit(SCHOOL)}, ${lit(STAFF_MEMBERSHIPS.teacher)}, 'STAFF-002',`
      + ` 'Class Teacher, Basic 3 and Basic 4', ${ts("2026-08-18 10:05:00")})`,
    ]),
    ``,
    `-- Three assignments, so the teacher sees two subjects in Basic 3 and one in`,
    `-- Basic 4; the results workspace needs at least one row here to show anything.`,
    insert(`"ClassSubjectAssignment"`, [
      "id", "schoolId", "classId", "subjectId", "teacherProfileId", "academicYearId", "createdAt",
    ], [
      [ASSIGNMENTS[0], CLASSES[0], SUBJECTS[0]],
      [ASSIGNMENTS[1], CLASSES[0], SUBJECTS[1]],
      [ASSIGNMENTS[2], CLASSES[1], SUBJECTS[1]],
    ].map(([assignmentId, classId, subjectId]) =>
      `  (${lit(assignmentId)}, ${lit(SCHOOL)}, ${lit(classId)}, ${lit(subjectId)}, ${lit(TEACHER_PROFILE)},`
      + ` ${lit(ACADEMIC_YEAR)}, ${ts("2026-08-18 10:05:00")})`,
    )),
    ``,
    `-- Pupils -------------------------------------------------------------------`,
    ``,
    `-- Consent is all-or-nothing by CHECK constraint: the method, the collected date,`,
    `-- and the collecting staff member are set together, or not at all. Pupils 012`,
    `-- and 024 are the two still outstanding.`,
    insert(`"Student"`, [
      "id", "schoolId", "admissionNumber", "fullName", "dateOfBirth", "gender", "status", "consentMethod",
      "consentCollectedAt", "consentReference", "consentByMembershipId", "createdAt", "updatedAt",
    ], PUPILS.map((pupil) => {
      const consent = pupil.consent;
      return `  (${lit(pupilId(pupil.index))}, ${lit(SCHOOL)}, ${lit(pupil.admission)}, ${lit(pupil.name)},`
        + ` ${lit(pupil.dateOfBirth)}, ${enumLit(pupil.gender, "StudentGender")}, ${enumLit("ACTIVE", "StudentStatus")},`
        + ` ${consent ? enumLit(consent.method, "GuardianConsentMethod") : "NULL"},`
        + ` ${consent ? ts(`${consent.on} 09:30:00`) : "NULL"},`
        + ` ${lit(consent?.reference ?? null)}, ${consent ? lit(STAFF_MEMBERSHIPS.head) : "NULL"},`
        + ` ${ts("2026-09-04 08:00:00")}, ${ts("2026-09-04 08:00:00")})`;
    })),
    ``,
    insert(`"StudentEnrollment"`, [
      "id", "schoolId", "studentId", "classId", "academicYearId", "status", "startsOn", "endsOn",
      "isCurrent", "createdAt",
    ], PUPILS.map((pupil) =>
      `  (${lit(enrollmentId(pupil.index))}, ${lit(SCHOOL)}, ${lit(pupilId(pupil.index))},`
      + ` ${lit(CLASSES[pupil.classIndex - 1])}, ${lit(ACADEMIC_YEAR)}, ${enumLit("ACTIVE", "EnrollmentStatus")},`
      + ` ${lit(FIRST_SCHOOL_DAY)}, NULL, true, ${ts("2026-09-04 08:00:00")})`,
    )),
    ``,
    `-- Guardians ----------------------------------------------------------------`,
    ``,
    `-- Invited, with no password: there is no parent portal to sign in to yet, and a`,
    `-- hash with nowhere to use it would only invite guesses about the demo data.`,
    insert(`"User"`, ["id", "fullName", "phoneE164", "mustChangePassword", "status", "createdAt", "updatedAt"],
      CONTACTS.map((contact) =>
        `  (${lit(contact.userId)}, ${lit(contact.plan.name)}, ${lit(contact.phone)}, false,`
        + ` ${enumLit("ACTIVE", "UserStatus")}, ${ts("2026-09-05 08:00:00")}, ${ts("2026-09-05 08:00:00")})`,
      )),
    ``,
    insert(`"SchoolMembership"`, ["id", "schoolId", "userId", "status", "invitedAt", "joinedAt", "createdAt"],
      CONTACTS.map((contact) =>
        `  (${lit(contact.membershipId)}, ${lit(SCHOOL)}, ${lit(contact.userId)}, ${enumLit("INVITED", "MembershipStatus")},`
        + ` ${ts("2026-09-05 08:00:00")}, ${ts("2026-09-05 08:00:00")}, ${ts("2026-09-05 08:00:00")})`,
      )),
    ``,
    insert(`"SchoolMembershipRole"`, ["id", "schoolId", "membershipId", "role", "grantedAt"],
      CONTACTS.map((contact) =>
        `  (${lit(contact.roleId)}, ${lit(SCHOOL)}, ${lit(contact.membershipId)},`
        + ` ${enumLit("PARENT", "SchoolRole")}, ${ts("2026-09-05 08:00:00")})`,
      )),
    ``,
    insert(`"ParentProfile"`, ["id", "schoolId", "membershipId", "relationshipNotes", "createdAt"],
      CONTACTS.map((contact) =>
        `  (${lit(contact.profileId)}, ${lit(SCHOOL)}, ${lit(contact.membershipId)},`
        + ` ${lit(`${contact.plan.relationship} of ${contact.pupil.admission}`)}, ${ts("2026-09-05 08:00:00")})`,
      )),
    ``,
    `-- Exactly one primary contact per pupil, except pupil 022, whose two contacts`,
    `-- are both non-primary — the state the "no primary guardian" warning exists for.`,
    insert(`"StudentGuardian"`, ["id", "schoolId", "studentId", "parentProfileId", "relationship", "isPrimary"],
      CONTACTS.map((contact) =>
        `  (${lit(contact.linkId)}, ${lit(SCHOOL)}, ${lit(pupilId(contact.pupil.index))}, ${lit(contact.profileId)},`
        + ` ${lit(contact.plan.relationship)}, ${contact.plan.primary ? "true" : "false"})`,
      )),
    ``,
    `-- Fees ---------------------------------------------------------------------`,
    ``,
    insert(`"FeeStructure"`, ["id", "schoolId", "classId", "termId", "name", "isActive", "createdAt"],
      FEE_STRUCTURES.map((structureId, index) =>
        `  (${lit(structureId)}, ${lit(SCHOOL)}, ${lit(CLASSES[index])}, ${lit(TERMS[0])},`
        + ` ${lit(`Basic ${3 + index} Michaelmas 2026`)}, true, ${ts("2026-09-01 09:00:00")})`,
      )),
    ``,
    insert(`"FeeStructureItem"`, ["id", "schoolId", "feeStructureId", "name", "amount", "isOptional"],
      FEE_STRUCTURES.flatMap((structureId, classIndex) =>
        ([["Tuition", CLASS_FEES[(classIndex + 1) as ClassIndex].tuition],
          ["Examination levy", 180],
          ["PTSA levy", 180]] as Array<[string, number]>).map(([name, amount], itemIndex) =>
          `  (${lit(id(43 + classIndex * 3 + itemIndex))}, ${lit(SCHOOL)}, ${lit(structureId)}, ${lit(name)},`
          + ` ${lit(amount)}, false)`,
        ),
      )),
    ``,
    `-- One invoice per pupil for the term. totalAmount, discountAmount,`,
    `-- discountReason, amountPaid, and status are jointly constrained by CHECK`,
    `-- constraints, so all five are written here rather than by a follow-up update.`,
    insert(`"StudentInvoice"`, [
      "id", "schoolId", "studentId", "classId", "termId", "feeStructureId", "invoiceNumber", "totalAmount",
      "discountAmount", "discountReason", "amountPaid", "status", "dueDate", "createdAt", "updatedAt",
    ], INVOICES.map((invoice) =>
      `  (${lit(invoiceId(invoice.pupil.index))}, ${lit(SCHOOL)}, ${lit(pupilId(invoice.pupil.index))},`
      + ` ${lit(CLASSES[invoice.pupil.classIndex - 1])}, ${lit(TERMS[0])},`
      + ` ${lit(FEE_STRUCTURES[invoice.pupil.classIndex - 1])}, ${lit(invoice.number)}, ${lit(invoice.total)},`
      + ` ${lit(invoice.discount)}, ${lit(invoice.reason)}, ${lit(invoice.paid)},`
      + ` ${enumLit(invoice.status, "InvoiceStatus")}, '2026-10-09', ${ts("2026-09-07 09:00:00")},`
      + ` ${ts("2026-11-30 17:00:00")})`,
    )),
    ``,
    insert(`"InvoiceLineItem"`, ["id", "schoolId", "invoiceId", "name", "amount"],
      INVOICES.flatMap((invoice, index) => {
        const fees = CLASS_FEES[invoice.pupil.classIndex];
        return [
          `  (${lit(id(4000 + index * 2 + 1))}, ${lit(SCHOOL)}, ${lit(invoiceId(invoice.pupil.index))}, 'Tuition', ${lit(fees.tuition)})`,
          `  (${lit(id(4000 + index * 2 + 2))}, ${lit(SCHOOL)}, ${lit(invoiceId(invoice.pupil.index))}, 'Statutory levies', ${lit(fees.levies)})`,
        ];
      })),
    ``,
    `-- The reversed receipt keeps its allocation row: a reversal is an appended`,
    `-- correction, and the invoice's amountPaid excludes it.`,
    insert(`"FeePayment"`, [
      "id", "schoolId", "studentId", "amount", "method", "provider", "providerReference", "receiptNumber",
      "note", "paidAt", "recordedByMembershipId", "createdAt", "status", "reversedAt",
      "reversedByMembershipId", "reversalReason",
    ], RECEIPTS.map((receipt) =>
      `  (${lit(receipt.id)}, ${lit(SCHOOL)}, ${lit(pupilId(receipt.pupil.index))}, ${lit(receipt.amount)},`
      + ` ${enumLit(receipt.method, "FeePaymentMethod")}, 'school-office', ${lit(receipt.reference)},`
      + ` ${lit(receipt.number)}, ${lit(receipt.note)}, ${ts(receipt.paidAt)}, ${lit(STAFF_MEMBERSHIPS.bursar)},`
      + ` ${ts(receipt.paidAt)}, ${enumLit(receipt.reversed ? "REVERSED" : "RECORDED", "FeePaymentStatus")},`
      + ` ${receipt.reversed ? ts("2026-10-02 16:00:00") : "NULL"},`
      + ` ${receipt.reversed ? lit(STAFF_MEMBERSHIPS.head) : "NULL"},`
      + ` ${receipt.reversed ? lit("Amount was keyed against the wrong pupil; the office re-recorded it") : "NULL"})`,
    )),
    ``,
    insert(`"PaymentAllocation"`, ["id", "schoolId", "paymentId", "invoiceId", "amount", "createdAt"],
      RECEIPTS.map((receipt) =>
        `  (${lit(receipt.allocationId)}, ${lit(SCHOOL)}, ${lit(receipt.id)}, ${lit(invoiceId(receipt.pupil.index))},`
        + ` ${lit(receipt.amount)}, ${ts(receipt.paidAt)})`,
      )),
    ``,
    `-- Register -----------------------------------------------------------------`,
    ``,
    `-- ${attendanceRows} rows: Basic 3 covers ${MARKED_DAYS[1]} weekdays per pupil, Basic 4 only`,
    `-- ${MARKED_DAYS[2]}.`,
    attendanceStatement,
    ``,
    `-- Calendar -------------------------------------------------------------------`,
    ``,
    `-- ${CALENDAR.length} events across the three terms, plus one in the Christmas vacation that`,
    `-- belongs to no term at all. Seven whole-school holidays fall inside the running`,
    `-- Michaelmas term, which is the number the calendar screen reports as the days no`,
    `-- register is expected, and the excursion is the one event that belongs to a register`,
    `-- rather than to the school.`,
    insert(`"CalendarEvent"`, [
      "id", "schoolId", "title", "description", "category", "allDay",
      "startsAt", "endsAt", "classId", "createdAt",
    ], CALENDAR.map((event, index) => {
      // A whole day is stored at midnight with no clock time in it; a timed event stores
      // the hour it really starts, and no end at all when the school never said one. An
      // event with no start time is a whole day — that is the only way the seed says it.
      const allDay = !event.startTime;
      const startsAt = ts(`${event.startsOn} ${allDay ? "00:00:00" : event.startTime}`);
      const endsAt = event.endsOn
        ? ts(`${event.endsOn} ${allDay ? "00:00:00" : (event.endTime ?? "00:00:00")}`)
        : allDay || !event.endTime
          ? "NULL"
          : ts(`${event.startsOn} ${event.endTime}`);
      return `  (${lit(calendarEventId(index + 1))}, ${lit(SCHOOL)}, ${lit(event.title)}, ${lit(event.details)},`
        + ` ${enumLit(event.category, "CalendarCategory")}, ${allDay ? "true" : "false"},`
        + ` ${startsAt}, ${endsAt},`
        + ` ${event.classIndex ? lit(CLASSES[event.classIndex - 1]) : "NULL"}, ${ts(event.createdAt)})`;
    })),
    ``,
    `-- Self-check. The invoice CHECK constraints already tie status to amount, so`,
    `-- this only has to cover allocations, which no constraint does.`,
    `DO $assert$ BEGIN`,
    `  IF EXISTS (`,
    `    SELECT 1 FROM "StudentInvoice" AS "invoice"`,
    `    WHERE "invoice"."schoolId" = '${SCHOOL}'::uuid`,
    `      AND "invoice"."amountPaid" <> COALESCE((`,
    `        SELECT sum("alloc"."amount")`,
    `        FROM "PaymentAllocation" AS "alloc"`,
    `        JOIN "FeePayment" AS "pay" ON "pay"."id" = "alloc"."paymentId"`,
    `        WHERE "alloc"."invoiceId" = "invoice"."id"`,
    `          AND "pay"."status" = 'RECORDED'::"FeePaymentStatus"`,
    `      ), 0)`,
    `  ) THEN`,
    `    RAISE EXCEPTION 'an invoice amountPaid does not match its recorded allocations'`,
    `      USING HINT = 'Check REVERSED_PUPIL and PARTIAL_PUPILS in scripts/demo/generate-seed.ts.';`,
    `  END IF;`,
    `END $assert$;`,
    ``,
    `COMMIT;`,
    "",
  ].join("\n");

  const expected: DemoSeedExpectations = {
      schools: 1,
      users: 4 + CONTACTS.length,
      memberships: 3 + CONTACTS.length,
      membershipRoles: 4 + CONTACTS.length,
      parentProfiles: CONTACTS.length,
      students: PUPILS.length,
      enrollments: PUPILS.length,
      guardianLinks: CONTACTS.length,
      pupilsWithConsent: PUPILS.filter((pupil) => pupil.consent !== null).length,
      pupilsWithoutConsent: PUPILS.filter((pupil) => pupil.consent === null).length,
      pupilsWithoutPrimaryGuardian: PUPILS.filter((pupil) => !pupil.contacts.some((contact) => contact.primary)).length,
      attendanceRows,
      markedPupils: PUPILS.filter((pupil) => marked(pupil) > 0).length,
      absentDays: dayCount("ABSENT"),
      lateDays: dayCount("LATE"),
      excusedDays: dayCount("EXCUSED"),
      presentDays: attendanceRows - dayCount("ABSENT") - dayCount("LATE") - dayCount("EXCUSED"),
      invoices: INVOICES.length,
      paidInvoices: INVOICES.filter((invoice) => invoice.status === "PAID").length,
      partialInvoices: INVOICES.filter((invoice) => invoice.status === "PARTIAL").length,
      unpaidInvoices: INVOICES.filter((invoice) => invoice.status === "UNPAID").length,
      discountedInvoices: INVOICES.filter((invoice) => invoice.discount > 0).length,
      invoiceLineItems: INVOICES.length * 2,
      receipts: RECEIPTS.length,
      reversedReceipts: RECEIPTS.filter((receipt) => receipt.reversed).length,
      reversedReceiptNumber: RECEIPTS.find((receipt) => receipt.reversed)?.number ?? "",
      allocations: RECEIPTS.length,
      feeStructures: FEE_STRUCTURES.length,
      feeStructureItems: FEE_STRUCTURES.length * 3,
      teacherProfiles: 1,
      classSubjectAssignments: ASSIGNMENTS.length,
      terms: TERMS.length,
      classes: CLASSES.length,
      subjects: SUBJECTS.length,
      calendarEvents: CALENDAR.length,
      subscriptionPlans: 1,
      subscriptions: 1,
      subscriptionStatus: "ACTIVE",
      subscriptionPayments: 1,
      subscriptionCollected: "5100.00",
      billed: totals.billed.toFixed(2),
      waived: totals.waived.toFixed(2),
      collected: totals.collected.toFixed(2),
      outstanding: (totals.billed - totals.waived - totals.collected).toFixed(2),
  };
  return { sql, expected };
}

/** CLI entry point: `npm run demo:seed:sql [-- --hash <digest>] [-o <file>]`. */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string): string | null => {
    const index = args.indexOf(name);
    return index >= 0 && index + 1 < args.length ? (args[index + 1] ?? null) : null;
  };
  const passwordHash = flag("--hash") ?? process.env.DEMO_PASSWORD_HASH ?? "";
  const { sql, expected } = buildDemoSeed({ passwordHash });
  const outFile = flag("-o") ?? flag("--out");
  if (outFile) {
    await writeFile(outFile, sql, "utf8");
    process.stderr.write(`wrote ${outFile}\n`);
  } else {
    process.stdout.write(sql);
  }
  process.stderr.write(`expect: ${Object.entries(expected).map(([key, value]) => `${key}=${value}`).join(" ")}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
