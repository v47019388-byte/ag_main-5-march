/**
 * Calendar Page - Frontend Code
 * File: frontend/calendarPage.js
 * 
 * Architecture: 3-table model
 *   Loads sessions from ScheduledSessions, merges with Activities defaults,
 *   derives colors programmatically from category, passes merged data to custom element.
 * 
 * Required elements on page:
 * - #calendarCustomElement: Custom Element (tag: weekly-calendar)
 * - #syncButton: Button for manual sync (staff only)
 * - #loadingIndicator: Loading spinner/text
 * - #prevWeekBtn: Previous week button
 * - #nextWeekBtn: Next week button
 * - #currentWeekLabel: Text showing current week
 * - #messageText: Success message text
 * - #errorText: Error message text
 */

import { authentication, currentMember } from 'wix-members-frontend';
import wixLocation from 'wix-location';
import { syncGoogleCalendar, getSessions, getActivities } from 'backend/syncFunctions.web';
import { checkProfileComplete } from 'backend/userFunctions.web';
import { checkUserBooking, createBooking, getUserBookingStatuses } from 'backend/bookingFunctions.web';
import { joinWaitlist } from 'backend/waitlistFunctions.web';

const DEBUG = true;

// ── Admin member IDs — add your staff member IDs here ──
const ADMIN_MEMBER_IDS = [
  // 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'  // Add staff member IDs
];

// ── Category → Color mapping (programmatic, not stored in DB) ──
const CATEGORY_COLORS = {
  'physical': '#4CAF50',
  'peer-meet': '#2196F3',
  'creative': '#E91E63',
  'wellbeing': '#9C27B0',
  'education': '#009688',
  'music': '#673AB7',
  'dance': '#FF5722',
  'default': '#9E9E9E'
};

function getCategoryColor(category) {
  return CATEGORY_COLORS[category?.toLowerCase()] || CATEGORY_COLORS.default;
}

function log(...args) {
  if (DEBUG) console.log('[CalendarPage]', ...args);
}

let currentWeekStart = getWeekStart(new Date());
let sessions = [];
let activityTypesMap = {};  // { _id: ActivityType }

$w.onReady(async function () {
  log('Calendar page ready');

  showLoading(true);

  // Check login status
  const isLoggedIn = authentication.loggedIn();
  let currentUser = null;
  if (isLoggedIn) {
    currentUser = await currentMember.getMember();
  }

  // Show sync button only for admins
  if ($w('#syncButton')) {
    if (isLoggedIn && currentUser && ADMIN_MEMBER_IDS.includes(currentUser._id)) {
      $w('#syncButton').show();
    } else {
      $w('#syncButton').hide();
    }
  }

  // Pre-fetch all activity types
  await loadActivities();

  // Setup event handlers
  setupEventHandlers();

  // Load calendar
  updateWeekLabel();
  await loadWeekSessions();

  showLoading(false);
});

// ── Activity Types Cache ──

async function loadActivities() {
  try {
    const types = await getActivities();
    activityTypesMap = {};
    for (const t of types) {
      activityTypesMap[t._id] = t;
    }
    log(`Loaded ${types.length} activity types`);
  } catch (error) {
    log('Error loading activity types:', error);
  }
}

// ── Event Handlers ──

function setupEventHandlers() {
  // Sync button
  if ($w('#syncButton')) {
    $w('#syncButton').onClick(handleSyncClick);
  }

  // Week navigation
  if ($w('#prevWeekBtn')) {
    $w('#prevWeekBtn').onClick(() => navigateWeek(-1));
  }
  if ($w('#nextWeekBtn')) {
    $w('#nextWeekBtn').onClick(() => navigateWeek(1));
  }

  // Custom Element events — now use sessionId
  if ($w('#calendarCustomElement')) {
    $w('#calendarCustomElement').on('session-click', (event) => {
      const { sessionId } = event.detail;
      log('Title clicked:', sessionId);
      wixLocation.to(`/session-detail/${sessionId}`);
    });

    $w('#calendarCustomElement').on('book-click', (event) => {
      const { sessionId } = event.detail;
      log('Book clicked:', sessionId);
      handleBookClick(sessionId);
    });

    $w('#calendarCustomElement').on('waitlist-click', (event) => {
      const { sessionId } = event.detail;
      log('Waitlist clicked:', sessionId);
      handleWaitlistClick(sessionId);
    });
  }
}

// ── Week Navigation ──

function getWeekStart(date) {
  const d = new Date(date);
  d.setDate(d.getDate() - d.getDay());
  d.setHours(0, 0, 0, 0);
  return d;
}

function navigateWeek(direction) {
  currentWeekStart = new Date(currentWeekStart);
  currentWeekStart.setDate(currentWeekStart.getDate() + (direction * 7));
  updateWeekLabel();
  loadWeekSessions();
}

function updateWeekLabel() {
  if ($w('#currentWeekLabel')) {
    const weekEnd = new Date(currentWeekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    const opts = { month: 'short', day: 'numeric' };
    $w('#currentWeekLabel').text = `${currentWeekStart.toLocaleDateString('en-US', opts)} – ${weekEnd.toLocaleDateString('en-US', opts)}`;
  }
}

// ── Load Sessions ──

/**
 * Load sessions for the current week, merge with ActivityType defaults,
 * derive colors, and pass to the custom element.
 */
async function loadWeekSessions() {
  try {
    showLoading(true);

    const weekEnd = new Date(currentWeekStart);
    weekEnd.setDate(weekEnd.getDate() + 7);

    log('Loading sessions:', currentWeekStart, 'to', weekEnd);

    const rawSessions = await getSessions(currentWeekStart, weekEnd);

    // Merge each session with its ActivityType defaults
    sessions = rawSessions.map(session => {
      const activityType = activityTypesMap[session.activityTypeId] || {};
      const overrides = JSON.parse(session.overrides || '{}');

      return {
        _id: session._id,
        sessionId: session._id,
        startDateTime: session.startDateTime,
        endDateTime: session.endDateTime,
        bookedSeats: session.bookedSeats || 0,
        isActive: session.isActive,
        // Merged fields (overrides win over defaults)
        name: activityType.title_fld || 'Unknown',
        description: activityType.description || '',
        category: activityType.category || '',
        capacity: overrides.capacity != null ? overrides.capacity : (activityType.defaultCapacity || 20),
        facilitator: overrides.facilitator || activityType.defaultFacilitator || '',
        room: overrides.room || activityType.defaultRoom || '',
        link: overrides.link || activityType.defaultLink || '',
        location: overrides.location || '',
        // Programmatic color from category
        color: getCategoryColor(activityType.category)
      };
    });

    log(`Loaded ${sessions.length} sessions`);

    // Pass merged sessions to custom element
    if ($w('#calendarCustomElement')) {
      $w('#calendarCustomElement').setAttribute('sessions', JSON.stringify(sessions));
      $w('#calendarCustomElement').setAttribute('weekstart', currentWeekStart.toISOString());
    }

    // Pass user's booking statuses to the custom element
    await loadUserBookingStatuses();

  } catch (error) {
    log('Error loading sessions:', error);
    showError('Failed to load sessions. Please try again.');
  } finally {
    showLoading(false);
  }
}

/**
 * Load the current user's bookings for visible sessions
 * and pass them to the custom element so it can show per-user state.
 */
async function loadUserBookingStatuses() {
  if (!authentication.loggedIn()) return;

  try {
    const user = await currentMember.getMember();
    if (!user) return;
    // Use lightweight function — only fetches status+position, no full enrichment
    const sessionIds = sessions.map(s => s._id);
    const statusMap = await getUserBookingStatuses(user._id, sessionIds);

    if ($w('#calendarCustomElement')) {
      $w('#calendarCustomElement').setAttribute('user-bookings', JSON.stringify(statusMap));
    }
  } catch (error) {
    log('Error loading user booking statuses:', error);
  }
}

// ── Booking Flow ──

async function handleBookClick(sessionId) {
  try {
    // Check login
    if (!authentication.loggedIn()) {
      log('Not logged in, prompting');
      await authentication.promptLogin();
      return;
    }

    const user = await currentMember.getMember();
    if (!user) return;

    // Check profile
    const profileResult = await checkProfileComplete(user._id);
    if (!profileResult.success || !profileResult.isComplete) {
      log('Profile incomplete, redirecting');
      wixLocation.to('/profile?returnUrl=/calendar');
      return;
    }

    // Check blacklist
    if (profileResult.profile?.blacklistedUntil) {
      const until = new Date(profileResult.profile.blacklistedUntil);
      if (until > new Date()) {
        const dateStr = until.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
        showError(`You are temporarily blocked from booking due to no-shows. You can book again after ${dateStr}.`);
        return;
      }
    }

    // Check if already booked
    const bookingCheck = await checkUserBooking(user._id, sessionId);
    if (bookingCheck.hasBooked) {
      showError('You have already booked this session.');
      return;
    }

    // Create booking
    showLoading(true);
    const result = await createBooking(user._id, sessionId, 'website');

    if (result.success) {
      showSuccess('Booking confirmed! 🎉');
      await loadWeekSessions();
    } else if (result.isFull) {
      showError('This session just filled up. Would you like to join the waitlist?');
    } else {
      showError(result.error || 'Failed to create booking');
    }
  } catch (error) {
    log('Error in handleBookClick:', error);
    showError('An error occurred. Please try again.');
  } finally {
    showLoading(false);
  }
}

async function handleWaitlistClick(sessionId) {
  try {
    if (!authentication.loggedIn()) {
      await authentication.promptLogin();
      return;
    }

    const user = await currentMember.getMember();
    if (!user) return;

    // Check profile
    const profileResult = await checkProfileComplete(user._id);
    if (!profileResult.success || !profileResult.isComplete) {
      wixLocation.to('/profile?returnUrl=/calendar');
      return;
    }

    // Check blacklist
    if (profileResult.profile?.blacklistedUntil) {
      const until = new Date(profileResult.profile.blacklistedUntil);
      if (until > new Date()) {
        const dateStr = until.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
        showError(`You are temporarily blocked from booking due to no-shows. You can book again after ${dateStr}.`);
        return;
      }
    }

    showLoading(true);
    const result = await joinWaitlist(user._id, sessionId, 'website');

    if (result.success) {
      showSuccess(`You're #${result.position} on the waitlist!`);
      await loadWeekSessions();
    } else {
      showError(result.error || 'Failed to join waitlist');
    }
  } catch (error) {
    log('Error in handleWaitlistClick:', error);
    showError('An error occurred. Please try again.');
  } finally {
    showLoading(false);
  }
}

// ── Sync ──

async function handleSyncClick() {
  try {
    log('Sync clicked');
    if ($w('#syncButton')) $w('#syncButton').disable();
    showLoading(true);

    const result = await syncGoogleCalendar();

    if (result.success) {
      let msg = `Synced! Created: ${result.created}, Updated: ${result.updated}`;
      if (result.deleted > 0) msg += `, Removed: ${result.deleted}`;
      showSuccess(msg);
      await loadActivities();  // refresh types in case they changed
      await loadWeekSessions();
    } else {
      showError(result.error || 'Sync failed');
    }
  } catch (error) {
    log('Error syncing:', error);
    showError('Sync failed. Please try again.');
  } finally {
    if ($w('#syncButton')) $w('#syncButton').enable();
    showLoading(false);
  }
}

// ── UI Helpers ──

function showLoading(show) {
  if ($w('#loadingIndicator')) {
    show ? $w('#loadingIndicator').show() : $w('#loadingIndicator').hide();
  }
}

function showSuccess(message) {
  if ($w('#messageText')) {
    $w('#messageText').text = message;
    $w('#messageText').show();
    setTimeout(() => $w('#messageText').hide(), 4000);
  }
  log('Success:', message);
}

function showError(message) {
  if ($w('#errorText')) {
    $w('#errorText').text = message;
    $w('#errorText').show();
    setTimeout(() => $w('#errorText').hide(), 5000);
  }
  log('Error:', message);
}
