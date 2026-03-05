# Code Explanation — How The Custom Calendar System Works

This document walks through every code file in the project, explains what it does, how the pieces connect, and the data flow through the entire system.

---

## System Architecture

```
┌──────────────────────────────────────────────────────────────────────────┐
│                         GOOGLE CALENDAR                                  │
│  Staff creates events here. Each event has:                              │
│  • Title (e.g., "Morning Yoga")                                         │
│  • Date/time                                                             │
│  • Description with bracket tags: [TYPE:Yoga][CAPACITY:15][ROOM:B]      │
└──────────┬───────────────────────────────────────────────────────────────┘
           │ SYNC (one-way: manual "Sync" button OR daily auto-sync at 6 AM IST)
           ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                          WIX DATA (4 Collections)                        │
│                                                                          │
│  Activities ─── Master catalog: "Yoga", "Dance", "Art Workshop"       │
│       │              Staff manages in CMS. Has defaults.                 │
│       │                                                                  │
│  ScheduledSessions ── One row per Google Calendar event                  │
│       │                 Links to ActivityType via activityTypeId          │
│       │                 Has overrides JSON for per-session exceptions     │
│       │                                                                  │
│  Bookings ──────── One row per reservation                               │
│       │              Links to ScheduledSession via sessionId             │
│       │              Links to User via userId                            │
│       │                                                                  │
│  UserProfiles ──── One row per person                                    │
│                      memberId = Wix member ID or walkin_xxxxx            │
└──────────────────────────────────────────────────────────────────────────┘
           │
           ▼  Consumed by frontend pages
┌──────────────────────────────────────────────────────────────────────────┐
│                          WIX PAGES (Frontend)                            │
│  Calendar Page → Session Detail Page → Profile Page → My Bookings       │
│  Staff Admin Page (separate portal for staff operations)                 │
│  Weekly Calendar Custom Element (embedded in Calendar Page)              │
└──────────────────────────────────────────────────────────────────────────┘
```

---

## Backend Files (8 files)

All backend files live in `backend/`. Web modules (`.web.js`) run server-side and are callable from frontend code via import. `http-functions.js` exposes REST endpoints for external integrations. `jobs.config` schedules automatic tasks.

---

### 1. `syncFunctions.web.js` — Google Calendar → Wix Sync

**Purpose:** Fetches events from Google Calendar and writes them into the `ScheduledSessions` collection. This is the bridge between how staff plans sessions (Google Calendar) and how the website displays them.

**Key functions:**

| Function | What it does |
|---|---|
| `fetchGoogleCalendarEvents(timeMin, timeMax)` | Calls Google Calendar REST API with pagination. Uses API key + calendar ID from Wix Secrets. Default window: start of current week → 90 days ahead. Returns all events. |
| `parseEventDescription(description)` | Parses bracket tags from event descriptions using regex. Extracts `[TYPE:Yoga]` → used for ActivityType lookup. Extracts `[CAPACITY:15]`, `[FACILITATOR:Raj]`, `[ROOM:B]`, `[LINK:...]`, `[LOCATION:...]`, `[QUESTIONS:Q1\|Q2]` → stored as `overrides` JSON. |
| `lookupActivityType(name)` | Queries `Activities` collection by name to get the `_id`. Only returns active types. |
| `syncGoogleCalendar()` | **The main sync.** For each Google event: (1) parse description, (2) look up ActivityType by name, (3) check if session already exists by `googleEventId`, (4) upsert into `ScheduledSessions`. Preserves `bookedSeats` on updates. Detects time changes and deleted events. |
| `detectDeletedEvents(ids, start, end)` | Finds sessions in Wix that no longer exist in Google Calendar within the sync window. For each: auto-exports participants, emails staff, then deactivates (`isActive = false`). |
| `buildParticipantSummary(session)` | Builds a name+phone list of all confirmed/waitlisted bookings for a session. Used before deletion. |
| `notifyStaffOfDeletion(session, summary)` | Stores the participant list in `SyncAlerts` collection and emails it to staff via Wix Triggered Email (`session_deleted` template). |
| `getSessions(start, end)` | Query helper: returns active sessions in a date range. |
| `getSessionById(id)` | Query helper: single session lookup. |
| `getUpcomingSessions()` | Query helper: all future active sessions (for dropdowns). |
| `getActivities()` | Query helper: all active activity types. |
| `getActivityTypeById(id)` | Query helper: single type lookup. |

**How the sync flow works step by step:**

```
Staff clicks "Sync" on calendar page or admin page
  → calendarPage.js or staffAdminPage.js calls syncGoogleCalendar()
    → fetchGoogleCalendarEvents() hits Google API, returns all events
    → For EACH event:
        → parseEventDescription() extracts TYPE + overrides from description
        → lookupActivityType() finds "Yoga" → gets its _id
        → If no matching ActivityType found → event is SKIPPED (logged as error)
        → Query ScheduledSessions by googleEventId
        → EXISTS? → UPDATE (preserve bookedSeats, detect time changes)
        → NEW? → INSERT with bookedSeats = 0
    → detectDeletedEvents() compares Wix sessions vs Google events
        → Any session in Wix but NOT in Google:
            → buildParticipantSummary() → get names + phones
            → set isActive = false
            → notifyStaffOfDeletion() → store in SyncAlerts + email staff
    → Returns summary: { created, updated, deleted, errors, changed }

Sync also runs automatically once daily at 6 AM IST via `jobs.config`.
```

---

### 2. `bookingFunctions.web.js` — Booking CRUD

**Purpose:** Handles all booking operations: create, cancel, attendance tracking, waitlist promotion, and booking queries.

**Key functions:**

| Function | What it does |
|---|---|
| `getLiveBookedCount(sessionId)` | Counts confirmed bookings from the `Bookings` collection. This is the **source of truth** for seat availability — never trust the cached `bookedSeats` for decisions. **Now exported** so `adminFunctions` can use it without dynamic imports. |
| `getSessionCapacity(session)` | Resolves effective capacity: `overrides.capacity` → `ActivityType.defaultCapacity` → `20` (fallback). |
| `checkBlacklist(userId)` | Checks if user has `blacklistedUntil` in the future. |
| `createBooking(userId, sessionId, source, notes, formResponses)` | The main booking function. Checks blacklist → session exists → seat availability → duplicate booking → inserts booking → **race condition check** (recounts after insert, rollbacks if oversold) → updates cached `bookedSeats`. |
| `cancelBooking(bookingId, userId)` | Cancels a booking. If confirmed, tries to promote from waitlist. If no one on waitlist, decrements seat count. |
| `promoteFromWaitlistInternal(sessionId)` | Promotes the first waitlisted person to confirmed. Shifts remaining positions. **Now exported** so `adminFunctions` can call it directly without dynamic imports. |
| `shiftWaitlistPositions(sessionId, pos)` | Shared utility: decrements position for everyone above `pos`. Exported for `waitlistFunctions` and `adminFunctions` to reuse. |
| `markAttendance(bookingId, attended)` | Marks attended/no-show. If no-show, increments `noShowCount` on profile. If threshold (1) reached, blacklists user for 30 days. Frees the seat for waitlist promotion. |
| `getUserBookings(userId)` | Returns all bookings for a user, enriched with session + activity type data. Uses bulk pre-fetch (not N+1). Limited to 200 most recent. |
| `getUserBookingStatuses(userId, sessionIds)` | Lightweight: returns only `{ sessionId: { status, waitlistPosition } }` for a list of sessions. Used by calendar overlay. |
| `getSessionBookings(sessionId)` | Returns confirmed bookings for a session. |
| `checkUserBooking(userId, sessionId)` | Checks if user has booked or is waitlisted for a session. |
| `getBookingStats(sessionId)` | Returns live seat counts, waitlist count, availability. |

**Booking flow:**

```
User clicks "Book Now"
  → createBooking() called
    → Is user blacklisted? → REJECT
    → Does session exist and is active? → VALIDATE
    → getLiveBookedCount() → how many confirmed bookings?
    → getSessionCapacity() → what's the max?
    → count >= capacity? → RETURN isFull: true (UI offers waitlist)
    → Already booked? → REJECT duplicate
    → INSERT booking with status "confirmed"
    → RECOUNT immediately (race condition check)
    → If count > capacity → ROLLBACK (cancel the just-inserted booking)
    → Otherwise → update cached bookedSeats → return success
```

---

### 3. `userFunctions.web.js` — Profile Management

**Purpose:** Manages user profiles — CRUD, completeness checking.

**Key functions:**

| Function | What it does |
|---|---|
| `checkProfileComplete(memberId)` | Checks if all required fields are filled: `firstName`, `lastName`, `phone`, `email`, `dateOfBirth`. Returns `{ isComplete, profile }`. |
| `getUserProfile(memberId)` | Gets profile, creates a skeleton if none exists. Pre-fills from Wix member data (name, email, phone). |
| `updateUserProfile(memberId, updates)` | Updates profile with whitelist enforcement (`SAFE_FIELDS` only). Recalculates `isProfileComplete`. |

**Profile completeness gates booking:** Users cannot book a session until their profile is complete. The frontend redirects to `/profile` with a `returnUrl` so users come back after completing their profile.

---

### 4. `waitlistFunctions.web.js` — Waitlist Operations

**Purpose:** Join, check position, cancel waitlist entries.

**Key functions:**

| Function | What it does |
|---|---|
| `joinWaitlist(userId, sessionId, source)` | Checks session exists + not already booked/waitlisted. Gets next position number. Inserts booking with status `waitlisted`. |
| `getWaitlistPosition(userId, sessionId)` | Returns user's current position. |
| `getWaitlistCount(sessionId)` | Total waitlisted count for a session. |
| `cancelWaitlist(userId, sessionId)` | Cancels waitlist entry. Uses shared `shiftWaitlistPositions` from `bookingFunctions` to shift remaining positions down. |

**Waitlist promotion flow:**

```
User A cancels their confirmed booking
  → cancelBooking() runs
    → promoteFromWaitlistInternal() finds first waitlisted person
    → Changes their status to "confirmed", nulls waitlistPosition
    → Shifts remaining positions down by 1
    → Net seat count stays the same (one freed, one promoted)
```

---

### 5. `adminFunctions.web.js` — Staff Portal Backend

**Purpose:** Powers the staff admin page. Has an `assertAdmin` security check.

**Key functions:**

| Function | What it does |
|---|---|
| `assertAdmin(callerId)` | Security check — verifies caller is in `ADMIN_MEMBER_IDS` list. All admin functions accept a `callerId` parameter. If `callerId` is `null`, the check is skipped — so the frontend **must always pass** `authentication.currentUser.id`. |
| `searchUsers(query, callerId)` | Searches UserProfiles by first name, last name, or phone. Does capitalized variant search to handle case sensitivity. |
| `createWalkInProfile(profileData, callerId)` | Creates a profile for non-member users (walk-ins, phone callers). Generates collision-safe `walkin_TIMESTAMP_RANDOM` memberId. |
| `staffCreateBooking(userId, sessionId, callerId)` | Books on behalf of a user. Checks capacity and auto-redirects to waitlist if full. |
| `staffCancelBooking(bookingId, callerId)` | Cancels a booking on behalf of a user. Uses **static imports** of `promoteFromWaitlistInternal`, `getLiveBookedCount`, and `shiftWaitlistPositions` from `bookingFunctions`. If the booking was confirmed, promotes from waitlist then recounts seats. If waitlisted, shifts positions. Appends `[Cancelled by staff]` to notes. |
| `getSessionParticipants(sessionId, callerId)` | Returns all confirmed bookings with user profile details. Uses bulk profile pre-fetch. |
| `batchMarkAttendance(data, callerId)` | Marks attendance for multiple bookings at once. |
| `liftBlacklist(userId, callerId)` | Manually removes a user's blacklist and resets no-show count. |
| `getNoShowHistory(userId)` | Returns a user's no-show history with session names. **Uses batch fetching** — pre-fetches all sessions and activity types in 2 queries instead of 2× per booking (N+1 eliminated). |

---

### 6. `exportFunctions.web.js` — CSV Export

**Purpose:** Generates CSV files for participant data download.

**Key functions:**

| Function | What it does |
|---|---|
| `exportParticipantsCsv(sessionId)` | Exports all confirmed + waitlisted bookings for one session. Builds CSV with columns: Name, Phone, Email, Profession, Area of Residence, Status, Source, Date. Uses bulk profile pre-fetch. |
| `exportAllBookingsCsv(filters)` | Exports across multiple sessions with date/category/source/status filters. Uses a **two-pass approach**: first collects all booking user IDs, then batch-fetches only those profiles in 100-item chunks. This scales correctly regardless of how many total users exist — no 1000-profile ceiling. |

---

### 7. `http-functions.js` — REST API for External Integrations

**Purpose:** Exposes core booking functions as HTTP endpoints for external services like WhatsApp Business bots and Instagram integrations. All endpoints require an `x-api-key` header matching a secret in Wix Secrets Manager.

**Endpoints:**

| Endpoint | Method | What it does |
|---|---|---|
| `/api/sessions/upcoming` | GET | List all upcoming sessions with merged data (name, capacity, seats, facilitator, room) |
| `/api/sessions/:id` | GET | Get full session details + live booking stats |
| `/api/bookings/create` | POST | Create a booking. If session full, auto-joins waitlist. Body: `{userId, sessionId, source, notes, formResponses}` |
| `/api/bookings/cancel` | POST | Cancel a booking. Body: `{bookingId, userId}` |
| `/api/profiles/create` | POST | Create a walk-in profile or find existing by phone. Body: `{firstName, lastName, phone, ...}` |
| `/api/profiles/check` | POST | Check profile completeness. Body: `{userId}` |

**Authentication:** Every request must include an `x-api-key` header. The key is validated against `external_api_key` stored in Wix Secrets Manager.

**Usage from WhatsApp bot:**
```javascript
fetch('https://YOUR-SITE.wixsite.com/_functions/api/sessions/upcoming', {
  headers: { 'x-api-key': 'your-secret-key' }
})
```

---

### 8. `jobs.config` — Scheduled Auto-Sync

**Purpose:** Runs `syncGoogleCalendar()` automatically once per day so staff don't need to manually click Sync.

**Schedule:** 6:00 AM IST daily (00:30 UTC)

**Note:** The file is valid JSON (no comments). Comments are not supported in JSON and were removed from an earlier version.

This ensures the website always reflects the latest Google Calendar state. Staff can still trigger manual syncs at any time via the staff admin page.


---

## Frontend Files (5 files)

Frontend files live in `frontend/` and run as Wix Velo page code. Each file is tied to a specific Wix page.

---

### 1. `calendarPage.js` — The Main Calendar View

**Purpose:** The page users see when they browse sessions. Shows a weekly calendar grid, handles booking from the calendar, week navigation.

**How it works:**

```
Page loads ($w.onReady)
  → Load all Activities into a map (cached in memory)
  → Setup event handlers for navigation and custom element events
  → Load current week's sessions
    → Call getSessions(weekStart, weekEnd) from backend
    → For EACH session:
        → Look up its ActivityType from the cached map
        → Parse overrides JSON
        → Merge: overrides win over ActivityType defaults
        → Assign color programmatically from CATEGORY_COLORS map
    → Pass merged array as JSON string to custom element via setAttribute('sessions', ...)
    → Load user's booking statuses (lightweight query)
    → Pass status map to custom element via setAttribute('user-bookings', ...)
```

**Category → Color mapping:**
```javascript
const CATEGORY_COLORS = {
  'physical': '#4CAF50',      // green
  'peer-meet': '#2196F3',     // blue
  'creative': '#E91E63',      // pink
  'wellbeing': '#9C27B0',     // purple
  'education': '#009688',     // teal
  'music': '#673AB7',         // deep purple
  'dance': '#FF5722',         // orange
  'default': '#9E9E9E'        // grey
};
```

**User interactions:**
- **Click session title** → navigates to `/session-detail/{sessionId}`
- **Click "Book"** → checks login → checks profile → checks blacklist (shows formatted expiry date if blocked) → creates booking → refreshes calendar
- **Click "Join Waitlist"** → same checks → joins waitlist → refreshes calendar
- **Click "Sync"** (admin only) → triggers sync → refreshes types and sessions
- **Week navigation** → prev/next shifts by 7 days, reloads sessions

**Security:** `currentCallerId` is captured from `authentication.currentUser.id` at page load and passed to every backend admin function call.

---

### 2. `activityDetailPage.js` — Session Detail & Booking

**Purpose:** Shows full details for one session. This is where users actually book or join the waitlist.

**URL pattern:** `/session-detail/{sessionId}`

**How it works:**

```
Page loads
  → Extract sessionId from URL path (last segment)
  → Load ScheduledSession by ID from backend
  → Load its ActivityType by activityTypeId
  → Merge overrides with defaults → mergedData
  → Display: title, category, date, time, facilitator, room, description, prerequisites, link
  → Show seat info (live stats from getBookingStats)
  → Check if user is logged in → check booking state
  → Set button state (async — uses **live** `getBookingStats()` call, not cached session data):
      Not logged in     → "Login to Book"
      Already booked    → "Cancel Booking"
      On waitlist       → "Leave Waitlist (#N)"
      Session full      → "Join Waitlist"
      Seats available   → "Book Now"
```

**Intake questions flow:**
```
User clicks "Book Now"
  → Check profile completeness → redirect to /profile if incomplete
  → Check if session has intakeQuestions in mergedData
  → YES → Show intake form (#intakeQuestionsContainer)
       → Collect responses from #intakeQ1, #intakeQ2, etc.
       → Pass formResponses as [{q, a}, ...] to createBooking()
  → NO → Book directly
```

---

### 3. `profilePage.js` — User Profile Form

**Purpose:** Lets users fill out their profile. Profile must be complete before they can book.

**Required fields:** First Name, Last Name, Phone, Email, Date of Birth

**Optional fields:** Profession, Area of Residence, How Did You Hear

**How it works:**

```
Page loads
  → Check if logged in → prompt login if not
  → Read returnUrl from query params (e.g., /session-detail/abc123)
  → Load profile from backend (getUserProfile creates skeleton if new)
  → Populate form fields
  → Show completion status

User fills form and clicks Save
  → Validate all required fields
  → Call updateUserProfile() with field values
  → Backend recalculates isProfileComplete
  → If now complete → redirect to returnUrl after 1.5s delay
```

---

### 4. `myBookingsPage.js` — User's Booking History

**Purpose:** Shows a user's bookings (past and upcoming) with cancel option.

**How it works:**

```
Page loads
  → Must be logged in
  → Check blacklist status → show warning if blacklisted
  → Load all bookings via getUserBookings() (returns enriched data)
  → Set repeater data (onItemReady registered ONCE in $w.onReady)
  → Each card shows: session name, date/time, facilitator, room, status badge, source
  → Confirmed/waitlisted bookings have Cancel button
  → Cancel:
      Waitlisted → calls cancelWaitlist(userId, sessionId)
      Confirmed → calls cancelBooking(bookingId, userId)
  → After cancel → reloads all bookings
```

---

### 5. `staffAdminPage.js` — Staff Dashboard

**Purpose:** Full admin panel with 4 tabs: Register, Attendance, Sync & Export, User Management.

**Tab 1: Register Users**
```
Staff searches for existing user (by name or phone)
  → searchUsers() returns matches
  → Staff clicks "Select" on a user → stores selectedUserId
  OR
Staff creates a walk-in profile (fills form, clicks "Create")
  → createWalkInProfile() → auto-selects the new user

Then staff selects a session from dropdown → clicks "Register"
  → staffCreateBooking() → auto-routes to waitlist if full
```

**Tab 2: Attendance**
```
Staff selects a session from dropdown → clicks "Load Participants"
  → getSessionParticipants() returns list with user details
  → Repeater shows each participant with Attended/No-Show/Pending dropdown
  → Staff marks each person → clicks "Save"
  → batchMarkAttendance() processes all at once
  → No-shows trigger blacklist check automatically
```

**Tab 3: Sync & Export**
```
Sync: clicks "Sync" → syncGoogleCalendar() → shows results
Export: selects session → clicks "Export" → exportParticipantsCsv()
  → CSV data returned → displayed in #syncResults text area
  → Staff copies and pastes into a spreadsheet or file
  (Note: Wix Velo page code cannot directly trigger browser file downloads)
```

**Security:** `currentCallerId` is set from `authentication.currentUser.id` at page load. Every admin function call passes this ID so `assertAdmin()` is always enforced on the backend.

**Tab 4: User Management**
```
Search users → view no-show count and blacklist status
  → "Lift Blacklist" button for blacklisted users
  → "View History" button shows no-show details
```

---

## Custom Element (1 file)

### `weeklyCalendar.js` — The Calendar Grid

**Purpose:** A standalone web component (`<weekly-calendar>`) that renders the actual calendar grid. Embedded in the calendar page via Wix Custom Element.

**How it communicates with Wix page code:**

```
calendarPage.js                          weeklyCalendar.js
     │                                        │
     │── setAttribute('sessions', JSON)  ──►  │ observedAttributes → parse JSON
     │── setAttribute('weekstart', ISO)  ──►  │ determine which week to show
     │── setAttribute('user-bookings', JSON)►  │ overlay per-user booking state
     │                                        │
     │  ◄── dispatchEvent('session-click') ── │ user clicks session title
     │  ◄── dispatchEvent('book-click')    ── │ user clicks Book button
     │  ◄── dispatchEvent('waitlist-click')── │ user clicks Waitlist button
```

**What it renders:**
- 7-column grid (Sun–Sat)
- Session cards positioned by time with color coding from category
- Each card shows: name, time, facilitator, capacity bar
- Dynamic legend built from unique categories in current data
- Per-user overlays: "Booked ✓", "Waitlisted #3", etc.

**Key design decisions:**
- Colors come pre-assigned from `calendarPage.js` (not hardcoded in the element)
- Sessions are pre-merged (overrides already applied) — the element just renders
- Communication is one-way attributes + custom events (no direct Wix API access)

---

## Data Flow — Complete Picture

### Flow 1: Staff Creates a Session

```
Staff creates event in Google Calendar:
  Title: "Morning Yoga"
  Description: "[TYPE:Yoga][CAPACITY:15][FACILITATOR:Raj][ROOM:B]"
        │
        ▼
Staff clicks "Sync" on website
        │
        ▼
syncGoogleCalendar():
  → Fetch event from Google API
  → parseEventDescription() → typeName="Yoga", overrides={capacity:15, facilitator:"Raj", room:"B"}
  → lookupActivityType("Yoga") → finds ActivityType with _id="abc123"
  → Insert into ScheduledSessions:
      { activityTypeId:"abc123", googleEventId:"goog_456",
        startDateTime: Feb 28 10:00, endDateTime: Feb 28 11:00,
        overrides: '{"capacity":15,"facilitator":"Raj","room":"B"}',
        bookedSeats: 0, isActive: true }
```

### Flow 2: User Books a Session

```
User visits /calendar
  → calendarPage loads sessions + merges with ActivityType defaults
  → User sees "Morning Yoga" card → clicks it
  → Redirected to /session-detail/abc123
  → activityDetailPage loads session, merges overrides
  → Shows: "Morning Yoga · Raj · Room B · 15 seats · 0 booked"
  → User clicks "Book Now"
  → Not logged in? → prompt login
  → Profile incomplete? → redirect to /profile
  → Blacklisted? → show error
  → createBooking() → checks seats, inserts booking, recounts
  → "Booking confirmed! 🎉"
  → bookedSeats updated to 1
```

### Flow 3: Session Fills Up → Waitlist

```
Session has 15/15 booked seats
  → New user clicks "Book Now"
  → createBooking() returns isFull: true
  → UI shows "Join Waitlist"
  → joinWaitlist() → creates booking with status="waitlisted", position=1
  → User sees "You're #1 on the waitlist!"

Later: confirmed user cancels
  → cancelBooking() → promoteFromWaitlistInternal()
  → Waitlisted user #1 → status changed to "confirmed"
  → Remaining positions shifted down
```

### Flow 4: No-Show → Blacklist

```
After session ends:
  Staff opens Attendance tab → loads participants → marks user as "No-Show"
  → markAttendance(bookingId, false)
    → Booking status → "no-show"
    → Profile.noShowCount incremented (0 → 1)
    → If noShowCount >= 1 → set blacklistedUntil = today + 30 days
    → User cannot book for 30 days
    → Staff can manually lift via "Lift Blacklist" button
```

---

## Security Model

| Layer | Protection |
|---|---|
| **Admin functions** | `assertAdmin(callerId)` checks against `ADMIN_MEMBER_IDS` list |
| **External API** | `x-api-key` header validated against Wix Secret `external_api_key` |
| **Profile updates** | `SAFE_FIELDS` whitelist — users can't modify `noShowCount`, `blacklistedUntil`, etc. |
| **Booking ownership** | `cancelBooking` verifies `booking.userId === userId` |
| **Blacklist enforcement** | Checked in `createBooking()` — bypassed only for `source: 'staff'` |
| **Google API** | API key + Calendar ID stored in Wix Secrets Manager |

---

## Capacity Resolution Chain

Every time the system needs to know "how many seats does this session have?", it follows this chain:

```
overrides.capacity (from Google Calendar description [CAPACITY:15])
    │
    └── not set? → ActivityType.defaultCapacity (from CMS)
                        │
                        └── not set? → 20 (hardcoded fallback)
```

This same logic is used in:
- `bookingFunctions.getSessionCapacity()`
- `adminFunctions.staffCreateBooking()`
- `calendarPage.js` merge logic
- `activityDetailPage.js` merge logic
- `staffAdminPage.js` dropdown labels

---

## File Dependencies

```
syncFunctions.web.js ◄──────── calendarPage.js (getSessions, getActivities, sync)
       │                       activityDetailPage.js (getSessionById, getActivityTypeById)
       │                       staffAdminPage.js (sync, getUpcomingSessions, getActivities)
       └────────────────────── bookingFunctions.web.js (getActivityTypeById)
                               exportFunctions.web.js (getActivityTypeById)

bookingFunctions.web.js ◄───── calendarPage.js (createBooking, checkUserBooking, getUserBookingStatuses)
       │                       activityDetailPage.js (createBooking, cancelBooking, checkUserBooking, getBookingStats)
       │                       myBookingsPage.js (getUserBookings, cancelBooking)
       └────────────────────── adminFunctions.web.js (createBooking, markAttendance,
                                                       promoteFromWaitlistInternal,
                                                       getLiveBookedCount, shiftWaitlistPositions)
                               waitlistFunctions.web.js (shiftWaitlistPositions)

userFunctions.web.js ◄──────── calendarPage.js (checkProfileComplete)
                               activityDetailPage.js (checkProfileComplete)
                               myBookingsPage.js (checkProfileComplete)
                               profilePage.js (checkProfileComplete, getUserProfile, updateUserProfile)

waitlistFunctions.web.js ◄──── calendarPage.js (joinWaitlist)
                               activityDetailPage.js (joinWaitlist, cancelWaitlist)
                               myBookingsPage.js (cancelWaitlist)
                               adminFunctions.web.js (joinWaitlist)

adminFunctions.web.js ◄─────── staffAdminPage.js (all admin ops including staffCancelBooking)

exportFunctions.web.js ◄────── staffAdminPage.js (CSV export)

http-functions.js ◄──────────── External services (WhatsApp bot, Instagram bot)
       └─ imports from: syncFunctions, bookingFunctions, waitlistFunctions, userFunctions

jobs.config ──────────────────── Scheduled: syncGoogleCalendar() daily at 6 AM IST

weeklyCalendar.js ◄──────────── calendarPage.js (embedded as custom element)
```
