/**
 * Session Detail Page - Frontend Code
 * File: frontend/activityDetailPage.js
 * 
 * Architecture: 3-table model
 *   Loads a ScheduledSession by _id from URL, fetches its ActivityType,
 *   merges overrides with defaults for display. Shows intake questions form
 *   if applicable.
 * 
 * URL pattern: /session-detail/{sessionId}
 * 
 * Required Wix page elements:
 * - #sessionTitle, #sessionCategory, #sessionDate, #sessionTime
 * - #sessionFacilitator, #sessionRoom, #sessionDescription
 * - #seatInfo: Text showing seat count
 * - #bookButton: Primary action button (Book / Join Waitlist / Cancel)
 * - #intakeQuestionsContainer: Container for intake form (hidden if no questions)
 * - #loadingIndicator, #messageText, #errorText
 */

import { authentication, currentMember } from 'wix-members-frontend';
import wixLocation from 'wix-location';
import { getSessionById, getActivityTypeById } from 'backend/syncFunctions.web';
import { createBooking, cancelBooking, checkUserBooking, getBookingStats } from 'backend/bookingFunctions.web';
import { checkProfileComplete } from 'backend/userFunctions.web';
import { joinWaitlist, cancelWaitlist } from 'backend/waitlistFunctions.web';

const DEBUG = true;

function log(...args) {
  if (DEBUG) console.log('[SessionDetail]', ...args);
}

let currentSession = null;       // raw ScheduledSessions record
let currentActivityType = null;  // raw Activities record
let mergedData = {};             // overrides merged with defaults
let currentUserId = null;
let userBookingState = null;     // { hasBooked, isWaitlisted, waitlistPosition, booking }

$w.onReady(async function () {
  log('Session detail page ready');

  // Get session ID from URL path
  const path = wixLocation.path;
  const sessionId = path[path.length - 1];

  if (!sessionId) {
    showError('Session not found');
    return;
  }

  if ($w('#loadingIndicator')) $w('#loadingIndicator').show();

  try {
    // Load session + activity type
    currentSession = await getSessionById(sessionId);
    if (!currentSession) {
      showError('Session not found');
      return;
    }

    if (!currentSession.isActive) {
      showError('This session is no longer available');
      return;
    }

    // Load activity type for defaults
    try {
      currentActivityType = await getActivityTypeById(currentSession.activityTypeId);
    } catch (e) {
      log('Could not load activity type:', e);
      currentActivityType = {};
    }

    // Merge overrides with defaults
    const overrides = JSON.parse(currentSession.overrides || '{}');
    mergedData = {
      name: currentActivityType?.title_fld || 'Unknown',
      description: currentActivityType?.description || '',
      category: currentActivityType?.category || '',
      capacity: overrides.capacity != null ? overrides.capacity : (currentActivityType?.defaultCapacity || 20),
      facilitator: overrides.facilitator || currentActivityType?.defaultFacilitator || '',
      room: overrides.room || currentActivityType?.defaultRoom || '',
      link: overrides.link || currentActivityType?.defaultLink || '',
      location: overrides.location || '',
      intakeQuestions: overrides.intakeQuestions || (
        currentActivityType?.intakeQuestions
          ? JSON.parse(currentActivityType.intakeQuestions)
          : null
      ),
      prerequisites: currentActivityType?.prerequisites || '',
      image: currentActivityType?.image || null
    };

    displaySession();

    // Check login and booking status
    if (authentication.loggedIn()) {
      const user = await currentMember.getMember();
      if (user) {
        currentUserId = user._id;
        await updateBookingState();
      }
    }

    await updateButtonState();  // always async — uses live stats
  } catch (error) {
    log('Error loading session:', error);
    showError('Failed to load session');
  } finally {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').hide();
  }

  // Button click handler
  if ($w('#bookButton')) {
    $w('#bookButton').onClick(handleButtonClick);
  }
});

// ── Display Session ──

function displaySession() {
  if ($w('#sessionTitle')) $w('#sessionTitle').text = mergedData.name;
  if ($w('#sessionCategory')) $w('#sessionCategory').text = mergedData.category || '';

  if ($w('#sessionDate') && currentSession.startDateTime) {
    $w('#sessionDate').text = new Date(currentSession.startDateTime).toLocaleDateString('en-US', {
      weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
    });
  }

  if ($w('#sessionTime') && currentSession.startDateTime) {
    let timeStr = new Date(currentSession.startDateTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    if (currentSession.endDateTime) {
      timeStr += ` – ${new Date(currentSession.endDateTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
    }
    $w('#sessionTime').text = timeStr;
  }

  if ($w('#sessionFacilitator')) $w('#sessionFacilitator').text = mergedData.facilitator || 'TBD';
  if ($w('#sessionRoom')) $w('#sessionRoom').text = mergedData.room || mergedData.location || 'TBD';
  if ($w('#sessionDescription')) $w('#sessionDescription').text = mergedData.description || '';

  // Show prerequisites if any
  if ($w('#sessionPrerequisites')) {
    if (mergedData.prerequisites) {
      $w('#sessionPrerequisites').text = mergedData.prerequisites;
      $w('#sessionPrerequisites').show();
    } else {
      $w('#sessionPrerequisites').hide();
    }
  }

  // Show online link if available
  if ($w('#sessionLink')) {
    if (mergedData.link) {
      $w('#sessionLink').text = mergedData.link;
      $w('#sessionLink').show();
    } else {
      $w('#sessionLink').hide();
    }
  }

  updateSeatInfo();
}

async function updateSeatInfo() {
  try {
    const stats = await getBookingStats(currentSession._id);
    if (stats.success && $w('#seatInfo')) {
      if (stats.isFullyBooked) {
        $w('#seatInfo').text = `Fully booked (${stats.totalSeats} seats) · ${stats.waitlistCount} on waitlist`;
      } else {
        $w('#seatInfo').text = `${stats.availableSeats} of ${stats.totalSeats} seats available`;
      }
    }
  } catch (error) {
    log('Error updating seat info:', error);
  }
}

// ── Booking State ──

async function updateBookingState() {
  if (!currentUserId || !currentSession) return;

  try {
    userBookingState = await checkUserBooking(currentUserId, currentSession._id);
    log('Booking state:', userBookingState);
  } catch (error) {
    log('Error checking booking state:', error);
    userBookingState = { hasBooked: false, isWaitlisted: false };
  }
}

async function updateButtonState() {
  if (!$w('#bookButton')) return;

  // Use live stats to avoid stale cached bookedSeats
  let isFull = false;
  try {
    const stats = await getBookingStats(currentSession._id);
    isFull = stats.isFullyBooked || false;
  } catch (e) {
    // Fallback to cached if live check fails
    isFull = (currentSession.bookedSeats || 0) >= mergedData.capacity;
  }

  if (!authentication.loggedIn()) {
    $w('#bookButton').label = 'Login to Book';
    $w('#bookButton').enable();
    return;
  }

  if (userBookingState?.hasBooked) {
    $w('#bookButton').label = 'Cancel Booking';
    $w('#bookButton').enable();
    return;
  }

  if (userBookingState?.isWaitlisted) {
    $w('#bookButton').label = `Leave Waitlist (#${userBookingState.waitlistPosition || '?'})`;
    $w('#bookButton').enable();
    return;
  }

  if (isFull) {
    $w('#bookButton').label = 'Join Waitlist';
    $w('#bookButton').enable();
    return;
  }

  $w('#bookButton').label = 'Book Now';
  $w('#bookButton').enable();
}

// ── Button Action ──

async function handleButtonClick() {
  try {
    // Not logged in
    if (!authentication.loggedIn()) {
      await authentication.promptLogin();
      if (authentication.loggedIn()) {
        const user = await currentMember.getMember();
        if (user) {
          currentUserId = user._id;
          await updateBookingState();
          await updateButtonState();
        }
      }
      return;
    }

    // If already booked → cancel
    if (userBookingState?.hasBooked) {
      await handleCancel();
      return;
    }

    // If on waitlist → leave
    if (userBookingState?.isWaitlisted) {
      await handleLeaveWaitlist();
      return;
    }

    // Check profile completion
    const profileResult = await checkProfileComplete(currentUserId);
    if (!profileResult.success || !profileResult.isComplete) {
      const returnUrl = `/session-detail/${currentSession._id}`;
      wixLocation.to(`/profile?returnUrl=${encodeURIComponent(returnUrl)}`);
      return;
    }

    // Check if full → waitlist
    const stats = await getBookingStats(currentSession._id);
    if (stats.isFullyBooked) {
      await handleJoinWaitlist();
      return;
    }

    // Book (with intake questions if applicable)
    await handleBook();
  } catch (error) {
    log('Error in button click:', error);
    showError('Something went wrong. Please try again.');
  }
}

async function handleBook() {
  try {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').show();

    // Collect intake question responses if they exist
    let formResponses = null;
    if (mergedData.intakeQuestions && mergedData.intakeQuestions.length > 0) {
      formResponses = collectIntakeResponses();
      if (!formResponses) {
        // User hasn't filled out the form yet — show it
        showIntakeForm();
        return;
      }
    }

    const result = await createBooking(currentUserId, currentSession._id, 'website', '', formResponses);

    if (result.success) {
      showSuccess('Booking confirmed! 🎉');
      await updateBookingState();
      await updateSeatInfo();
      await updateButtonState();
    } else if (result.isFull) {
      showError('Session just filled up. You can join the waitlist.');
      await updateBookingState();
      await updateButtonState();
    } else {
      showError(result.error || 'Booking failed');
    }
  } finally {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').hide();
  }
}

/**
 * Show the intake questions form (reads from mergedData.intakeQuestions).
 * This is a placeholder — the actual form rendering depends on your Wix page setup.
 */
function showIntakeForm() {
  if ($w('#intakeQuestionsContainer')) {
    $w('#intakeQuestionsContainer').show();
  }
  log('Showing intake questions form');
}

/**
 * Collect responses from intake question inputs.
 * Returns null if questions exist but aren't answered yet.
 * Returns array of {q, a} objects if answers are present.
 */
function collectIntakeResponses() {
  if (!mergedData.intakeQuestions) return null;

  // Look for intake inputs by convention: #intakeQ1, #intakeQ2, etc.
  const responses = [];
  for (let i = 0; i < mergedData.intakeQuestions.length; i++) {
    const inputId = `#intakeQ${i + 1}`;
    if ($w(inputId)) {
      const answer = $w(inputId).value?.trim();
      if (!answer) return null; // not yet filled
      responses.push({
        q: mergedData.intakeQuestions[i].q,
        a: answer
      });
    }
  }

  return responses.length > 0 ? responses : null;
}

async function handleCancel() {
  try {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').show();

    const result = await cancelBooking(userBookingState.booking._id, currentUserId);

    if (result.success) {
      showSuccess('Booking cancelled');
      await updateBookingState();
      await updateSeatInfo();
      await updateButtonState();
    } else {
      showError(result.error || 'Cancel failed');
    }
  } finally {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').hide();
  }
}

async function handleJoinWaitlist() {
  try {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').show();

    const result = await joinWaitlist(currentUserId, currentSession._id, 'website');

    if (result.success) {
      showSuccess(`You're #${result.position} on the waitlist!`);
      await updateBookingState();
      await updateButtonState();
    } else {
      showError(result.error || 'Failed to join waitlist');
    }
  } finally {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').hide();
  }
}

async function handleLeaveWaitlist() {
  try {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').show();

    const result = await cancelWaitlist(currentUserId, currentSession._id);

    if (result.success) {
      showSuccess('Removed from waitlist');
      await updateBookingState();
      await updateSeatInfo();
      await updateButtonState();
    } else {
      showError(result.error || 'Failed to leave waitlist');
    }
  } finally {
    if ($w('#loadingIndicator')) $w('#loadingIndicator').hide();
  }
}

// ── UI Helpers ──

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
