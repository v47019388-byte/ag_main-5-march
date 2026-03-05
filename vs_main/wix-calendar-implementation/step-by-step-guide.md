# Step-by-Step Deployment Guide

> This guide walks you through deploying the custom calendar system on your Wix Studio site. Your existing Wix Bookings will remain untouched until you're ready to switch.

---

## Table of Contents

1. [Pre-Requisites — What You Need from Staff](#1-pre-requisites--what-you-need-from-staff)
2. [Create Wix Data Collections](#2-create-wix-data-collections)
3. [Set Up Wix Secrets](#3-set-up-wix-secrets)
4. [Upload Backend Code](#4-upload-backend-code)
5. [Create the Custom Element](#5-create-the-custom-element)
6. [Build the Wix Pages](#6-build-the-wix-pages)
7. [Configure Admin Access](#7-configure-admin-access)
8. [Test Everything](#8-test-everything)
9. [Go Live — The Switch](#9-go-live--the-switch)
10. [Undefined / Staff-Dependent Items](#10-undefined--staff-dependent-items)

---

## 1. Pre-Requisites — What You Need from Staff

Before you start, collect the following from the NGO staff:

| # | Item | Who Provides | Example |
|---|---|---|---|
| 1 | **Google Calendar ID** | Whoever manages the Google Calendar | `abc123@group.calendar.google.com` |
| 2 | **Google Calendar API Key** | You (create in Google Cloud Console) | `AIzaSy...` |
| 3 | **List of activity types** used by the NGO | Staff | Yoga, Meditation, Workshop, Fitness, Dance, etc. |
| 4 | **Category list** for activity types | Staff | Physical, Peer Meet, Creative, Wellbeing, etc. |
| 5 | **Default capacity per activity type** | Staff | "Yoga is usually 20, Workshop is 15" |
| 6 | **Default facilitator per activity type** | Staff | "Sarah teaches Yoga, Raj teaches Dance" |
| 7 | **Default room/link per activity type** | Staff | "Room A", "Zoom link for online sessions" |
| 8 | **No-show threshold** before blacklisting | Staff | Currently set to **1** no-show (configurable in code) |
| 9 | **Blacklist duration** | Staff | Currently set to **30 days** |
| 10 | **Staff email addresses** | Staff | For the admin portal login |
| 11 | **Google Calendar description format agreement** | Staff | They must start using `[TYPE:Yoga][CAPACITY:15][FACILITATOR:Sarah][ROOM:B]` format in event descriptions |

> [!IMPORTANT]
> **Item #11 is critical.** The sync system reads session metadata from the Google Calendar event description using bracket tags. The staff must agree to use this format. **At minimum**, `[TYPE:Yoga]` is required — the TYPE tag is how the system knows which ActivityType to link the session to. If TYPE is missing or doesn't match an existing ActivityType, the session is **skipped**.
>
> **Supported bracket tags:**
> - `[TYPE:Yoga]` — **Required.** Must match an `Activities.title_fld` entry exactly.
> - `[CAPACITY:15]` — Override default capacity for this session only.
> - `[FACILITATOR:Sarah]` — Override default facilitator.
> - `[ROOM:B]` — Override default room.
> - `[LINK:https://zoom.us/...]` — Override default online link.
> - `[LOCATION:Community Center]` — Override location.
> - `[QUESTIONS:Q1|Q2|Q3]` — Pipe-separated intake questions for this session.

---

## 2. Create Wix Data Collections

Go to **Wix Dashboard → CMS → Create Collection** and create these 4 collections.

> [!IMPORTANT]
> **Architecture overview:** The system uses a normalized 3-table model for calendar data:
> - **Activities** = Master catalog of what the NGO offers (Yoga, Dance, etc.) — no dates
> - **ScheduledSessions** = Individual time-slotted events synced from Google Calendar — each references an ActivityType
> - **Bookings** = User reservations for a specific session — each references a ScheduledSession and a user
>
> Activity types are **pre-defined in the CMS** by staff. They are not created through the app. New sessions are only created via Google Calendar sync.

### Collection 1: `Activities` (Master Catalog)

> This is the master list of activity categories the NGO offers. Staff populate this directly in the CMS. **No dates or scheduling info belongs here.**

| Field Name | Field Key | Type | Required | Default | Notes |
|---|---|---|---|---|---|
| Name | `title_fld` | Text | Yes | — | e.g., "Yoga", "Dance", "Meditation". **Must match `[TYPE:...]` in Google Calendar.** |
| Description | `description` | Text | No | `""` | General description of the activity type |
| Category | `category` | Text | No | `""` | e.g., "physical", "peer-meet", "creative", "wellbeing" |
| Default Capacity | `defaultCapacity` | Number | No | `20` | Default max participants (can be overridden per session via `[CAPACITY:...]`) |
| Location Mode | `locationMode` | Text | No | `""` | "community-center", "online", or "hybrid" |
| Default Facilitator | `defaultFacilitator` | Text | No | `""` | Default facilitator (can be overridden per session via `[FACILITATOR:...]`) |
| Default Room | `defaultRoom` | Text | No | `""` | Default room in community center (can be overridden via `[ROOM:...]`) |
| Default Link | `defaultLink` | Text | No | `""` | Default online session link (can be overridden via `[LINK:...]`) |
| Default Duration | `defaultDuration` | Number | No | `60` | Default duration in minutes |
| Prerequisites | `prerequisites` | Text | No | `""` | Prerequisites text (e.g., "Bring a yoga mat") |
| Intake Questions | `intakeQuestions` | Text | No | `""` | JSON string of default intake questions: `[{"q":"Do you have injuries?"}]` |
| Image | `image` | Image | No | — | Activity type image |
| Is Active | `isActive` | Boolean | No | `true` | `false` = no longer offered |

**Permissions:** Read = Anyone, Write = Admin only

> [!NOTE]
> Staff should pre-populate this collection via the Wix CMS dashboard with all the activity types the NGO offers. This is a one-time setup. The sync function looks up activity types by `title_fld` when importing Google Calendar events. **Colors are not stored** — they are assigned programmatically in the UI based on `category`.

---

### Collection 2: `ScheduledSessions` (Google Calendar Events)

> Each row = one Google Calendar event. Created/updated **only** by the sync function, never manually. References an `Activities` entry.

| Field Name | Field Key | Type | Required | Default | Notes |
|---|---|---|---|---|---|
| Activity Type ID | `activityTypeId` | Text | Yes | — | References `Activities._id` |
| Google Event ID | `googleEventId` | Text | Yes | — | Unique ID from Google, used for upsert matching |
| Start Date Time | `startDateTime` | Text | Yes | — | ISO 8601 UTC string (e.g., `2026-03-04T04:30:00.000Z`). Stored as text for CMS compatibility; alphabetical sort = chronological sort. |
| End Date Time | `endDateTime` | Text | No | — | ISO 8601 UTC string. Same format as startDateTime. |
| Booked Seats | `bookedSeats` | Number | No | `0` | Cached count of confirmed bookings |
| Is Active | `isActive` | Boolean | No | `true` | `false` = deleted/cancelled from Google |
| Overrides | `overrides` | Text | No | `"{}"` | JSON string of per-session overrides parsed from Google Calendar description. May include: `capacity`, `facilitator`, `room`, `link`, `location`, `intakeQuestions`. |

**Permissions:** Read = Anyone, Write = Admin only

> [!NOTE]
> **This collection is intentionally lean.** All display data (name, description, facilitator, capacity, etc.) comes from merging `overrides` JSON with `Activities` defaults. The frontend performs this merge at render time. If an override field is present, it wins over the ActivityType default.

---

### Collection 3: `Bookings` (User Reservations)

> Each row = one user's reservation for a specific scheduled session.

| Field Name | Field Key | Type | Required | Default | Notes |
|---|---|---|---|---|---|
| User ID | `userId` | Text | Yes | — | `memberId` or `walkin_xxxxx` for walk-ins |
| Session ID | `sessionId` | Text | Yes | — | References `ScheduledSessions._id` |
| Booking Date | `bookingDate` | Text | Yes | — | ISO 8601 UTC string. When the booking was created |
| Status | `status` | Text | Yes | `"confirmed"` | One of: `confirmed`, `waitlisted`, `cancelled`, `no-show` |
| Source | `source` | Text | No | `"website"` | One of: `website`, `staff`, `whatsapp`, `instagram` |
| Waitlist Position | `waitlistPosition` | Number | No | — | Only set when `status = waitlisted` |
| Attended | `attended` | Boolean | No | — | `true` = attended, `false` = no-show, `null` = pending |
| Cancelled At | `cancelledAt` | Text | No | — | ISO 8601 UTC string. When the booking was cancelled |
| Notes | `notes` | Text | No | `""` | Optional staff notes |
| Form Responses | `formResponses` | Text | No | — | JSON string of intake question answers: `[{"q":"...","a":"..."}]` |

**Permissions:** Read = Members (own items), Write = Admin only

---

### Collection 4: `UserProfiles`

| Field Name | Field Key | Type | Required | Default | Notes |
|---|---|---|---|---|---|
| Member ID | `memberId` | Text | Yes | — | Wix Member ID, or `walkin_xxxxx` for walk-ins |
| First Name | `firstName` | Text | Yes | — | |
| Last Name | `lastName` | Text | Yes | — | |
| Phone | `phone` | Text | Yes | — | Primary phone |
| Email | `email` | Text | Yes | — | |
| Date of Birth | `dateOfBirth` | Text | Yes | — | ISO 8601 UTC string. Required for profile completeness |
| Profession | `profession` | Text | No | `""` | |
| Area of Residence | `areaOfResidence` | Text | No | `""` | |
| How Did You Hear | `howDidYouHear` | Text | No | `""` | |
| Is Profile Complete | `isProfileComplete` | Boolean | No | `false` | Auto-calculated from required fields |
| No-Show Count | `noShowCount` | Number | No | `0` | Running total |
| Blacklisted Until | `blacklistedUntil` | Text | No | — | ISO 8601 UTC string. If set and in the future, user cannot book |
| Created At | `createdAt` | Text | No | — | ISO 8601 UTC string |

**Permissions:** Read = Members (own items), Write = Admin only

> [!NOTE]
> **Required fields for profile completeness:** `firstName`, `lastName`, `phone`, `email`, `dateOfBirth`. A user cannot book until their profile is complete.

---

## 3. Set Up Wix Secrets

Go to **Wix Dashboard → Developer Tools → Secrets Manager** and add:

| Secret Name | Value | How to Get |
|---|---|---|
| `google_calendar_api_key` | Your Google API key | [Google Cloud Console](https://console.cloud.google.com/) → APIs & Services → Credentials → Create API Key. Restrict it to Google Calendar API only. |
| `google_calendar_id` | The calendar's email-style ID | Google Calendar → Settings → Calendar settings → "Integrate calendar" section |
| `external_api_key` | A secret key for external API access | Generate a random string (e.g., UUID). Used by `http-functions.js` to authenticate WhatsApp/Instagram bot requests. Only needed if using external integrations. |
| `staff_email_member_id` | Wix Member ID of staff to receive deletion alerts | (Optional) Copy from Wix Dashboard → Contacts → Members → staff member's URL |

---

## 4. Upload Backend Code

In **Wix Studio → Code Panel → Backend**, create these files and paste the code from the corresponding files in our project:

| Order | Create This File | Paste From |
|---|---|---|
| 1 | `syncFunctions.web.js` | `backend/syncFunctions.web.js` |
| 2 | `bookingFunctions.web.js` | `backend/bookingFunctions.web.js` |
| 3 | `userFunctions.web.js` | `backend/userFunctions.web.js` |
| 4 | `waitlistFunctions.web.js` | `backend/waitlistFunctions.web.js` |
| 5 | `adminFunctions.web.js` | `backend/adminFunctions.web.js` |
| 6 | `exportFunctions.web.js` | `backend/exportFunctions.web.js` |
| 7 | `http-functions.js` | `backend/http-functions.js` |
| 8 | `jobs.config` | `backend/jobs.config` |

> [!NOTE]
> Upload `syncFunctions.web.js` first — `bookingFunctions` and `adminFunctions` import from it. Then `bookingFunctions` before `adminFunctions` (which imports from both). `http-functions.js` imports from multiple modules so upload it after all `.web.js` files.

---

## 5. Create the Custom Element

1. In Wix Studio, go to **Add ( + ) → Embed → Custom Element**
2. Drop it on your Calendar page
3. In the Custom Element settings:
   - **Source:** Velo File
   - **Tag Name:** `weekly-calendar`
   - **File:** Create a new file and paste the code from `custom-element/weeklyCalendar.js`
4. Set the element ID to `#calendarCustomElement`
5. Size it to fill most of the page width

---

## 6. Build the Wix Pages

You need to create **4 new pages** and attach code to each. The pages can be hidden from the menu during testing.

### Page 1: Custom Calendar (`/calendar`)

**Wix elements to add:**

| Element | ID to Assign | Type | Notes |
|---|---|---|---|
| Custom Element | `#calendarCustomElement` | Custom Element | From step 5 |
| Previous Week button | `#prevWeekBtn` | Button | `◀ Prev` |
| Next Week button | `#nextWeekBtn` | Button | `Next ▶` |
| Week label | `#currentWeekLabel` | Text | Shows "Feb 23 – Mar 1" |
| Sync button | `#syncButton` | Button | Hidden by default, auto-shown for admins |
| Loading spinner | `#loadingIndicator` | Text or Image | Hidden by default |
| Success message | `#messageText` | Text | Hidden by default, green |
| Error message | `#errorText` | Text | Hidden by default, red |

**Code:** Paste `frontend/calendarPage.js` into this page's code panel.

---

### Page 2: Session Detail (`/session-detail/{sessionId}`)

> [!IMPORTANT]
> This must be a **dynamic page** with a URL parameter. In Wix Studio: Page Settings → URL → set pattern to `/session-detail/{sessionId}`. Or you can use Wix Router for more control.

**Wix elements to add:**

| Element | ID | Type |
|---|---|---|
| Session title | `#sessionTitle` | Text (H1) |
| Category badge | `#sessionCategory` | Text |
| Date | `#sessionDate` | Text |
| Time | `#sessionTime` | Text |
| Facilitator | `#sessionFacilitator` | Text |
| Room/Location | `#sessionRoom` | Text |
| Description | `#sessionDescription` | Text |
| Prerequisites | `#sessionPrerequisites` | Text (hidden by default) |
| Online Link | `#sessionLink` | Text (hidden by default) |
| Seat info | `#seatInfo` | Text |
| Action button | `#bookButton` | Button |
| Intake questions container | `#intakeQuestionsContainer` | Box/Container (hidden by default) |
| Loading | `#loadingIndicator` | Text/Image |
| Success message | `#messageText` | Text |
| Error message | `#errorText` | Text |

**Intake questions:** If an activity type has intake questions, the page will show `#intakeQuestionsContainer`. Inside it, add text inputs with IDs `#intakeQ1`, `#intakeQ2`, `#intakeQ3`, etc. The code will populate these dynamically.

**Code:** Paste `frontend/activityDetailPage.js`

---

### Page 3: My Bookings (`/my-bookings`)

**Wix elements to add:**

| Element | ID | Type |
|---|---|---|
| Bookings repeater | `#bookingsRepeater` | Repeater |
| Empty message | `#emptyMessage` | Text, hidden |
| Blacklist notice | `#blacklistNotice` | Text, hidden |
| Loading | `#loadingIndicator` | Text/Image |
| Success message | `#messageText` | Text |
| Error message | `#errorText` | Text |

**Inside the repeater, each item needs:**

| Element | ID | Type |
|---|---|---|
| Title | `#bookingTitle` | Text |
| Date/Time | `#bookingDateTime` | Text |
| Details (facilitator, room, category) | `#bookingDetails` | Text |
| Status | `#bookingStatus` | Text |
| Source | `#bookingSource` | Text |
| Cancel button | `#cancelBtn` | Button |
| View session button | `#viewSessionBtn` | Button |

**Code:** Paste `frontend/myBookingsPage.js`

---

### Page 4: Staff Admin Portal (`/staff-admin`)

> [!NOTE]
> This page is complex. Use Wix **Tabs** or **Multi-State Boxes** to organize the 4 sections.

**Tab 1 — Register Users:**

| Element | ID | Type |
|---|---|---|
| Search input | `#userSearchInput` | Text Input |
| Search button | `#searchBtn` | Button |
| Results repeater | `#searchResultsRepeater` | Repeater |
| Session dropdown | `#sessionDropdown` | Dropdown |
| Register button | `#registerBtn` | Button |
| New user inputs | `#newFirstName`, `#newLastName`, `#newPhone`, `#newEmail`, `#newDateOfBirth`, `#newProfession`, `#newAreaOfResidence`, `#newHowDidYouHear` | Text Inputs / Date Picker |
| Create user button | `#createUserBtn` | Button |

**Inside search results repeater:**

| Element | ID | Type |
|---|---|---|
| User name | `#userName` | Text |
| Phone | `#userPhone` | Text |
| Blacklist warning | `#userBlacklist` | Text, hidden |
| Select button | `#selectUserBtn` | Button |

**Tab 2 — Attendance:**

| Element | ID | Type |
|---|---|---|
| Session dropdown | `#attendanceSessionDropdown` | Dropdown |
| Load button | `#loadParticipantsBtn` | Button |
| Participants repeater | `#attendanceRepeater` | Repeater |
| Save button | `#saveAttendanceBtn` | Button |

**Inside attendance repeater:**

| Element | ID | Type |
|---|---|---|
| Name | `#participantName` | Text |
| Phone | `#participantPhone` | Text |
| Source | `#participantSource` | Text |
| Attendance dropdown | `#attendanceDropdown` | Dropdown |

**Tab 3 — Sync & Export:**

| Element | ID | Type |
|---|---|---|
| Sync button | `#syncBtn` | Button |
| Sync results | `#syncResults` | Text |
| Export dropdown | `#exportSessionDropdown` | Dropdown |
| Export button | `#exportBtn` | Button |

**Tab 4 — User Management:**

| Element | ID | Type |
|---|---|---|
| Search input | `#userMgmtSearchInput` | Text Input |
| Search button | `#userMgmtSearchBtn` | Button |
| User repeater | `#userMgmtRepeater` | Repeater |

**Inside user management repeater:**

| Element | ID | Type |
|---|---|---|
| Name | `#mgmtUserName` | Text |
| Phone | `#mgmtUserPhone` | Text |
| No-show count | `#mgmtNoShowCount` | Text |
| Blacklist status | `#mgmtBlacklistStatus` | Text |
| Lift blacklist button | `#liftBlacklistBtn` | Button |
| View history button | `#viewHistoryBtn` | Button |

**Shared elements (outside tabs):**

| Element | ID | Type |
|---|---|---|
| Loading | `#loadingIndicator` | Text/Image |
| Success message | `#messageText` | Text |
| Error message | `#errorText` | Text |

**Code:** Paste `frontend/staffAdminPage.js`

---

### Existing Page: Profile (`/profile`)

Ensure the profile page has inputs for:
- `#firstNameInput`, `#lastNameInput`, `#phoneInput`, `#emailInput`
- `#dateOfBirthInput` (Date Picker)
- `#professionInput`, `#areaOfResidenceInput`, `#howDidYouHearInput`
- `#saveButton`, `#loadingIndicator`, `#completionMessage`, `#messageText`, `#errorText`

**Code:** Paste `frontend/profilePage.js`

---

## 7. Configure Admin Access

### Add Staff Member IDs

1. Go to **Wix Dashboard → Contacts → Members**
2. Click on each staff member
3. Copy their **Member ID** from the URL (the long UUID)
4. Open `calendarPage.js` in the Wix code panel
5. Add the IDs to the `ADMIN_MEMBER_IDS` array:

```javascript
const ADMIN_MEMBER_IDS = [
  'abcd1234-5678-90ab-cdef-1234567890ab',  // Alice
  'efgh5678-1234-abcd-5678-abcdefgh1234',  // Bob
];
```

---

## 8. Test Everything

### Testing Checklist

| # | Test | Expected Result |
|---|---|---|
| 1 | **Populate Activities:** Add activity types in CMS | Collection has entries with names matching your Google Calendar `[TYPE:...]` tags |
| 2 | **Sync:** Go to Staff Admin → Sync & Export → Click Sync | ScheduledSessions populate from Google Calendar (check that events without matching TYPE are skipped) |
| 3 | **Calendar display:** Navigate to Custom Calendar page | Sessions show up color-coded by category |
| 4 | **Week navigation:** Click Prev/Next week buttons | Calendar shifts weeks correctly |
| 5 | **Click session title** on calendar | Navigates to Session Detail page with merged data |
| 6 | **Book (not logged in):** Click "Book Now" | Login prompt appears |
| 7 | **Book (incomplete profile):** Log in with empty profile | Redirected to Profile page |
| 8 | **Complete profile → Book** | Booking confirmed, seat count updates |
| 9 | **Double-book:** Try to book the same session again | Error: "Already booked" |
| 10 | **Cancel booking** from My Bookings page | Booking cancelled, seat freed |
| 11 | **Full session → Join Waitlist** | Shows "Join Waitlist" button, adds to position |
| 12 | **Cancel confirmed → Waitlist promotes** | First waitlisted user auto-promoted |
| 13 | **Staff register walk-in** from Staff Admin | New profile created, booking confirmed |
| 14 | **Mark attendance (no-show)** | No-show count increments |
| 15 | **3 no-shows → blacklist** | User gets "blocked until..." message |
| 16 | **Lift blacklist** from Staff Admin User Mgmt tab | User can book again |
| 17 | **Export CSV** from Staff Admin | CSV file downloads with Profession, Area of Residence columns |
| 18 | **Delete event from Google Calendar → Re-sync** | Session marked inactive in ScheduledSessions |
| 19 | **Override capacity:** Add `[CAPACITY:5]` to a Google event → Sync | Session shows 5 seats instead of ActivityType default |
| 20 | **Intake questions:** Add `[QUESTIONS:Q1|Q2]` to a Google event → Sync → Book | Form questions appear, responses saved in booking |

---

## 9. Go Live — The Switch

1. **Hide** the old Wix Bookings calendar page from the site menu
2. **Unhide** the new Custom Calendar page and add it to the menu
3. **Update** any "Book Now" buttons on the homepage to link to `/calendar`
4. **Publish** the site
5. **Keep** the old Wix Bookings app installed (for historical data reference)

---

## 10. Undefined / Staff-Dependent Items

These items are **not yet finalized** in the code and need decisions from you and the staff:

### Decisions Needed

| # | Item | Current Default | What's Needed |
|---|---|---|---|
| 1 | **Activity types & categories** | Managed via the `Activities` CMS collection | Staff should pre-populate with each activity type title, category, default capacity, default facilitator, default room, etc. |
| 2 | **Category → Color mapping** | Programmatic in `calendarPage.js` `CATEGORY_COLORS` map | Assign hex colors to each category used. Default map: physical→#4CAF50, peer-meet→#2196F3, creative→#E91E63, wellbeing→#9C27B0, education→#009688, music→#673AB7, dance→#FF5722. |
| 3 | **No-show threshold** | 1 no-show | Staff should decide: how many missed sessions before a temporary ban? Change `NO_SHOW_THRESHOLD` in `bookingFunctions.web.js`. |
| 4 | **Blacklist duration** | 30 days | Staff should decide: how long? Change `BLACKLIST_DURATION_DAYS` in `bookingFunctions.web.js`. |
| 5 | **Staff Member IDs** | Empty array `[]` | You must fill in the UUIDs of staff members who should see the Sync button and access the admin portal. Add to **both** `calendarPage.js` and `adminFunctions.web.js`. |
| 6 | **Daily sync time** | 00:30 UTC (6:00 AM IST) | Adjust the cron in `jobs.config` if the staff wants a different time. |
| 7 | **Google Calendar description format** | `[TYPE:Yoga][CAPACITY:15][FACILITATOR:Sarah][ROOM:B]` | Staff must be trained to use this format. Consider creating a short cheat-sheet for them. |

### Not Yet Implemented (Future Phases)

| # | Feature | Status |
|---|---|---|
| 1 | **WhatsApp Business / Instagram integration** | Deferred. The `source` field and backend API are ready, but the Meta API connector is not built yet. |
| 2 | **IP restriction on Staff Admin page** | Deferred. Could be implemented via Wix HTTP Functions or a Cloudflare proxy. |
| 3 | **Two-Factor Authentication for staff** | Deferred. Would require email OTP via `wix-members-backend` or a third-party service. |
| 4 | **Automatic email/SMS to users on event cancellation** | Not built. When an event is deleted from Google Calendar, the sync deactivates it but doesn't notify booked users. Could be added using Wix Triggered Emails. |
| 5 | **Automatic email/SMS to waitlisted users on promotion** | Not built. When a waitlisted user is promoted, no notification is sent. Same solution as above. |
| 6 | **Lightbox confirmation before cancel** | The code has a comment placeholder. Wix Velo doesn't have `confirm()` — you'd use a Lightbox. |

---

## Quick Reference: File → Wix Location

| Project File | Where to Put It in Wix Studio |
|---|---|
| `backend/syncFunctions.web.js` | Backend → `syncFunctions.web.js` |
| `backend/bookingFunctions.web.js` | Backend → `bookingFunctions.web.js` |
| `backend/userFunctions.web.js` | Backend → `userFunctions.web.js` |
| `backend/waitlistFunctions.web.js` | Backend → `waitlistFunctions.web.js` |
| `backend/adminFunctions.web.js` | Backend → `adminFunctions.web.js` |
| `backend/exportFunctions.web.js` | Backend → `exportFunctions.web.js` |
| `backend/http-functions.js` | Backend → `http-functions.js` |
| `backend/jobs.config` | Backend → `jobs.config` |
| `custom-element/weeklyCalendar.js` | Custom Element → Velo File |
| `frontend/calendarPage.js` | Calendar page → Page Code panel |
| `frontend/activityDetailPage.js` | Session Detail page → Page Code panel |
| `frontend/myBookingsPage.js` | My Bookings page → Page Code panel |
| `frontend/staffAdminPage.js` | Staff Admin page → Page Code panel |
| `frontend/profilePage.js` | Profile page → Page Code panel |
