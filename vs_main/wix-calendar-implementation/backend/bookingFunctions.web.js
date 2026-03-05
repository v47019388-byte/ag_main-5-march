/**
 * Booking Functions - CRUD operations for bookings
 * File: backend/bookingFunctions.web.js
 * 
 * Architecture: 3-table model
 *   ScheduledSessions – the session being booked
 *   Bookings          – user reservations (references sessionId)
 *   UserProfiles      – blacklist/no-show tracking
 * 
 * Handles: create, cancel, attendance, blacklist check, seat counting,
 *          waitlist promotion, form responses
 */

import wixData from 'wix-data';
import { getActivityTypeById } from 'backend/syncFunctions.web';
import { Permissions, webMethod } from "wix-web-module";

// ── Config ──────────────────────────────────────────────
const DEBUG = true;
const NO_SHOW_THRESHOLD = 1;          // no-shows before blacklisting
const BLACKLIST_DURATION_DAYS = 30;   // how long the ban lasts

function log(...args) {
  if (DEBUG) console.log('[BookingFunctions]', ...args);
}

// ── Helpers ─────────────────────────────────────────────

/**
 * Get the LIVE count of confirmed bookings for a session.
 * This is the source-of-truth for seat availability (avoids race conditions).
 * @param {string} sessionId
 */
export const getLiveBookedCount = webMethod(Permissions.Anyone, async (sessionId) => {
  return await wixData.query('Bookings')
    .eq('sessionId', sessionId)
    .eq('status', 'confirmed')
    .count();
});

/**
 * Get the effective capacity for a session by merging overrides with ActivityType defaults.
 * @param {Object} session - ScheduledSessions record
 * @returns {Promise<number>} Effective capacity
 */
async function getSessionCapacity(session) {
  const overrides = JSON.parse(session.overrides || '{}');
  if (overrides.capacity != null) return overrides.capacity;

  // Fall back to ActivityType default
  try {
    const activityType = await getActivityTypeById(session.activityTypeId);
    return activityType?.defaultCapacity || 20;
  } catch (e) {
    return 20; // ultimate fallback
  }
}

/**
 * Check if a user is currently blacklisted.
 * @returns {{ blocked: boolean, until: Date|null }}
 */
async function checkBlacklist(userId) {
  const result = await wixData.query('UserProfiles')
    .eq('memberId', userId)
    .find();

  if (result.items.length === 0) return { blocked: false, until: null };

  const profile = result.items[0];
  if (profile.blacklistedUntil && new Date(profile.blacklistedUntil) > new Date()) {
    return { blocked: true, until: new Date(profile.blacklistedUntil) };
  }
  return { blocked: false, until: null };
}

// ── Create Booking ──────────────────────────────────────

/**
 * Create a new booking.
 * @param {string} userId - User's memberId or walkin_xxxxx
 * @param {string} sessionId - ScheduledSessions._id
 * @param {string} source - "website" | "staff" | "whatsapp" | "instagram"
 * @param {string} notes - Optional booking notes
 * @param {Array} formResponses - Optional intake question answers [{q, a}]
 * @returns {Promise<Object>} Created booking
 */
export const createBooking = webMethod(Permissions.Anyone, async (userId, sessionId, source = 'website', notes = '', formResponses = null) => {
  try {
    log(`Creating booking for user ${userId}, session ${sessionId}, source ${source}`);

    // ── 1. Blacklist check (skip for staff bookings) ──
    if (source !== 'staff') {
      const blacklist = await checkBlacklist(userId);
      if (blacklist.blocked) {
        const dateStr = blacklist.until.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
        return {
          success: false,
          error: `You are temporarily blocked due to repeated no-shows. You can book again after ${dateStr}.`
        };
      }
    }

    // ── 2. Get session ──
    const session = await wixData.get('ScheduledSessions', sessionId);
    if (!session) {
      throw new Error('Session not found');
    }
    if (!session.isActive) {
      throw new Error('This session is no longer available');
    }

    // ── 3. Check seat availability (live count, not cached field) ──
    const confirmedCount = await getLiveBookedCount(sessionId);
    const capacity = await getSessionCapacity(session);
    if (confirmedCount >= capacity) {
      return {
        success: false,
        error: 'No seats available for this session',
        isFull: true
      };
    }

    // ── 4. Duplicate check ──
    const existingBooking = await wixData.query('Bookings')
      .eq('userId', userId)
      .eq('sessionId', sessionId)
      .hasSome('status', ['confirmed', 'waitlisted'])
      .find();

    if (existingBooking.items.length > 0) {
      const existing = existingBooking.items[0];
      if (existing.status === 'waitlisted') {
        return { success: false, error: 'You are already on the waitlist for this session' };
      }
      return { success: false, error: 'You have already booked this session' };
    }

    // ── 5. Create booking ──
    const booking = {
      userId,
      sessionId,
      bookingDate: new Date().toISOString(),
      status: 'confirmed',
      source,
      notes: notes || '',
      formResponses: formResponses ? JSON.stringify(formResponses) : null,
      waitlistPosition: null,
      attended: null,
      cancelledAt: null
    };

    const result = await wixData.insert('Bookings', booking);
    log('Booking created:', result._id);

    // ── 6. Post-insert race condition check ──
    // Recount AFTER insert. If oversold, rollback.
    const postInsertCount = await getLiveBookedCount(sessionId);
    if (postInsertCount > capacity) {
      log('Race condition detected: oversold. Rolling back booking', result._id);
      await wixData.update('Bookings', {
        ...result,
        status: 'cancelled',
        cancelledAt: new Date().toISOString(),
        notes: 'Auto-cancelled: race condition oversell'
      });
      return {
        success: false,
        error: 'Session just filled up. Please try again or join the waitlist.',
        isFull: true
      };
    }

    // ── 7. Update cached bookedSeats with fresh count ──
    await wixData.update('ScheduledSessions', {
      ...session,
      bookedSeats: postInsertCount
    });

    log('Updated booked seats to', postInsertCount);

    return {
      success: true,
      booking: result,
      message: 'Booking confirmed successfully'
    };
  } catch (error) {
    log('Error creating booking:', error);
    return {
      success: false,
      error: error.message
    };
  }
});

// ── Cancel Booking ──────────────────────────────────────

/**
 * Cancel a booking. If there's a waitlisted user, they get auto-promoted.
 * @param {string} bookingId - Booking ID to cancel
 * @param {string} userId - User ID (for verification)
 * @returns {Promise<Object>} Cancellation result
 */
export const cancelBooking = webMethod(Permissions.Anyone, async (bookingId, userId) => {
  try {
    log(`Cancelling booking ${bookingId} for user ${userId}`);

    const booking = await wixData.get('Bookings', bookingId);
    if (!booking) {
      throw new Error('Booking not found');
    }

    // Verify ownership (staff can cancel for anyone — handled in adminFunctions)
    if (booking.userId !== userId) {
      throw new Error('You can only cancel your own bookings');
    }

    if (booking.status === 'cancelled') {
      throw new Error('Booking is already cancelled');
    }

    const wasConfirmed = booking.status === 'confirmed';
    const wasWaitlisted = booking.status === 'waitlisted';

    // ── Update booking status (spread to preserve all fields) ──
    await wixData.update('Bookings', {
      ...booking,
      status: 'cancelled',
      cancelledAt: new Date().toISOString()
    });

    // ── If was confirmed, free the seat ──
    if (wasConfirmed) {
      // Try to promote from waitlist
      const promoted = await promoteFromWaitlistInternal(booking.sessionId);

      if (promoted) {
        // Someone was promoted — bookedSeats already updated by promoteFromWaitlistInternal
        log('Waitlisted user promoted, seat count unchanged');
      } else {
        // No waitlist — update seat count (re-fetch session to avoid stale data)
        const latestSession = await wixData.get('ScheduledSessions', booking.sessionId);
        if (latestSession) {
          const freshCount = await getLiveBookedCount(booking.sessionId);
          await wixData.update('ScheduledSessions', {
            ...latestSession,
            bookedSeats: freshCount
          });
          log('Seat freed, updated count to', freshCount);
        }
      }
    }

    // ── If was waitlisted, shift positions ──
    if (wasWaitlisted) {
      await shiftWaitlistPositions(booking.sessionId, booking.waitlistPosition);
    }

    log('Booking cancelled successfully');

    return {
      success: true,
      message: 'Booking cancelled successfully'
    };
  } catch (error) {
    log('Error cancelling booking:', error);
    return {
      success: false,
      error: error.message
    };
  }
});

// ── Waitlist Promotion (internal) ───────────────────────

/**
 * Promote the first waitlisted person to confirmed.
 * @param {string} sessionId
 * @returns {boolean} true if someone was promoted
 */
export const promoteFromWaitlistInternal = webMethod(Permissions.Anyone, async (sessionId) => {
  try {
    const waitlisted = await wixData.query('Bookings')
      .eq('sessionId', sessionId)
      .eq('status', 'waitlisted')
      .ascending('waitlistPosition')
      .limit(1)
      .find();

    if (waitlisted.items.length === 0) return false;

    const first = waitlisted.items[0];

    await wixData.update('Bookings', {
      ...first,
      status: 'confirmed',
      waitlistPosition: null
    });

    log(`Promoted user ${first.userId} from waitlist`);

    // Shift remaining positions down by 1
    await shiftWaitlistPositions(sessionId, first.waitlistPosition);

    // Update cached bookedSeats to match live count
    const session = await wixData.get('ScheduledSessions', sessionId);
    if (session) {
      const freshCount = await getLiveBookedCount(sessionId);
      await wixData.update('ScheduledSessions', { ...session, bookedSeats: freshCount });
    }

    return true;
  } catch (error) {
    log('Error promoting from waitlist:', error);
    return false;
  }
});

/**
 * Shift all waitlist positions down after a removal.
 * Exported so waitlistFunctions can reuse instead of duplicating.
 * @param {string} sessionId
 * @param {number} removedPosition
 */
export const shiftWaitlistPositions = webMethod(Permissions.Anyone, async (sessionId, removedPosition) => {
  if (removedPosition == null) return;

  try {
    const remaining = await wixData.query('Bookings')
      .eq('sessionId', sessionId)
      .eq('status', 'waitlisted')
      .gt('waitlistPosition', removedPosition)
      .ascending('waitlistPosition')
      .limit(1000)
      .find();

    for (const item of remaining.items) {
      await wixData.update('Bookings', {
        ...item,
        waitlistPosition: item.waitlistPosition - 1
      });
    }
  } catch (error) {
    log('Error shifting waitlist positions:', error);
  }
});

// ── Mark Attendance ─────────────────────────────────────

/**
 * Mark a booking as attended or no-show. If no-show, check blacklist threshold.
 * @param {string} bookingId - Booking ID
 * @param {boolean} attended - true = attended, false = no-show
 * @returns {Promise<Object>}
 */
export const markAttendance = webMethod(Permissions.Admin, async (bookingId, attended) => {
  try {
    log(`Marking attendance for ${bookingId}: ${attended ? 'attended' : 'no-show'}`);

    const booking = await wixData.get('Bookings', bookingId);
    if (!booking) throw new Error('Booking not found');
    if (!['confirmed', 'no-show'].includes(booking.status)) {
      throw new Error('Can only mark attendance on confirmed or no-show bookings');
    }

    const wasPreviouslyNoShow = booking.status === 'no-show';

    // Update booking
    await wixData.update('Bookings', {
      ...booking,
      attended,
      status: attended ? 'confirmed' : 'no-show'
    });

    // Handle no-show → attended correction (undo)
    if (attended && wasPreviouslyNoShow) {
      // Safety check: the seat may have been given to a promoted waitlist user.
      // Verify there's room before re-confirming.
      const session = await wixData.get('ScheduledSessions', booking.sessionId);
      if (session) {
        const currentConfirmed = await getLiveBookedCount(booking.sessionId);
        const capacity = await getSessionCapacity(session);
        // currentConfirmed already includes this booking (we just set it to 'confirmed' above)
        if (currentConfirmed > capacity) {
          // Revert: put it back to no-show — can't fit
          await wixData.update('Bookings', { ...booking, attended: false, status: 'no-show' });
          return {
            success: false,
            error: 'Cannot correct to attended: the seat was already given to a waitlisted user. Session is at full capacity.'
          };
        }
        // Update cached bookedSeats
        await wixData.update('ScheduledSessions', { ...session, bookedSeats: currentConfirmed });
      }

      const profileResult = await wixData.query('UserProfiles')
        .eq('memberId', booking.userId)
        .find();

      if (profileResult.items.length > 0) {
        const profile = profileResult.items[0];
        const correctedCount = Math.max(0, (profile.noShowCount || 0) - 1);
        const updateData = { ...profile, noShowCount: correctedCount };

        // Lift blacklist if count drops below threshold
        if (correctedCount < NO_SHOW_THRESHOLD && profile.blacklistedUntil) {
          updateData.blacklistedUntil = null;
          log(`Blacklist lifted for user ${booking.userId} after attendance correction`);
        }

        await wixData.update('UserProfiles', updateData);
      }
      log(`Corrected no-show to attended for booking ${bookingId}`);
      return { success: true, message: 'Corrected: marked as attended (was no-show)' };
    }

    // If marking as no-show, increment count and check threshold
    if (!attended && !wasPreviouslyNoShow) {
      const profileResult = await wixData.query('UserProfiles')
        .eq('memberId', booking.userId)
        .find();

      if (profileResult.items.length > 0) {
        const profile = profileResult.items[0];
        const newCount = (profile.noShowCount || 0) + 1;

        const updateData = {
          ...profile,
          noShowCount: newCount
        };

        // Check threshold
        if (newCount >= NO_SHOW_THRESHOLD) {
          const blacklistDate = new Date();
          blacklistDate.setDate(blacklistDate.getDate() + BLACKLIST_DURATION_DAYS);
          updateData.blacklistedUntil = blacklistDate.toISOString();
          log(`User ${booking.userId} blacklisted until ${blacklistDate.toISOString()}`);
        }

        await wixData.update('UserProfiles', updateData);
      }

      // Free the seat and try waitlist promotion
      const promoted = await promoteFromWaitlistInternal(booking.sessionId);
      if (!promoted) {
        // No one to promote — re-fetch session AFTER promotion attempt and update count
        const latestSession = await wixData.get('ScheduledSessions', booking.sessionId);
        if (latestSession) {
          const freshCount = await getLiveBookedCount(booking.sessionId);
          await wixData.update('ScheduledSessions', {
            ...latestSession,
            bookedSeats: freshCount
          });
        }
      }
    }

    return {
      success: true,
      message: attended ? 'Marked as attended' : 'Marked as no-show'
    };
  } catch (error) {
    log('Error marking attendance:', error);
    return { success: false, error: error.message };
  }
});

// ── Query Functions ─────────────────────────────────────

/**
 * Get all bookings for a user, enriched with session + activity type details.
 * @param {string} userId
 */
export const getUserBookings = webMethod(Permissions.Anyone, async (userId) => {
  try {
    log(`Fetching bookings for user ${userId}`);

    const result = await wixData.query('Bookings')
      .eq('userId', userId)
      .descending('bookingDate')
      .limit(200)
      .find();

    if (result.items.length === 0) {
      return { success: true, bookings: [] };
    }

    // ── Pre-fetch all needed sessions in one query ──
    const sessionIds = [...new Set(result.items.map(b => b.sessionId).filter(Boolean))];
    const sessionsMap = {};
    if (sessionIds.length > 0) {
      // Batch fetch sessions (Wix .hasSome works up to 100 values)
      const sessionsResult = await wixData.query('ScheduledSessions')
        .hasSome('_id', sessionIds)
        .limit(1000)
        .find();
      for (const s of sessionsResult.items) {
        sessionsMap[s._id] = s;
      }
    }

    // ── Pre-fetch all needed activity types in one query ──
    const typeIds = [...new Set(Object.values(sessionsMap).map(s => s.activityTypeId).filter(Boolean))];
    const typesMap = {};
    if (typeIds.length > 0) {
      const typesResult = await wixData.query('Activities')
        .hasSome('_id', typeIds)
        .limit(1000)
        .find();
      for (const t of typesResult.items) {
        typesMap[t._id] = t;
      }
    }

    // Enrich bookings from pre-fetched maps
    const bookings = result.items.map(booking => {
      const session = sessionsMap[booking.sessionId] || null;
      const activityType = session ? (typesMap[session.activityTypeId] || null) : null;
      const overrides = session ? JSON.parse(session.overrides || '{}') : {};

      return {
        _id: booking._id,
        status: booking.status,
        source: booking.source,
        bookingDate: booking.bookingDate,
        cancelledAt: booking.cancelledAt,
        waitlistPosition: booking.waitlistPosition,
        attended: booking.attended,
        notes: booking.notes,
        formResponses: booking.formResponses ? JSON.parse(booking.formResponses) : null,
        session: session ? {
          _id: session._id,
          startDateTime: session.startDateTime,
          endDateTime: session.endDateTime,
          name: activityType?.name || 'Unknown',
          facilitator: overrides.facilitator || activityType?.defaultFacilitator || '',
          room: overrides.room || activityType?.defaultRoom || '',
          location: overrides.location || '',
          category: activityType?.category || ''
        } : null
      };
    });

    log(`Found ${bookings.length} bookings`);
    return { success: true, bookings };
  } catch (error) {
    log('Error getting user bookings:', error);
    return { success: false, error: error.message, bookings: [] };
  }
});

/**
 * Get all bookings for a session.
 * @param {string} sessionId
 */
export const getSessionBookings = webMethod(Permissions.Anyone, async (sessionId) => {
  try {
    log(`Fetching bookings for session ${sessionId}`);

    const result = await wixData.query('Bookings')
      .eq('sessionId', sessionId)
      .eq('status', 'confirmed')
      .find();

    return {
      success: true,
      bookings: result.items,
      count: result.items.length
    };
  } catch (error) {
    log('Error getting session bookings:', error);
    return { success: false, error: error.message, bookings: [], count: 0 };
  }
});

/**
 * Check if user has booked a session (confirmed or waitlisted).
 * @param {string} userId
 * @param {string} sessionId
 */
export const checkUserBooking = webMethod(Permissions.Anyone, async (userId, sessionId) => {
  try {
    const result = await wixData.query('Bookings')
      .eq('userId', userId)
      .eq('sessionId', sessionId)
      .hasSome('status', ['confirmed', 'waitlisted'])
      .find();

    const hasBooking = result.items.length > 0;
    const booking = hasBooking ? result.items[0] : null;

    return {
      success: true,
      hasBooked: hasBooking && booking.status === 'confirmed',
      isWaitlisted: hasBooking && booking.status === 'waitlisted',
      waitlistPosition: booking?.waitlistPosition || null,
      booking
    };
  } catch (error) {
    log('Error checking user booking:', error);
    return { success: false, error: error.message, hasBooked: false, isWaitlisted: false, booking: null };
  }
});

/**
 * Get booking statistics for a session.
 * @param {string} sessionId
 */
export const getBookingStats = webMethod(Permissions.Anyone, async (sessionId) => {
  try {
    const session = await wixData.get('ScheduledSessions', sessionId);
    if (!session) throw new Error('Session not found');

    const confirmedCount = await getLiveBookedCount(sessionId);
    const capacity = await getSessionCapacity(session);

    const waitlistCount = await wixData.query('Bookings')
      .eq('sessionId', sessionId)
      .eq('status', 'waitlisted')
      .count();

    return {
      success: true,
      totalSeats: capacity,
      bookedSeats: confirmedCount,
      availableSeats: Math.max(0, capacity - confirmedCount),
      waitlistCount,
      isFullyBooked: confirmedCount >= capacity
    };
  } catch (error) {
    log('Error getting booking stats:', error);
    return { success: false, error: error.message };
  }
});

/**
 * Lightweight: get booking statuses for a list of session IDs.
 * Used by the calendar to overlay per-user booking state without full enrichment.
 * @param {string} userId
 * @param {string[]} sessionIds
 * @returns {Promise<Object>} { [sessionId]: { status, waitlistPosition } }
 */
export const getUserBookingStatuses = webMethod(Permissions.Anyone, async (userId, sessionIds) => {
  try {
    if (!sessionIds || sessionIds.length === 0) return {};

    const result = await wixData.query('Bookings')
      .eq('userId', userId)
      .hasSome('sessionId', sessionIds)
      .hasSome('status', ['confirmed', 'waitlisted'])
      .limit(1000)
      .find();

    const statusMap = {};
    for (const b of result.items) {
      statusMap[b.sessionId] = {
        status: b.status,
        waitlistPosition: b.waitlistPosition
      };
    }

    return statusMap;
  } catch (error) {
    log('Error getting user booking statuses:', error);
    return {};
  }
});
