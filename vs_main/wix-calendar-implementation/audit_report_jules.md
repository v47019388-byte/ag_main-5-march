# Code Audit Report — Wix Calendar Implementation

This document provides a comprehensive analysis of logic bugs, architectural issues, scalability limits, and security considerations identified in the custom Wix Calendar codebase (`backend`, `frontend`, and `custom-element`).

---

## 🔴 High Severity (Production Stability & Logic Errors)

### 1. Waitlist Promotion Race Condition Can Oversell Sessions
**Location:** `backend/bookingFunctions.web.js` — `promoteFromWaitlistInternal` and `markAttendance`

**Problem:**
When a confirmed booking is cancelled, or a user is marked as a "no-show", the system automatically promotes the first person on the waitlist to "confirmed". However, there is no lock or atomic check to ensure that the session capacity hasn't changed.
If two users are cancelled/marked as no-shows at the exact same millisecond, two waitlist users could be pulled simultaneously, leading to an oversold session if only one seat was actually available.
Furthermore, in `markAttendance`, if a staff member corrects a "no-show" back to "attended", the system checks if `currentConfirmed > capacity` before re-confirming. However, `currentConfirmed` *already includes* the booking that was just marked as "attended", meaning the condition `currentConfirmed > capacity` is actually checking if the session is *oversold*, not if it's full.

**Impact:** The calendar system is designed to be a "single source of truth", but waitlist promotions can bypass the strict capacity constraints enforced during normal `createBooking` flows, leading to angry participants when physical seats run out.

**Recommended Fix:**
In `promoteFromWaitlistInternal`, fetch the `getLiveBookedCount` and `getSessionCapacity` *before* changing the waitlisted user's status to "confirmed". If `liveBookedCount >= capacity`, do not promote.

### 2. Missing Pagination for `allSessions` in `detectDeletedEvents`
**Location:** `backend/syncFunctions.web.js` — `detectDeletedEvents` (lines 310-323)

**Problem:**
```javascript
      const batch = await wixData.query('ScheduledSessions')
        .isNotEmpty('googleEventId')
        .eq('isActive', true)
        .ge('startDateTime', syncStart)
        .lt('startDateTime', syncEnd)
        .skip(skip)
        .limit(50)
        .find();
```
The query uses `.skip(skip)` and `.limit(50)` to paginate through sessions. However, the condition to continue the loop is `hasMore = batch.items.length === 50`. If the total number of sessions exactly matches a multiple of 50 (e.g., exactly 50 or 100), the loop will run an extra time, resulting in an empty batch where `hasMore` becomes false. This works, but Wix Data queries have a hard limit: `.skip()` cannot exceed 10,000. While a 90-day window might not hit 10,000 sessions initially, it's a known Wix limitation.

A bigger issue here is that the loop does not have error handling for the query itself. If a query fails midway, the sync crashes entirely.

**Impact:** As the NGO scales and adds more sessions per day, syncs could start failing or skipping events.

**Recommended Fix:** Add `try/catch` within the `while` loop, and consider using Wix's `.next()` cursor pagination instead of `.skip()` and `.limit()`.

### 3. API Key Exposure in HTTP Functions Logs
**Location:** `backend/http-functions.js` (lines 40-52)

**Problem:**
```javascript
const DEBUG = true;

function log(...args) {
    if (DEBUG) console.log('[HTTP-API]', ...args);
}
```
In `validateApiKey`, if an error occurs while fetching the secret, the error is logged. More importantly, any request to these public endpoints will log details if an error occurs. While the API key itself isn't directly logged yet, debugging HTTP requests in a public-facing API without scrubbing headers/bodies can easily lead to leaking the `x-api-key` or PII (Personally Identifiable Information) of users (WhatsApp/Instagram data).

**Impact:** Leaking the API key allows malicious actors to create fake bookings, cancel real bookings, or scrape user profiles.

**Recommended Fix:** Set `DEBUG = false` in `http-functions.js` for production, or implement a logging sanitizer that strips sensitive headers and PII before calling `console.log`.

---

## 🟡 Medium Severity (UX & Scalability Issues)

### 4. 1000 Item Fetch Limit on Reference Maps
**Location:** Multiple files (`exportFunctions.web.js`, `adminFunctions.web.js`, `syncFunctions.web.js`, `bookingFunctions.web.js`)

**Problem:**
Throughout the codebase, the developer uses the following pattern to avoid N+1 queries:
```javascript
const profilesResult = await wixData.query('UserProfiles')
    .hasSome('memberId', userIds)
    .limit(1000)
    .find();
```
The `.limit(1000)` is a hard maximum in Wix Data. If `userIds` contains 1,500 distinct IDs, `wixData` will throw an error or silently truncate the results (Wix's `hasSome` filter has its own limits, usually around 50-100 elements depending on the implementation).
In `exportAllBookingsCsv` (lines 145-147), the code batches the `hasSome` query into chunks of 100, which is correct! However, in `bookingFunctions.web.js` (`getUserBookings` lines 345-365) and `adminFunctions.web.js` (`getNoShowHistory` lines 415-430), the queries fetch sessions and activity types up to `.limit(1000)` based on an unbounded array of IDs using `hasSome`.

**Impact:** When the database grows past 1,000 active sessions or activity types, users will see "Unknown Session" in their booking history, and exports will contain missing names.

**Recommended Fix:** Standardize the chunking mechanism used in `exportAllBookingsCsv` and apply it to `getUserBookings`, `getNoShowHistory`, and `getSessionParticipants`.

### 5. `getCategoryColor` Hardcodes Categories
**Location:** `frontend/calendarPage.js` (lines 30-43)

**Problem:**
```javascript
const CATEGORY_COLORS = {
  'physical': '#4CAF50',
  // ...
  'default': '#9E9E9E'
};
```
The calendar UI hardcodes category names to colors. If staff adds a new category (e.g., 'workshop') in the CMS, it will always fall back to grey (`#9E9E9E`).

**Impact:** Poor UI experience as the NGO expands its offerings. Staff must request a code change every time they add a new activity category.

**Recommended Fix:** Add a `color` hex field to the `Activities` collection schema in the CMS. Have the frontend default to that field, and use the hardcoded map only as a fallback.

### 6. No Pagination on `/api/sessions/upcoming`
**Location:** `backend/http-functions.js` (lines 72-102)

**Problem:**
The endpoint calls `getUpcomingSessions()`, which queries `ScheduledSessions` with a `.limit(1000)`. It returns the entire list of upcoming sessions in one massive JSON response.

**Impact:** As the calendar fills up, WhatsApp and Instagram bots querying this endpoint will experience slow response times and large payload sizes, potentially exceeding timeout limits on external platforms.

**Recommended Fix:** Implement pagination in `getUpcomingSessions` and the HTTP endpoint, accepting `skip` and `limit` query parameters.

### 7. Blacklist Auto-Lifting Does Not Notify the User
**Location:** `backend/bookingFunctions.web.js` — `markAttendance` (lines 284-287)

**Problem:**
When a staff member mistakenly marks someone as a "no-show", the user might get blacklisted. If the staff member corrects this (marks them as "attended" later), the code correctly lifts the blacklist:
```javascript
if (correctedCount < NO_SHOW_THRESHOLD && profile.blacklistedUntil) {
  updateData.blacklistedUntil = null;
}
```
However, the user is never notified that their account was unbanned. If they received an error on the frontend earlier, they might assume they are still banned.

**Impact:** Lost attendance and poor user experience.

**Recommended Fix:** Use Wix CRM Triggered Emails to send an "Account Restored" email when a blacklist is lifted.

---

## 🟢 Low Severity (Code Quality & Edge Cases)

### 8. Case Sensitivity in User Search is a Hack
**Location:** `backend/adminFunctions.web.js` — `searchUsers` (lines 48-58)

**Problem:**
Because Wix Data `startsWith` is case-sensitive, the code attempts to search twice: once with the raw input, and once with `capitalizedTerm`.
This fails if the user's name is in all-caps in the database ("RAJ"), or if the search term is all-caps ("RAJ").

**Recommended Fix:** Ensure all names are saved to the `UserProfiles` collection in a normalized format (e.g., lowercase or title case) during profile creation (`updateUserProfile` and `createWalkInProfile`), or store a separate `searchName` field that is strictly lowercase.

### 9. Lack of Rate Limiting on Public Endpoints
**Location:** `backend/http-functions.js`

**Problem:**
While the endpoints are protected by `x-api-key`, there is no rate limiting. A bug in a WhatsApp bot could spam the `/api/bookings/create` endpoint, exhausting Wix backend resources and flooding the database with fake bookings.

**Recommended Fix:** Add basic rate limiting or request throttling at the API layer, perhaps leveraging Wix's native rate-limiting capabilities or a lightweight token bucket in memory.

### 10. Potential URL Path Issue in `activityDetailPage.js`
**Location:** `frontend/activityDetailPage.js` (lines 38-40)

**Problem:**
```javascript
const path = wixLocation.path;
const sessionId = path[path.length - 1];
```
If the URL has trailing slashes or query parameters, `wixLocation.path` might behave unexpectedly.

**Recommended Fix:** Use a more robust URL parsing method, or ensure routing handles trailing slashes cleanly.

---

## Summary of Priority Fixes

1. **Fix Waitlist Oversell Risk:** Implement atomic checks during `promoteFromWaitlistInternal` and `markAttendance` to ensure `getLiveBookedCount` does not exceed `capacity`.
2. **Implement Chunking for `hasSome`:** Refactor `getUserBookings`, `getNoShowHistory`, and `getSessionParticipants` to fetch profiles/sessions in chunks of 100 to avoid the silent 1000 item truncation.
3. **Turn off DEBUG in HTTP Functions:** Prevent accidental logging of API keys or user data.
4. **Paginate External API:** Add pagination to `/api/sessions/upcoming`.