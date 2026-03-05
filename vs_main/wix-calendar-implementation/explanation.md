# How Your Custom Calendar System Works — Full Explanation (v2)

## The Problem You're Solving

Your NGO offers classes and activities (Yoga, Art, Workshops, etc.). People register through the website, by phone, via WhatsApp, or walk in. The Wix Bookings widget can't handle any of this custom logic. So you're building your own system where **Wix Data is the single source of truth** for all registrations, regardless of how they came in.

---

## The Big Picture — Three Entry Points, One Database

```
  ┌─────────────────┐   ┌─────────────────┐   ┌──────────────────┐
  │  WEBSITE         │   │  STAFF PORTAL    │   │  META CHANNELS   │
  │  (Wix page)      │   │  (Wix admin page)│   │  (WhatsApp Biz / │
  │                  │   │                  │   │   Instagram)      │
  │  Visitor browses │   │  Staff registers │   │                  │
  │  calendar, books │   │  walk-ins, phone │   │  User messages   │
  │  themselves      │   │  callers         │   │  bot, creates    │
  │                  │   │                  │   │  profile, books  │
  └────────┬─────────┘   └────────┬─────────┘   └────────┬─────────┘
           │                      │                       │
           ▼                      ▼                       ▼
  ┌──────────────────────────────────────────────────────────────────┐
  │                    WIX DATA COLLECTIONS                          │
  │                  (Single Source of Truth)                         │
  │                                                                  │
  │   Activities      ◄── master catalog (Yoga, Dance, etc.)      │
  │   ScheduledSessions  ◄── synced from Google Calendar              │
  │   Bookings           ◄── all registrations land here              │
  │   UserProfiles       ◄── all user info lives here                 │
  └──────────────────────────────────────────────────────────────────┘
           ▲
           │ SYNC (one-way)
  ┌────────┴─────────┐
  │  GOOGLE CALENDAR  │
  │  (Staff plans     │
  │   sessions here)  │
  └──────────────────┘
```

> [!IMPORTANT]
> **Key change from current system:** Google Sheets is eliminated. The staff no longer maintains a separate spreadsheet for walk-in/phone registrations. Everything goes into Wix Data — either through the website, the staff portal, or the Meta channels.

---

## Where the Data Lives — Four Collections

### 1. `Activities` — Master Catalog (pre-populated by staff in CMS)

This is the list of what the NGO offers. No dates, no scheduling. Staff maintain this directly in the CMS.

| Field | Key | Type | Required | Example | Notes |
|---|---|---|---|---|---|
| Name | `title_fld` | Text | Yes | "Yoga" | The activity type name |
| Description | `description` | Text | No | "A calming session for all levels" | What this activity is about |
| Category | `category` | Text | No | "wellbeing" | One of: `physical`, `peer-meet`, `creative`, `wellbeing`, etc. (to be defined by staff) |
| Default Capacity | `defaultCapacity` | Number | No | 20 | Default max participants (overridable per session) |
| Location Mode | `locationMode` | Text | No | "in-person" | One of: `in-person`, `online`, `hybrid` |
| Default Facilitator | `defaultFacilitator` | Text | No | "Sarah" | Default facilitator (overridable per session) |
| Default Room | `defaultRoom` | Text | No | "Room A" | Which room in the community center (if in-person) |
| Default Link | `defaultLink` | URL | No | "https://zoom.us/j/123" | Online session link (if online/hybrid) |
| Default Duration | `defaultDuration` | Number | No | 60 | Default duration in minutes |
| Prerequisites | `prerequisites` | Text | No | "Must attend Beginner Yoga first" | Any requirements before joining |
| Intake Questions | `intakeQuestions` | Text (JSON) | No | `[{"q":"Any injuries?"}]` | Custom questions for this activity type (see below) |
| Image | `image` | Image | No | — | Display image for catalog/detail page |
| Is Active | `isActive` | Boolean | No | true | `false` = no longer offered |

> [!NOTE]
> **Color is not stored here.** Calendar colors are assigned programmatically in the calendar UI code based on `category` or `defaultRoom`. For example: all `wellbeing` activities are green, all `creative` activities are orange. This avoids staff needing to pick hex codes.

> [!NOTE]
> **Intake Questions format (Option A — JSON text field):**
> Staff can add questions in the Google Calendar description using `[QUESTIONS:Do you have injuries?|What's your experience level?]`.
> The sync function parses this via regex, converts to JSON `[{"q":"Do you have injuries?"},{"q":"What's your experience level?"}]`, and stores it in the `overrides` JSON on `ScheduledSessions`.
> If the ActivityType already has `intakeQuestions` set in the CMS, the Google Calendar version takes precedence for that specific session.

---

### 2. `ScheduledSessions` — The Schedule (synced from Google Calendar)

Each row = one Google Calendar event. Created/updated **only** by the sync function. Kept intentionally lean — all per-session exceptions live in a single `overrides` JSON field.

| Field | Key | Type | Required | Example | Notes |
|---|---|---|---|---|---|
| Activity Type ID | `activityTypeId` | Text | Yes | ref → Activities | Queryable — "show all Yoga sessions" |
| Google Event ID | `googleEventId` | Text | Yes | "abc123" | Queryable — sync uses this for upsert |
| Start Date Time | `startDateTime` | Text | Yes | `2026-02-28T04:30:00.000Z` | ISO 8601 UTC string — calendar filters by date |
| End Date Time | `endDateTime` | Text | No | `2026-02-28T05:30:00.000Z` | ISO 8601 UTC string — time-range display |
| Booked Seats | `bookedSeats` | Number | No | 7 | Updated atomically by booking system |
| Is Active | `isActive` | Boolean | No | true | Queryable — calendar filters active only |
| Overrides | `overrides` | Text (JSON) | No | `{"capacity":15,"room":"B"}` | All per-session exceptions (see below) |

> [!NOTE]
> **Why JSON instead of plaintext for overrides?** The sync function parses the Google Calendar description via regex **once** and converts to JSON at write time. Every consumer (calendar UI, session detail page, booking logic, CSV export) can then directly read `overrides.capacity` without re-parsing. This is more efficient than storing raw bracket tags and parsing them on every read.

**What goes inside `overrides`:**

```json
{
  "capacity": 15,
  "facilitator": "Raj",
  "room": "Room B",
  "link": "https://zoom.us/j/456",
  "location": "Side entrance today",
  "intakeQuestions": [{"q": "Bring a mat?"}, {"q": "Any injuries?"}]
}
```

If nothing is overridden for a session, `overrides` is `"{}"`. The UI merges like this:

```
For each display field:
  → Use overrides[field] if it exists
  → Else fall back to Activities[defaultField]
```

### 3. `Bookings` — Who Booked What (from ALL channels)

Each row = one user's reservation for a specific scheduled session.

| Field | Key | Type | Example | Notes |
|---|---|---|---|---|
| User ID | `userId` | Text | `memberId` or `walkin_xxxxx` | References `UserProfiles.memberId` (not `_id`) |
| Session ID | `sessionId` | Text | ref → ScheduledSessions | References `ScheduledSessions._id` |
| Status | `status` | Text | `confirmed` | One of: `confirmed`, `waitlisted`, `cancelled`, `no-show` |
| Source | `source` | Text | `website` | One of: `website`, `staff`, `whatsapp`, `instagram` |
| Booking Date | `bookingDate` | Text | `2026-03-03T11:10:00.000Z` | When the reservation was created |
| Cancelled At | `cancelledAt` | Text | `2026-03-04T09:00:00.000Z` | When cancelled (null if not cancelled) |
| Waitlist Position | `waitlistPosition` | Number | 2 | Position in queue; null when confirmed |
| Attended | `attended` | Boolean | true / false / null | Staff marks after session ends |
| Notes | `notes` | Text | "Called to confirm" | Optional staff annotations |
| Form Responses | `formResponses` | Text (JSON) | `[{"q":"Injuries?","a":"Bad knee"}]` | User's answers to intake questions (if any) |

> [!NOTE]
> **Wix auto-generates `_id` for every row** in every collection. You do not need to create booking IDs, session IDs, or profile IDs. The `_id` field is your primary key. Cross-references use `_id` values, except `Bookings.userId` which stores `memberId` for convenience (available directly from Wix auth).

### 4. `UserProfiles` — Visitor Information (entered once)

| Field | Key | Type | Example | Notes |
|---|---|---|---|---|
| Member ID | `memberId` | Text | Wix member ID or `walkin_xxxxx` | Primary identifier |
| First Name | `firstName` | Text | "Raj" | |
| Last Name | `lastName` | Text | "Sharma" | |
| Email | `email` | Text | "raj@example.com" | |
| Phone | `phone` | Text | "+91 9876543210" | |
| Date of Birth | `dateOfBirth` | Text | `1990-01-15T00:00:00.000Z` | |
| Profession | `profession` | Text | "Software Engineer" | |
| Area of Residence | `areaOfResidence` | Text | "Bandra, Mumbai" | |
| How Did You Hear | `howDidYouHear` | Text | "Instagram" | How they discovered the NGO |
| Profile Complete | `isProfileComplete` | Boolean | true | Gate for self-service booking |
| No-Show Count | `noShowCount` | Number | 0 | Running total of no-shows |
| Blacklisted Until | `blacklistedUntil` | Text | null or `2026-03-28T00:00:00.000Z` | If set and in future, user cannot book |

---

## How Events Sync — Now With Deletion & Change Handling

The sync is still **one-way** (Google Calendar → Wix), but now it handles three cases with an added **ActivityType lookup** step:

```
  SYNC FUNCTION runs
          │
          ├── For each Google Calendar event:
          │     │
          │     ├── Parse description with regex:
          │     │     [TYPE:Yoga]  [CAPACITY:15]  [FACILITATOR:Raj]
          │     │     [ROOM:B]  [LINK:https://...]  [QUESTIONS:Q1|Q2|Q3]
          │     │
          │     ├── Look up "Yoga" in Activities collection
          │     │     → Get its _id (activityTypeId)
          │     │     → If not found, skip or use fallback
          │     │
          │     ├── Build overrides JSON from parsed tags:
          │     │     {"capacity":15, "facilitator":"Raj", "room":"B",
          │     │      "intakeQuestions":[{"q":"Q1"},{"q":"Q2"},{"q":"Q3"}]}
          │     │     (only non-default values are included)
          │     │
          │     ├── Session exists in ScheduledSessions? → UPDATE
          │     │     (startDateTime, endDateTime, overrides)
          │     │     bookedSeats is PRESERVED
          │     │
          │     └── Session is new? → INSERT
          │           (activityTypeId, googleEventId, times, overrides)
          │
          └── For each Session in Wix that is NOT in Google Calendar anymore:
                │
                ├── Event was DELETED or CANCELLED in Google
                │
                ├── 1. Auto-export participant list (name + phone)
                │      → Stored in SyncAlerts collection
                │
                ├── 2. Email participant list to staff
                │      → Via Wix Triggered Email (template: session_deleted)
                │
                └── 3. Mark session as isActive = false
                       (session disappears from calendar)
```

### When an Event Time Changes

If staff moves "Morning Yoga" from 10 AM to 11 AM in Google Calendar:
1. Sync detects the `googleEventId` already exists in ScheduledSessions
2. Updates `startDateTime` and `endDateTime` on that session
3. **Logs the time change** in sync results (returned to the staff admin page)
4. Existing bookings remain valid (same session, different time)
5. **Staff responsibility:** Use the sync results to identify affected participants and contact them manually (or export participant list before making the change)

### When an Event Is Deleted

If staff deletes "Morning Yoga" from Google Calendar:
1. Sync notices the `googleEventId` is no longer in the fetched events
2. **Auto-exports participant list** (names + phone numbers) → stored in `SyncAlerts` collection
3. **Emails the participant list to staff** via Wix Triggered Email
4. Marks the session as `isActive: false` in ScheduledSessions
5. The session disappears from the calendar
6. Staff uses the emailed list to contact affected participants

---

## The Booking Flow — Three Entry Points

### Entry Point 1: Website (Self-Service)

```
 Visitor clicks "Book Now" on calendar
          │
    ┌─────┴──────┐
    │ Logged in?  │──NO──► Show Login Prompt
    └─────┬──────┘
          │YES
    ┌─────┴────────────┐
    │ Profile complete? │──NO──► Redirect to /profile
    └─────┬────────────┘
          │YES
    ┌─────┴──────────────┐
    │ Blacklisted?        │──YES──► "You are temporarily
    └─────┬──────────────┘         blocked until [date]"
          │NO
    ┌─────┴──────────┐
    │ Already booked? │──YES──► "Already booked"
    └─────┬──────────┘
          │NO
    ┌─────┴────────┐
    │ Seats left?   │──NO──► Offer to join WAITLIST
    └─────┬────────┘
          │YES
    ┌─────┴──────────────────┐
    │ Intake questions?     │──YES──► Show form, collect answers
    └─────┬──────────────────┘         (stored in Booking.formResponses)
          │
    ✅ Create Booking (source: "website")
```

### Entry Point 2: Staff Portal (Walk-ins / Phone)

```
 Staff logs into admin page
 (password-protected, admin member ID check)
          │
          ▼
 Staff searches for existing user
 OR creates a new user profile
          │
          ▼
 Staff selects the session from a list
          │
          ▼
 Staff clicks "Register This Person"
          │
          ▼
 ✅ Create Booking (source: "staff")
```

The staff portal **replaces Google Sheets entirely**. Staff no longer type registrations into a spreadsheet — they do it directly in Wix, and it hits the same Bookings collection.

### Entry Point 3: WhatsApp / Instagram (Future)

```
 User messages WhatsApp Business bot
 OR interacts with Instagram store
          │
          ▼
 Bot collects: name, phone, email, DOB, profession, area, referral source
 → Creates/updates UserProfile via Wix API
          │
          ▼
 Bot shows available sessions
 User selects one
          │
          ▼
 Bot calls Wix backend to create booking
 ✅ Create Booking (source: "whatsapp" or "instagram")
```

> [!NOTE]
> The WhatsApp/Instagram integration would use the **Meta Business API** (for WhatsApp) and **Instagram Messaging API**. These bots would call your Wix backend functions over HTTP (via Wix HTTP Functions or an external middleware like n8n/Make). This is a separate integration layer that connects to the same backend booking functions.

---

## User Self-Cancellation

Users can cancel their own bookings from two places:

### From the Session Detail Page
If they've already booked, the page shows a **"Cancel Booking"** button instead of "Book Now". This already exists in [activityDetailPage.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/activityDetailPage.js) (to be renamed).

### From a "My Bookings" Page (NEW)
A new page where logged-in users can see all their bookings and cancel any of them:

```
┌──────────────────────────────────────────────┐
│  MY BOOKINGS                                  │
├──────────────────────────────────────────────┤
│  ┌────────────────────────────────────────┐  │
│  │ Morning Yoga                           │  │
│  │ Feb 28, 2026 · 10:00 AM – 11:00 AM    │  │
│  │ Facilitator: Sarah · 📍 Main Hall    │  │
│  │ Status: ✅ Confirmed                   │  │
│  │                        [Cancel Booking]│  │
│  └────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────┐  │
│  │ Art Workshop                           │  │
│  │ Mar 3, 2026 · 2:00 PM – 4:00 PM       │  │
│  │ Facilitator: Raj · 📍 Room 2          │  │
│  │ Status: ❌ Cancelled                   │  │
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

When a user cancels:
1. Booking status changes to `"cancelled"`
2. `bookedSeats` on the ScheduledSession decrements by 1
3. **If there's a waitlist** → the first person on the waitlist is **automatically promoted** to "confirmed" (see Waitlist section below)
4. If no waitlist, the seat opens up for others

---

## The Staff Admin Portal — New Component

### Access Control

```
 Staff navigates to /staff-admin
          │
    ┌─────┴───────────┐
    │ IP whitelisted?  │──NO──► "Access Denied" page
    └─────┬───────────┘        (only community center IP can access)
          │YES
    ┌─────┴──────┐
    │ Logged in?  │──NO──► Staff login page
    └─────┬──────┘
          │YES
    ┌─────┴────────────────┐
    │ 2FA verified?         │──NO──► Enter 6-digit code
    └─────┬────────────────┘       (from authenticator app or email OTP)
          │YES
          ▼
    STAFF DASHBOARD
```

> [!WARNING]  
> **Wix 2FA limitation:** Wix Members does not natively support 2FA. Options are:
> - **Email OTP** — Send a one-time code via Wix Triggered Emails + verify it against a stored code in a collection. This is fully implementable in Velo.
> - **TOTP (Google Authenticator)** — Would require an external library or service. More complex.
> - **IP restriction alone** may be sufficient for your use case since only the community center network can reach the page.

### What Staff Can Do

| Action | How it works |
|---|---|
| **Search users** | Query UserProfiles by name or phone |
| **Add a new user** | Fill profile form → insert into UserProfiles |
| **Register user for session** | Select user + session → insert into Bookings |
| **Cancel a user's booking** | Find booking → set status to "cancelled" → auto-promote waitlist |
| **Sync calendar** | Click Sync → runs syncGoogleCalendar() (also auto-syncs daily at 6 AM) |
| **Export participants** | Select session → download CSV of all confirmed bookings |
| **View all bookings** | Table view of all bookings with filters |

---

## Participant Data Export

When staff need participant lists (for contacting people, for event changes, or just for records):

```
 Staff clicks "Export Participants" for a session
          │
          ▼
 System queries Bookings where sessionId = X, status = "confirmed"
 Joins with UserProfiles to get contact details
          │
          ▼
 Generates CSV:
 ┌────────────┬───────────┬───────────────┬────────────────┐
 │ First Name │ Last Name │ Phone         │ Booking Source │
 ├────────────┼───────────┼───────────────┼────────────────┤
 │ Raj        │ Sharma    │ +91 987654321 │ website        │
 │ Amit       │ Patel     │ +91 876543210 │ staff          │
 │ Sarah      │ Khan      │ +91 765432109 │ whatsapp       │
 └────────────┴───────────┴───────────────┴────────────────┘
```

When a session is deleted during sync, the participant list is **automatically emailed to staff** (see "When an Event Is Deleted" above). Staff can also export a bulk CSV across all sessions using date/category/source/status filters.

---

## Waitlist System

When a session is full, visitors can still join a **waitlist** instead of being turned away.

### How It Works

```
 User clicks "Book Now" but session is FULL
          │
          ▼
 "This session is full. Would you like to join the waitlist?"
          │
     ┌────┴────┐
     │YES      │NO
     ▼         ▼
  Create      Done
  Booking
  with:
    status = "waitlisted"
    waitlistPosition = N
    (next number in line)
```

### Auto-Promotion When Someone Cancels

```
 Participant cancels their confirmed booking
          │
          ▼
 System checks: is there a waitlist for this session?
          │
     ┌────┴────┐
     │YES      │NO
     ▼         ▼
  Waitlist    Seat just
  person #1   opens up
  is auto-
  promoted:
    status → "confirmed"
    waitlistPosition → null
    bookedSeats stays the same (net zero)
    All other waitlist positions shift down by 1
```

> [!NOTE]
> The user who gets promoted should ideally be notified (via email through Wix Triggered Emails). If email notification is too complex for now, the status change is still visible on their "My Bookings" page.

### What Users See

On the calendar card:
- If seats available: **"Book Now"** button
- If full but no waitlist entry: **"Join Waitlist"** button
- If already on waitlist: **"On Waitlist (#3)"** with a cancel option

---

## No-Show Blacklisting

If users repeatedly register but don't show up (and don't bother to cancel), they waste seats that others could have used. The blacklist system discourages this.

### How It Works

```
 After a session's time has passed:
          │
          ▼
 Staff marks attendance on the Staff Admin Portal:
   ✅ Attended
   ❌ No-Show (didn't come, didn't cancel)
          │
          ▼
 For each "No-Show":
   → Booking status set to "no-show"
   → User's noShowCount incremented by 1
          │
          ▼
   ┌──────────────────────────────────┐
   │ noShowCount >= THRESHOLD (e.g. 3)│
   └──┬────────────────────────────┬──┘
      │YES                         │NO
      ▼                            ▼
   Set blacklistedUntil           Nothing
   = today + 30 days              happens
   
   User is blocked from
   booking until the date
   passes. They see:
   "You have been temporarily
    blocked due to repeated
    no-shows. You can book
    again after [date]."
```

### Configurable Parameters

| Parameter | Default | Description |
|---|---|---|
| `NO_SHOW_THRESHOLD` | 1 | Number of no-shows before blacklisting |
| `BLACKLIST_DURATION_DAYS` | 30 | How long the ban lasts |

### Staff Actions

| Action | Available on Staff Portal |
|---|---|
| Mark attendance (attended / no-show) | ✅ |
| View a user's no-show history | ✅ |
| Manually lift a blacklist early | ✅ |
| Adjust threshold | 🔮 (hardcoded for now, change in code) |

> [!IMPORTANT]
> No-shows are **staff-determined**. The system does NOT auto-mark no-shows — staff explicitly marks who attended and who didn't after each session. This prevents false flags from system clock issues.

---

## Updated File Map — What Needs to Be Built

> [!NOTE]
> All existing code files below still use the old flat model. They will need refactoring to use the new 3-table architecture (Activities, ScheduledSessions, Bookings).

### Already Built (from previous agent) ✅

| File | Purpose | Needs Refactoring |
|---|---|---|
| [backend/syncFunctions.web.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/syncFunctions.web.js) | Google Calendar → ScheduledSessions sync | Yes — ActivityType lookup |
| [backend/bookingFunctions.web.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js) | Booking CRUD | Yes — sessionId references |
| [backend/userFunctions.web.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/userFunctions.web.js) | Profile management | Yes — new profile fields |
| [custom-element/weeklyCalendar.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/custom-element/weeklyCalendar.js) | Calendar UI | Yes — derive color from category programmatically |
| [frontend/calendarPage.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/calendarPage.js) | Calendar page logic | Yes — collection name changes |
| [frontend/activityDetailPage.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/activityDetailPage.js) | Session detail + book/cancel | Yes — sessionId, collection names |
| [frontend/profilePage.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/profilePage.js) | Profile form | Yes — new fields |

### Needs Bug Fixes 🔧

| File | Issue |
|---|---|
| [bookingFunctions.web.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/bookingFunctions.web.js) | Race condition in seat counting, cancelBooking field wipe |
| [syncFunctions.web.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/backend/syncFunctions.web.js) | No pagination, no deletion detection |
| [weeklyCalendar.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/custom-element/weeklyCalendar.js) | Links broken inside iframe |
| [calendarPage.js](file:///C:/Users/Adwait/Desktop/ag_main/vs_main/wix-calendar-implementation/frontend/calendarPage.js) | Custom Element events not wired, no admin check |

### Needs to Be Built 🆕

| File | Purpose |
|---|---|
| `backend/adminFunctions.web.js` | Staff user search, staff-side booking/cancel, mark attendance, blacklist logic |
| `backend/waitlistFunctions.web.js` | Waitlist join, auto-promotion on cancellation, position management |
| `backend/exportFunctions.web.js` | CSV generation for participant lists |
| `backend/http-functions.js` | REST API layer for external integrations (WhatsApp, Instagram) |
| `backend/jobs.config` | Scheduled daily auto-sync at 6 AM IST |
| `frontend/staffAdminPage.js` | Staff dashboard — register users, manage bookings, mark attendance, sync, export |
| `frontend/myBookingsPage.js` | User's own bookings list with cancel option |

### Deferred (Future Phases) 🔮

| Feature | Notes |
|---|---|
| WhatsApp Business / Instagram integration | Separate project using Meta Business API |
| IP restriction on staff portal | Will implement when community center has stable IP |
| 2FA for staff login | Email OTP approach — deferred for now |
| Adjustable no-show threshold | Currently hardcoded; UI settings deferred |

---

## Summary in One Paragraph

Staff pre-populate **Activities** (Yoga, Dance, etc.) in the CMS — with category, capacity, facilitator, room, link, prerequisites, and intake questions. They plan sessions in Google Calendar using a bracket-tag format in the description (e.g., `[TYPE:Yoga][CAPACITY:15][FACILITATOR:Raj][ROOM:B][QUESTIONS:Q1|Q2]`). A sync function parses these tags, looks up the ActivityType, and creates/updates entries in **ScheduledSessions** with per-session overrides. Calendar colors are derived programmatically from category/room. Visitors book through the website, staff register walk-ins via a staff portal. All bookings land in one **Bookings** collection — the **single source of truth** (no more Google Sheets). When a session is full, users can join a **waitlist** and get auto-promoted when someone cancels. Users who repeatedly no-show get **blacklisted** after a configurable threshold. Future phases will add WhatsApp/Instagram booking channels and staff portal security.
