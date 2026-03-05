# Troubleshooting Guide
## Custom Calendar System for Wix

---

## Common Issues and Solutions

### 1. Google Calendar API Issues

#### Problem: "Google API error: 403"
**Cause**: API key restrictions or Calendar not public

**Solution**:
1. Go to Google Cloud Console → APIs & Services → Credentials
2. Edit your API key
3. Under "API restrictions", ensure "Google Calendar API" is selected
4. Go to Google Calendar settings → Make sure calendar is set to "Make available to public"

#### Problem: "Google Calendar API key or Calendar ID not found"
**Cause**: Secrets not properly stored in Wix

**Solution**:
1. Go to Wix Studio → Settings → Secrets Manager
2. Verify both secrets exist:
   - `google_calendar_api_key`
   - `google_calendar_id`
3. Check for typos in secret names (case-sensitive)
4. Re-save the secrets

#### Problem: "CORS error" in console
**Cause**: Fetching from frontend instead of backend

**Solution**:
- Make sure all Google Calendar API calls are in backend files (`.web.js`)
- Never call `fetchGoogleCalendarEvents()` directly from frontend

---

### 2. Sync Issues

#### Problem: Events from Google Calendar are being skipped
**Cause**: The `[TYPE:...]` bracket tag doesn't match any entry in `Activities`

**Solution**:
1. Open the browser console (F12) during sync and look for `[SyncFunctions] No matching ActivityType found for: X` messages
2. Go to **CMS → Activities** and check the `title_fld` field of each entry
3. Ensure the `[TYPE:...]` value in the Google Calendar event description **exactly matches** (case-sensitive) a `title_fld` in `Activities`
4. Example: if your ActivityType name is `Yoga`, the Google Calendar description must include `[TYPE:Yoga]`, not `[TYPE:yoga]` or `[TYPE:YOGA]`

#### Problem: Overrides not being applied
**Cause**: Bracket tags malformed or sync hasn't run

**Solution**:
1. Check the Google Calendar event description format: `[CAPACITY:15][FACILITATOR:Sarah][ROOM:B]`
2. No spaces inside brackets. Correct: `[CAPACITY:15]` Wrong: `[ CAPACITY : 15 ]`
3. Click Sync again after updating the description
4. Check the `ScheduledSessions` collection in CMS — look at the `overrides` field. It should be a JSON string like `{"capacity":15,"facilitator":"Sarah","room":"B"}`

---

### 3. Wix Data Collection Issues

#### Problem: "Collection not found" error
**Cause**: Collection name mismatch

**Solution**:
1. Go to Content Manager
2. Check exact collection names (case-sensitive):
   - `Activities` (not `activityTypes` or `ActivityType`)
   - `ScheduledSessions` (not `scheduledSessions` or `Sessions`)
   - `Bookings` (not `booking`)
   - `UserProfiles` (not `userProfiles`)

#### Problem: "Permission denied" error
**Cause**: Collection permissions not set correctly

**Solution**:
1. Go to Content Manager → Collection → Settings (gear icon)
2. Set permissions:
   - **Activities**: Read = Anyone, Write = Admin
   - **ScheduledSessions**: Read = Anyone, Write = Admin
   - **Bookings**: Read = Anyone, Create = Member, Write = Admin
   - **UserProfiles**: Read = Anyone, Create/Update = Member

#### Problem: Data not showing in collection after sync
**Cause**: Sync function not running or failing silently

**Solution**:
1. Open browser Developer Tools (F12)
2. Go to Console tab
3. Click Sync button
4. Look for `[SyncFunctions]` log messages
5. Check for any error messages

---

### 4. Authentication Issues

#### Problem: `authentication.loggedIn()` returns false after login
**Cause**: Page not refreshed after login

**Solution**:
```javascript
// Add this after promptLogin
authentication.promptLogin().then(() => {
  // Refresh the page
  wixLocation.to(wixLocation.url);
});
```

#### Problem: `authentication.currentUser` is undefined
**Cause**: Accessing before checking login status

**Solution**:
```javascript
// Always check loggedIn() first
if (authentication.loggedIn()) {
  const user = authentication.currentUser;
  // Now use user.id
}
```

---

### 5. Custom Element Issues

#### Problem: Custom element not rendering
**Cause**: Tag name mismatch or file not connected

**Solution**:
1. Select the custom element on your page
2. Click "Settings" (gear icon)
3. Verify:
   - Source is set to "Velo File"
   - File is selected correctly
   - Tag Name is exactly: `weekly-calendar`

#### Problem: Custom element shows blank
**Cause**: Sessions data not being passed

**Solution**:
```javascript
// In your page code, make sure to set the attribute:
$w('#calendarCustomElement').setAttribute('sessions', JSON.stringify(sessions));
$w('#calendarCustomElement').setAttribute('weekstart', currentWeekStart.toISOString());
```

#### Problem: Clicking sessions doesn't navigate
**Cause**: Event not being handled in page code

**Solution**:
```javascript
// Add event listener in page code
$w('#calendarCustomElement').on('session-click', (event) => {
  const sessionId = event.detail.sessionId;
  wixLocation.to(`/session-detail/${sessionId}`);
});
```

#### Problem: No colors showing on calendar cards
**Cause**: Category not set or not in the color map

**Solution**:
1. Check that the `Activities` entry has a `category` value (e.g., "physical", "creative", "wellbeing")
2. Open `frontend/calendarPage.js` and check the `CATEGORY_COLORS` map
3. The category must match a key in the map (case-insensitive). If it doesn't match, it falls back to gray `#9E9E9E`
4. Add new categories to the `CATEGORY_COLORS` map as needed

---

### 6. Booking Issues

#### Problem: "No seats available" but seats show available
**Cause**: Cached data or race condition

**Solution**:
1. Refresh the page
2. Check the ScheduledSessions collection for correct `bookedSeats` value
3. The system uses `getLiveBookedCount()` which queries confirmed bookings directly, avoiding stale cached values

#### Problem: Booking created but seats not updated
**Cause**: Update operation failing

**Solution**:
```javascript
// In bookingFunctions.web.js, the seat count uses getLiveBookedCount()
// which queries confirmed bookings directly, avoiding stale cached values.
// If seats seem wrong, check that the ScheduledSessions collection has the _id:
const freshCount = await getLiveBookedCount(sessionId);
await wixData.update('ScheduledSessions', {
  ...session,          // spread preserves _id and all other fields
  bookedSeats: freshCount
});
```

#### Problem: Capacity is wrong for a session
**Cause**: Override not matching expected value

**Solution**:
1. Check the `ScheduledSessions` collection → `overrides` field for that session
2. If `overrides` contains `"capacity": 15`, that's what the system uses
3. If it doesn't, the system falls back to `Activities.defaultCapacity`
4. If that's also empty, it falls back to `20`
5. To fix: update the Google Calendar event description and re-sync

---

### 7. Profile Issues

#### Problem: Profile always shows as incomplete
**Cause**: Field names don't match required fields list

**Solution**:
Check that your UserProfiles collection has these exact fields (all required for completeness):
- `firstName` (Text)
- `lastName` (Text)
- `phone` (Text)
- `email` (Text)
- `dateOfBirth` (Date and Time)

The optional fields (`profession`, `areaOfResidence`, `howDidYouHear`) do NOT block profile completeness.

---

### 8. Staff Admin Portal Issues

#### Problem: "Unauthorized: staff access required"
**Cause**: Caller's member ID is not in the `ADMIN_MEMBER_IDS` list

**Solution**:
1. Open `backend/adminFunctions.web.js`
2. Find the `ADMIN_MEMBER_IDS` array at the top of the file
3. Add the staff member's Wix Member ID (UUID format)
4. **Also** add the same ID to the `ADMIN_MEMBER_IDS` array in `frontend/calendarPage.js` (for the Sync button visibility)
5. Get the UUID from **Wix Dashboard → Contacts → Members** → click the member → copy the ID from the URL

#### Problem: Sync button doesn't show on the calendar page
**Cause**: Member ID not in the frontend `ADMIN_MEMBER_IDS` list or user not logged in

**Solution**:
1. Check that the user is logged in on the calendar page
2. Open `frontend/calendarPage.js` and verify the `ADMIN_MEMBER_IDS` array contains the user's member ID
3. This list must match the one in `backend/adminFunctions.web.js`

#### Problem: Walk-in profile says "user with this phone number already exists"
**Cause**: A profile with the same phone number already exists in `UserProfiles`

**Solution**:
This is intentional — the system prevents duplicate profiles. Use the **search** function to find the existing user and register them for the session instead of creating a new profile.

---

### 9. Waitlist Issues

#### Problem: User can't join waitlist
**Cause**: User may already have a confirmed booking or be on the waitlist

**Solution**:
1. Check if the user already has an active booking for this session (status = `confirmed` or `waitlisted`)
2. The system prevents duplicate bookings — a user can only have one active booking per session
3. If they previously cancelled and want to re-book, the old cancelled booking won't interfere

#### Problem: Waitlist position shows as 0 or null
**Cause**: Position tracking desync

**Solution**:
1. Check the `Bookings` collection for the user's waitlisted booking
2. The `waitlistPosition` field should be a positive integer (1 = first in line)
3. Positions are managed by `shiftWaitlistPositions()` in `bookingFunctions.web.js`

#### Problem: Waitlisted user not automatically promoted when someone cancels
**Cause**: The `promoteFromWaitlistInternal()` function may have failed

**Solution**:
1. Check browser console for `[BookingFunctions]` log messages
2. When a confirmed booking is cancelled, `cancelBooking()` calls `promoteFromWaitlistInternal()`
3. If the function finds a waitlisted person, their status changes to `confirmed` and their `waitlistPosition` is set to `null`
4. Check the `Bookings` collection to verify the promotion happened

---

### 10. HTTP Functions / External API Issues

#### Problem: External API returns 403 "Invalid API key"
**Cause**: Missing or wrong `external_api_key` in Wix Secrets Manager

**Solution**:
1. Go to **Wix Dashboard → Developer Tools → Secrets Manager**
2. Add a secret named `external_api_key` with your chosen API key value
3. Ensure the external client (WhatsApp bot, etc.) sends the exact same key in the `x-api-key` header

#### Problem: API returns "Collection not found" errors
**Cause**: `http-functions.js` uses the same collection names as the rest of the system

**Solution**:
Ensure all 4 collections exist with exact names: `Activities`, `ScheduledSessions`, `Bookings`, `UserProfiles` (see Section 3 above).

---

### 11. Deletion Notification / SyncAlerts Issues

#### Problem: Staff not receiving email when events are deleted
**Cause**: Email template or staff member ID not configured

**Solution**:
1. Create a Triggered Email template in **Wix Dashboard → Marketing → Triggered Emails** with ID: `session_deleted`
2. Add variables: `{{activityName}}`, `{{sessionDate}}`, `{{participantCount}}`, `{{participantList}}`
3. Set the `staff_email_member_id` secret in Wix Secrets Manager — OR — set `STAFF_EMAIL_MEMBER_ID` in `syncFunctions.web.js`
4. (Optional) Create a `SyncAlerts` collection for backup storage — if it doesn't exist, the system logs a warning but continues

---

## Debug Mode

### Enable Console Logging

All backend and frontend files have a `DEBUG` flag at the top:

```javascript
const DEBUG = true;  // Set to false in production
```

When `DEBUG = true`, all functions log to the console with prefixes:
- `[SyncFunctions]` - Sync related logs
- `[BookingFunctions]` - Booking related logs
- `[UserFunctions]` - User profile logs
- `[WaitlistFunctions]` - Waitlist join/promote/cancel logs
- `[AdminFunctions]` - Staff admin operations logs
- `[ExportFunctions]` - CSV export logs
- `[CalendarPage]` - Calendar page logs
- `[SessionDetail]` - Session detail page logs
- `[MyBookingsPage]` - My bookings page logs
- `[StaffAdmin]` - Staff admin page logs
- `[ProfilePage]` - Profile page logs

### Check Console Output

1. Open browser Developer Tools (F12)
2. Go to Console tab
3. Perform the action that's failing
4. Look for error messages with the prefixes above

### Test Backend Functions

You can test backend functions directly from the Wix IDE:

1. Open the backend file (e.g., `syncFunctions.web.js`)
2. Add a test function at the bottom:

```javascript
// Test function - remove in production
export async function testSync() {
  const result = await syncGoogleCalendar();
  console.log('Sync result:', result);
  return result;
}
```

3. Call it from your page code:
```javascript
import { testSync } from 'backend/syncFunctions.web';

$w.onReady(async function() {
  const result = await testSync();
  console.log(result);
});
```

---

## Useful Debug Code Snippets

### Check if secrets are accessible
```javascript
import { getSecret } from 'wix-secrets-backend';

export async function testSecrets() {
  try {
    const apiKey = await getSecret('google_calendar_api_key');
    const calendarId = await getSecret('google_calendar_id');
    console.log('API Key exists:', !!apiKey);
    console.log('Calendar ID exists:', !!calendarId);
    return { success: true, hasApiKey: !!apiKey, hasCalendarId: !!calendarId };
  } catch (error) {
    console.error('Secrets error:', error);
    return { success: false, error: error.message };
  }
}
```

### Check collection structure
```javascript
import wixData from 'wix-data';

export async function testCollections() {
  try {
    const types = await wixData.query('Activities').limit(1).find();
    console.log('Activities collection accessible:', !!types);
    
    const sessions = await wixData.query('ScheduledSessions').limit(1).find();
    console.log('ScheduledSessions collection accessible:', !!sessions);
    
    const bookings = await wixData.query('Bookings').limit(1).find();
    console.log('Bookings collection accessible:', !!bookings);
    
    const profiles = await wixData.query('UserProfiles').limit(1).find();
    console.log('UserProfiles collection accessible:', !!profiles);
    
    return { success: true };
  } catch (error) {
    console.error('Collections error:', error);
    return { success: false, error: error.message };
  }
}
```

### Check overrides parsing
```javascript
import wixData from 'wix-data';

export async function testOverrides(sessionId) {
  const session = await wixData.get('ScheduledSessions', sessionId);
  console.log('Raw overrides:', session.overrides);
  const parsed = JSON.parse(session.overrides || '{}');
  console.log('Parsed overrides:', parsed);
  
  const activityType = await wixData.get('Activities', session.activityTypeId);
  console.log('ActivityType defaults:', {
    defaultCapacity: activityType.defaultCapacity,
    defaultFacilitator: activityType.defaultFacilitator,
    defaultRoom: activityType.defaultRoom
  });
  
  console.log('Merged capacity:', parsed.capacity || activityType.defaultCapacity || 20);
  return { session, activityType, parsed };
}
```

### Check user authentication
```javascript
// Frontend code
import { authentication } from 'wix-members-frontend';

$w.onReady(function() {
  console.log('Logged in:', authentication.loggedIn());
  if (authentication.loggedIn()) {
    console.log('User ID:', authentication.currentUser.id);
    console.log('User email:', authentication.currentUser.loginEmail);
  }
});
```

---

## Getting Help

If you're still experiencing issues:

1. **Take a screenshot** of the error message
2. **Copy the console output** (F12 → Console tab)
3. **Note the exact steps** that caused the issue
4. **Check the collection data** in Content Manager
5. **Check the overrides JSON** in ScheduledSessions for that session

### Information to Provide

When asking for help, include:
- Browser and version (e.g., Chrome 120)
- Wix Studio version
- Error message text
- Console log output
- Steps to reproduce
- Screenshots of the issue
- The `overrides` field value from ScheduledSessions (if relevant)

---

## Quick Reference

### File Locations in Wix

| File Type | Location |
|-----------|----------|
| Backend files | Code Files → Backend |
| Page code | Page → Code panel (bottom) |
| Custom element | Code Files → Public |
| Secrets | Settings → Secrets Manager |
| Collections | Content Manager |

### Key Architecture Concepts

| Concept | Explanation |
|---------|-------------|
| **ActivityType** | Master definition of an activity (Yoga, Dance). Has defaults. |
| **ScheduledSession** | A specific time-slot synced from Google Calendar. Lean record with overrides JSON. |
| **Overrides** | JSON in ScheduledSessions that wins over ActivityType defaults. Parsed from `[BRACKET:TAGS]` in Google Calendar. |
| **Merge** | Frontend merges overrides + defaults at render time. Override wins. |
| **Category → Color** | Colors are NOT stored in DB. They are mapped programmatically via `CATEGORY_COLORS` in `calendarPage.js`. |

### Common Console Commands

```javascript
// Check if element exists
console.log('Element exists:', !!$w('#elementId'));

// Check element value
console.log('Value:', $w('#inputId').value);

// Check current user
console.log('User:', authentication.currentUser);
```
