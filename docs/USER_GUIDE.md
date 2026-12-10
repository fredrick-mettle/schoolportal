# SchoolDesk user guide — Phases 1–20

## School administrator / headteacher

### Register and sign in

1. Open the SchoolDesk homepage and choose **Get started**.
2. Read the line under the form that says which plan you will start on — *You will start on Standard for 30 days. Nothing is charged here; no card details are asked for at any point.* The plan is whatever the platform has put first in its catalogue, and no card or mobile-money detail is asked for at any point in registration.
3. Enter the school name, administrator name, email, Ghana phone number, password, and privacy consent.
4. SchoolDesk creates an active school workspace, puts it on that plan as a trial in the same transaction, and displays its school code on the sign-in link.
5. Sign in with the administrator email and password. Use the school code if requested.

If the platform is not registering new schools at the moment, the form is replaced by a notice rather than refused after you have typed into it: it says registration is closed, quotes the reason the platform published, and gives the support email and phone to be added by hand. There is nothing to retry and nobody is told whether your address is already on the system.

### Recover a password

1. On the sign-in screen, choose **Forgot your password?** (or open `/reset-password`).
2. Enter the email address the account uses and choose **Request a reset link**. SchoolDesk gives the same answer whether or not that address has an account, so nothing is revealed about who is on the system.
3. Collect the link. **This deployment sends no email or SMS**: with no messaging provider connected, the link is written to the notification outbox as *recorded*, and a Super Admin hands it to you from **Platform → Recorded messages**. Once a provider is connected, the link arrives by email instead and this step disappears.
4. Open the link within an hour and choose a new password of at least 12 characters. It cannot be the password the account already uses.
5. Sign in with the new password. Opening the link does not sign anybody in, and the link works once: a new request cancels any previous one.

If the link says it is not valid, has already been used, or has expired, ask for a new one. Recovery also clears a sign-in throttle that repeated wrong passwords had set, so an account locked out by guessing is usable again immediately. Every request and every completed reset is written to the activity log (and to the platform log for an account with no school).

### Set up the school workspace

1. From **Overview**, choose **School setup**. Only a School Admin or Headteacher can open this page.
2. In **School profile**, add the contact/address details and headteacher name, then save.
3. In **Academic calendar**, create an academic year (for example, `2026/2027`) and add its terms. Term dates must fall inside the academic-year dates.
4. Select **Set active** on the current term. This also activates that term's academic year and marks the previously active term/year completed. A school may have at most one active year and one active term.
5. In **Classes & subjects**, add each class (for example, KG 1, Primary 4, or JHS 2), optional stream/level, and subjects. Archive a class/subject instead of deleting it; historical records are retained.
6. In **Teachers & assignments**, create a teacher account, then assign the teacher to an active class and subject for an academic year. Everything after the day they are hired — pausing an account when somebody leaves, correcting a staff number, moving a course between teachers, issuing a new initial password — is on **Staff & classes**, below. Above the form the tab says how many of your plan's staff seats are filled and how many are left, because a teacher account takes one; when there is no room the line turns red and says what to do, and creating the account is refused with the same words rather than failing silently.

Teacher accounts use an initial password set by the administrator. At first sign-in, the teacher must choose a new password before opening the school workspace; SchoolDesk then signs them out, and they sign in again with that new password. SchoolDesk does **not** email, SMS, or WhatsApp credentials. Share the initial password through a secure school-approved channel; it is not sent or shown by any provider. A teacher who later forgets that password recovers it themselves — see **Recover a password** above — but provider-backed invitations are not implemented, so the first password still travels by hand. SchoolDesk does not record a teacher's privacy-notice acknowledgment, so the school must provide its staff privacy notice and determine the appropriate lawful basis for entering staff details.

All profile, calendar, class, subject, teacher, and assignment changes are validated on the server, scoped to the signed-in school, and written to the school audit log. Do not share a staff login between people.

### Manage staff, classes, and who may sign in

1. Open **Staff & classes**. Every role the school employs can read it — School Admins, Headteachers, Bursars and Teachers — because who teaches what is not a secret. Only a School Admin or Headteacher can change anything, and the screen says which of the two you are looking at: *Leadership can make changes* or *Read-only directory*.
2. Read the counts first: **Members of staff**, **Can sign in**, **Paused**, **Teaching assignments**, and **Courses needing attention**. Under them a line says how many of your plan's staff seats are filled — *4 of 10 staff seats filled on the Standard plan* — because pausing an account frees a seat and bringing one back takes one. A school with no subscription has no seat limit and sees no line. Each person is a card with their roles, job title, staff number, contact details (leadership only), the courses they hold with the academic year each belongs to, and — if their account has been paused or brought back — when and why, in the words whoever did it typed.
3. If the amber panel **Courses that look covered and are not** appears, read it before anything else. A course whose teacher cannot sign in still counts as assigned, so it looks covered on every list in SchoolDesk while nobody marks it. Each line names the course and the teacher, and each one needs a teacher or needs removing.
4. **Pause account** — for somebody who has left, or who should not sign in while a matter is looked into. You must say why, in at least three characters; the reason is stored and shown on their card afterwards, so it can be read back by somebody who was not there. Pausing stops sign-in immediately. It deletes nothing: their registers, marks, receipts and audit rows stay and still name them.
5. **Reactivate** — brings the account back, and takes a staff seat with it. The reason recorded for the pause is kept rather than cleared, and the card then reads *Reactivated on…* with the same date. If every seat your plan allows is already filled, the reactivation is refused with the plan named and both numbers in the sentence — bring somebody else's pause back later, or ask the platform team to move the school to a larger plan.
6. **Edit details** — corrects a staff number or a job title. A staff number another member of staff already holds is refused rather than quietly shared, and saving what the record already says is refused too, so the audit log holds changes rather than clicks.
7. **Move** on a course hands it to another teacher, who must be in this school and able to sign in. Assessments and every mark already recorded stay with the course; only who may add to them changes. **Remove** takes the course away from everybody — marks already saved are kept, and the course stops being teachable, so a teacher who no longer holds it is refused it by the results screen.
8. **New password** issues a fresh initial password for a teacher's account. It must be at least 12 characters, the person must change it at first sign-in, and any password-reset link already issued to them is cancelled at the same moment. SchoolDesk does not send it: share it through a channel your school approves.

Three refusals are deliberate and are explained on the card rather than hidden:

- **You cannot change your own account from here.** Use **Account → Password** for your own password, and ask another administrator if your own account genuinely needs pausing.
- **An administrator's password is changed by them, through recovery, or by the platform operator — not by a colleague.** One administrator setting another's password is an account takeover with an audit row attached, so leadership accounts recover themselves at `/reset-password`.
- **This is the last leadership account that can sign in.** Pausing it would leave the workspace with nobody able to administer it. Bring somebody else up first, or ask the platform operator. Reactivating an account is never blocked by this rule, so a school that is already stranded can always be recovered.
- **There is no room for one more member of staff.** Your plan allows a number of staff seats and every one is filled. The refusal names the plan and both numbers, and gives the two ways out: ask the platform team to move the school to a larger plan, or pause the accounts of the staff who have left. It reaches you from creating a teacher account in **School setup** and from reactivating a paused one here — the second because pausing somebody, hiring their replacement and then bringing the first one back would otherwise walk straight past the limit. A school already above its limit when the platform moves it to a smaller plan keeps working; it is the next account that is refused, not the staff list itself.

A parent or guardian is not a member of staff and never appears here; their access belongs to the pupil's record. Promoting a teacher to headteacher is not a school-side action at all — ask the platform operator. Every pause, reactivation, detail change, course move, course removal and password reset is written to the school audit log (**Activity**), naming the person changed and the person who changed them, and never containing a password.

### Keep the school calendar

1. Open **Calendar**. Every role the school employs can read it — School Admins, Headteachers, Bursars and Teachers — because when the school is closed is not a leadership secret. Only a School Admin or Headteacher can add, change or remove an event, and the screen says which of the two you are looking at: *Leadership can make changes* or *Read-only calendar*.
2. Read the counts first: **In this window**, **Still to come**, **This month**, **Holidays ahead**, and **Days closed in *the running term***. Events are listed month by month, each one with its kind, its dates, who it is for, and the term it falls in — or *outside any term on record*, which is usually a vacation activity and sometimes a term nobody has created yet.
3. If the amber panel **N days in *the running term* are marked as a whole-school holiday** appears, those are the days no register is expected and no marks are owed for. The count is a fact about the term, not about the window you are looking at: it is counted from every whole-school public holiday on the calendar, so narrowing the window to November or filtering to meetings does not make a holiday in October stop closing the school. Taking a holiday off the calendar takes the day off the list.
4. **Add an event**. Give it a title somebody can read on a notice board (at most 120 characters) and choose the **Kind of day**: *Public holiday*, *Examination*, *Meeting*, *Staff / inset day*, *Sports & culture*, or *Other*. The kind is what the list can be filtered by, and only a whole-school public holiday counts as a day the school is closed.
5. Choose **Whole school** or one class as the audience. A class narrows an event to one register — an excursion, a class meeting with its parents — and does not close the school. Archived classes are not offered, and an event pointed at one is refused.
6. Say when. Leave **A whole day, or whole days** ticked for a holiday or an inset day: pick the first day, and the last one too if it runs. The last day is included, so Monday to Friday is five days. Untick it for an event with a clock time — a meeting at 15:00 — and give a start time; a finishing time is optional, because an assembly that starts at 07:30 needs no invented hour. An event may not span more than 120 days: a term or a vacation belongs in **School setup → Academic years & terms**, not here.
7. **Details** are optional and are read on the screen and in the download. Nothing is ever sent to anybody from this screen — no parent, no teacher, no provider — so a holiday that families need to hear about is still an announcement from **Messages**.
8. **Change** an event and the reply says exactly what moved: *Speech Day was updated: title “Speech Day” → “Speech and Prize-Giving Day”, dates Fri, 11 Dec 2026 → Sat, 12 Dec 2026 – 13 Dec 2026 (2 days).* Saving what the record already says is refused rather than logged, so the audit log holds changes and not clicks.
9. **Remove** an event and confirm. Removing it does not undo anything that happened on the day: registers already saved, marks already recorded and messages already recorded all stay. The removal is written to the activity log with the dates and the class the event carried, so a date that disappears from the calendar still has a trace of having been there and of who took it away.
10. **Narrow the window** to a period, a kind of day, or an audience — the calendar reads a month behind today and a year ahead unless you ask for another window, and an event that overlaps the window is in it even if it started before it. **Download CSV** exports exactly what you are looking at: dates, times, day count, title, kind, audience, term, academic year and details, with the file itself saying that SchoolDesk sends nothing.

Four refusals are deliberate and are written in words rather than left to a database error:

- **The same event twice on the same day** is refused and names the one already there, so *Eid al-Fitr* appears once on the notice board instead of twice with the office arguing about which is right. Change the one that is there.
- **An event that ends before it starts**, a **timed event with no clock time**, or one that **ends before it starts on the same day** — each is refused with the sentence that explains it, and nothing is written.
- **A date nobody means** (30 February, a year outside 1990–2100) is refused as a typo rather than stored.
- **An event longer than 120 days** is refused with the ceiling quoted, because a term is not an event.

The academic years and terms themselves are set in **School setup**, and this screen reads them: it labels each event with the term that contains it and counts the closed days against the term that is running. Two screens that could both move a term date would be two screens that could disagree. Every addition, change, removal and download is written to the school audit log (**Activity**), naming the event, the person who changed it, and — for a removal — the dates it carried.

### Manage students and guardian contacts

1. Open **Students** from the school workspace. The directory is restricted to School Admins and Headteachers.
2. If the school has no active academic year or class, finish those steps in **School setup** first.
3. Enter a unique admission number, student name, optional date of birth/gender, class, active academic year, and enrollment start date.
4. Optionally add up to four guardian contacts with a Ghana phone number, relationship, optional email, and one primary contact. Duplicate contact details already tied to an incompatible account are rejected for review.
5. Search by name or admission number; search terms are sent in the request body and are not added to the page URL. Edit a student profile or mark a student as left/archive the record. These actions close any current enrollment but retain history; records are not hard-deleted.

An active student record may carry one private profile photograph. Open the student’s details and use **Student photo** to upload a JPEG, PNG, or WebP image of at most 2 MB, replace the stored image, or remove it. Photos are stored inside the school’s own database records, are visible only to School Admins, Headteachers, and Teachers, and can only be changed by a School Admin or Headteacher; uploads and removals are audit-logged. Photographs are still not shown to parents because parent access is not enabled. Obtain the school’s required parental consent before attaching a child’s image.

**Guardian contacts.** Open a student's details to add, correct, or unlink a contact without re-creating the student. A contact is identified by their Ghana phone number, so re-entering a number that already belongs to a guardian in the school links that same person rather than creating a second one; if that guardian is already linked to the child, the existing link is updated instead of duplicated. Up to four contacts may be linked, and exactly one may be marked primary — the office uses that contact first. Unlinking removes only this child's link: the guardian account, their other children, and all history stay in the records. Name and email live on the guardian's SchoolDesk account, so they can only be changed here while that account belongs to this school alone.

Guardian contacts are stored as invited school memberships for future parent access. They cannot sign in yet; no OTP, SMS, WhatsApp message, or invitation is sent. Class transfers and re-enrollment are not implemented; a whole register can be added at once, and the next section says how.

**Guardian consent.** In the same panel, record the school's consent decision for processing that child's data: how it was collected (signed form, verbal statement witnessed by staff, WhatsApp/SMS reply, email, or another documented method), the date it was collected, and an optional reference such as a form number. A partially completed record is rejected, and a future collection date is refused. The student list shows who is still missing consent, and clearing a record is explicit and audit-logged. This is the school's own record of a decision — not an electronic signature, not a legal opinion, and not a substitute for delivering a privacy notice. Recording consent never blocks the rest of the workspace; the school decides what an unconsented record may be used for.

### Import a register from a spreadsheet

1. Open **Students**, then **Import a register** (School Admins and Headteachers only), and download the template. Fill in one line per pupil and keep the header row: the columns are matched by name, so `Admission No`, `admission_number` and `Pupil Name` are all understood, and any column the importer does not know is listed as ignored rather than read into the wrong field.
2. Choose the file, the class these pupils join, and the enrolment date. The date must fall inside the active academic year, which the screen states. Pick a different class per file, or put a `Class` column in the file and name one of the school's active classes per row — that is how one file carries a whole intake across several registers.
3. Press **Check the file first**. Every row comes back with the line number it came from and one of three outcomes: **added**, **skipped** (already enrolled, so nothing was changed), or **not added**, with the reason in words. Nothing has been written at this point — the check runs the real import and then undoes it, so what it shows is what the import will do, not a guess.
4. Read the list, fix the spreadsheet, and check again if anything needs fixing. The **Import the pupils** button only unlocks once the file, the class and the date are still the ones that were checked; change any of them and the check is thrown away.
5. Press **Import the pupils**. Rows that can be written are written; rows that cannot are reported and the rest of the file carries on. Under the list, **Recent imports** keeps every file this school uploaded with its counts and who uploaded it, and each one opens to show what happened to every row — which is the answer to "what did the office do with that register" the following morning.

**What each column accepts.** `Admission Number` and `Full Name` are required; an admission number is unique in the school and its case is ignored, so `adm-14` and `ADM-14` are the same pupil. `Gender` takes Female, Male or empty. `Date of Birth` takes `dd/mm/yyyy` or `yyyy-mm-dd`, and a date that is not a real calendar date, or is in the future, is refused rather than guessed. `Guardian 1` to `Guardian 4` each take a name, a relationship such as Mother or Father, and a Ghana phone number; Guardian 1 becomes the primary contact, and empty slots are simply skipped. A phone number may be written `0244 000 000`, `+233244000000` or `233244000000`, but two guardians on the same row cannot share one.

**What it will not do.** A guardian phone number that already belongs to a member of staff, to a disabled account, or to an account that has set a password is refused on that row — the number identifies a person, and the importer will not quietly re-assign one. An import only ever adds: it does not rename a pupil, move one to another class, or change a guardian, and a file that tries is refused row by row rather than half-applied. A file carries at most 200 pupils and 1 MB, because one import has to finish inside one request; a whole-school roll is imported one class at a time, which is how the office usually has it anyway. Marks import from the **Results** screen instead, because a mark belongs to an assessment; report cards, staff and fee structures are not imported.

### Manage class fees and invoices

School Admins and Headteachers can use **School fees**, as can the Bursar. Teachers and parents cannot access the finance workspace.

1. In **Fee structures and invoices**, create one fee structure for a class and planned/active term. Add a name and one or more fee items with amounts in Ghana cedis. Mark an item optional when it should not be included in the standard invoice.
2. Review the required lines and save. You may edit a structure until invoices have been generated. After that, its fee items are locked to preserve the invoice history.
3. Select the saved structure and choose an optional due date within the term. **Generate missing invoices** applies required fee lines to active students who have a current enrollment in that class for the term's academic year. Optional items are not automatically billed. Students who already have an invoice for that term are skipped; rerunning generation does not create duplicates or overwrite invoices.
4. Search invoices by invoice number, admission number, or student name. Search is sent in the request body rather than included in the page URL. The page returns at most 100 matches at a time.
5. To enter a payment, select an open invoice and record the amount received. Cash is available without a provider reference; MoMo and bank-transfer entries require a transaction reference. A payment may be a partial instalment, but cannot exceed the invoice balance. Each receipt is allocated to that one invoice.
6. Check the receipt number in the recent payment list. Repeated submission with the same request ID is protected against creating a duplicate.

Only record money the school has received and verified. This screen records the school's report of a payment; it does not connect to a bank, verify MoMo, process online checkout, or send a receipt to a parent.

**Exporting invoices and receipts.** Use **Invoice CSV** or **Receipt CSV** in the page header to download the school's own records as a spreadsheet file. Add a term filter first if you want one term only. The invoice file lists each invoice with its billed total, recorded discount and reason, amount paid, and outstanding balance; voided invoices are left out. The receipt file lists one row per receipt — a receipt allocated across several invoices is shown once with its invoice count — and separates recorded totals from reversed ones, with the reversal reason. Both files carry the school name, scope, and totals in their header rows, are capped at 1,000 rows with a warning row when a file would be longer, and note that no payment provider was contacted. Each download is audit-logged.

**Discounts and waivers.** Under **Discounts and waivers**, choose the invoice, enter the *total* discount you want on that invoice (not an extra amount), and give a reason such as a scholarship or partial waiver. A discount lowers the amount due, cannot remove the whole invoice balance, and cannot fall below what the student has already paid. Enter `0.00` to remove an existing discount. The invoice status and school totals recalculate, and every change is audit-logged.

**Reversing a payment.** Under **Reverse a payment**, choose the recorded receipt and explain why (for example, a duplicate entry or a transfer that bounced). The receipt amount returns to the student balance, the invoice status recalculates, and the payment row stays on file marked as reversed with your reason and the time of the correction. Payment amounts, receipt numbers, and allocations can never be edited or deleted — reverse the entry and record a new payment instead. Reversing does not move money: refund the payer through the school's normal process and keep their proof of the reversal. Provider-backed refunds and online checkout are not enabled.

### Mark daily attendance

1. Open **Attendance**. School Admins and Headteachers can choose any active class. Teachers can only see classes assigned to them for the active academic year; Bursars and Parents cannot access the page.
2. Choose a class and a date within the active term. Future dates and dates outside the active term are not editable. The roster includes active students enrolled in that class on the selected date.
3. Select **Present**, **Absent**, **Late**, or **Excused** for each student. New rows start unmarked, and saving leaves unmarked students unchanged. **Mark all present** is an explicit shortcut if the whole class is present.
4. Save marks. The default school lock window allows changes for today and the previous three calendar days. Older dates are read-only; the lock window cannot currently be changed in the UI. Existing marks can be corrected within the open window by selecting the right status, but cannot be cleared/deleted.
5. Optional notes should be brief. Do not enter sensitive health or personal details. Attendance changes are recorded in the school audit log. No parent alerts or messages are sent.

The school overview's attendance totals and seven-day chart update from saved attendance records.

### Read an attendance term report

1. On the attendance screen, choose **Term report** (or open **Attendance → Term report**) and pick a class and a term. School Admins and Headteachers see every active class; Teachers see the classes assigned to them for that term's academic year.
2. Read the summary cards first: how many days of registers exist for the term, how many students are on the report, the class presence rate, and the number of unexcused absence days. Rates cover only days that were actually registered, so a term with no marks says "No marks yet" instead of 0%, and an unregistered day is never counted as an absence.
3. The per-student table shows present, absent, late, and excused day counts, days marked, presence and absence rates, and the last day marked, with class totals in the last row. A late arrival counts as attended; an excused day is not treated as an unexcused absence.
4. Choose **Print report** for a paper copy or **Download CSV** for a spreadsheet. The download contains the same numbers as the screen, plus an **on follow-up list** flag, and it includes no contact details except in the follow-up section described below.
5. A class with more than 500 students is not shown on screen; the CSV export (up to 5,000 students) is the way to review a roster that large.

**Absence follow-up list.** A School Admin or Headteacher can turn on absence alerts in **School setup → School profile**: choose the threshold in days (1–20; three days by default). When it is on, the term report lists every student whose recorded absences have reached that threshold, with their last absent day, the primary guardian's name and number, and whether consent is recorded — so the class teacher and office can follow up in their own process. The list is a worklist inside the school, and the report says so. From **Messages** a School Admin or Headteacher can turn it into one recorded text per guardian — see [Publish an announcement and record absence alerts](#publish-an-announcement-and-record-absence-alerts) — but this deployment still sends nothing, so the office makes the call either way. Teachers can read the list but cannot change the school threshold. Rosters, not registers, drive the list: a child with no mark on any day is reported as "no marks" rather than as absent.

### Publish an announcement and record absence alerts

Open **Messages** in the school sidebar. Only a School Admin or Headteacher can open it; a Teacher sees the absence follow-up list on the term report but cannot message parents on the school's behalf.

**Publish an announcement**

1. Write a **Title** (up to 120 characters) and the **Message** itself (up to 480). The screen counts both as you type and estimates how many SMS segments the message will cost, because a long one is paid for twice.
2. Choose the **Audience**. **Guardians** are texted on the number the office recorded against each pupil; **Staff** are emailed on the address they sign in with. Guardians can be sent as **SMS** or **WhatsApp**; staff are always emailed, since that is the only address the school holds for them.
3. For guardians, choose a **Class** or leave it at **Whole school**. A class narrows the message to the guardians of pupils currently enrolled in it — it does not apply to staff, who are not organised by class.
4. Choose **Publish announcement**. SchoolDesk records **one message per person**, and the answer says exactly what happened: how many people were reached, and how many contacts had no phone number or email address on file and so received nothing. That second number is the household somebody has to phone.
5. Nothing is sent on this deployment. Every message is written to the notification outbox as *Recorded — not sent*, and a Super Admin hands it on from **Platform → Recorded messages** — the same way an initial password or a reset link is handed over today. Once a delivery provider is connected, the same publish sends instead, and the answer reports what was sent and what failed.
6. The announcement appears under **Announcements** with its audience, class, message count, who published it and when. **Withdraw** marks it withdrawn: the messages already recorded are kept, because a record of what the school said is not something the school can tidy up.
7. At most 400 messages are recorded by one action. A whole-school publish above that is refused with a message asking you to narrow it to one class.

**Record absence alerts**

1. Choose a **Class** and press **Record absence alerts**. SchoolDesk takes the pupils from the term report's own follow-up list — the ones whose recorded absences have reached the threshold the school set in **School setup → School profile** — so the alerts can never disagree with the report you were just reading.
2. Each guardian receives one text naming the pupil and the class, the number of absent days this term, the last day marked absent, the school's own threshold, and one thing to do: contact the school office.
3. Alerts are recorded **once per pupil per day**. Pressing the button again — or twice by accident in two tabs — records nothing new and tells you so, rather than texting a parent twice. The next day, a pupil still on the list is alerted again.
4. Pupils on the list whose guardian has no phone number on file are counted in the answer and not messaged; the follow-up list on the term report shows who they are.
5. **See the follow-up list first** links to the term report for that class. If absence alerts are switched off for the school, the button says so and records nothing — turn them on in **School setup**.

**Read what the school has recorded.** Under **Recorded messages** the school sees its own copy of the outbox, newest first, 25 at a time: the kind of message, who it was for, the number or address it was recorded against, the channel, when, its status, and the full text. A message that failed carries the reason. This list is the school's own rows only; a Super Admin sees every school's under **Platform → Recorded messages**.

Every publish, withdrawal and alert run is written to the **Activity log** as *Announcement published*, *Announcement withdrawn* or *Absence alerts recorded*, with the audience, channel, class, message count and contacts without a number.

### Enter marks and configure assessment grades

1. Open **Results**. School Admins and Headteachers can work with active class/subject assignments for the current academic year. Teachers can only use class/subject pairs assigned to them; Bursars and Parents cannot access the workspace.
2. Before or after entering raw marks, a School Admin or Headteacher can configure **Assessment grade scale** for the active academic year. Add the grade labels and minimum percentage thresholds approved by the school; SchoolDesk supplies no default grading policy. Include one 0% threshold. Thresholds are inclusive, and the highest threshold less than or equal to a student's percentage applies.
3. Choose a class and subject, then create an assessment with a short title, a date inside the active term, and a maximum mark from 0.01 to 1,000. Assessment titles must be unique within that class, subject, and term.
4. Enter each student's mark from zero up to the assessment maximum, using at most two decimal places. The roster includes active students whose current class enrollment covers the assessment date. A class roster over 500 students is not editable. If a scale is configured, the page previews the derived grade for that assessment mark.
5. Save the entered marks. Blank students are left unchanged. Existing marks can be corrected while the term and year remain active, but cannot be cleared or deleted. Changes are recorded in the school audit log.
6. Choose **Export CSV** to download the selected assessment roster and raw marks. Students enrolled on the assessment date are included; a blank score means no mark was entered. The export remains raw marks (not grade results), is audit-logged, and is limited to 500 students.

A per-assessment percentage is calculated as `score ÷ maximum × 100`, rounded half-up to the nearest 0.01 percentage point. A mark correction updates its derived grade. The first scale may be configured after marks exist and then applies to those marks. Once any grade scale exists and at least one mark has been saved in that academic year, the scale becomes read-only for that year.

Every assessment carries a **term weight** (1 by default) that decides how strongly it counts. Set it when creating the assessment, or use **Change weight** on the assessment screen while results are not finalized; a weight of 0.5 counts half as much as 1 and a weight of 2 counts twice. Percentages are computed against each assessment's own maximum first, so a 12.5 out of 25 quiz and a 40 out of 80 test contribute the same percentage at equal weight.

The **Term result preview** for the selected class/subject combines eligible assessments by those weights. A student is eligible for an assessment only when currently enrolled in that class on its date. If any eligible assessment mark is missing, the preview shows **Incomplete**—it does not assume zero. Complete averages are rounded half-up to 0.01% and use the configured grade bands when available. The preview recalculates from saved marks until results are finalized. Parent access and result notifications are not enabled.

To finalize, choose **Finalize term results** for the selected class and subject in the active term. School Admins, Headteachers, and the assigned teacher may finalize; incomplete students are included with their incomplete status preserved. Finalization saves a frozen snapshot and locks assessments and marks for that class and subject. Only a School Admin or Headteacher can choose **Reopen results**; reopening is audited and allows corrections only while the term and academic year remain active. Reopening does not reactivate a completed term or year. Finalized results are internal staff snapshots until a parent portal exists.

### Import a mark book from a spreadsheet

Marks are entered one assessment at a time, and a class of forty is forty numbers typed into a browser. **Results → Import a mark book** takes the same numbers from a spreadsheet. School Admins, Headteachers, and the teacher assigned to that class and subject can use it; a Bursar or a Parent cannot.

1. Create the assessment first, on the **Results** screen. An import never creates one, because a mark only means something against a dated assessment with a maximum.
2. Open **Import a mark book** and choose the class and subject, then the assessment. The screen will not accept a file until an assessment is chosen, and it says why: the file carries marks, not a class, a subject, a term or a title, so the assessment is the one thing the school has to state.
3. Get the file. Either download the template (`Admission Number`, `Student Name`, `Score`) and fill it in, or — the better round trip — press **Export CSV** on the assessment, which downloads the roster with those three columns plus nine context columns, fill in the `Score` column offline, and upload that same file back. The context columns are reported as ignored rather than read into anything.
4. Press **Check the file first**. Every row comes back with the line number it came from and one of three outcomes: **saved**, **left as it was**, or **not saved**, with the reason in words. Under the list the screen also counts the pupils in this assessment the file did not mention at all, and how many still have no mark after the import — a file covering half a class is not an error, but it should not look like a finished register either. Nothing has been written: the check runs the real import and then undoes it.
5. Read the list, fix the spreadsheet, and check again. **Import the marks** only unlocks once the file and the assessment are still the ones that were checked; change either and the check is thrown away.
6. Press **Import the marks**. Rows that can be saved are saved; rows that cannot are reported and the rest of the file carries on. **Recent marks files** keeps every file this school uploaded with its counts, which assessment it went into, and who uploaded it, and each one opens to show what happened to every row.

**What each column accepts.** `Admission Number` is required, unique in the school, and matched without regard to case; `Admission No`, `Index Number` and `Pupil Number` are all understood. `Student Name` is optional, but when it is there it is checked against the register and a row whose name does not match the admission number is refused rather than saved — a transposed row of numbers is the one mistake nobody can see afterwards. `Score` takes a number from 0 up to the assessment's maximum, to at most two decimal places; `Mark`, `Marks` and `Raw Score` are understood too.

**What it will not do.** An empty `Score` leaves the pupil without a mark rather than giving them a zero: a zero is a mark, and a blank is the absence of one. A score above the assessment maximum is refused on that row. A mark identical to the one already recorded is left alone and reported as such; a different one replaces it and the row says what it changed from. An import cannot move a mark to another assessment, cannot clear a mark, and cannot reach an assessment whose term or academic year is no longer active, whose results have been finalized, or whose class and subject the caller does not teach — the same four guards the results screen enforces, checked before the file is even read. A file carries at most 500 rows and 1 MB, so a whole-school mark book is imported one assessment at a time. Report cards, staff and fee structures are not imported.

### Add comments, sign off, and publish finalized results

1. After finalizing a class and subject, open **Comments, sign-off, and publication** on the **Results** page. Choose a student and save a **teacher remark**; School Admins and Headteachers may also add a **moderation comment** and a **headteacher comment**. Comments may be corrected but not emptied, and every save is audit-logged.
2. A School Admin or Headteacher may then **Sign off results**, optionally with a sign-off note (for example, the moderation meeting and date). Sign-off is blocked until every student in the snapshot has a teacher remark, so no student is published without a comment.
3. Once signed off, choose **Publish to parents** to mark the snapshot published. **Unpublish** withdraws it again. Reopening finalized results also withdraws the sign-off and publication.
4. Publication is a readiness flag inside SchoolDesk in this build: no parent portal, email, or SMS delivery exists yet, so nothing is sent or shown to families.

### Print or export a report card

1. Open **Report cards**. School Admins, Headteachers, and assigned Teachers can use it; Bursars and Parents cannot.
2. Choose a student and a term that has finalized snapshots, then **Load report card**. The card lists every subject the student has a finalized snapshot for — class, marks recorded, weighted average, grade, the teacher remark, moderation and headteacher comments, and whether the snapshot is finalized, signed off, or published — plus the overall average and the term attendance roll-up.
3. Use **Print report card** for a paper or PDF copy (the app chrome is hidden when printing) or **Download CSV** for a spreadsheet copy. A teacher only sees subjects assigned to them; school leadership sees all subjects in the school.
4. The **finalized snapshot** list under the picker shows every snapshot you may see with its student count, complete/incomplete count, and whether it still needs sign-off or publication. It is a progress checklist for leadership — nothing is sent to families from this page.
4. Both the view and the CSV export are audit-logged and stay inside the school tenant. Report cards are staff documents while the parent portal remains unimplemented.

### Dashboard

The school overview shows live student, teacher, attendance, and fee totals already present in the database. A new school shows empty states for modules that are not enabled; the overview does not create sample data.

For School Admins and Headteachers it also carries a **Your plan.** panel: the plan this school is on, the date its current period runs to, how many days are left (or how long it has been lapsed, in red), how many pupils and staff seats are in use against the plan's limits, and the latest receipt the platform recorded with the total against the subscription. Every role sees a shorter version of the same fact in the sidebar, so the limit a pupil import will hit is visible before the import is attempted. A school with no subscription at all gets no line rather than a line reading zero: no plan means no limit, not no room.

Nothing on the dashboard is a bill and nothing is charged from it. If the period has lapsed the panel says so and the workspace keeps working until the platform pauses it — SchoolDesk expires nothing on a schedule.

## Super Admin

1. Create the initial Super Admin through the documented controlled seed process or database bootstrap.
2. Sign in with that account to open `/platform`.
3. Open **Schools** to review workspace summaries and activate/suspend school access.
4. Open **Recorded messages** to hand over anything SchoolDesk could not deliver.
5. Open **Subscriptions** to keep the catalogue of plans, put a school on one, and record the money that arrived.
6. Open **Settings** to close or open public registration and to publish the notice and the support contact the registration screen and a paused workspace quote.

### Hand over a recorded message

Because no delivery provider is connected, everything SchoolDesk wanted to say is written to the outbox as *recorded* and waits for a person: a password reset link, an announcement a school published to its guardians or staff, and the absence alerts it recorded.

1. Open **Recorded messages** (`/platform/notifications`). The list is newest first and can be filtered by status, kind, channel, or free text (recipient, person, subject, provider reference).
2. Find the message. If it carries a link, check its state: **Still usable**, **Already used or replaced**, **Expired**, or **Cannot be checked**. Do not hand over a link that is not still usable — ask the person to request a new one instead, which cancels the old one.
3. Choose **Hand over link**. The link and the full message text appear, with copy buttons. The list itself never shows them: a screen left open, a screenshot, or a browser cache should not be carrying live credentials.
4. Send it through a channel the school trusts. Where the deployment has no `PASSWORD_RESET_BASE_URL` or `AUTH_URL`, the link is a path (`/reset-password?token=…`) and you must say which address it opens on. A school's announcements and absence alerts carry no link at all — only a recipient and the text — so handing one over means sending that text to that number or address; filter by kind to see one school's messages without the reset links among them.
5. Every reveal is written to **System activity** against your account, so a handed-over link is always attributable to the person who handed it over.

### Keep the subscription ledger

**Subscriptions** (`/platform/subscriptions`) is the platform's own record of what each school is entitled to and what has been paid. It charges nothing: no payment provider is connected to any SchoolDesk deployment, and the screen says so above the first button. A payment here is the record of money that moved elsewhere — a bank transfer, a mobile-money payment taken on a phone, cash in an office.

1. Read the top of the screen first: how many schools are on a plan, how many are on trial, past due, cancelled or lapsed, how much the platform is owed each month, how much of that is on trial and therefore not owed yet, and what has been recorded this year and in all.
2. **Add a plan** to the catalogue with its code, name, monthly amount, pupil limit, staff-seat limit, trial days and a sort order. The code is what the ledger and the activity log quote, it cannot be reused, and a plan is never deleted — retiring one deactivates it, and the schools already on it keep the terms they were given until their next period.
3. **Put a school on a plan** (or move it) and state the dates: when it started, when the current period ends, and a grace date if you are giving one. Leave the period end empty and the school runs for the plan's trial days from its start date. A grace date only ever extends, and a subscription with no stated period end is not the same as one that has expired.
4. **Record a payment** with the amount, the method, the reference the bank or the phone gave you, and the period it covers. The receipt number is written by SchoolDesk — `SUB-2026-0002`, sequenced per year from the receipts already stored — and cannot be edited or deleted afterwards, so a receipt entered wrong is corrected by another receipt and a note. Recording one moves the period to the later of the two dates, turns a trial or a past-due subscription active, and clears a grace the new period now covers; it never resurrects a cancelled subscription, and it never works out the period by dividing the amount by the monthly figure.
5. Every one of those actions is written to **System activity** in words — which field moved from what to what, the money in cedis, the dates as the screen writes them — so the ledger can be argued about later from the log rather than from memory.
6. **Download CSV** takes the whole ledger out of the browser in one file: a summary of what it holds, then **Schools** (each one's plan, period, state, grace, monthly amount, pupils and staff seats against the limits, what has been recorded, the latest receipt and your notes), then **Receipts** (newest first across every school, with the period each covers), then **Plans** (the whole catalogue, retired ones included, because a receipt quotes the plan it was taken under). It is built from the same read the screen uses, so the file cannot disagree with the page you have just looked at, and it says in as many words that SchoolDesk charged nothing and contacted no provider to produce it. The download itself is written to **System activity** with the counts it holds, so a file that left the platform is a file the platform can account for.

Both of a plan's limits are enforced. A school at its pupil limit cannot add one more pupil, and the importer's *preview* says so before the import runs. A school whose staff seats are full cannot create another teacher account, or bring a paused one back, and is told the plan's name, both numbers and the two ways out — move to a larger plan, or pause the accounts of the staff who have left. Seats are counted on accounts that can sign in, so pausing frees one. A school with no subscription has neither limit, deliberately: a missing subscription is your omission, not the school's, and it must not stop anybody being enrolled or hired. Moving a school to a smaller plan is not itself refused, and nothing is locked when you do it — a school already above a limit keeps working and the next pupil or the next teacher account is what is refused, so read the pupil and seat columns after a downgrade and decide what to do about a school that is over.

Nothing expires by itself — there is no scheduler — so a lapsed period is something you read on this screen and then act on, in **Schools**, by pausing the workspace.

### Close or open registration, and publish the support contact

**Settings** (`/platform/settings`) holds four rows and reports what this deployment actually does.

1. **Registration open** closes or opens the public registration form without a deployment. Closed, the form is replaced by a notice — a refused form is worse than no form — and the API refuses with the same sentence. A value that is not recognised is treated as *open*, and the screen tells you when the stored value is one it did not understand, because a typo must not lock the front door.
2. **Notice on the registration screen** is quoted on that notice and on the open form: the ordinary way to say which region you are onboarding, or what a school should have ready.
3. **Support email** and **Support phone** are what a closed registration, and a paused school workspace, tell people to use. The phone is stored as it is dialled internationally and shown as it is spoken locally, so `0302 000 000` becomes a working `tel:` link and still reads as `0302 000 000` on the page.
4. Below the form the screen reports whether a notification provider and a payment provider are configured and how messages leave this deployment — *record-only*, *webhook*, *database* or *external*. Those are facts about the environment, shown as booleans and one word: no key, secret or connection string is ever sent to a browser.
5. Saving writes every change to **System activity** with the old and new values, and a save that changes nothing is refused rather than logged.

The console still does not bill anybody, generate an invoice, or chase a lapsed subscription, and it does not show individual student records.

## Bursar / accountant

The dashboard is finance-scoped: it shows recorded school-fee totals, discounts applied, outstanding invoices, and recent payments. Use **School fees** to manage fee structures, generate invoices, apply a discount or waiver with a reason, search balances, record verified cash/MoMo/bank-transfer payments, and reverse a wrongly entered receipt. Use **Invoice CSV** and **Receipt CSV** in the page header for the termly bookkeeping file, filtered by term when needed. It does not show attendance or academic-result information. What the school owes *SchoolDesk* is not on this screen and is not yours to record: the platform keeps that ledger, and your dashboard's **Your plan.** panel is the read-only view of it. **Staff & classes** is open to you as a read-only directory of who works at the school and what they teach, without colleagues' contact details or any account control. **Calendar** is open to you too, read-only: when the school is closed, what is in exam week, and when the next PTA meeting is. Reversals correct the school's own record — money is never moved by SchoolDesk. Payment-provider verification, provider-backed refunds, and online checkout are not enabled.

## Teacher

Teacher-only accounts see assigned classes and subjects and do not see school fee totals. Use **Attendance** to mark assigned classes and **Results** to enter marks for class/subject pairs assigned to you in the active academic year. When school leadership has configured grade bands, Results previews the derived grade for each assessment mark and the complete weighted term average; teachers cannot change the grade scale. Teachers may set or change an assessment weight and finalize term results for their own class and subject, and may add the teacher remark on a finalized snapshot, but only school leadership may moderate or add headteacher comments, sign off, publish, or reopen finalized results. **Report cards** shows the finalized subjects assigned to you for printing or CSV export. **Attendance → Term report** shows the same classes you are assigned to for that term's academic year, including the absence follow-up list, and you may download its CSV; the alert threshold itself is set by school leadership. **Messages** is closed to you — publishing to guardians and recording absence alerts are the headteacher's decisions — so a pupil on your follow-up list is one to raise with the office. **Staff & classes** is open to you as a read-only directory: who works at the school, which classes and subjects each person holds, and which courses currently look covered while their teacher cannot sign in — useful when a colleague is away and you are asked to cover. **Calendar** is open to you as well, and it is the screen to read before planning a register around a day: it names the public holidays in the running term and says plainly that no register is expected on them, lists exam weeks, inset days, meetings and sports days, and shows one class's events on their own. You cannot add or change a date — the screen says *Read-only calendar* and names who to ask — and nothing on it is sent to anybody. Colleagues' email addresses and phone numbers are not sent to you at all, and every account control is refused, so ask the office to pause an account, correct a staff number, move a course, or issue a password. Parent sharing is not enabled.

## Parent / guardian

The parent OTP portal is not enabled. Parent sign-in, linked-child views, published reports, and photographs are planned for later phases. A published result snapshot is a flag inside the school workspace only — it does not send or display anything to a family yet.

A school can now record an announcement for its guardians, and an absence alert for the guardian of a pupil on its follow-up list, addressed to the phone number the office holds. **On this deployment nothing is delivered**: each message is recorded for an operator to hand over, so a family receives it only when a person passes it on. There is no reply path — a message says to contact the school office — and no published result or photograph is included in one.

## Demo data

Demo records are marked with a **Demo data** badge. They are illustrative, not a real school's records. Seeded payment rows are fictional; no money moved, and no SMS or WhatsApp messages were sent. The demo workspace arrives on a plan — `Standard`, GH₵850.00 a month, 600 pupils and 10 staff seats, active to 1 March 2027 — with one bank-transfer receipt behind it (`SUB-2026-0001`, GH₵5,100.00, reference `GTB/2026/090841`), so the ledger screen and the dashboard's **Your plan.** panel have a period, a total and a receipt to show instead of an empty state. That receipt is as fictional as the school's own: no money moved. The demo workspace has absence alerts switched on with a three-day threshold, three pupils on Basic 3 A's follow-up list and one on Basic 4 A's, and 25 guardian contacts with phone numbers, so publishing an announcement or recording alerts on the preview produces real rows to look at — recorded, never sent. It also arrives with a year's **Calendar**: 17 events across the Michaelmas, Lent and Whitsun terms, of which seven whole-school public holidays fall inside the running Michaelmas term (so the days-closed panel has something to say), one excursion belongs to Basic 3 A alone, three events carry a clock time, and one staff day sits in the Christmas vacation inside no term at all. None of it is sent anywhere, and none of it touches the registers: a holiday on the calendar does not excuse an unmarked register, it only tells the school how many days it was closed.
