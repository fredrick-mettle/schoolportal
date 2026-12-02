import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Brand } from "@/components/brand";

export const metadata = { title: "Privacy notice" };

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-[#f7f9fc] px-5 py-8 sm:px-8">
      <div className="mx-auto max-w-3xl">
        <Brand />
        <Link href="/" className="mt-8 inline-flex items-center gap-2 text-sm font-semibold text-blue-700"><ArrowLeft size={16} /> Back to SchoolDesk</Link>
        <article className="surface mt-5 p-6 sm:p-10">
          <p className="eyebrow">Privacy notice · implementation draft</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-navy-900">Protecting school and student information</h1>
          <p className="mt-4 text-sm leading-7 text-slate-600">SchoolDesk is being built to help schools manage sensitive student, family, and finance records. School information is designed to be separated by tenant, with access limited by role. The parent portal is not enabled; if introduced later, it should only show children linked to the verified parent account. Teacher access is scoped to assigned classes and subjects.</p>
          <h2 className="mt-7 text-lg font-bold text-navy-900">Information collected</h2>
          <p className="mt-2 text-sm leading-7 text-slate-600">School registration collects a school name, administrator name, email address, Ghana phone number and password. An authorised school administrator or headteacher may also enter school contact details and create teacher accounts using a staff member’s name, email, Ghana phone number, staff number, job title and an initial password. Passwords are hashed, new teacher accounts must change the initial password at first sign-in, and SchoolDesk does not send credentials. Schools must provide their staff notice and share initial credentials securely. The student directory stores student names, admission numbers, optional dates of birth and gender, class/year enrollment, plus linked guardian names, Ghana phone numbers, optional email addresses and relationship details. The attendance module stores a student’s class/date attendance status (present, absent, late, or excused) and optional short notes. The assessment module stores raw student marks with the assessment title, date, class, subject, term, and maximum score; authorized staff can export the marks for an assessment to CSV, with the export recorded in the audit log. School Admins and Headteachers can define grade bands for an academic year; the system derives a grade for each individual mark and a draft equal-weight term average from percentages and those thresholds. A missing mark for an assessment on whose date the student was enrolled makes the preview incomplete. These previews are not stored as final results or published. The finance module stores class/term fee structures, invoice totals and line items, amounts paid and outstanding, receipt numbers, payment methods, and any transaction references or internal notes entered by the school. Before entering child or finance information, schools must confirm their lawful authority, provide applicable notices, and obtain any required consent. SchoolDesk does not yet record guardian consent.</p>
          <h2 className="mt-7 text-lg font-bold text-navy-900">Security and integrations</h2>
          <p className="mt-2 text-sm leading-7 text-slate-600">Passwords are stored as hashes, and teacher accounts created by a school must change the administrator-set initial password before accessing the workspace. Access controls, tenant isolation, and audit history are implemented. Attendance and assessment-mark access is limited to school leadership and teachers assigned to the relevant class or class/subject; assessment CSV exports and draft term-result previews use the same class/subject restrictions; CSV exports are audit-logged. Grade bands can be configured only by school leadership; derived assessment and term-preview grades use those school-defined thresholds. Financial records are limited to school leadership and bursars. The finance workspace only records payments reported by authorised school staff; it does not process or verify bank or mobile-money transactions and does not send payment receipts. SMS/WhatsApp messaging, parent access, and private student-file storage are not enabled.</p>
          <h2 className="mt-7 text-lg font-bold text-navy-900">This is a draft</h2>
          <p className="mt-2 text-sm leading-7 text-slate-600">This notice is an implementation draft, not legal advice or a final compliance policy. Before production use, the platform owner and each school should review and publish a complete privacy policy, retention schedule, contact process and applicable Ghana data-protection disclosures.</p>
        </article>
      </div>
    </main>
  );
}
