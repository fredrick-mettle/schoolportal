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
 *   --read-only       skip every write
 *   --skip-platform   skip the Super Admin checks
 *
 * Exits 1 if any check fails, 0 if every check passed or was skipped.
 */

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
const READ_ONLY = hasFlag("read-only");
const SKIP_PLATFORM = hasFlag("skip-platform");

const accounts = {
  head: flag("head-email") || process.env.SMOKE_HEAD_EMAIL || `head@${SLUG}.test`,
  teacher: flag("teacher-email") || process.env.SMOKE_TEACHER_EMAIL || `teacher@${SLUG}.test`,
  platform: flag("platform-email") || process.env.SMOKE_PLATFORM_EMAIL || `platform@${SLUG}.test`,
};

/** Ids from `scripts/demo/generate-seed.ts`, which are stable by construction. */
const FIXTURES = {
  schoolId: "5eed0000-0000-4000-8000-000000000001",
  classId: "5eed0000-0000-4000-8000-000000000015",
  academicYearId: "5eed0000-0000-4000-8000-000000000003",
  pupils: ["5eed0000-0000-4000-8000-000000000065", "5eed0000-0000-4000-8000-000000000066"],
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

async function signIn(email) {
  const cookies = jar();
  const csrfResponse = await fetch(`${BASE}/api/auth/csrf`);
  cookies.absorb(csrfResponse);
  const { csrfToken } = await csrfResponse.json();
  const response = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookies.header(), origin: BASE },
    body: new URLSearchParams({ csrfToken, email, password: PASSWORD, schoolCode: SLUG, json: "true" }),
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
