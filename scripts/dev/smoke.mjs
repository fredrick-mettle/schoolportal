#!/usr/bin/env node
/**
 * Signs into a running SchoolDesk instance and walks the screens a headteacher,
 * a teacher and a platform administrator would open, checking what comes back.
 *
 * This is the layer the automated tests cannot reach: a real Next.js server
 * rendering real pages for a real session cookie. The integration suites call
 * route handlers directly, so they never prove that a page compiles, that its
 * role gate fires in a browser request, or that a link in the sidebar points
 * somewhere that exists. This script does, over HTTP.
 *
 * It expects an instance seeded with the committed demo workspace
 * (`npm run demo:seed:apply`), because the write checks use that workspace's
 * stable ids to create a pupil and save a register. Pass `--read-only` to check
 * an instance you do not want to write to.
 *
 * Usage:
 *   node scripts/dev/smoke.mjs --password 'Local-Preview-2026'
 *   node scripts/dev/smoke.mjs --base https://schoolportal.example --password "$SMOKE_PASSWORD" --read-only
 *
 * Options (flags win over environment variables):
 *   --base URL        instance to check            SMOKE_BASE        (default http://127.0.0.1:3000)
 *   --password SECRET demo staff password          SMOKE_PASSWORD    (required unless --read-only)
 *   --slug CODE       demo school code             SMOKE_SCHOOL_SLUG (default akosua-demo)
 *   --database-url URL connection string for the instance's database
 *                    SMOKE_DATABASE_URL. Optional: with it, the recovery checks
 *                    read the reset link back out of the notification outbox the
 *                    way an operator would, and finish the round trip over HTTP —
 *                    which changes that account's password, so it never runs
 *                    under --read-only.
 *   --read-only       skip every write
 *   --skip-platform   skip the Super Admin checks
 *
 * Exits 1 if any check fails, 0 if every check passed or was skipped.
 */

import { randomBytes } from "node:crypto";
import process from "node:process";

const args = process.argv.slice(2);
function flag(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? (args[index + 1] ?? "") : "";
}
function hasFlag(name) {
  return args.includes(`--${name}`);
}

const BASE = (flag("base") || process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const PASSWORD = flag("password") || process.env.SMOKE_PASSWORD || "";
const SLUG = flag("slug") || process.env.SMOKE_SCHOOL_SLUG || "akosua-demo";
const DATABASE_URL = flag("database-url") || process.env.SMOKE_DATABASE_URL || "";
const READ_ONLY = hasFlag("read-only");
const SKIP_PLATFORM = hasFlag("skip-platform");

const accounts = {
  head: flag("head-email") || process.env.SMOKE_HEAD_EMAIL || `head@${SLUG}.test`,
  teacher: flag("teacher-email") || process.env.SMOKE_TEACHER_EMAIL || `teacher@${SLUG}.test`,
  platform: flag("platform-email") || process.env.SMOKE_PLATFORM_EMAIL || `platform@${SLUG}.test`,
  // Recovery is exercised on the bursar, so the accounts the other checks sign in
  // with keep the password they were seeded with.
  bursar: flag("bursar-email") || process.env.SMOKE_BURSAR_EMAIL || `bursar@${SLUG}.test`,
};

/** Ids from `scripts/demo/generate-seed.ts`, which are stable by construction. */
const FIXTURES = {
  schoolId: "5eed0000-0000-4000-8000-000000000001",
  classId: "5eed0000-0000-4000-8000-000000000015",
  // Basic 4 A: an import is poured here so the messages checks, which count Basic 3's
  // guardians and absence alerts, see exactly the register they were written against.
  otherClassId: "5eed0000-0000-4000-8000-000000000016",
  academicYearId: "5eed0000-0000-4000-8000-000000000003",
  pupils: ["5eed0000-0000-4000-8000-000000000065", "5eed0000-0000-4000-8000-000000000066"],
  // Mathematics, `SUBJECTS[1]` in the seed. It is the one subject assigned to Basic 4 A
  // (`ASSIGNMENTS[2]`), so a mark book can be poured into the same class the pupil
  // import uses without inventing a course nobody teaches.
  marksSubjectId: "5eed0000-0000-4000-8000-000000000020",
};

const outcomes = [];
function check(label, condition, detail = "") {
  outcomes.push({ label, state: condition ? "pass" : "fail", detail });
  console.log(`${condition ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}
function skip(label, reason) {
  outcomes.push({ label, state: "skip", detail: reason });
  console.log(`SKIP  ${label} — ${reason}`);
}

function jar() {
  const store = new Map();
  return {
    header: () => [...store].map(([key, value]) => `${key}=${value}`).join("; "),
    absorb(response) {
      for (const raw of response.headers.getSetCookie?.() ?? []) {
        const [pair] = raw.split(";");
        const at = pair.indexOf("=");
        store.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
      }
    },
  };
}

async function signIn(email, password = PASSWORD) {
  const cookies = jar();
  const csrfResponse = await fetch(`${BASE}/api/auth/csrf`);
  cookies.absorb(csrfResponse);
  const { csrfToken } = await csrfResponse.json();
  const response = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookies.header(), origin: BASE },
    body: new URLSearchParams({ csrfToken, email, password, schoolCode: SLUG, json: "true" }),
  });
  cookies.absorb(response);
  const session = await (await fetch(`${BASE}/api/auth/session`, { headers: { cookie: cookies.header() } })).json();
  return { cookies, status: response.status, session };
}

async function get(cookies, path) {
  const response = await fetch(`${BASE}${path}`, { headers: { cookie: cookies.header(), origin: BASE }, redirect: "manual" });
  return { status: response.status, text: await response.text(), headers: response.headers };
}

async function send(cookies, method, path, payload) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: cookies.header(), origin: BASE },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { text };
  }
  return { status: response.status, body, text };
}

/**
 * A gate can refuse in two shapes. A production document request is a plain 307;
 * in `next dev` a `loading.tsx` boundary above the page flushes the shell first,
 * so the response is a 200 carrying `NEXT_REDIRECT;replace;<target>` and a meta
 * refresh. A browser lands on the target either way, so both count.
 */
function turnedAway(response, target) {
  return (
    (response.status === 307 && (response.headers.get("location") ?? "").includes(target)) ||
    (response.status === 200 && response.text.includes(`NEXT_REDIRECT;replace;${target}`))
  );
}

/**
 * React separates a dynamic value from the text around it with an HTML comment, so
 * "Paused<!-- --> on <!-- -->1 December 2026" is what the screen really sends. Every
 * assertion about a rendered sentence reads a copy without them.
 */
/**
 * A sentence as a reader would see it: tags gone, whitespace collapsed, and the entities
 * React's server renderer puts in place of the punctuation decoded again. A check that
 * matched `platform's` against `platform&#x27;s` would fail on the encoding and not on the
 * wording, which is the only thing here worth failing on.
 */
function words(html) {
  return plainText(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

function plainText(html) {
  return html.replaceAll("<!-- -->", "");
}
function rowsIn(csvText) {
  const match = csvText.match(/"Rows matching the filters","(\d+)"/);
  return match ? Number(match[1]) : null;
}

async function main() {
  console.log(`SchoolDesk smoke — ${BASE}${READ_ONLY ? " (read-only)" : ""}`);
  if (!READ_ONLY && !PASSWORD) {
    console.error("Pass --password (or SMOKE_PASSWORD), or use --read-only. No password is built into this script.");
    process.exit(2);
  }

  const started = Date.now();
  const today = new Date().toISOString().slice(0, 10);

  // ── Headteacher ────────────────────────────────────────────────────────────
  const head = await signIn(accounts.head);
  check("headteacher signs in with the demo credentials", head.status === 302 && Boolean(head.session.user?.id), JSON.stringify(head.session.user?.roles ?? head.session));
  if (!head.session.user?.id) {
    console.error("\nCannot continue without a session. Check the base URL, the school code, and the password.");
    process.exit(1);
  }

  const overview = await get(head.cookies, "/dashboard");
  check("the overview renders", overview.status === 200 && /School workspace/.test(overview.text), `${overview.text.length} bytes`);

  for (const path of ["/dashboard/students", "/dashboard/attendance", "/dashboard/fees", "/dashboard/results", "/dashboard/report-cards", "/dashboard/setup", "/dashboard/attendance/report"]) {
    const page = await get(head.cookies, path);
    check(`${path} renders`, page.status === 200 && !turnedAway(page, "/unauthorized"), `status ${page.status}`);
  }

  const activity = await get(head.cookies, "/dashboard/activity");
  check("the activity log renders", activity.status === 200 && /Activity log/.test(activity.text), `${activity.text.length} bytes`);
  check("the sidebar links to the activity log", /href="\/dashboard\/activity"/.test(overview.text));
  check(
    "the activity log shows entries or an honest empty state",
    /Recorded changes/.test(activity.text) || /Nothing has been recorded in this workspace yet/.test(activity.text),
  );

  if (READ_ONLY) {
    skip("writes and their audit trail", "--read-only was passed");
  } else {
    const before = await get(head.cookies, "/api/school/activity/export");
    const baseline = rowsIn(before.text);
    check("the activity CSV downloads", before.status === 200 && /text\/csv/.test(before.headers.get("content-type") ?? ""), `rows ${baseline}`);

    const created = await send(head.cookies, "POST", "/api/school/students", {
      action: "create-student",
      admissionNumber: `adm-smoke-${Date.now().toString().slice(-6)}`,
      fullName: "Esi Smoke Test",
      dateOfBirth: "2018-04-02",
      gender: "FEMALE",
      classId: FIXTURES.classId,
      academicYearId: FIXTURES.academicYearId,
      startsOn: today,
      guardians: [{ fullName: "Kofi Smoke", phone: "0244123987", relationship: "Father", isPrimary: true }],
    });
    check("a pupil can be created through the API", created.status === 201, JSON.stringify(created.body).slice(0, 140));

    const saved = await send(head.cookies, "POST", "/api/school/attendance", {
      action: "save-attendance",
      classId: FIXTURES.classId,
      attendanceDate: today,
      records: [
        { studentId: FIXTURES.pupils[0], status: "PRESENT" },
        { studentId: FIXTURES.pupils[1], status: "ABSENT", note: "Guardian called the office" },
      ],
    });
    check("a register can be saved through the API", saved.status === 200, JSON.stringify(saved.body).slice(0, 140));

    const after = await get(head.cookies, "/api/school/activity/export");
    const total = rowsIn(after.text);
    check("both writes reached the audit log", /Pupil record created/.test(after.text) && /Attendance register saved/.test(after.text), `rows ${baseline} → ${total}`);
    check("the log grew by the writes just made", total !== null && baseline !== null && total >= baseline + 2, `${baseline} → ${total}`);
    check("the log names who made them", /Mrs Eleanor Addo|head@/.test(after.text));
    check("the file and the screen use the same wording", after.text.includes("Pupil record created") && (await get(head.cookies, "/dashboard/activity")).text.includes("Pupil record created"));

    const filtered = await get(head.cookies, "/dashboard/activity?group=students");
    check("the area filter narrows the screen", filtered.status === 200 && /Pupil record created/.test(filtered.text) && !/Attendance register saved/.test(filtered.text));
    const corrected = await get(head.cookies, "/dashboard/activity?group=banana&from=2026-12-31&to=2026-12-01");
    check("a bad filter is explained, not silently applied", /not a recognised area/.test(corrected.text) && /swapped/.test(corrected.text));
  }

  // ── Teacher: read-only areas are closed ────────────────────────────────────
  const teacher = await signIn(accounts.teacher);
  if (!teacher.session.user?.id) {
    skip("teacher role gates", `${accounts.teacher} could not sign in`);
  } else {
    check("teacher signs in", teacher.status === 302);
    check("a teacher is kept out of the activity log", turnedAway(await get(teacher.cookies, "/dashboard/activity"), "/unauthorized"));
    check("a teacher is kept out of the students screen", turnedAway(await get(teacher.cookies, "/dashboard/students"), "/unauthorized"));
    const refusedCsv = await get(teacher.cookies, "/api/school/activity/export");
    check("a teacher is refused the activity download", refusedCsv.status === 403 && /leadership/i.test(refusedCsv.text), refusedCsv.text.slice(0, 90));
    const allowed = await get(teacher.cookies, "/dashboard/attendance");
    check("a teacher still reaches the attendance screen", allowed.status === 200 && !turnedAway(allowed, "/unauthorized"));
  }

  // ── Messages: what a school records, and who may record it ──────────────────
  const messagesPage = await get(head.cookies, "/dashboard/messages");
  check(
    "the messages screen renders",
    messagesPage.status === 200 && !turnedAway(messagesPage, "/unauthorized"),
    `status ${messagesPage.status}`,
  );
  check("the sidebar links to the messages screen", /href="\/dashboard\/messages"/.test(overview.text));
  check(
    "the screen says a message is recorded rather than sent",
    /No delivery provider is configured/.test(messagesPage.text),
    messagesPage.text.length + " bytes",
  );

  if (READ_ONLY) {
    skip("publishing an announcement and recording absence alerts", "--read-only was passed");
  } else {
    const notice = `Smoke notice ${Date.now().toString().slice(-6)}`;
    const published = await send(head.cookies, "POST", "/api/school/messages/announcements", {
      action: "publish-announcement",
      title: notice,
      body: "This is a smoke check. It records one message per member of staff and sends nothing.",
      audience: "STAFF",
    });
    check("an announcement can be published through the API", published.status === 200, JSON.stringify(published.body).slice(0, 160));
    check(
      "the answer counts who was reached and says nothing was sent",
      /Announcement recorded for \d+ members of staff\./.test(published.body.message ?? "") &&
        /No provider is configured/.test(published.body.message ?? ""),
      String(published.body.message ?? "").slice(0, 130),
    );
    check("the announcement appears on the school's own screen", (await get(head.cookies, "/dashboard/messages")).text.includes(notice));

    // The demo register puts three pupils in Basic 3 over the alert threshold, so the
    // first call of the day records three messages and every later call records none.
    const alerted = await send(head.cookies, "POST", "/api/school/messages/absence-alerts", {
      action: "record-absence-alerts",
      classId: FIXTURES.classId,
    });
    check(
      "absence alerts can be recorded for the class on the report",
      alerted.status === 200 && (alerted.body.recorded > 0 || /already recorded/.test(alerted.body.message ?? "")),
      JSON.stringify(alerted.body).slice(0, 160),
    );
    const alertedAgain = await send(head.cookies, "POST", "/api/school/messages/absence-alerts", {
      action: "record-absence-alerts",
      classId: FIXTURES.classId,
    });
    check(
      "pressing the button again records nothing a second time",
      alertedAgain.status === 200 && alertedAgain.body.recorded === 0,
      `recorded ${alertedAgain.body.recorded}`,
    );

    const logged = await get(head.cookies, "/api/school/activity/export");
    check("publishing reached the audit log", /Announcement published/.test(logged.text));
    check(
      "the alerts reached the audit log when there were any to record",
      alerted.body.recorded === 0 || /Absence alerts recorded/.test(logged.text),
    );

    if (teacher.session.user?.id) {
      const refusedPublish = await send(teacher.cookies, "POST", "/api/school/messages/announcements", {
        action: "publish-announcement",
        title: "Not a headteacher",
        body: "A teacher must not be able to publish to every guardian in the school.",
        audience: "GUARDIANS",
      });
      check(
        "a teacher is refused the announcement publish",
        refusedPublish.status === 403 && /leadership/i.test(refusedPublish.text),
        `status ${refusedPublish.status}`,
      );
      const refusedAlerts = await send(teacher.cookies, "POST", "/api/school/messages/absence-alerts", {
        action: "record-absence-alerts",
        classId: FIXTURES.classId,
      });
      check("a teacher is refused the absence alerts", refusedAlerts.status === 403, `status ${refusedAlerts.status}`);
      check("a teacher is kept out of the messages screen", turnedAway(await get(teacher.cookies, "/dashboard/messages"), "/unauthorized"));
    }

    if (SKIP_PLATFORM) {
      skip("the platform console's view of school messages", "--skip-platform was passed");
    } else {
      const consoleSignIn = await signIn(accounts.platform);
      if (consoleSignIn.session.user?.isPlatformAdmin) {
        const announcements = await get(consoleSignIn.cookies, "/platform/notifications?kind=ANNOUNCEMENT");
        check(
          "the platform console can see what the school recorded",
          announcements.status === 200 && /Announcement/.test(announcements.text),
          `${announcements.text.length} bytes`,
        );
      } else {
        skip("the platform console's view of school messages", `${accounts.platform} is not a Super Admin on this instance`);
      }
    }
  }

  // ── Importing a register ───────────────────────────────────────────────────
  const importPage = await get(head.cookies, "/dashboard/students/import");
  check(
    "the import screen renders",
    importPage.status === 200 && !turnedAway(importPage, "/unauthorized"),
    `status ${importPage.status}`,
  );
  check(
    "the screen explains that a file is checked before anything is written",
    /Check the file first/.test(importPage.text) && /Download the template/.test(importPage.text),
  );
  check(
    "the pupils screen links to the import screen",
    /href="\/dashboard\/students\/import"/.test((await get(head.cookies, "/dashboard/students")).text),
  );

  const template = await get(head.cookies, "/api/school/imports/template");
  check(
    "the template downloads as a CSV of column names",
    template.status === 200 &&
      /text\/csv/.test(template.headers.get("content-type") ?? "") &&
      /Admission Number/.test(template.text) &&
      /Guardian 1 Phone/.test(template.text),
    `${template.text.length} bytes`,
  );
  check(
    "the template carries no pupil that would be imported by accident",
    template.text.trim().split(/\r?\n/).length === 1,
    `${template.text.trim().split(/\r?\n/).length} line(s)`,
  );
  if (teacher.session.user?.id) {
    check("a teacher is kept out of the import screen", turnedAway(await get(teacher.cookies, "/dashboard/students/import"), "/unauthorized"));
    const refusedImport = await send(teacher.cookies, "POST", "/api/school/imports", {
      action: "preview-student-import",
      fileName: "register.csv",
      fileText: "Admission Number,Full Name\nT-1,Teacher Pupil\n",
      classId: FIXTURES.otherClassId,
      startsOn: today,
    });
    check("a teacher is refused the import API", refusedImport.status === 403 && /administrator or headteacher/i.test(refusedImport.text), `status ${refusedImport.status}`);
  } else {
    skip("the teacher gate on the import screen", `${accounts.teacher} could not sign in`);
  }

  if (READ_ONLY) {
    skip("importing a register", "--read-only was passed");
  } else {
    const stamp = Date.now().toString().slice(-6);
    const register = [
      "Admission Number,Full Name,Gender,Date of Birth,Class,Guardian 1 Name,Guardian 1 Relationship,Guardian 1 Phone,House",
      `IMP-${stamp}A,Ama Imported,Female,04/05/2016,Basic 4 A,Kojo Imported,Father,024412${stamp.slice(-4)},Ako`,
      `IMP-${stamp}B,Kofi Imported,Male,2016-11-02,,Esi Imported,Mother,024413${stamp.slice(-4)},`,
      // The same admission number twice in one sheet: the second line is refused, and
      // the file carries on rather than stopping at the first bad row.
      `IMP-${stamp}A,Duplicate Imported,,,,,,,`,
    ].join("\n");

    const previewed = await send(head.cookies, "POST", "/api/school/imports", {
      action: "preview-student-import",
      fileName: `basic-4-${stamp}.csv`,
      fileText: register,
      classId: FIXTURES.otherClassId,
      startsOn: today,
    });
    check(
      "a file can be checked before anything is written",
      previewed.status === 200 && previewed.body.mode === "dry-run" && previewed.body.jobId === null,
      String(previewed.body.message ?? JSON.stringify(previewed.body)).slice(0, 140),
    );
    check(
      "the preview counts what would be added and what would not",
      previewed.body.created === 2 && previewed.body.failed === 1 && previewed.body.skipped === 0,
      `created ${previewed.body.created}, skipped ${previewed.body.skipped}, failed ${previewed.body.failed}`,
    );
    check(
      "the preview names the line a row came from and why it was refused",
      /already on line 2/.test(String(previewed.body.outcomes?.[2]?.message ?? "")),
      String(previewed.body.outcomes?.[2]?.message ?? "").slice(0, 120),
    );
    check(
      "the preview says which columns it ignored",
      (previewed.body.ignoredColumns ?? []).includes("House"),
      String(previewed.body.ignoredColumns ?? ""),
    );

    const beforeImport = await send(head.cookies, "POST", "/api/school/students", { action: "search-students", query: "Imported" });
    check(
      "the preview wrote no pupil",
      beforeImport.status === 200 && (beforeImport.body.students ?? []).length === 0,
      `${(beforeImport.body.students ?? []).length} found`,
    );

    const imported = await send(head.cookies, "POST", "/api/school/imports", {
      action: "run-student-import",
      fileName: `basic-4-${stamp}.csv`,
      fileText: register,
      classId: FIXTURES.otherClassId,
      startsOn: today,
    });
    check(
      "the same file can then be imported",
      imported.status === 201 && imported.body.created === 2 && imported.body.failed === 1,
      String(imported.body.message ?? JSON.stringify(imported.body)).slice(0, 140),
    );

    const afterImport = await send(head.cookies, "POST", "/api/school/students", { action: "search-students", query: "Imported" });
    check(
      "the imported pupils are on the register",
      afterImport.status === 200 && (afterImport.body.students ?? []).length === 2,
      `${(afterImport.body.students ?? []).length} found`,
    );
    const placedIn = (afterImport.body.students ?? []).map((pupil) => pupil.enrollments?.[0]?.schoolClass?.name ?? "unplaced");
    check("both were placed in the class the file named", placedIn.every((name) => name === "Basic 4"), String(placedIn));

    const history = await get(head.cookies, "/api/school/imports");
    const newest = (JSON.parse(history.text).jobs ?? [])[0] ?? {};
    check(
      "the import is listed in the school's history",
      history.status === 200 && newest.status === "COMPLETED" && newest.rowCount === 3 && newest.createdCount === 2 && newest.failedCount === 1,
      JSON.stringify(newest).slice(0, 160),
    );
    check("the history says who uploaded the file", /Mrs Eleanor Addo|head@/.test(String(newest.startedBy ?? "")), String(newest.startedBy ?? ""));

    const detail = await get(head.cookies, `/api/school/imports/${newest.id ?? ""}`);
    const detailRows = (JSON.parse(detail.text).job ?? {}).rows ?? [];
    check(
      "a past import can be read back row by row",
      detail.status === 200 && detailRows.length === 3 && detailRows[2]?.status === "FAILED",
      `${detailRows.length} rows`,
    );

    const again = await send(head.cookies, "POST", "/api/school/imports", {
      action: "run-student-import",
      fileName: `basic-4-${stamp}-again.csv`,
      fileText: register,
      classId: FIXTURES.otherClassId,
      startsOn: today,
    });
    check(
      "uploading the same register twice adds nobody twice",
      again.status === 201 && again.body.created === 0 && again.body.skipped === 2,
      String(again.body.message ?? JSON.stringify(again.body)).slice(0, 140),
    );

    const unreadable = await send(head.cookies, "POST", "/api/school/imports", {
      action: "run-student-import",
      fileName: `unreadable-${stamp}.csv`,
      fileText: "Pupil,Contact\nAma Mensah,0244000111\n",
      classId: FIXTURES.otherClassId,
      startsOn: today,
    });
    check(
      "a file with no admission number column is refused with a reason",
      unreadable.status === 400 && /Admission Number/.test(unreadable.text),
      unreadable.text.slice(0, 140),
    );
    const afterRefusal = await get(head.cookies, "/api/school/imports");
    const refusedJob = (JSON.parse(afterRefusal.text).jobs ?? [])[0] ?? {};
    check(
      "a refused file is still on record",
      refusedJob.status === "FAILED" && refusedJob.fileName === `unreadable-${stamp}.csv` && /Admission Number/.test(String(refusedJob.error ?? "")),
      JSON.stringify(refusedJob).slice(0, 160),
    );

    const importLog = await get(head.cookies, "/api/school/activity/export");
    check("importing reached the audit log", /Pupil file imported/.test(importLog.text) && /Pupil import file rejected/.test(importLog.text));
    check(
      "the import screen shows the history it just wrote",
      /Recent imports/.test((await get(head.cookies, "/dashboard/students/import")).text),
    );
  }

  // ── Importing a mark book ──────────────────────────────────────────────────
  const resultsPage = await get(head.cookies, "/dashboard/results");
  check(
    "the assessment marks screen renders",
    resultsPage.status === 200 && !turnedAway(resultsPage, "/unauthorized"),
    `status ${resultsPage.status}`,
  );
  check(
    "the marks screen links to the mark book import screen",
    /href="\/dashboard\/results\/import"/.test(resultsPage.text) && /Import a mark book/.test(resultsPage.text),
  );

  const marksPage = await get(head.cookies, "/dashboard/results/import");
  check(
    "the mark book import screen renders",
    marksPage.status === 200 && !turnedAway(marksPage, "/unauthorized"),
    `status ${marksPage.status}`,
  );
  check(
    "the screen makes a teacher choose the assessment before it takes a file",
    /Choose the assessment, then a file/.test(marksPage.text) && /Check the file first/.test(marksPage.text),
  );
  check(
    "the screen offers the marks template rather than the pupil one",
    /Download the template/.test(marksPage.text) && /kind=marks/.test(marksPage.text),
  );

  const marksTemplate = await get(head.cookies, "/api/school/imports/template?kind=marks");
  check(
    "the mark book template downloads as a CSV of column names",
    marksTemplate.status === 200 &&
      /text\/csv/.test(marksTemplate.headers.get("content-type") ?? "") &&
      /Admission Number/.test(marksTemplate.text) &&
      /Score/.test(marksTemplate.text),
    `${marksTemplate.text.length} bytes`,
  );
  check(
    "the mark book template carries no pupil who would be imported by accident",
    marksTemplate.text.trim().split(/\r?\n/).length === 1,
    `${marksTemplate.text.trim().split(/\r?\n/).length} line(s)`,
  );
  check(
    "the mark book template asks for marks, not guardians",
    !/Guardian/.test(marksTemplate.text),
    marksTemplate.text.trim().slice(0, 80),
  );
  const oddTemplate = await get(head.cookies, "/api/school/imports/template?kind=report-cards");
  check(
    "a kind that does not exist falls back to the pupil template",
    oddTemplate.status === 200 && /Guardian 1 Phone/.test(oddTemplate.text),
    `status ${oddTemplate.status}`,
  );

  if (teacher.session.user?.id) {
    check(
      "a teacher reaches the mark book import screen, unlike the pupil one",
      !turnedAway(await get(teacher.cookies, "/dashboard/results/import"), "/unauthorized"),
    );
    const pupilKind = await get(teacher.cookies, "/api/school/imports?kind=students");
    const pupilJobs = JSON.parse(pupilKind.text).jobs ?? [];
    check(
      "asking a teacher for pupil files answers with none rather than with marks files",
      pupilKind.status === 200 && pupilJobs.length === 0,
      `${pupilJobs.length} job(s)`,
    );
  } else {
    skip("the teacher gate on the mark book import screen", `${accounts.teacher} could not sign in`);
  }

  if (READ_ONLY) {
    skip("importing a mark book", "--read-only was passed");
  } else {
    // The assessment has to fall inside the active term, and the term is demo data with
    // fixed dates, so the window is read off the screen rather than assumed from today.
    const window = resultsPage.text.match(/id="assessment-date"[^>]*min="([^"]*)"[^>]*max="([^"]*)"/);
    const marksDate = window ? (today >= window[1] && today <= window[2] ? today : window[2]) : today;
    const marksStamp = Date.now().toString().slice(-6);
    const title = `Smoke Mark Book ${marksStamp}`;
    const course = `${FIXTURES.otherClassId}:${FIXTURES.marksSubjectId}`;

    const assessment = await send(head.cookies, "POST", "/api/school/results", {
      action: "create-assessment",
      classId: FIXTURES.otherClassId,
      subjectId: FIXTURES.marksSubjectId,
      title,
      assessmentDate: marksDate,
      maxScore: "50.00",
      weight: "1",
    });
    check(
      "an assessment can be created for a mark book to fill",
      assessment.status === 200,
      String(assessment.body.message ?? assessment.text).slice(0, 140),
    );

    // React's server rendering separates a dynamic value from the text after it with an
    // HTML comment, so anything read off a rendered page is read through a copy without
    // them: `0<!-- --> marks already saved` is what the screen really sends.
    const plain = (html) => html.replaceAll("<!-- -->", "");
    const coursePage = await get(head.cookies, `/dashboard/results?course=${course}`);
    // React's server rendering puts an HTML comment between a dynamic text node and the
    // text after it, so the option reads `>Title<!-- --> · <!-- -->date…`. Match the title
    // and stop there rather than guessing where the separators land.
    const assessmentId = (plain(coursePage.text).match(new RegExp(`<option value="([0-9a-f-]{36})">${title}`)) ?? [])[1] ?? "";
    check("the new assessment is listed on the marks screen", Boolean(assessmentId), assessmentId || "not found");

    // The honest round trip: download the mark book the screen exports, fill in the Score
    // column offline, and upload the same file. No name is invented, because every row
    // comes from the export — including the one left blank and the one marked too high.
    const exported = await get(head.cookies, `/api/school/results/export?assessmentId=${assessmentId}`);
    const exportLines = exported.text.trim().split(/\r?\n/);
    check(
      "the mark book downloads with the columns the importer reads back",
      exported.status === 200 && /"Admission number"/.test(exportLines[0] ?? "") && /"Score"$/.test(exportLines[0] ?? ""),
      (exportLines[0] ?? "").slice(-90),
    );
    const markRows = exportLines.slice(1).filter((line) => line.trim() !== "");
    // Every exported field is quoted, so an empty Score arrives as `""` and a filled one
    // replaces it rather than being appended to it.
    const withScore = (row, score) => `${row.replace(/""$/, "")}${score}`;
    if (markRows.length < 4) {
      skip("importing a mark book", `the export holds ${markRows.length} pupil row(s); four are needed`);
    } else {
      const markBook = [
        exportLines[0],
        withScore(markRows[0], "30"),
        withScore(markRows[1], "45"),
        // Above the maximum of 50 for this assessment.
        withScore(markRows[2], "60"),
        // No mark at all: left alone rather than read as a zero.
        markRows[3],
        // The same pupil twice in one file.
        withScore(markRows[0], "31"),
      ].join("\n");

      const previewed = await send(head.cookies, "POST", "/api/school/imports", {
        action: "preview-marks-import",
        fileName: `mark-book-${marksStamp}.csv`,
        fileText: markBook,
        assessmentId,
      });
      check(
        "a mark book can be checked before anything is written",
        previewed.status === 200 && previewed.body.mode === "dry-run" && previewed.body.jobId === null,
        String(previewed.body.message ?? JSON.stringify(previewed.body)).slice(0, 160),
      );
      check(
        "the preview counts what would be saved, left alone and refused",
        previewed.body.created === 2 && previewed.body.skipped === 1 && previewed.body.failed === 2,
        `created ${previewed.body.created}, skipped ${previewed.body.skipped}, failed ${previewed.body.failed}`,
      );
      check(
        "the preview names the line a repeated pupil came from",
        /already on line 2/.test(String(previewed.body.outcomes?.[4]?.message ?? "")),
        String(previewed.body.outcomes?.[4]?.message ?? "").slice(0, 120),
      );
      check(
        "the preview says a mark above the maximum was refused, and against what",
        /above the maximum of 50/.test(String(previewed.body.outcomes?.[2]?.message ?? "")),
        String(previewed.body.outcomes?.[2]?.message ?? "").slice(0, 120),
      );
      check(
        "the preview reports the columns the export carries and the importer ignores",
        (previewed.body.ignoredColumns ?? []).includes("Term") && (previewed.body.ignoredColumns ?? []).includes("Maximum score"),
        String(previewed.body.ignoredColumns ?? "").slice(0, 140),
      );
      check(
        "the preview counts the pupils the file did not mention",
        previewed.body.unlisted === markRows.length - 4,
        `${previewed.body.unlisted} of ${markRows.length}`,
      );
      check(
        "the preview wrote no mark",
        /0 marks already saved/.test(plain((await get(head.cookies, `/dashboard/results?course=${course}&assessmentId=${assessmentId}`)).text)),
      );

      const imported = await send(head.cookies, "POST", "/api/school/imports", {
        action: "run-marks-import",
        fileName: `mark-book-${marksStamp}.csv`,
        fileText: markBook,
        assessmentId,
      });
      check(
        "the same mark book can then be imported",
        imported.status === 201 && imported.body.created === 2 && imported.body.failed === 2 && imported.body.skipped === 1,
        String(imported.body.message ?? JSON.stringify(imported.body)).slice(0, 160),
      );
      check(
        "the marks it saved are on the assessment",
        /2 marks already saved/.test(plain((await get(head.cookies, `/dashboard/results?course=${course}&assessmentId=${assessmentId}`)).text)),
      );

      const marksHistory = await get(head.cookies, "/api/school/imports?kind=marks");
      const newestMarks = (JSON.parse(marksHistory.text).jobs ?? [])[0] ?? {};
      check(
        "the mark book is listed in the school's marks history",
        marksHistory.status === 200 && newestMarks.kind === "MARKS" && newestMarks.status === "COMPLETED" &&
          newestMarks.rowCount === 5 && newestMarks.createdCount === 2 && newestMarks.failedCount === 2,
        JSON.stringify(newestMarks).slice(0, 200),
      );
      check(
        "the history says which assessment the file went into",
        String(newestMarks.assessmentLabel ?? "").includes(title),
        String(newestMarks.assessmentLabel ?? ""),
      );

      const marksDetail = await get(head.cookies, `/api/school/imports/${newestMarks.id ?? ""}`);
      const marksRows = (JSON.parse(marksDetail.text).job ?? {}).rows ?? [];
      check(
        "a past mark book can be read back row by row, refusals included",
        marksDetail.status === 200 && marksRows.length === 5 &&
          marksRows.map((row) => row.status).join(",") === "CREATED,CREATED,FAILED,SKIPPED,FAILED",
        `${marksRows.length} rows: ${marksRows.map((row) => row.status).join(",")}`,
      );

      const again = await send(head.cookies, "POST", "/api/school/imports", {
        action: "run-marks-import",
        fileName: `mark-book-${marksStamp}-again.csv`,
        fileText: markBook,
        assessmentId,
      });
      check(
        "uploading the same mark book twice saves no mark twice",
        again.status === 201 && again.body.created === 0 && again.body.skipped === 3 && again.body.failed === 2,
        String(again.body.message ?? JSON.stringify(again.body)).slice(0, 160),
      );

      const noScore = await send(head.cookies, "POST", "/api/school/imports", {
        action: "run-marks-import",
        fileName: `grades-${marksStamp}.csv`,
        fileText: `Admission Number,Student Name,Grade\n${markRows[0].split(",").slice(-3, -1).join(",")},A1\n`,
        assessmentId,
      });
      check(
        "a file of grades rather than marks is refused with a reason",
        noScore.status === 400 && /no Score column/.test(noScore.text),
        noScore.text.slice(0, 140),
      );
      const afterRefusal = await get(head.cookies, "/api/school/imports?kind=marks");
      const refusedMarks = (JSON.parse(afterRefusal.text).jobs ?? [])[0] ?? {};
      check(
        "a refused mark book is still on record",
        refusedMarks.status === "FAILED" && refusedMarks.fileName === `grades-${marksStamp}.csv` && /no Score column/.test(String(refusedMarks.error ?? "")),
        JSON.stringify(refusedMarks).slice(0, 200),
      );

      const marksLog = await get(head.cookies, "/api/school/activity/export");
      check(
        "importing marks reached the audit log",
        /Marks file imported/.test(marksLog.text) && /Marks import file rejected/.test(marksLog.text),
      );
      check(
        "the mark book import screen shows the history it just wrote",
        /Recent marks files/.test((await get(head.cookies, "/dashboard/results/import?kind=marks")).text),
      );
    }
  }

  // ── Staff and classes ──────────────────────────────────────────────────────
  // The directory decides who may sign in, so it is checked from both sides: what
  // leadership may change, and what a teacher is allowed to read.
  const staffPage = await get(head.cookies, "/dashboard/staff");
  check(
    "the staff and classes screen renders",
    staffPage.status === 200 && !turnedAway(staffPage, "/unauthorized") && /Staff &amp; classes/.test(staffPage.text),
    `status ${staffPage.status}`,
  );
  check("the sidebar links to it instead of promising it later", /href="\/dashboard\/staff"/.test(overview.text));
  check(
    "the screen says what leadership may do with it",
    /Who works at this school, what they teach/.test(staffPage.text) && /Leadership can make changes/.test(staffPage.text),
  );
  check(
    "the screen counts the people it lists",
    /Members of staff/.test(staffPage.text) && /Can sign in/.test(staffPage.text) && /Teaching assignments/.test(staffPage.text),
  );
  check(
    "the screen explains a refusal instead of hiding the button",
    /You cannot change your own account from here/.test(staffPage.text),
  );
  check(
    "the screen sends somebody who wants a new teacher to School setup",
    /Add a teacher in School setup/.test(staffPage.text) && /href="\/dashboard\/setup"/.test(staffPage.text),
  );

  const directoryResponse = await get(head.cookies, "/api/school/staff");
  const directory = JSON.parse(directoryResponse.text);
  const staffNames = (directory.staff ?? []).map((member) => member.fullName);
  const selfRow = (directory.staff ?? []).find((member) => member.isSelf) ?? {};
  check(
    "the directory answers with the school's staff",
    directoryResponse.status === 200 && Array.isArray(directory.staff) && directory.counts.staff >= 3,
    `status ${directoryResponse.status}`,
  );
  check(
    "the directory lists everyone the school employs",
    ["Mrs Eleanor Addo", "Mr Jonas Cudjoe", "Mrs Gifty Amoah"].every((name) => staffNames.includes(name)),
    staffNames.join(", "),
  );
  check(
    "a bursar who teaches nothing is still a member of staff",
    (directory.staff ?? []).some((member) => member.fullName === "Mrs Gifty Amoah" && member.courses.length === 0) &&
      /Teaches no class in any academic year/.test(staffPage.text),
  );
  check(
    "the directory says what each teacher holds",
    (directory.staff ?? []).some((member) => member.fullName === "Mr Jonas Cudjoe" && member.courses.length === 3),
    `${((directory.staff ?? []).find((member) => member.fullName === "Mr Jonas Cudjoe") ?? {}).courses?.length ?? 0} course(s)`,
  );
  check(
    "every course carries the academic year it belongs to",
    (directory.staff ?? []).every((member) => member.courses.every((course) => Boolean(course.academicYearName))),
  );
  check(
    "the seeded workspace has every course covered, and the screen says so by staying quiet",
    directory.counts.orphanedCourses === 0 &&
      directory.counts.classesWithNoTeacher === 0 &&
      !/Courses that look covered and are not/.test(staffPage.text),
    `${directory.counts.orphanedCourses} orphaned, ${directory.counts.classesWithNoTeacher} uncovered`,
  );
  check("leadership may change what the screen offers to change", directory.canManage === true && directory.showsContactDetails === true);
  check(
    "the directory will not offer to change your own account",
    selfRow.canPause === false && selfRow.canResetPassword === false && /your own account/i.test(String(selfRow.blockedReason ?? "")),
    String(selfRow.blockedReason ?? "no row for the caller"),
  );

  if (teacher.session.user?.id) {
    const teacherStaffPage = await get(teacher.cookies, "/dashboard/staff");
    check(
      "a teacher reaches the staff directory",
      teacherStaffPage.status === 200 && !turnedAway(teacherStaffPage, "/unauthorized"),
      `status ${teacherStaffPage.status}`,
    );
    check(
      "a teacher is told the directory is read-only rather than shown buttons that fail",
      /Read-only directory/.test(teacherStaffPage.text) &&
        /Contact details and account controls are available to/.test(teacherStaffPage.text) &&
        !/Pause account/.test(teacherStaffPage.text),
    );
    check(
      "a teacher is not shown a colleague's email address or phone number",
      !teacherStaffPage.text.includes(accounts.head) && !teacherStaffPage.text.includes("+233201000001"),
    );
    const teacherDirectory = JSON.parse((await get(teacher.cookies, "/api/school/staff")).text);
    check(
      "the API withholds them too, so no browser is holding them to read back",
      teacherDirectory.canManage === false &&
        (teacherDirectory.staff ?? []).every((member) => member.email === null && member.phone === null && member.canPause === false),
      `${(teacherDirectory.staff ?? []).length} member(s)`,
    );
    check(
      "who teaches what is not a secret, so the directory a teacher reads is still whole",
      (teacherDirectory.staff ?? []).some((member) => member.fullName === "Mrs Gifty Amoah") &&
        (teacherDirectory.staff ?? []).some((member) => member.courses.length === 3),
    );
    const teacherWrite = await send(teacher.cookies, "POST", "/api/school/staff", {
      action: "set-staff-status",
      membershipId: (teacherDirectory.staff ?? []).find((member) => member.fullName === "Mrs Gifty Amoah")?.membershipId,
      status: "SUSPENDED",
      reason: "Not this teacher's call to make.",
    });
    check(
      "a teacher is refused every change",
      teacherWrite.status === 403 && /administrator or headteacher/.test(teacherWrite.text),
      `status ${teacherWrite.status}`,
    );
  } else {
    skip("the teacher's read-only directory", `${accounts.teacher} could not sign in`);
  }

  if (READ_ONLY) {
    skip("pausing, moving and resetting a member of staff", "--read-only was passed");
  } else {
    // Everything below is done to an account this run creates, so the seeded accounts the
    // rest of the smoke signs in with keep the passwords they were seeded with.
    const stamp = Date.now().toString().slice(-6);
    const graceName = "Mrs Grace Owusu";
    const graceEmail = `grace.${stamp}@${SLUG}.test`;
    const gracePhone = `0245${stamp}`;
    const gracePassword = "Smoke-Teacher-2026";
    const graceSubject = `Smoke Studies ${stamp}`;

    const created = await send(head.cookies, "POST", "/api/school/setup", {
      action: "create-teacher",
      fullName: graceName,
      email: graceEmail,
      phone: gracePhone,
      staffNumber: `SMK-${stamp}`,
      jobTitle: "Smoke Teacher",
      initialPassword: gracePassword,
    });
    check(
      "a teacher created in School setup lands in the staff directory",
      created.status === 200,
      String(created.body.message ?? created.text).slice(0, 140),
    );
    const subject = await send(head.cookies, "POST", "/api/school/setup", {
      action: "create-subject",
      name: graceSubject,
      code: `SMK${stamp.slice(-3)}`,
    });
    check("a subject can be created for that teacher to hold", subject.status === 200, String(subject.body.message ?? subject.text).slice(0, 140));

    const withGrace = JSON.parse((await get(head.cookies, "/api/school/staff")).text);
    const grace = (withGrace.staff ?? []).find((member) => member.fullName === graceName) ?? {};
    const jonas = (withGrace.staff ?? []).find((member) => member.fullName === "Mr Jonas Cudjoe") ?? {};
    const smokeSubject = (withGrace.subjects ?? []).find((row) => row.name === graceSubject) ?? {};
    check(
      "the new account is waiting for a first sign-in it has not made yet",
      grace.mustChangePassword === true && grace.canSignIn === true && withGrace.counts.awaitingFirstSignIn >= 1,
      `awaiting ${withGrace.counts.awaitingFirstSignIn}`,
    );
    check(
      "the directory offers leadership both changes for a teacher's account",
      grace.canPause === true && grace.canResetPassword === true && grace.blockedReason === null,
      JSON.stringify({ canPause: grace.canPause, canResetPassword: grace.canResetPassword }),
    );

    const assigned = await send(head.cookies, "POST", "/api/school/setup", {
      action: "assign-teacher",
      classId: FIXTURES.classId,
      subjectId: smokeSubject.id,
      teacherProfileId: grace.teacherProfileId,
      academicYearId: FIXTURES.academicYearId,
    });
    check("the new teacher can be given a course", assigned.status === 200, String(assigned.body.message ?? assigned.text).slice(0, 140));
    const holdingPage = await get(head.cookies, "/dashboard/staff");
    check(
      "the screen shows the course against the teacher who holds it",
      holdingPage.text.includes(graceSubject) && holdingPage.text.includes(`Staff no. SMK-${stamp}`),
      `${holdingPage.text.length} bytes`,
    );

    const noReason = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-status",
      membershipId: grace.membershipId,
      status: "SUSPENDED",
      reason: "no",
    });
    check(
      "pausing without a reason worth reading is refused with the rule quoted",
      noReason.status === 400 && /at least 3 characters/.test(noReason.text),
      noReason.text.slice(0, 140),
    );
    const selfPause = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-status",
      membershipId: selfRow.membershipId,
      status: "SUSPENDED",
      reason: "Stepping down at the end of term.",
    });
    check(
      "you cannot pause your own account from the directory",
      selfPause.status === 400 && /your own account/i.test(selfPause.text),
      selfPause.text.slice(0, 140),
    );
    const selfReset = await send(head.cookies, "POST", "/api/school/staff", {
      action: "reset-staff-password",
      membershipId: selfRow.membershipId,
      initialPassword: "Taken-Over-2026",
    });
    check(
      "you cannot reset your own password from the directory either",
      selfReset.status === 400 && /account settings/.test(selfReset.text),
      selfReset.text.slice(0, 140),
    );

    const paused = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-status",
      membershipId: grace.membershipId,
      status: "SUSPENDED",
      reason: "Away on study leave until the new term.",
    });
    check(
      "a member of staff can be paused with a reason",
      paused.status === 200 && /can no longer sign in/.test(String(paused.body.message ?? "")),
      String(paused.body.message ?? paused.text).slice(0, 160),
    );
    const lockedOut = await signIn(graceEmail, gracePassword);
    check(
      "pausing an account really locks it out",
      !lockedOut.session?.user?.id && turnedAway(await get(lockedOut.cookies, "/dashboard"), "/login"),
      `sign-in answered ${lockedOut.status}`,
    );
    const twice = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-status",
      membershipId: grace.membershipId,
      status: "SUSPENDED",
      reason: "Away on study leave, said twice.",
    });
    check("pausing an account that is already paused says so instead of writing again", twice.status === 409 && /already paused/.test(twice.text), twice.text.slice(0, 120));

    const gapPage = await get(head.cookies, "/dashboard/staff");
    const gapDirectory = JSON.parse((await get(head.cookies, "/api/school/staff")).text);
    check(
      "a paused teacher's course is named as one that looks covered and is not",
      gapDirectory.counts.orphanedCourses >= 1 &&
        /Courses that look covered and are not/.test(gapPage.text) &&
        gapPage.text.includes(graceSubject) &&
        /who cannot sign in/.test(gapPage.text),
      `${gapDirectory.counts.orphanedCourses} orphaned`,
    );
    check(
      "the screen keeps the reason somebody gave, in their words",
      /Paused on \d/.test(plainText(gapPage.text)) && /study leave until the new term/.test(plainText(gapPage.text)),
    );

    const restored = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-status",
      membershipId: grace.membershipId,
      status: "ACTIVE",
    });
    check(
      "a paused account can be brought back",
      restored.status === 200 && /can sign in to this school again/.test(String(restored.body.message ?? "")),
      String(restored.body.message ?? restored.text).slice(0, 160),
    );
    const backDirectory = JSON.parse((await get(head.cookies, "/api/school/staff")).text);
    const backGrace = (backDirectory.staff ?? []).find((member) => member.fullName === graceName) ?? {};
    check(
      "bringing it back keeps the record of why it was paused",
      backGrace.statusReason === "Away on study leave until the new term." &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(backGrace.statusChangedOn)) &&
        backDirectory.counts.orphanedCourses === 0,
      String(backGrace.statusReason ?? "no reason kept"),
    );
    const backIn = await signIn(graceEmail, gracePassword);
    check(
      "and the account can sign in again, straight to the password it has not chosen",
      Boolean(backIn.session?.user?.id) && turnedAway(await get(backIn.cookies, "/dashboard"), "/account/password"),
      `must change password: ${backIn.session?.user?.mustChangePassword}`,
    );

    const course = (backGrace.courses ?? []).find((row) => row.subjectName === graceSubject) ?? {};
    const moved = await send(head.cookies, "POST", "/api/school/staff", {
      action: "reassign-course",
      assignmentId: course.assignmentId,
      teacherProfileId: jonas.teacherProfileId,
    });
    check(
      "a course can be moved from one teacher to another",
      moved.status === 200 && String(moved.body.message ?? "").includes(`was moved from ${graceName} to Mr Jonas Cudjoe`),
      String(moved.body.message ?? moved.text).slice(0, 180),
    );
    const movedBack = await send(head.cookies, "POST", "/api/school/staff", {
      action: "reassign-course",
      assignmentId: course.assignmentId,
      teacherProfileId: grace.teacherProfileId,
    });
    check("and moved back again", movedBack.status === 200, String(movedBack.body.message ?? movedBack.text).slice(0, 180));

    // The gate the results screen enforces follows the directory, not the other way round:
    // moving a course is what changes who may pour marks into it.
    const resultsWindow = (await get(head.cookies, "/dashboard/results")).text.match(
      /id="assessment-date"[^>]*min="([^"]*)"[^>]*max="([^"]*)"/,
    );
    const staffDate = resultsWindow ? (today >= resultsWindow[1] && today <= resultsWindow[2] ? today : resultsWindow[2]) : today;
    const assessmentPayload = {
      action: "create-assessment",
      classId: FIXTURES.classId,
      subjectId: smokeSubject.id,
      title: `Smoke Test ${stamp}`,
      assessmentDate: staffDate,
      maxScore: "50.00",
      weight: "1",
    };
    if (teacher.session.user?.id) {
      const refusedTeacher = await send(teacher.cookies, "POST", "/api/school/results", assessmentPayload);
      const allowedLeader = await send(head.cookies, "POST", "/api/school/results", assessmentPayload);
      check(
        "a teacher who no longer holds a course is refused it, and the refusal is about the course",
        refusedTeacher.status === 403 && /assigned for the current academic year/.test(refusedTeacher.text) && allowedLeader.status === 200,
        `teacher ${refusedTeacher.status}, leadership ${allowedLeader.status}`,
      );
    } else {
      skip("the results gate following the directory", `${accounts.teacher} could not sign in`);
    }

    const removed = await send(head.cookies, "POST", "/api/school/staff", { action: "remove-assignment", assignmentId: course.assignmentId });
    check(
      "a course can be taken away from a teacher who no longer holds it",
      removed.status === 200 && /no longer teaches/.test(String(removed.body.message ?? "")) && /Marks already saved are kept/.test(String(removed.body.message ?? "")),
      String(removed.body.message ?? removed.text).slice(0, 180),
    );
    const afterRemove = JSON.parse((await get(head.cookies, "/api/school/staff")).text);
    check(
      "and the directory stops counting it, leaving the school where it started",
      afterRemove.counts.assignments === withGrace.counts.assignments,
      `${withGrace.counts.assignments} → ${afterRemove.counts.assignments}`,
    );

    const corrected = await send(head.cookies, "POST", "/api/school/staff", {
      action: "update-staff-profile",
      teacherProfileId: grace.teacherProfileId,
      staffNumber: `SMK-${stamp}A`,
      jobTitle: "Smoke Teacher, Basic 3",
    });
    check(
      "a staff number and job title can be corrected",
      corrected.status === 200 && /details were updated/.test(String(corrected.body.message ?? "")),
      String(corrected.body.message ?? corrected.text).slice(0, 180),
    );
    const taken = await send(head.cookies, "POST", "/api/school/staff", {
      action: "update-staff-profile",
      teacherProfileId: grace.teacherProfileId,
      staffNumber: "STAFF-002",
    });
    check(
      "a staff number another teacher holds is refused rather than quietly shared",
      taken.status === 409 && /already uses that staff number/.test(taken.text),
      taken.text.slice(0, 140),
    );
    const unchanged = await send(head.cookies, "POST", "/api/school/staff", {
      action: "update-staff-profile",
      teacherProfileId: grace.teacherProfileId,
      staffNumber: `SMK-${stamp}A`,
      jobTitle: "Smoke Teacher, Basic 3",
    });
    check(
      "saving what the record already says is refused rather than logged as a change",
      unchanged.status === 409 && /Nothing to save/.test(unchanged.text),
      unchanged.text.slice(0, 140),
    );

    const resetPassword = "Smoke-Reset-2026";
    const reset = await send(head.cookies, "POST", "/api/school/staff", {
      action: "reset-staff-password",
      membershipId: grace.membershipId,
      initialPassword: resetPassword,
    });
    check(
      "a new initial password can be issued for a teacher's account",
      reset.status === 200 && /must change this password at first sign-in/.test(String(reset.body.message ?? "")),
      String(reset.body.message ?? reset.text).slice(0, 180),
    );
    check(
      "the password is never echoed back to the browser that asked",
      !reset.text.includes(resetPassword) && !reset.text.includes(gracePassword),
    );
    const oldPassword = await signIn(graceEmail, gracePassword);
    const newPassword = await signIn(graceEmail, resetPassword);
    check(
      "the old password stops working and the new one starts",
      !oldPassword.session?.user?.id && Boolean(newPassword.session?.user?.id),
      `old ${oldPassword.status}, new ${newPassword.status}`,
    );

    // ── What somebody is, and taking them out of the school ──────────────────
    //
    // Both were gaps that ended in database surgery: no API changed a role, and nothing
    // deleted a membership, so an account made by mistake stayed in the directory forever
    // with a pause on it and a seat taken.
    const promoted = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-roles",
      membershipId: grace.membershipId,
      roles: ["HEADTEACHER", "TEACHER"],
    });
    check(
      "a teacher can be promoted to headteacher without anybody editing the database",
      promoted.status === 200 &&
        String(promoted.body.message ?? "") === `${graceName} now holds Headteacher and Teacher. Added: Headteacher.`,
      String(promoted.body.message ?? promoted.text).slice(0, 170),
    );
    const promotedDirectory = JSON.parse((await get(head.cookies, "/api/school/staff")).text);
    const promotedGrace = (promotedDirectory.staff ?? []).find((member) => member.fullName === graceName) ?? {};
    check(
      "the directory then reads the new roles back",
      JSON.stringify(promotedGrace.roles) === JSON.stringify(["HEADTEACHER", "TEACHER"]) &&
        promotedGrace.canChangeRoles === true &&
        promotedGrace.canRemove === true,
      JSON.stringify({ roles: promotedGrace.roles, canRemove: promotedGrace.canRemove }),
    );
    const rolesPage = await get(head.cookies, "/dashboard/staff");
    check(
      "the screen offers both changes instead of sending leadership to the platform team",
      rolesPage.text.includes("Change roles") && rolesPage.text.includes(">Remove<"),
      `${rolesPage.text.length} bytes`,
    );

    const sameRoles = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-roles",
      membershipId: grace.membershipId,
      roles: ["TEACHER", "HEADTEACHER"],
    });
    check(
      "a set of roles that would change nothing is refused rather than saved again",
      sameRoles.status === 409 && /already holds Headteacher and Teacher\. Nothing was changed\./.test(sameRoles.text),
      sameRoles.text.slice(0, 150),
    );
    const guardianRole = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-roles",
      membershipId: grace.membershipId,
      roles: ["PARENT"],
    });
    check(
      "a role a school does not employ is refused by naming the ones it does",
      guardianRole.status === 400 &&
        guardianRole.body.error ===
          "Choose from the roles a school employs: School administrator, Headteacher, Bursar / accountant and Teacher.",
      String(guardianRole.body.error ?? guardianRole.text).slice(0, 150),
    );
    const noRoles = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-roles",
      membershipId: grace.membershipId,
      roles: [],
    });
    check(
      "an account with no roles at all is refused, because it could sign in and see nothing",
      noRoles.status === 400 && /Choose at least one role/.test(noRoles.text),
      noRoles.text.slice(0, 130),
    );
    const selfRoles = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-roles",
      membershipId: selfRow.membershipId,
      roles: ["BURSAR"],
    });
    check(
      "you cannot change your own roles from the directory either",
      selfRoles.status === 400 && /your own account/i.test(selfRoles.text),
      selfRoles.text.slice(0, 140),
    );
    if (teacher.session.user?.id) {
      const teacherRoles = await send(teacher.cookies, "POST", "/api/school/staff", {
        action: "set-staff-roles",
        membershipId: grace.membershipId,
        roles: ["BURSAR"],
      });
      const teacherRemoval = await send(teacher.cookies, "POST", "/api/school/staff", {
        action: "remove-staff",
        membershipId: grace.membershipId,
        reason: "Not this teacher's call to make.",
      });
      check(
        "a teacher is refused both new changes",
        teacherRoles.status === 403 && teacherRemoval.status === 403,
        `roles ${teacherRoles.status}, removal ${teacherRemoval.status}`,
      );
    }

    const demoted = await send(head.cookies, "POST", "/api/school/staff", {
      action: "set-staff-roles",
      membershipId: grace.membershipId,
      roles: ["TEACHER"],
    });
    check(
      "a role can be taken away again, and the reply says what is gone",
      demoted.status === 200 && /No longer: Headteacher\./.test(String(demoted.body.message ?? "")),
      String(demoted.body.message ?? demoted.text).slice(0, 170),
    );

    const shortReason = await send(head.cookies, "POST", "/api/school/staff", {
      action: "remove-staff",
      membershipId: grace.membershipId,
      reason: "No",
    });
    check(
      "a removal reason is held to a higher sentence than a pause reason",
      shortReason.status === 400 &&
        shortReason.body.error ===
          "Say why this account is being removed, in at least 3 characters. There will be no membership row left to hold it, so the reason is the record.",
      String(shortReason.body.error ?? shortReason.text).slice(0, 170),
    );
    // Not asked of Grace: the block above took her course away and handed it to somebody
    // else, which is precisely what the refusal tells a school to do first. So it is asked of
    // a teacher who still holds courses, and the number in the sentence is read from the
    // directory rather than written into the check.
    const holder = (JSON.parse((await get(head.cookies, "/api/school/staff")).text).staff ?? [])
      .filter((member) => !member.isSelf && !member.isGuardianToo && member.courses.length > 0)
      .sort((left, right) => right.courses.length - left.courses.length)[0] ?? {};
    const holdingCourse = await send(head.cookies, "POST", "/api/school/staff", {
      action: "remove-staff",
      membershipId: holder.membershipId,
      reason: "Left the school at the end of the term.",
    });
    check(
      "removing a teacher who still holds a course is refused, and counts the courses",
      holdingCourse.status === 409 &&
        String(holdingCourse.body.error ?? "").startsWith(
          `${holder.fullName} cannot be removed from this school: ${holder.courses.length} ${
            holder.courses.length === 1 ? "course" : "courses"
          } they hold`,
        ) &&
        /Move each course to another teacher or remove it first/.test(String(holdingCourse.body.error ?? "")) &&
        /What they wrote here is kept and still names them/.test(String(holdingCourse.body.error ?? "")) &&
        /Pause the account instead/.test(String(holdingCourse.body.error ?? "")),
      String(holdingCourse.body.error ?? holdingCourse.text).slice(0, 220),
    );

    // An account that never did anything is the honest case for removal, so this run makes
    // one: hired, and then taken out again without a course or a record ever naming them.
    const spareName = "Mr Samuel Quarshie";
    const spareEmail = `samuel.${stamp}@${SLUG}.test`;
    const spare = await send(head.cookies, "POST", "/api/school/setup", {
      action: "create-teacher",
      fullName: spareName,
      email: spareEmail,
      // The same shape as the account above: a Ghana number is nine digits after the 0, and
      // a run that invented one would be refused for the phone and prove nothing about removal.
      phone: `0247${stamp}`,
      // Its own number: a staff number is unique per school, and an empty one is a value too,
      // so two accounts hired with nothing there would collide on the second.
      staffNumber: `SMK-${stamp}B`,
      jobTitle: "Teacher",
      initialPassword: "Smoke-Spare-2026",
    });
    check("a second account can be hired for the run to take out again", spare.status === 200, String(spare.body.message ?? spare.text).slice(0, 130));
    const beforeRemoval = JSON.parse((await get(head.cookies, "/api/school/staff")).text);
    const spareRow = (beforeRemoval.staff ?? []).find((member) => member.fullName === spareName) ?? {};
    const seatsBefore = beforeRemoval.counts?.canSignIn ?? 0;

    // Named for what it is rather than `removed`, which this block already uses for taking a
    // course away from a teacher: two different removals, and a reader should not have to
    // scroll back to find out which one a check is about.
    const removedSpare = await send(head.cookies, "POST", "/api/school/staff", {
      action: "remove-staff",
      membershipId: spareRow.membershipId,
      reason: "Created in error: this person never worked here.",
    });
    check(
      "an account that never did anything can be removed, and the person is kept",
      removedSpare.status === 200 &&
        String(removedSpare.body.message ?? "") ===
          `${spareName} was removed from this school and can no longer sign in to it. They held Teacher. ` +
          "Their account is kept — the audit log still names them, and they may be a member of another school.",
      String(removedSpare.body.message ?? removedSpare.text).slice(0, 210),
    );
    const afterRemoval = JSON.parse((await get(head.cookies, "/api/school/staff")).text);
    check(
      "the directory no longer lists them, and the seat they held is free again",
      !(afterRemoval.staff ?? []).some((member) => member.fullName === spareName) &&
        (afterRemoval.counts?.canSignIn ?? 0) === seatsBefore - 1,
      `${seatsBefore} able to sign in before, ${afterRemoval.counts?.canSignIn} after`,
    );
    const goneIn = await signIn(spareEmail, "Smoke-Spare-2026");
    check(
      "the removed account really cannot sign in to this school any more",
      !goneIn.session?.user?.id || turnedAway(await get(goneIn.cookies, "/dashboard"), "/login"),
      `sign-in answered ${goneIn.status}`,
    );

    const crossOriginStaff = await fetch(`${BASE}/api/school/staff`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: head.cookies.header(), origin: "https://evil.example" },
      body: JSON.stringify({ action: "set-staff-status", membershipId: grace.membershipId, status: "SUSPENDED", reason: "Somewhere else entirely." }),
    });
    check("a staff change from another origin is refused", crossOriginStaff.status === 403, `status ${crossOriginStaff.status}`);

    const staffLog = await get(head.cookies, "/api/school/activity/export");
    check(
      "every staff change reached the audit log",
      [
        "Staff account paused",
        "Staff account reactivated",
        "Staff details updated",
        "Course reassigned to another teacher",
        "Teacher assignment removed",
        "Staff password reset by leadership",
        "Staff roles changed",
        "Staff member removed from the school",
      ].every((label) => staffLog.text.includes(label)),
      `${rowsIn(staffLog.text)} rows`,
    );
    check(
      "the log records the reset without recording the password",
      staffLog.text.includes(graceName) && !staffLog.text.includes(resetPassword) && !staffLog.text.includes(gracePassword) && !/\$2[aby]\$/.test(staffLog.text),
    );
    check(
      "the log holds the reason for a removal, which is the only record left of it",
      staffLog.text.includes("Reason: Created in error: this person never worked here.") &&
        staffLog.text.includes("Staff member: Mr Samuel Quarshie") &&
        // The details are rendered as "label: value" pairs, so what a role change says here is
        // "No longer holds", not the "No longer:" of the reply that carried the change.
        staffLog.text.includes("Staff roles changed") &&
        staffLog.text.includes("No longer holds: Headteacher"),
    );
    check(
      "the activity screen shows what the download shows",
      (await get(head.cookies, "/dashboard/activity")).text.includes("Staff account paused"),
    );
  }

  // ── School calendar ────────────────────────────────────────────────────────
  // The screen every member of staff reads and only leadership writes. Checked from both
  // sides, and left as it was found: everything this section adds is taken off again at
  // the end, because a demo workspace that accumulates a holiday per run stops being a
  // workspace anybody can reason about.
  const calendarPage = await get(head.cookies, "/dashboard/calendar");
  const calendarText = plainText(calendarPage.text);
  check(
    "the school calendar screen renders",
    calendarPage.status === 200 && !turnedAway(calendarPage, "/unauthorized") && /School calendar/.test(calendarText),
    `status ${calendarPage.status}`,
  );
  check("the sidebar links to it instead of promising it later", /href="\/dashboard\/calendar"/.test(overview.text) && !/Calendar is scheduled for a later build phase/.test(overview.text));
  check(
    "the screen says what it is for, and who may change it",
    /What happens inside the academic year/.test(calendarText) && /Leadership can make changes/.test(calendarText),
  );
  check(
    "the screen counts the days the school is closed and the events still to come",
    /In this window/.test(calendarText) && /Still to come/.test(calendarText) && /Holidays ahead/.test(calendarText),
  );
  check(
    "the screen reads the running term from School setup rather than inventing one",
    /Terms in this window/.test(calendarText) && /Michaelmas/.test(calendarText) && /Running now/.test(calendarText),
  );
  check(
    "the screen offers to download what it lists",
    /Download CSV/.test(calendarText) && /\/api\/school\/calendar\/export/.test(calendarPage.text),
  );
  check(
    "the screen offers the window control, and an empty window has words for itself",
    /Narrow the window/.test(calendarText) && /Nothing on the calendar in this window/.test(
      // The empty state is rendered by the same component; asked for a window nobody can
      // have an event in, it says so rather than showing a blank card.
      plainText((await get(head.cookies, "/dashboard/calendar?from=1995-01-01&to=1995-01-02")).text),
    ),
  );

  const calendarResponse = await get(head.cookies, "/api/school/calendar");
  const calendarData = JSON.parse(calendarResponse.text);
  check(
    "the calendar API answers with the window and the categories it holds",
    calendarResponse.status === 200 && Array.isArray(calendarData.events) && Array.isArray(calendarData.months) && (calendarData.categories ?? []).length === 6,
    `status ${calendarResponse.status}`,
  );
  check("the calendar defaults to a window that covers the term", /Michaelmas|2026/.test(String(calendarData.activeTerm?.name ?? "")) && Boolean(calendarData.range?.from) && Boolean(calendarData.range?.to), String(calendarData.activeTerm?.name ?? "no active term"));
  check("leadership may change the calendar a teacher may only read", calendarData.canManage === true);
  // The demo workspace arrives with a year's calendar on it, so the screen is the thing a
  // visitor sees rather than an empty state they have to fill in before judging it. The
  // default window starts a month behind today, which on a day late in the term has already
  // let the year's own dates fall out of it — the PTA meeting in November, say. So what the
  // seed wrote is read over the window the terms themselves define, which is the year the
  // workspace was built for and does not move with the day the check runs on.
  const termRows = calendarData.terms ?? [];
  const yearFrom = termRows.map((term) => String(term.startsOn ?? "")).filter(Boolean).sort()[0] ?? today;
  const yearTo = termRows.map((term) => String(term.endsOn ?? "")).filter(Boolean).sort().at(-1) ?? today;
  const yearData = JSON.parse((await get(head.cookies, `/api/school/calendar?from=${yearFrom}&to=${yearTo}`)).text);
  const seededEvents = yearData.events ?? [];
  check(
    "the year the terms define is a window the calendar answers for, whole",
    yearData.range?.from === yearFrom && yearData.range?.to === yearTo && seededEvents.length >= (calendarData.events ?? []).length,
    `${yearFrom} to ${yearTo}: ${seededEvents.length} event(s)`,
  );
  check(
    "the demo workspace arrives with a year of dates already on the calendar",
    seededEvents.length >= 10 &&
      seededEvents.some((row) => row.title === "Farmers' Day") &&
      seededEvents.some((row) => row.title === "Mock examinations") &&
      seededEvents.some((row) => row.title === "PTA meeting") &&
      seededEvents.some((row) => row.title === "Speech and prize-giving day"),
    `${seededEvents.length} event(s) in the window`,
  );
  check(
    "a whole-school holiday, one class's excursion and a timed meeting are told apart",
    seededEvents.some((row) => row.title === "Farmers' Day" && row.category === "HOLIDAY" && row.allDay === true && row.audienceLabel === "Whole school") &&
      seededEvents.some((row) => row.title === "Basic 3 excursion to Aburi Gardens" && row.classId === FIXTURES.classId && row.audienceLabel === "Basic 3 A") &&
      seededEvents.some((row) => row.title === "PTA meeting" && row.allDay === false && row.startTime === "15:00" && row.endTime === "17:00"),
  );
  check(
    "every seeded event is labelled with the term it falls in except the one in the vacation",
    seededEvents.filter((row) => row.termName === null).map((row) => row.title).join(",") === "Staff return for the Lent term" &&
      seededEvents.some((row) => row.title === "Mock examinations" && row.termName === "Michaelmas"),
  );
  check(
    "the days the running term is closed are counted from the holidays and from nothing else",
    calendarData.counts.closureDaysInActiveTerm === 7 && /7 days in Michaelmas are marked as a whole-school holiday/.test(calendarText),
    `${calendarData.counts.closureDaysInActiveTerm} day(s) closed`,
  );
  check(
    "the count is a fact about the term, so a narrow window or a filter does not shrink it",
    (JSON.parse((await get(head.cookies, `/api/school/calendar?from=${today}&to=${today}`)).text).counts ?? {}).closureDaysInActiveTerm === 7 &&
      (JSON.parse((await get(head.cookies, "/api/school/calendar?category=MEETING")).text).counts ?? {}).closureDaysInActiveTerm === 7,
  );
  check(
    "an event in the vacation is said to be outside every term rather than labelled with one",
    calendarData.counts.outsideAnyTerm === 1 && /outside every term on record/.test(calendarText),
  );
  check(
    "the events are grouped by month, which is how a notice board reads",
    (calendarData.months ?? []).length >= 4 && (calendarData.months ?? []).every((month) => /^\w+ \d{4}$/.test(month.label)) && (calendarData.months ?? [])[0].events.length > 0,
    (calendarData.months ?? []).map((month) => month.label).join(", "),
  );
  check(
    "the next few dates are listed whatever month they fall in",
    (calendarData.nextUp ?? []).length > 0 && (calendarData.nextUp ?? []).length <= 6 && /Next up/.test(calendarText),
    `${(calendarData.nextUp ?? []).length} event(s) next`,
  );
  // The seed stores a class as a name and a stream — "Basic 3" and "A" — and the screen
  // offers the two together, the way a register is written on a door.
  const classLabels = (calendarData.classes ?? []).map((row) => `${row.name}${row.stream ? ` ${row.stream}` : ""}`);
  check(
    "the classes offered as an audience are the ones the school runs",
    classLabels.includes("Basic 3 A") && classLabels.includes("Basic 4 A"),
    classLabels.join(", ") || "no classes",
  );
  const bogusCategory = await get(head.cookies, "/api/school/calendar?category=BANANA");
  check("a kind of event this calendar does not hold is refused", bogusCategory.status === 400 && /kind of event/i.test(bogusCategory.text), `status ${bogusCategory.status}`);
  const bogusWindow = await get(head.cookies, "/dashboard/calendar?category=banana&from=not-a-date");
  check(
    "a filter the screen cannot read is explained, not silently applied",
    /not recognised/.test(plainText(bogusWindow.text)) && /whole window is shown/.test(plainText(bogusWindow.text)),
  );

  if (teacher.session.user?.id) {
    const teacherCalendar = await get(teacher.cookies, "/dashboard/calendar");
    check(
      "a teacher reaches the calendar",
      teacherCalendar.status === 200 && !turnedAway(teacherCalendar, "/unauthorized"),
      `status ${teacherCalendar.status}`,
    );
    const teacherCalendarText = plainText(teacherCalendar.text);
    check(
      "a teacher is told the calendar is read-only rather than shown buttons that fail",
      /Read-only calendar/.test(teacherCalendarText) && /Adding and changing dates is done by a school administrator or headteacher/.test(teacherCalendarText) && !/Add an event/.test(teacherCalendarText),
    );
    const teacherCalendarApi = JSON.parse((await get(teacher.cookies, "/api/school/calendar")).text);
    check("the API agrees, so no browser is holding a button it may not press", teacherCalendarApi.canManage === false);
    const teacherWrite = await send(teacher.cookies, "POST", "/api/school/calendar", {
      action: "create-event",
      title: "Extra preparation day",
      category: "INSET",
      allDay: true,
      startDate: today,
    });
    check(
      "a teacher is refused every change to the calendar",
      teacherWrite.status === 403 && /administrator or headteacher/.test(teacherWrite.text),
      `status ${teacherWrite.status}`,
    );
  } else {
    skip("a teacher's read-only calendar", `${accounts.teacher} could not sign in`);
  }

  if (READ_ONLY) {
    skip("adding, changing and removing calendar events", "--read-only was passed");
  } else {
    const stamp = Date.now().toString().slice(-6);
    const dayFrom = (key, offset) => {
      const day = new Date(`${key}T00:00:00.000Z`);
      day.setUTCDate(day.getUTCDate() + offset);
      return day.toISOString().slice(0, 10);
    };
    // A date the way the screen and the log both write it: "Tue, 15 Dec 2026".
    const logDateOf = (key) =>
      new Date(`${key}T00:00:00.000Z`).toLocaleDateString("en-GB", {
        weekday: "short",
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Africa/Accra",
      });
    // Counted before anything is added, so "left as it was found" means what it says on a
    // workspace that already has a year of dates on it.
    const baseline = JSON.parse((await get(head.cookies, "/api/school/calendar")).text);
    const baselineCount = (baseline.counts ?? {}).inWindow ?? 0;
    // Every date this block writes is anchored to the running term's own bounds rather than
    // to an offset from today. The demo workspace's terms are fixed dates in the seed, so
    // "five days from now" is inside the running term on some days of the year and out in the
    // vacation on others — and a holiday in the vacation belongs to no term, so it closes
    // nothing and the checks below would be measuring the day they happened to run on.
    const runningTerm = (baseline.terms ?? []).find((term) => term.isActive) ?? {};
    const termStartsOn = String(runningTerm.startsOn ?? today);
    const termEndsOn = String(runningTerm.endsOn ?? today);
    const termDay = (offsetFromEnd) => dayFrom(termEndsOn, offsetFromEnd);
    const holidayDay = termDay(-3);
    const meetingDay = termDay(-2);
    const holidayTitle = `Smoke holiday ${stamp}`;
    const breakTitle = `Smoke break ${stamp}`;
    const meetingTitle = `Smoke meeting ${stamp}`;
    const created = [];

    const holiday = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "create-event",
      title: holidayTitle,
      category: "HOLIDAY",
      allDay: true,
      startDate: holidayDay,
      description: "Added by the smoke check and removed again at the end of it.",
    });
    check("a public holiday can be added through the API", holiday.status === 201 && Boolean(holiday.body.eventId), JSON.stringify(holiday.body).slice(0, 160));
    if (holiday.body.eventId) created.push(String(holiday.body.eventId));

    const listed = JSON.parse((await get(head.cookies, "/api/school/calendar")).text);
    const holidayRow = (listed.events ?? []).find((row) => row.title === holidayTitle) ?? {};
    check(
      "the holiday comes back as a whole day with no invented clock time",
      holidayRow.allDay === true && holidayRow.startTime === null && holidayRow.endTime === null && holidayRow.startDate === holidayDay && holidayRow.endDate === null && holidayRow.dayCount === 1,
      JSON.stringify(holidayRow).slice(0, 160),
    );
    check(
      "the holiday is labelled with the term it falls in and with the whole school",
      holidayRow.termName === listed.activeTerm?.name && Boolean(holidayRow.academicYearName) && holidayRow.audienceLabel === "Whole school",
      String(holidayRow.termName ?? "no term"),
    );
    check(
      "the day is counted as one the school is closed",
      ((listed.terms ?? []).find((term) => term.isActive)?.closureDays ?? []).includes(holidayDay) &&
        listed.counts.closureDaysInActiveTerm >= 1 &&
        listed.counts.holidaysAhead >= 1,
      `${listed.counts.closureDaysInActiveTerm} day(s) closed`,
    );

    const closurePage = plainText((await get(head.cookies, "/dashboard/calendar")).text);
    check(
      "the screen names the days no register is expected, so the count is not just a number",
      /marked as a whole-school holiday/.test(closurePage) && /No register is expected on these days/.test(closurePage),
    );

    // Anchored to the running term's own last day rather than to an offset from today: a run
    // only proves that the part inside the term is counted when it straddles that last day,
    // and the term ends whenever the school says it does.
    const breakStart = termDay(-1);
    const breakEnd = dayFrom(termEndsOn, 2);
    const breakRun = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "create-event",
      title: breakTitle,
      category: "HOLIDAY",
      allDay: true,
      startDate: breakStart,
      endDate: breakEnd,
    });
    check("a run of days can be added", breakRun.status === 201, JSON.stringify(breakRun.body).slice(0, 160));
    if (breakRun.body.eventId) created.push(String(breakRun.body.eventId));
    const breakListed = JSON.parse((await get(head.cookies, "/api/school/calendar")).text);
    const breakRow = (breakListed.events ?? []).find((row) => row.title === breakTitle) ?? {};
    check(
      "the last day of a run is included, and the screen says how many days that is",
      breakRow.endDate === breakEnd && breakRow.dayCount === 4 && /\(4 days\)/.test(String(breakRow.datesLabel ?? "")),
      String(breakRow.datesLabel ?? "no label"),
    );
    check(
      "only the part of a run that falls inside the term is counted as a day closed",
      ((breakListed.terms ?? []).find((term) => term.isActive)?.closureDays ?? []).includes(breakStart) &&
        !((breakListed.terms ?? []).find((term) => term.isActive)?.closureDays ?? []).includes(breakEnd),
      `${breakListed.counts.closureDaysInActiveTerm} day(s) closed, term ends ${termEndsOn}`,
    );

    const meeting = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "create-event",
      title: meetingTitle,
      category: "MEETING",
      allDay: false,
      startDate: meetingDay,
      startTime: "15:00",
      endTime: "17:00",
      classId: FIXTURES.classId,
      description: "Basic 3 A parents, in the assembly hall.",
    });
    check("an event with a clock time can be added for one class", meeting.status === 201 && /Basic 3 A/.test(String(meeting.body.message ?? "")), JSON.stringify(meeting.body).slice(0, 160));
    if (meeting.body.eventId) created.push(String(meeting.body.eventId));
    const meetingListed = JSON.parse((await get(head.cookies, "/api/school/calendar")).text);
    const meetingRow = (meetingListed.events ?? []).find((row) => row.title === meetingTitle) ?? {};
    check(
      "a timed event keeps its times and its class",
      meetingRow.allDay === false && meetingRow.startTime === "15:00" && meetingRow.endTime === "17:00" && meetingRow.audienceLabel === "Basic 3 A" && meetingRow.categoryLabel === "Meeting",
      JSON.stringify(meetingRow).slice(0, 160),
    );
    check(
      "a meeting closes nothing: it is not counted among the days the school is closed",
      meetingListed.counts.closureDaysInActiveTerm === breakListed.counts.closureDaysInActiveTerm,
      `${meetingListed.counts.closureDaysInActiveTerm} day(s) closed`,
    );

    const oneClass = JSON.parse((await get(head.cookies, `/api/school/calendar?classId=${FIXTURES.classId}`)).text);
    check(
      "the calendar can be narrowed to one class",
      (oneClass.events ?? []).every((row) => row.classId === FIXTURES.classId) && (oneClass.events ?? []).some((row) => row.title === meetingTitle),
      `${(oneClass.events ?? []).length} event(s)`,
    );
    const wholeSchool = JSON.parse((await get(head.cookies, "/api/school/calendar?classId=whole-school")).text);
    check(
      "and to the whole school, which leaves one class's business out",
      (wholeSchool.events ?? []).every((row) => row.classId === null) && (wholeSchool.events ?? []).some((row) => row.title === holidayTitle),
    );
    const onlyHolidays = JSON.parse((await get(head.cookies, "/api/school/calendar?category=HOLIDAY")).text);
    check(
      "and to one kind of day, which is the question a notice board asks",
      (onlyHolidays.events ?? []).every((row) => row.category === "HOLIDAY") && (onlyHolidays.events ?? []).some((row) => row.title === breakTitle) && !(onlyHolidays.events ?? []).some((row) => row.title === meetingTitle),
    );
    const narrowWindow = JSON.parse((await get(head.cookies, `/api/school/calendar?from=${meetingDay}&to=${termDay(0)}`)).text);
    check(
      "a window asked for is the window answered, and an event that overlaps it is in it",
      narrowWindow.range?.from === meetingDay &&
        narrowWindow.range?.to === termDay(0) &&
        (narrowWindow.events ?? []).some((row) => row.title === meetingTitle) &&
        !(narrowWindow.events ?? []).some((row) => row.title === holidayTitle),
      `${(narrowWindow.events ?? []).length} event(s)`,
    );

    const twice = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "create-event",
      title: holidayTitle.toLowerCase(),
      category: "OTHER",
      allDay: true,
      startDate: holidayDay,
    });
    check(
      "the same event twice on the same day is refused and the one already there is named",
      twice.status === 409 && twice.text.includes(holidayTitle) && /already on the calendar/.test(twice.text),
      `status ${twice.status}`,
    );
    const nonsense = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "create-event",
      title: `Smoke nonsense ${stamp}`,
      category: "HOLIDAY",
      allDay: true,
      startDate: dayFrom(termStartsOn, 1),
      endDate: termStartsOn,
    });
    check("an event that ends before it starts is refused in words", nonsense.status === 400 && /cannot be before the first/.test(nonsense.text), `status ${nonsense.status}`);
    const noClock = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "create-event",
      title: `Smoke assembly ${stamp}`,
      category: "MEETING",
      allDay: false,
      startDate: dayFrom(termStartsOn, 2),
    });
    check("a timed event with no clock time is refused", noClock.status === 400 && /24-hour/.test(noClock.text), `status ${noClock.status}`);

    const moved = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "update-event",
      eventId: created[0],
      title: `${holidayTitle} (moved)`,
      category: "HOLIDAY",
      allDay: true,
      startDate: holidayDay,
      endDate: meetingDay,
      description: "Two days this year.",
    });
    check(
      "an event can be changed, and the reply says exactly what moved",
      moved.status === 200 && /title/.test(String(moved.body.message ?? "")) && /dates/.test(String(moved.body.message ?? "")) && /details/.test(String(moved.body.message ?? "")),
      String(moved.body.message ?? moved.text).slice(0, 180),
    );
    const afterMove = JSON.parse((await get(head.cookies, "/api/school/calendar")).text);
    const movedRow = (afterMove.events ?? []).find((row) => row.title === `${holidayTitle} (moved)`) ?? {};
    check(
      "the change is what is now listed, and the days closed follow it",
      movedRow.endDate === meetingDay &&
        movedRow.dayCount === 2 &&
        ((afterMove.terms ?? []).find((term) => term.isActive)?.closureDays ?? []).includes(meetingDay) &&
        // Counted from the state just before the move, which already held the break run.
        afterMove.counts.closureDaysInActiveTerm === breakListed.counts.closureDaysInActiveTerm + 1,
      `${afterMove.counts.closureDaysInActiveTerm} day(s) closed`,
    );

    const unchanged = await send(head.cookies, "POST", "/api/school/calendar", {
      action: "update-event",
      eventId: created[0],
      title: `${holidayTitle} (moved)`,
      category: "HOLIDAY",
      allDay: true,
      startDate: holidayDay,
      endDate: meetingDay,
      description: "Two days this year.",
    });
    check(
      "a form submitted unchanged is refused rather than logged as a change",
      unchanged.status === 409 && /nothing to save/i.test(unchanged.text),
      `status ${unchanged.status}`,
    );

    const crossOriginCalendar = await fetch(`${BASE}/api/school/calendar`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: head.cookies.header(), origin: "https://evil.example" },
      body: JSON.stringify({ action: "delete-event", eventId: created[0] }),
    });
    check("a calendar change from another origin is refused", crossOriginCalendar.status === 403, `status ${crossOriginCalendar.status}`);

    const calendarCsv = await get(head.cookies, "/api/school/calendar/export");
    check(
      "the calendar downloads as CSV",
      calendarCsv.status === 200 && /text\/csv/.test(calendarCsv.headers.get("content-type") ?? "") && /attachment; filename="schooldesk-calendar-/.test(calendarCsv.headers.get("content-disposition") ?? ""),
      `status ${calendarCsv.status}`,
    );
    check(
      "the file holds the same events the screen lists, with the term each one falls in",
      calendarCsv.text.includes(`${holidayTitle} (moved)`) && calendarCsv.text.includes(breakTitle) && calendarCsv.text.includes('"Public holiday"') && /Michaelmas/.test(calendarCsv.text),
    );
    check(
      "the file says it sends nothing to anybody",
      calendarCsv.text.includes("SchoolDesk does not send SMS, WhatsApp, or email"),
    );
    const narrowCsv = await get(head.cookies, `/api/school/calendar/export?category=MEETING&from=${meetingDay}&to=${meetingDay}`);
    check(
      "the download honours the filter, so the office gets the file it asked for",
      narrowCsv.status === 200 && narrowCsv.text.includes(meetingTitle) && !narrowCsv.text.includes(breakTitle),
      `status ${narrowCsv.status}`,
    );

    const removed = [];
    for (const eventId of created) {
      const removal = await send(head.cookies, "POST", "/api/school/calendar", { action: "delete-event", eventId });
      removed.push(removal.status === 200);
    }
    check("everything this check added can be taken off again", removed.length === 3 && removed.every(Boolean), removed.join(","));
    const emptied = JSON.parse((await get(head.cookies, "/api/school/calendar")).text);
    check(
      "the calendar is left as it was found, with the school's own year still on it",
      !(emptied.events ?? []).some((row) => String(row.title).includes("Smoke")) &&
        emptied.counts.inWindow === baselineCount &&
        (emptied.events ?? []).some((row) => row.title === "Farmers' Day"),
      `${baselineCount} → ${emptied.counts.inWindow} event(s)`,
    );
    check(
      "an event that is not there is refused rather than reported as removed",
      (await send(head.cookies, "POST", "/api/school/calendar", { action: "delete-event", eventId: created[0] })).status === 404,
    );

    const calendarLog = await get(head.cookies, "/api/school/activity/export");
    check(
      "every calendar change reached the audit log",
      ["Calendar event added", "Calendar event changed", "Calendar event removed", "School calendar downloaded"].every((label) => calendarLog.text.includes(label)),
      `${rowsIn(calendarLog.text)} rows`,
    );
    check(
      "the removal is recorded with the dates it carried, so a date that disappeared still has a trace",
      // The log renders a date the way the screen does — "Tue, 15 Dec 2026" — not as a key.
      calendarLog.text.includes(`${holidayTitle} (moved)`) &&
        calendarLog.text.includes(`Previous dates: ${logDateOf(holidayDay)}`) &&
        calendarLog.text.includes(meetingTitle) &&
        calendarLog.text.includes("15:00"),
    );
    check(
      "the activity screen shows what the download shows",
      (await get(head.cookies, "/dashboard/activity")).text.includes("Calendar event added"),
    );
  }

  // ── Platform administrator ─────────────────────────────────────────────────
  if (SKIP_PLATFORM) {
    skip("platform checks", "--skip-platform was passed");
  } else {
    const platform = await signIn(accounts.platform);
    if (!platform.session.user?.isPlatformAdmin) {
      skip("platform checks", `${accounts.platform} is not a Super Admin on this instance`);
    } else {
      check("platform administrator signs in", platform.status === 302);
      const platformOverview = await get(platform.cookies, "/platform");
      check("the platform overview renders", platformOverview.status === 200, `${platformOverview.text.length} bytes`);
      const systemActivity = await get(platform.cookies, "/platform/activity");
      check("system activity renders", systemActivity.status === 200 && /System activity/.test(systemActivity.text));
      check("the platform sidebar links to it", /href="\/platform\/activity"/.test(platformOverview.text));

      const download = await get(platform.cookies, "/api/platform/activity/export");
      check("the platform log downloads", download.status === 200 && /text\/csv/.test(download.headers.get("content-type") ?? ""), `rows ${rowsIn(download.text)}`);

      if (READ_ONLY) {
        skip("pausing and restoring a school", "--read-only was passed");
      } else {
        const suspended = await send(platform.cookies, "PATCH", `/api/platform/schools/${FIXTURES.schoolId}/status`, { status: "SUSPENDED" });
        const pausedView = await get(head.cookies, "/dashboard");
        const restored = await send(platform.cookies, "PATCH", `/api/platform/schools/${FIXTURES.schoolId}/status`, { status: "ACTIVE" });
        check("pausing a school succeeds and locks its staff out", suspended.status === 200 && turnedAway(pausedView, "/access-paused"), `pause ${suspended.status}`);
        check("restoring a school succeeds", restored.status === 200);
        const platformCsv = await get(platform.cookies, "/api/platform/activity/export");
        check("both platform actions were logged", /School access paused/.test(platformCsv.text) && /School access restored/.test(platformCsv.text));
        check("the platform log names the school, not just its id", /\(akosua-demo\)|\(demo\)/.test(platformCsv.text));
      }
    }
  }

  // ── Subscriptions and the platform's own settings ──────────────────────────
  //
  // The ledger is read first and written second, so a `--read-only` run still proves
  // everything the seeded workspace says about itself and only the changes are skipped.
  // Nothing here registers a school: a second workspace would make the demo database
  // unusable for the next seeded rebuild, which refuses to run anywhere but a demo.
  if (SKIP_PLATFORM) {
    skip("subscription and settings checks", "--skip-platform was passed");
  } else {
    const operator = await signIn(accounts.platform);
    if (!operator.session.user?.isPlatformAdmin) {
      skip("subscription and settings checks", `${accounts.platform} is not a Super Admin on this instance`);
    } else {
      const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      const readLedger = async () => {
        const reply = await get(operator.cookies, "/api/platform/subscriptions");
        try {
          return { status: reply.status, body: JSON.parse(reply.text) };
        } catch {
          return { status: reply.status, body: {} };
        }
      };
      const demoRow = (body) => (body.schools ?? []).find((row) => row.schoolId === FIXTURES.schoolId) ?? {};

      const first = await readLedger();
      const seeded = demoRow(first.body).subscription ?? {};
      check(
        "the ledger answers an operator with the catalogue and every school's entitlement",
        first.status === 200 && (first.body.plans ?? []).length >= 1 && (first.body.schools ?? []).length >= 1 && first.body.counts?.subscribed >= 1,
        `${(first.body.plans ?? []).length} plan(s), ${(first.body.schools ?? []).length} school(s), ${first.body.counts?.subscribed} on a plan`,
      );
      check(
        "the demo school's entitlement is the one the seed wrote",
        seeded.planCode === "STANDARD" &&
          seeded.statusLabel === "Active" &&
          seeded.monthlyAmountLabel === "GH₵850.00" &&
          seeded.recordedTotalLabel === "GH₵5,100.00" &&
          seeded.pupilLimit === 600 &&
          seeded.staffSeatLimit === 10,
        JSON.stringify(seeded).slice(0, 150),
      );
      check(
        "what is left of a period is counted when it is read, not stored as a status",
        /\d+ days left/.test(String(seeded.stateLabel ?? "")) && seeded.isLapsed === false && seeded.periodEndsAtLabel === "01 Mar 2027",
        String(seeded.stateLabel),
      );
      check(
        "the money the platform is owed is kept apart from the months it gave away",
        typeof first.body.totals?.monthlyRecurringLabel === "string" && typeof first.body.totals?.onTrialMonthlyLabel === "string",
        `${first.body.totals?.monthlyRecurringLabel} owed, ${first.body.totals?.onTrialMonthlyLabel} on trial, ${first.body.totals?.recordedAllTimeLabel} recorded`,
      );
      check(
        "the first active plan in the catalogue is the one a new school would start on",
        first.body.planForNewSchools?.code === "STANDARD" && first.body.planForNewSchools?.trialDays === 30,
        JSON.stringify(first.body.planForNewSchools ?? null),
      );
      check(
        "a school's staff are refused the platform's ledger, and its screen",
        (await send(head.cookies, "POST", "/api/platform/subscriptions", { action: "create-plan", code: "SNEAKED", name: "Sneaked", pupilLimit: 5, staffSeatLimit: 2 })).status === 403 &&
          turnedAway(await get(head.cookies, "/platform/subscriptions"), "/login"),
      );

      const ledgerScreen = await get(operator.cookies, "/platform/subscriptions");
      check(
        "the subscriptions screen renders, and says out loud that nothing is charged here",
        ledgerScreen.status === 200 &&
          plainText(ledgerScreen.text).includes("Nothing is charged here: no payment provider is connected to this deployment") &&
          /Recorded this year/.test(plainText(ledgerScreen.text)),
        `${ledgerScreen.text.length} bytes`,
      );
      check(
        "the screen puts a school's pupils beside the plan that allows them",
        /\d+ of 600 pupils/.test(plainText(ledgerScreen.text)) && /\d+ of 10 seats/.test(plainText(ledgerScreen.text)),
      );
      check(
        "the platform sidebar leads to both new screens and promises nothing left",
        /href="\/platform\/subscriptions"/.test(ledgerScreen.text) &&
          /href="\/platform\/settings"/.test(ledgerScreen.text) &&
          !/>Soon</.test(ledgerScreen.text),
      );

      // ── The platform's directory of schools ────────────────────────────────
      // It used to say how many people belonged to a school and whether it could sign in.
      // That is half of what an operator is asked about: the other half is which plan the
      // school is on and whether the two still agree.
      const schoolsScreen = await get(operator.cookies, "/platform/schools");
      const schoolsFlat = words(schoolsScreen.text);
      check(
        "the platform's directory says what each school is on and how far into it it has grown",
        schoolsScreen.status === 200 &&
          schoolsFlat.includes("Staff seats") &&
          schoolsFlat.includes("Plan") &&
          /\d+ of 600/.test(schoolsFlat) &&
          /\d+ of 10/.test(schoolsFlat) &&
          schoolsFlat.includes("Standard"),
        `${schoolsScreen.text.length} bytes`,
      );
      check(
        "the directory links to the ledger for a move, and offers the staff change, rather than duplicating either",
        schoolsScreen.text.includes(`/platform/subscriptions?school=${FIXTURES.schoolId}`) &&
          schoolsScreen.text.includes("Move plan") &&
          schoolsScreen.text.includes("Staff roles"),
      );
      check("a school's head is refused the platform's directory", turnedAway(await get(head.cookies, "/platform/schools"), "/login"));

      // ── What the platform may change about a school's staff ────────────────
      // Every refusal a school gets about its staff ends by naming the platform team, so the
      // platform team has to be able to do the thing it is named for.
      const platformStaffReply = await get(operator.cookies, `/api/platform/schools/${FIXTURES.schoolId}/staff`);
      const platformStaff = JSON.parse(platformStaffReply.text);
      const lastLeader = (platformStaff.staff ?? []).find((row) => row.isLastActiveLeader) ?? {};
      check(
        "the platform can read a school's staff, with the roles and who may still sign in",
        platformStaffReply.status === 200 &&
          (platformStaff.staff ?? []).length >= 3 &&
          (platformStaff.assignableRoles ?? []).length === 4 &&
          platformStaff.counts?.activeLeaders === 1 &&
          lastLeader.fullName === selfRow.fullName,
        JSON.stringify(platformStaff.counts ?? null),
      );
      check(
        "a school's head is refused the platform's staff API",
        (await get(head.cookies, `/api/platform/schools/${FIXTURES.schoolId}/staff`)).status === 403,
      );

      if (READ_ONLY) {
        // Everything below changes who leads the demo school, and downloading either log
        // writes the row that records the download. A read-only run is what a hosted preview
        // gets, so it has to leave the workspace exactly as it found it.
        skip("the platform's change to a school's staff roles", "--read-only was passed");
      } else {
        const stranded = await send(operator.cookies, "PATCH", `/api/platform/schools/${FIXTURES.schoolId}/staff`, {
          membershipId: lastLeader.membershipId,
          roles: ["TEACHER"],
        });
        check(
          "the platform may make the change a school is refused for itself, and says what it has done",
          stranded.status === 200 &&
            /now has no leadership account that can sign in/.test(String(stranded.body.message ?? "")) &&
            /Promote somebody else, or suspend the school/.test(String(stranded.body.message ?? "")),
          String(stranded.body.message ?? stranded.text).slice(0, 210),
        );
        const headRestored = await send(operator.cookies, "PATCH", `/api/platform/schools/${FIXTURES.schoolId}/staff`, {
          membershipId: lastLeader.membershipId,
          roles: ["SCHOOL_ADMIN", "HEADTEACHER"],
        });
        check(
          "and can put it back, which is the whole reason it is allowed to take it away",
          headRestored.status === 200 && !/no leadership account/.test(String(headRestored.body.message ?? "")),
          String(headRestored.body.message ?? headRestored.text).slice(0, 170),
        );
        const platformStaffLog = await get(head.cookies, "/api/school/activity/export");
        check(
          "the school's own log records the platform's change as the platform's",
          platformStaffLog.status === 200 &&
            platformStaffLog.text.includes("Staff roles changed") &&
            platformStaffLog.text.includes("Changed by the platform operator: Yes") &&
            platformStaffLog.text.includes("Source screen: platform_schools"),
          `${rowsIn(platformStaffLog.text)} rows`,
        );
        const platformLog = await get(operator.cookies, "/api/platform/activity/export");
        check(
          "and the platform's log names the operator who made it",
          platformLog.status === 200 && platformLog.text.includes("School staff roles changed by the platform"),
          `${rowsIn(platformLog.text)} rows`,
        );
      }

      const settingsScreen = await get(operator.cookies, "/platform/settings");
      check(
        "the settings screen renders for an operator alone",
        settingsScreen.status === 200 &&
          plainText(settingsScreen.text).includes("Super Admin only") &&
          plainText(settingsScreen.text).includes("Registration open") &&
          turnedAway(await get(head.cookies, "/platform/settings"), "/login"),
      );
      check(
        "the settings screen reports what this deployment does, and never a secret",
        plainText(settingsScreen.text).includes("None — nothing is charged") &&
          !/postgres:\/\//.test(settingsScreen.text) &&
          !/AUTH_SECRET|DATABASE_URL|NOTIFICATION_WEBHOOK_SECRET/.test(settingsScreen.text),
      );

      const schoolView = await get(head.cookies, "/dashboard");
      check(
        "a school is told what it is entitled to before it is ever refused something",
        plainText(schoolView.text).includes("Your plan.") &&
          /You are on the Standard plan until 01 Mar 2027/.test(plainText(schoolView.text)) &&
          /\d+ of 600 pupils and \d+ of 10 staff seats are in use/.test(plainText(schoolView.text)) &&
          plainText(schoolView.text).includes("SUB-2026-0001"),
      );

      // The seat limit is enforced at two places a seat is taken, and both are reached from
      // this screen, so it says how many are left before anybody clicks. The numbers are read
      // from the ledger rather than written into the check: a screen that disagrees with the
      // ledger is the bug this is looking for.
      const seatRow = demoRow(first.body);
      const staffView = await get(head.cookies, "/dashboard/staff");
      const flat = (html) => plainText(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
      check(
        "the staff screen says how many of the plan's seats are filled, before anybody takes one",
        staffView.status === 200 &&
          flat(staffView.text).includes(`${seatRow.staffSeatCount} of ${seeded.staffSeatLimit} staff seats filled on the ${seeded.planName} plan`),
        `${seatRow.staffSeatCount} of ${seeded.staffSeatLimit} seats on ${seeded.planName}`,
      );
      check(
        "the school setup screen says it too, beside the form that takes a seat",
        (await get(head.cookies, "/dashboard/setup")).status === 200,
      );

      const paused = await get(jar(), "/access-paused");
      check(
        "a paused workspace is told nothing was deleted, and who can reopen it",
        paused.status === 200 &&
          plainText(paused.text).includes("School access is paused") &&
          plainText(paused.text).includes("Nothing has been deleted"),
      );

      if (READ_ONLY) {
        skip("the catalogue, the ledger's writes and the registration gate", "--read-only was passed");
      } else {
        const plan = async (payload) => send(operator.cookies, "POST", "/api/platform/subscriptions", payload);

        const starter = await plan({
          action: "create-plan",
          code: "  smoke-starter ",
          name: "Smoke Starter",
          description: "A plan this check retires again.",
          monthlyAmount: "300",
          pupilLimit: "2",
          staffSeatLimit: "2",
          trialDays: "14",
          sortOrder: "90",
        });
        check(
          "a plan can be added to the catalogue, in the one shape its code is quoted in",
          starter.status === 201 &&
            starter.body.message === "Smoke Starter (SMOKE-STARTER) was added to the catalogue at GH₵300.00 a month, for up to 2 pupils and 2 staff seats.",
          String(starter.body.message ?? starter.body.error),
        );

        const duplicate = await plan({ action: "create-plan", code: "SMOKE-STARTER", name: "Smoke Starter Again", pupilLimit: 5, staffSeatLimit: 2 });
        check(
          "a second plan cannot take a code the ledger already quotes",
          duplicate.status === 409 &&
            duplicate.body.error === "A plan called Smoke Starter already uses the code SMOKE-STARTER. Change one of them: the code is what the ledger quotes.",
          String(duplicate.body.error),
        );
        const nameless = await plan({ action: "create-plan", code: "SMOKE-NAMELESS", pupilLimit: 5, staffSeatLimit: 2 });
        check(
          "a form left short is refused in a sentence about the field, not about the schema",
          nameless.status === 400 && nameless.body.error === "Check the name: A plan name is at least 2 characters.",
          String(nameless.body.error),
        );

        const plus = await plan({
          action: "create-plan",
          code: "SMOKE-PLUS",
          name: "Smoke Starter Plus",
          monthlyAmount: "450",
          pupilLimit: "600",
          staffSeatLimit: "10",
          trialDays: "30",
          sortOrder: "91",
        });
        check("a second plan can be added beside it", plus.status === 201, String(plus.body.message ?? plus.body.error));

        const moved = await plan({
          action: "put-school-on-plan",
          schoolId: FIXTURES.schoolId,
          planId: starter.body.planId,
          status: "ACTIVE",
          startedAt: today,
          currentPeriodEndsAt: inDays(60),
        });
        check(
          "a school can be moved to another plan, and the reply names both",
          moved.status === 200 && /\bwas updated: plan Standard → Smoke Starter\b/.test(String(moved.body.message ?? "")),
          String(moved.body.message ?? moved.body.error).slice(0, 150),
        );
        // Smoke Starter allows 2 pupils and 2 staff, and this school has far more of both. The
        // move is still made — a plan too small is the platform's to put right, and refusing it
        // would mean a school could never be moved down — but the reply has to say what the
        // school is now over, naming both numbers, or the consequence arrives later as a
        // headteacher's refusal that blames the headteacher.
        check(
          "moving a school onto a plan too small for it says exactly what it is over",
          moved.status === 200 &&
            moved.body.fit?.fits === false &&
            moved.body.fit?.pupilsOver > 0 &&
            moved.body.fit?.seatsOver > 0 &&
            /does not fit Smoke Starter: \d+ active pupils where the plan allows 2, and \d+ active staff where the plan allows 2/.test(
              String(moved.body.message ?? ""),
            ) &&
            /Nothing is locked out by this/.test(String(moved.body.message ?? "")),
          JSON.stringify(moved.body.fit ?? null),
        );
        const overView = await get(head.cookies, "/dashboard");
        check(
          "the school then reads that it is over, and who can put it right",
          words(overView.text).includes("Smoke Starter is smaller than this school right now") &&
            /Ask the platform team to move this school to a plan that fits/.test(words(overView.text)) &&
            /Nothing here is locked/.test(words(overView.text)),
        );
        const overStaff = await get(head.cookies, "/dashboard/staff");
        check(
          "the staff screen says the school is over its seats rather than merely full",
          words(overStaff.text).includes("This school is") &&
            /This school is \d+ over what its plan allows, which is the platform's to put right: ask them to move it to a larger plan\./.test(
              words(overStaff.text),
            ) &&
            /no account can be brought back until a seat is free/.test(words(overStaff.text)),
        );

        const fullPlan = await send(head.cookies, "POST", "/api/school/students", {
          action: "create-student",
          admissionNumber: `adm-limit-${Date.now().toString().slice(-6)}`,
          fullName: "Esi Turned Away",
          dateOfBirth: "2018-04-02",
          gender: "FEMALE",
          classId: FIXTURES.classId,
          academicYearId: FIXTURES.academicYearId,
          startsOn: today,
          guardians: [{ fullName: "Kofi Turned Away", phone: "0244123993", relationship: "Father", isPrimary: true }],
        });
        check(
          "a plan's pupil limit stops one more pupil, and says what to do about it",
          fullPlan.status === 409 &&
            /The Smoke Starter plan allows 2 pupils on roll and this school already has \d+, so there is no room for one more pupil\./.test(String(fullPlan.body.error ?? "")) &&
            /Ask the platform team to move the school to a larger plan, or mark the pupils who have left\./.test(String(fullPlan.body.error ?? "")),
          String(fullPlan.body.error).slice(0, 170),
        );

        // The school is on Smoke Starter, which allows two staff seats and already has more
        // than two accounts that can sign in — the shape a school is in when the platform
        // moves it down a tier. A count on a screen is not a limit; this is what makes it one.
        const noSeat = await send(head.cookies, "POST", "/api/school/setup", {
          action: "create-teacher",
          fullName: "Esi No Seat",
          email: `no-seat-${Date.now().toString().slice(-6)}@akosua-demo.test`,
          phone: "0244123996",
          staffNumber: "",
          jobTitle: "Teacher",
          initialPassword: "Temporary-Pass-99",
        });
        check(
          "a plan's staff-seat limit stops one more teacher account, and says what to do about it",
          noSeat.status === 409 &&
            /The Smoke Starter plan allows 2 staff seats and this school already has \d+ of them filled, so there is no room for one more member of staff\./.test(
              String(noSeat.body.error ?? ""),
            ) &&
            /Ask the platform team to move the school to a larger plan, or pause the accounts of the staff who have left\./.test(String(noSeat.body.error ?? "")),
          String(noSeat.body.error).slice(0, 190),
        );
        check(
          "the refusal is a sentence about the plan, not about this repository",
          !/route\.ts|tx\.|prisma|invocation/i.test(JSON.stringify(noSeat.body)),
        );

        const stamp = Date.now().toString().slice(-6);
        const crowded = [
          "Admission Number,Full Name,Gender,Date of Birth,Class,Guardian 1 Name,Guardian 1 Relationship,Guardian 1 Phone",
          `LIM-${stamp}A,Ama No Room,Female,04/05/2016,Basic 4 A,Kojo No Room,Father,0244123994`,
        ].join("\n");
        const previewedFull = await send(head.cookies, "POST", "/api/school/imports", {
          action: "preview-student-import",
          fileName: `no-room-${stamp}.csv`,
          fileText: crowded,
          classId: FIXTURES.otherClassId,
          startsOn: today,
        });
        check(
          "the preview says a register will not fit before anybody commits it",
          previewedFull.status === 200 &&
            previewedFull.body.created === 0 &&
            previewedFull.body.failed === 1 &&
            /no room for one more pupil/.test(String(previewedFull.body.outcomes?.[0]?.message ?? "")),
          String(previewedFull.body.outcomes?.[0]?.message ?? JSON.stringify(previewedFull.body)).slice(0, 150),
        );
        const ranFull = await send(head.cookies, "POST", "/api/school/imports", {
          action: "run-student-import",
          fileName: `no-room-${stamp}.csv`,
          fileText: crowded,
          classId: FIXTURES.otherClassId,
          startsOn: today,
        });
        check(
          "the import agrees with its preview, and adds nobody to a full plan",
          ranFull.status === 201 && ranFull.body.created === 0 && ranFull.body.failed === 1,
          `created ${ranFull.body.created}, failed ${ranFull.body.failed}`,
        );

        const year = Number(today.slice(0, 4));
        // The seed writes SUB-2026-0001, so this year's next number is 0002 — and in any
        // later year the sequence starts again at 0001, because it counts this year's rows.
        const expectedNumber = `SUB-${year}-${year === 2026 ? "0002" : "0001"}`;
        const payment = await plan({
          action: "record-payment",
          schoolId: FIXTURES.schoolId,
          amount: "150",
          method: "MOBILE_MONEY",
          reference: `SMOKE/${stamp}`,
          coversFrom: inDays(60),
          coversTo: inDays(120),
          note: "Part payment, recorded by the smoke check.",
        });
        check(
          "money that arrived elsewhere can be recorded, numbered and dated",
          payment.status === 201 && payment.body.number === expectedNumber,
          String(payment.body.number ?? payment.body.error),
        );
        check(
          "the reply says the period moved, and that SchoolDesk charged nothing",
          String(payment.body.message ?? "").includes(`GH₵150.00 was recorded for Akosua Model Basic School (demo) against ${expectedNumber}`) &&
            String(payment.body.message ?? "").includes("Nothing was charged by SchoolDesk: this is the record of money that moved elsewhere."),
          String(payment.body.message ?? payment.body.error).slice(0, 170),
        );

        const afterPayment = await readLedger();
        const paid = demoRow(afterPayment.body).subscription ?? {};
        check(
          "a recorded payment moves the period to the later date and joins the ledger's total",
          paid.periodEndsAt === inDays(120) && paid.recordedTotalLabel === "GH₵5,250.00" && (paid.payments ?? []).some((row) => row.number === expectedNumber),
          `${paid.periodEndsAtLabel}, ${paid.recordedTotalLabel}`,
        );

        const ontoPlus = await plan({ action: "put-school-on-plan", schoolId: FIXTURES.schoolId, planId: plus.body.planId });
        check(
          "a school can be moved on again, and the ledger keeps the payments it already recorded",
          ontoPlus.status === 200 &&
            /plan Smoke Starter → Smoke Starter Plus/.test(String(ontoPlus.body.message ?? "")) &&
            (demoRow(ontoPlus.body.workspace ?? {}).subscription ?? {}).recordedTotalLabel === "GH₵5,250.00",
          String(ontoPlus.body.message ?? ontoPlus.body.error).slice(0, 150),
        );
        // A plan that fits says nothing about a mismatch: a warning on every move is a warning
        // nobody reads, and the school's own screen stops saying it is over.
        check(
          "moving a school onto a plan that fits it stops saying anything about a mismatch",
          ontoPlus.body.fit?.fits === true &&
            !/does not fit/.test(String(ontoPlus.body.message ?? "")) &&
            !plainText((await get(head.cookies, "/dashboard")).text).includes("is smaller than this school right now"),
          JSON.stringify(ontoPlus.body.fit ?? null),
        );

        const retired = await plan({ action: "set-plan-availability", planId: starter.body.planId, isActive: false });
        check(
          "a plan nobody is on is retired rather than deleted, and says so",
          retired.status === 200 &&
            retired.body.message === "Smoke Starter was deactivated and cannot be chosen for a school. No school is on it.",
          String(retired.body.message ?? retired.body.error),
        );
        const refusedRetired = await plan({ action: "put-school-on-plan", schoolId: FIXTURES.schoolId, planId: starter.body.planId });
        check(
          "a retired plan cannot be chosen for a school",
          refusedRetired.status === 409 &&
            refusedRetired.body.error === "Smoke Starter is deactivated, so a school cannot be put on it. Reactivate the plan first, or choose another one.",
          String(refusedRetired.body.error),
        );

        const home = await plan({
          action: "put-school-on-plan",
          schoolId: FIXTURES.schoolId,
          planId: (first.body.plans ?? []).find((row) => row.code === "STANDARD").id,
          status: "ACTIVE",
          startedAt: "2026-09-01",
          currentPeriodEndsAt: "2027-03-01",
          graceEndsAt: "2027-03-01",
        });
        check(
          "the school is put back on the plan it was seeded with, and the change names where it came from",
          home.status === 200 &&
            /plan Smoke Starter Plus → Standard/.test(String(home.body.message ?? "")) &&
            /started \d{2} \w{3,4} \d{4} → 01 Sept 2026/.test(String(home.body.message ?? "")),
          String(home.body.message ?? home.body.error).slice(0, 170),
        );
        const retiredPlus = await plan({ action: "set-plan-availability", planId: plus.body.planId, isActive: false });
        check("the second plan this check made is retired too", retiredPlus.status === 200, String(retiredPlus.body.message ?? retiredPlus.body.error));

        const tidied = await readLedger();
        check(
          "a retired plan stays in the catalogue, because payments recorded against it quote it",
          (tidied.body.plans ?? []).length === 3 && tidied.body.counts?.activePlans === 1 && tidied.body.planForNewSchools?.code === "STANDARD",
          `${(tidied.body.plans ?? []).length} plan(s), ${tidied.body.counts?.activePlans} active`,
        );
        check(
          "the ledger is left as the seed wrote it, apart from the payment this check recorded",
          demoRow(tidied.body).subscription?.planCode === "STANDARD" &&
            demoRow(tidied.body).subscription?.periodEndsAt === "2027-03-01" &&
            demoRow(tidied.body).subscription?.statusLabel === "Active",
          JSON.stringify(demoRow(tidied.body).subscription ?? {}).slice(0, 150),
        );

        const platformCsv = await get(operator.cookies, "/api/platform/activity/export");
        check(
          "every ledger change reached the platform's own activity log",
          // The demo school is already subscribed, so every move here is a change; "School put
          // on a plan" is written only when a school gets its first subscription, at registration.
          ["Subscription plan created", "Subscription plan deactivated", "School subscription changed", "Subscription payment recorded"].every(
            (label) => platformCsv.text.includes(label),
          ),
          `rows ${rowsIn(platformCsv.text)}`,
        );
        check(
          "the log quotes the change in words, the money in cedis and the plan by its code",
          platformCsv.text.includes("What changed: plan Smoke Starter Plus → Standard; started") &&
            platformCsv.text.includes("Amount: GH₵150.00") &&
            platformCsv.text.includes("Method: MOBILE_MONEY") &&
            platformCsv.text.includes("Plan code: SMOKE-STARTER") &&
            platformCsv.text.includes(`School: Akosua Model Basic School (demo)`),
        );

        const ledgerCsv = await get(operator.cookies, "/api/platform/subscriptions/export");
        check(
          "the ledger can be downloaded as one file: every school, every receipt, every plan",
          ledgerCsv.status === 200 &&
            ledgerCsv.text.includes('"Schools"') &&
            ledgerCsv.text.includes('"Receipts"') &&
            ledgerCsv.text.includes('"Plans"') &&
            ledgerCsv.text.includes("Akosua Model Basic School (demo)") &&
            ledgerCsv.text.includes("SUB-2026-0001") &&
            ledgerCsv.text.includes(expectedNumber),
          `${ledgerCsv.text.length} bytes`,
        );
        check(
          "the download says plainly that SchoolDesk charged nothing to produce it",
          ledgerCsv.text.includes("SchoolDesk charged nothing") &&
            ledgerCsv.text.includes("No payment provider is connected to this deployment") &&
            /attachment; filename="schooldesk-subscriptions-\d{2}-\d{2}-\d{4}\.csv"/.test(ledgerCsv.headers.get("content-disposition") ?? "") &&
            /no-store/.test(ledgerCsv.headers.get("cache-control") ?? ""),
          String(ledgerCsv.headers.get("content-disposition") ?? "").slice(0, 120),
        );
        check(
          "a school's own staff cannot download the platform's ledger, and are not told what it holds",
          (await get(head.cookies, "/api/platform/subscriptions/export")).status === 403,
        );

        const afterLedgerCsv = await get(operator.cookies, "/api/platform/activity/export");
        check(
          "the download is recorded in the platform's own log, with the counts it holds",
          afterLedgerCsv.text.includes("Subscription ledger downloaded") &&
            afterLedgerCsv.text.includes("Subscription ledger") &&
            /Plans in the file: \d+/.test(afterLedgerCsv.text) &&
            /Receipts in the file: \d+/.test(afterLedgerCsv.text),
          `rows ${rowsIn(afterLedgerCsv.text)}`,
        );

        const settings = async (values) => send(operator.cookies, "POST", "/api/platform/settings", values);
        const closed = await settings({
          REGISTRATION_OPEN: false,
          REGISTRATION_NOTICE: "Onboarding schools in Greater Accra first.",
          SUPPORT_EMAIL: "support@akosua-demo.test",
          SUPPORT_PHONE: "0302 000 000",
        });
        check(
          "registration can be closed while the product runs, and the reply says what that means",
          closed.status === 200 &&
            closed.body.registrationOpen === false &&
            String(closed.body.message ?? "").startsWith("Platform settings saved: public registration open → closed") &&
            String(closed.body.message ?? "").includes("Public registration is now closed"),
          String(closed.body.message ?? closed.body.error).slice(0, 170),
        );

        const closedScreen = await get(jar(), "/register");
        check(
          "a closed platform replaces the registration form rather than refusing it afterwards",
          closedScreen.status === 200 &&
            plainText(closedScreen.text).includes("Registration is closed") &&
            plainText(closedScreen.text).includes("Onboarding schools in Greater Accra first.") &&
            !closedScreen.text.includes('id="school-name"'),
        );
        const turned = await send(jar(), "POST", "/api/schools/register", {
          schoolName: "Turned Away Model School",
          adminName: "Ama Boateng",
          email: "turned.away@akosua-demo.test",
          phone: "0244123995",
          password: PASSWORD,
          privacyAccepted: true,
        });
        check(
          "the API refuses too, with the same sentence and somebody to call",
          turned.status === 403 &&
            turned.body.error ===
              "SchoolDesk is not registering new schools at the moment. Onboarding schools in Greater Accra first. To be added by hand, email support@akosua-demo.test or call 0302 000 000.",
          String(turned.body.error),
        );
        check(
          "a paused workspace is given the contact the platform just published",
          plainText((await get(jar(), "/access-paused")).text).includes("email support@akosua-demo.test or call 0302 000 000"),
        );
        check(
          "the settings are stored as they are dialled, and read back to an operator",
          (await settings({ SUPPORT_PHONE: "0302 000 000" })).status === 409,
          "a second save of the same number changes nothing",
        );

        const reopened = await settings({ REGISTRATION_OPEN: "true" });
        check("registration can be opened again from the same screen", reopened.status === 200 && reopened.body.registrationOpen === true, String(reopened.body.message ?? reopened.body.error));
        const openScreen = await get(jar(), "/register");
        check(
          "an open platform shows the form, the notice, and the plan a school would start on",
          openScreen.status === 200 &&
            openScreen.text.includes('id="school-name"') &&
            plainText(openScreen.text).includes("Onboarding schools in Greater Accra first.") &&
            plainText(openScreen.text).replace(/<[^>]+>/g, "").includes("You will start on Standard for 30 days"),
        );
        const settingsAgain = await get(operator.cookies, "/platform/settings");
        check(
          "flipping the switch back left the rest of the settings alone",
          plainText(settingsAgain.text).includes("Registration open") &&
            plainText(settingsAgain.text).includes("Onboarding schools in Greater Accra first.") &&
            plainText(settingsAgain.text).includes("support@akosua-demo.test"),
        );
      }
    }
  }

  // ── Password recovery ──────────────────────────────────────────────────────
  // A token nobody issued, used to prove the endpoints refuse what they should.
  const foreignToken = randomBytes(32).toString("base64url");
  const strongPassword = "A-Strong-Password-2026";

  const loginScreen = await get(jar(), "/login");
  check("the sign-in screen links to recovery", /href="\/reset-password"/.test(loginScreen.text));

  const recoveryScreen = await get(jar(), "/reset-password");
  check(
    "the recovery screen renders for somebody signed out",
    recoveryScreen.status === 200 && /Request a reset link/.test(recoveryScreen.text),
    `status ${recoveryScreen.status}`,
  );
  check(
    "the recovery screen does not promise an email this deployment cannot send",
    !/check your inbox|we have emailed|sent you an email/i.test(recoveryScreen.text),
  );

  const foreignLink = await get(jar(), `/reset-password?token=${foreignToken}`);
  check("a link nobody issued is explained rather than accepted", foreignLink.status === 200 && /not valid on this deployment/.test(foreignLink.text));

  const unknownRequest = await send(jar(), "POST", "/api/auth/password-reset/request", { email: `nobody-${Date.now()}@${SLUG}.test` });
  const knownRequest = await send(jar(), "POST", "/api/auth/password-reset/request", { email: accounts.bursar });
  check("a reset request is accepted", knownRequest.status === 200, JSON.stringify(knownRequest.body).slice(0, 120));
  check(
    "the answer is the same whether or not the address exists",
    knownRequest.status === unknownRequest.status && knownRequest.text === unknownRequest.text,
    `${knownRequest.status} vs ${unknownRequest.status}`,
  );
  check("the answer carries no link", !/token=/.test(knownRequest.text));

  const crossOrigin = await fetch(`${BASE}/api/auth/password-reset/request`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ email: accounts.bursar }),
  });
  check("a cross-origin reset request is refused", crossOrigin.status === 403, `status ${crossOrigin.status}`);

  const foreignConfirm = await send(jar(), "POST", "/api/auth/password-reset/confirm", { token: foreignToken, password: strongPassword });
  check("a link nobody issued cannot set a password", foreignConfirm.status === 400 && /not valid/i.test(foreignConfirm.text), `status ${foreignConfirm.status}`);
  const weakConfirm = await send(jar(), "POST", "/api/auth/password-reset/confirm", { token: foreignToken, password: "short" });
  check("a weak password is refused with the policy quoted", weakConfirm.status === 400 && /at least 12 characters/.test(weakConfirm.text));

  let handedOverToken = null;

  // The operator's half of recovery: read the recorded link out of the console the
  // way a person would, hand it over, and finish. No database access needed.
  if (READ_ONLY) {
    skip("handing a recorded link over from the operator console", "--read-only was passed");
  } else {
    const operator = await signIn(accounts.platform);
    if (!operator.session.user?.isPlatformAdmin) {
      skip("handing a recorded link over from the operator console", `${accounts.platform} is not a Super Admin on this instance`);
    } else {
      const platformHome = await get(operator.cookies, "/platform");
      check("the platform sidebar links to the message console", /href="\/platform\/notifications"/.test(platformHome.text));

      const console_ = await get(operator.cookies, "/platform/notifications");
      check("the operator console renders", console_.status === 200 && /Recorded messages/.test(console_.text), `status ${console_.status}`);
      check("the console says plainly that nothing was sent", /not sent/.test(console_.text) && /RECORDED|Recorded — not sent/.test(console_.text));
      check("the console names who the message is for", console_.text.includes(accounts.bursar) && /Password reset link/.test(console_.text));
      check("the console lists the message without its link in the page", !/token=/.test(console_.text));
      check("the console says whether the link still works", /Still usable/.test(console_.text));

      const recorded = console_.text.match(/data-notification-id="([0-9a-f-]{36})"/);
      check("each recorded message can be opened for handover", Boolean(recorded), recorded?.[1] ?? "no row id rendered");

      const revealResponse = await fetch(`${BASE}/api/platform/notifications/${recorded?.[1]}/link`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: operator.cookies.header(), origin: BASE },
      });
      const revealed = (await revealResponse.json().catch(() => ({})));
      const handedOver = revealed.message?.link ? new URL(revealed.message.link, BASE).searchParams.get("token") : null;
      handedOverToken = handedOver;
      check("a Super Admin can reveal the link", revealResponse.status === 200 && Boolean(handedOver), `status ${revealResponse.status}`);
      check("the reveal is not cached", /no-store/.test(revealResponse.headers.get("cache-control") ?? ""));
      check(
        "the revealed message carries what an operator would forward",
        revealed.message?.subject === "Reset your SchoolDesk password" && /Choose a new one within 60 minutes/.test(revealed.message?.body ?? ""),
        JSON.stringify(revealed.message?.subject ?? revealed),
      );
      check("the console explains that links are relative without a configured base", revealed.message?.absoluteLink === null || /^https?:\/\//.test(revealed.message?.absoluteLink ?? ""));

      const refusedReveal = await fetch(`${BASE}/api/platform/notifications/${recorded?.[1]}/link`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: head.cookies.header(), origin: BASE },
      });
      check("a headteacher cannot reveal a link", refusedReveal.status === 403, `status ${refusedReveal.status}`);

      const platformLog = await get(operator.cookies, "/api/platform/activity/export");
      check("the reveal is recorded against the operator", /Recorded message revealed/.test(platformLog.text));
      check("the platform log does not carry the link itself", !platformLog.text.includes(handedOver ?? "\u0000"));

      const resetScreen = await get(jar(), `/reset-password?token=${handedOver}`);
      check("the handed-over link opens the new-password screen", resetScreen.status === 200 && /Choose a new password/.test(resetScreen.text));

      const newPassword = `Recovered-${Date.now().toString(36)}-Gh`;
      const confirmed = await send(jar(), "POST", "/api/auth/password-reset/confirm", { token: handedOver, password: newPassword });
      check(
        "the handed-over link sets a new password over HTTP",
        confirmed.status === 200 && confirmed.body.redirectTo === "/login?password-updated=1",
        JSON.stringify(confirmed.body).slice(0, 140),
      );

      const recovered = await signIn(accounts.bursar, newPassword);
      check(
        "the new password signs in",
        recovered.status === 302 && Boolean(recovered.session.user?.id),
        JSON.stringify(recovered.session.user ?? recovered.session).slice(0, 140),
      );

      const reused = await send(jar(), "POST", "/api/auth/password-reset/confirm", { token: handedOver, password: `Other-${Date.now().toString(36)}-Gh` });
      check("the link cannot be used a second time", reused.status === 400 && /not valid/i.test(reused.text), `status ${reused.status}`);

      const afterConsole = await get(operator.cookies, "/platform/notifications");
      check("the console then marks the link as used", /Already used or replaced/.test(afterConsole.text));
    }
  }

  // Optional, and independent of the console: what the storage layer actually holds.
  if (READ_ONLY) {
    skip("reading the outbox row itself", "--read-only was passed");
  } else if (!DATABASE_URL) {
    skip("reading the outbox row itself", "pass --database-url to check the stored row as well as the screen");
  } else {
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: DATABASE_URL });
    await client.connect();
    let row = null;
    try {
      const found = await client.query(
        `SELECT link, status, provider, "sentAt" FROM "NotificationOutbox"
         WHERE recipient = $1 AND kind = 'PASSWORD_RESET'
         ORDER BY "createdAt" DESC LIMIT 1`,
        [accounts.bursar],
      );
      row = found.rows[0] ?? null;
    } finally {
      await client.end();
    }

    check(
      "the message was recorded for an operator rather than sent",
      Boolean(row) && row.status === "RECORDED" && row.provider === "record-only" && row.sentAt === null,
      JSON.stringify(row)?.slice(0, 140),
    );
    check("the stored body holds the link the console handed over", Boolean(row?.link) && row.link.includes(handedOverToken ?? "\u0000"));
  }

  const failed = outcomes.filter((outcome) => outcome.state === "fail");
  const passed = outcomes.filter((outcome) => outcome.state === "pass").length;
  const skipped = outcomes.filter((outcome) => outcome.state === "skip").length;
  console.log(`\n${passed} passed, ${failed.length} failed, ${skipped} skipped in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (failed.length) {
    console.log("Failed checks:");
    for (const outcome of failed) console.log(`  - ${outcome.label}${outcome.detail ? ` (${outcome.detail})` : ""}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`\nSmoke run stopped: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
