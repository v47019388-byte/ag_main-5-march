# Final Code Audit Report

Comprehensive review of all 14 code files (8 backend, 5 frontend, 1 config).

---

## 🔴 Bugs (Will cause errors in production)

### 1. [staffCancelBooking](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#158-225) dynamic imports will fail
**File:** [adminFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#L190)

[promoteFromWaitlistInternal](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#275-310) and [getLiveBookedCount](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#28-39) are **not exported** from [bookingFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js). They are private (`async function`, no [export](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/exportFunctions.web.js#133-265)). The dynamic import on line 190 will return `undefined` for both.

```javascript
// Line 190 — will silently get undefined:
const { promoteFromWaitlistInternal, getLiveBookedCount } = await import('backend/bookingFunctions.web');
```

**Fix:** Either export both functions from [bookingFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js), or rewrite [staffCancelBooking](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#158-225) to call the existing exported [cancelBooking()](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#152-227) directly (bypassing the ownership check).

### 2. [searchUsers](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#21-73) not passing `callerId`
**File:** [staffAdminPage.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/staffAdminPage.js#L265)

Both [handleUserSearch](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/staffAdminPage.js#259-285) (line 265) and [handleUserMgmtSearch](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/staffAdminPage.js#497-519) (line 503) call [searchUsers(query)](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#21-73) **without passing `callerId`**. This means [assertAdmin](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#27-36) is never called — any logged-in user could potentially call this function. Same issue on [createWalkInProfile](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#76-125) (line 305) and [staffCreateBooking](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#229-269) (line 343).

**Fix:** Pass `authentication.currentUser.id` as the second argument:
```javascript
const result = await searchUsers(query, authentication.currentUser.id);
```

### 3. [bookingFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js) does not export [promoteFromWaitlistInternal](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#275-310)
**File:** [bookingFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#L280)

[promoteFromWaitlistInternal](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#275-310) is an `async function` (not `export async function`). Same for [getLiveBookedCount](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#28-39). These are internal-only — but [staffCancelBooking](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#158-225) and [http-functions.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/http-functions.js) depend on the exported wrappers.

---

## 🟡 Race Conditions

### 4. Booking race condition is mitigated but not eliminated
**File:** [bookingFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#L155-171)

The post-insert race condition check (lines 155-171) is good but has a window: between [getLiveBookedCount](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#28-39) and `wixData.insert`, two concurrent requests can both pass the capacity check and both insert. The post-insert recount catches this and rolls back one, but the user experience is "booking confirmed → immediately cancelled" which is confusing.

**Impact:** Low for your scale (10-25 participants). At high concurrency, the rollback fires and the user sees a confusing error. This is the best you can do without server-side locks in Wix.

### 5. Waitlist position race condition
**File:** [waitlistFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/waitlistFunctions.web.js#L50-58)

Two users joining the waitlist simultaneously could get the **same position number** because `lastInLine` query and `insert` are not atomic. Both read position 3, both insert as position 4.

**Impact:** Very low — waitlist entries are rare and simultaneous joins to the same session nearly impossible at your scale.

---

## 🟡 Logic Issues

### 6. [updateButtonState](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/activityDetailPage.js#193-226) uses stale data
**File:** [activityDetailPage.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/activityDetailPage.js#L196)

```javascript
const stats = { bookedSeats: currentSession.bookedSeats || 0, capacity: mergedData.capacity };
```

Uses the **cached** `bookedSeats` from the session record instead of the live count from [getBookingStats](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#465-493). This means the button label could show "Book Now" when the session is actually full (if another user booked between page load and button rendering).

**Fix:** Use the stats from [getBookingStats](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#465-493) which is already called in [updateSeatInfo](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/activityDetailPage.js#108-122):
```javascript
const stats = await getBookingStats(currentSession._id);
```

### 7. [exportAllBookingsCsv](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/exportFunctions.web.js#133-265) pre-fetches ALL profiles (max 1000)
**File:** [exportFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/exportFunctions.web.js#L162)

```javascript
const allProfilesResult = await wixData.query('UserProfiles').limit(1000).find();
```

If you ever have more than 1000 user profiles, the export will silently miss some users. At your current scale this is fine, but it's a ticking time bomb.

**Future fix:** Paginate profile fetches, or only fetch profiles for the user IDs that appear in the bookings.

### 8. [getNoShowHistory](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#389-439) still uses N+1 queries
**File:** [adminFunctions.web.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#L404-412)

For each no-show booking, it individually fetches the session and then the activity type. For a user with 10 no-shows, that's 20 extra DB calls.

**Impact:** Acceptable at current scale, but will slow down visibly for users with many no-shows.

### 9. [handleBook](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/activityDetailPage.js#277-310) in calendarPage.js doesn't check blacklist
**File:** [calendarPage.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/calendarPage.js#L251-304)

[handleBookClick](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/calendarPage.js#199-255) on the calendar page checks blacklist via [createBooking](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#78-194) (which enforces it server-side), but the error message returned is the generic server-side one. The [activityDetailPage.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/activityDetailPage.js) has a nicer UX: it pre-checks blacklist before attempting to book and shows a formatted date. The calendar page could benefit from the same.

**Impact:** UX inconsistency only — not a security issue (server still blocks it).

---

## 🟡 Security Notes

### 10. `ADMIN_MEMBER_IDS` is empty in both files
**Files:** [adminFunctions.web.js:L23](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#L23) and [calendarPage.js:L30](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/calendarPage.js#L30)

Both files have `ADMIN_MEMBER_IDS = []`. Until populated, [assertAdmin()](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#27-36) blocks ALL staff requests (good — fails closed). But the sync button will never show on the calendar page since the array is empty.

**Action needed:** Add staff member IDs before deployment.

### 11. Frontend `callerId` not always passed to admin functions
**File:** [staffAdminPage.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/staffAdminPage.js)

Several admin function calls don't pass `callerId`:
- [searchUsers(query)](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#21-73) — line 265
- [createWalkInProfile(profileData)](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#76-125) — line 305
- [staffCreateBooking(selectedUserId, sessionId)](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#229-269) — line 343
- [getSessionParticipants(sessionId)](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#272-320) — line 372
- [batchMarkAttendance(toMark)](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#321-353) — line 413
- [liftBlacklist(user.memberId)](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#356-388) — line 150

Since `callerId` defaults to `null` and the functions check `if (callerId) assertAdmin(callerId)`, passing `null` means **no admin check is performed**. Any logged-in user who navigates to the staff page URL could call these functions.

**Fix:** Always pass `authentication.currentUser.id` as the last argument.

---

## 🟢 Architecture Soundness

### 12. CSV download via `wixLocation.to(dataUri)` may not work
**File:** [staffAdminPage.js](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/staffAdminPage.js#L479)

```javascript
const csvDataUri = 'data:text/csv;charset=utf-8,' + encodeURIComponent(result.csv);
wixLocation.to(csvDataUri);
```

`wixLocation.to()` navigates the entire page. Using a `data:` URI will navigate away from the admin page and show raw CSV in the browser. This may not trigger an actual file download.

**Fix:** Use `wixWindow.openLightbox` or create a hidden `<a>` element with `download` attribute in a custom element. Or display the CSV in a text element for copy-paste.

### 13. [jobs.config](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/jobs.config) has a JS comment in a JSON file
**File:** [jobs.config](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/jobs.config#L1-13)

Lines 1-13 are `/** */` style comment blocks. JSON does not support comments. **This will fail to parse.** The Wix Velo [jobs.config](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/jobs.config) format may tolerate this, but standard JSON parsers won't.

**Fix:** Remove the comment block and leave only the JSON body, or verify that Wix's [jobs.config](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/jobs.config) parser supports comments.

---

## Summary by Severity

| Severity | Count | Items |
|---|---|---|
| 🔴 **Bugs** | 3 | #1 unexported functions, #2 missing callerId, #3 same root cause as #1 |
| 🟡 **Race Conditions** | 2 | #4 booking oversell (mitigated), #5 waitlist position |
| 🟡 **Logic Issues** | 4 | #6 stale button state, #7 1000-profile cap, #8 N+1 queries, #9 inconsistent UX |
| 🟡 **Security** | 2 | #10 empty admin IDs, #11 missing callerId bypasses auth |
| 🟢 **Architecture** | 2 | #12 CSV download method, #13 JSON comments |

## Priority Fix Order

1. **#1 + #3** — Export [promoteFromWaitlistInternal](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#275-310) and [getLiveBookedCount](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js#28-39) (or rewrite [staffCancelBooking](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/adminFunctions.web.js#158-225))
2. **#11 + #2** — Pass `callerId` from all staff frontend calls
3. **#10** — Populate `ADMIN_MEMBER_IDS`
4. **#13** — Remove comments from [jobs.config](file:///c:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/jobs.config)
5. **#6** — Use live stats for button state
6. **#12** — Fix CSV download method
