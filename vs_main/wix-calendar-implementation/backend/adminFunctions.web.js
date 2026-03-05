/**
 * Admin Functions - Staff portal operations
 * File: backend/adminFunctions.web.js
 * 
 * Handles: user search, staff-side booking, attendance, blacklist management
 * 
 * Uses sessionId (not activityId). Queries ScheduledSessions.
 * Walk-in profiles use new fields (no emergency contact).
 */

import wixData from 'wix-data';
import { createBooking, markAttendance, promoteFromWaitlistInternal, getLiveBookedCount, shiftWaitlistPositions } from 'backend/bookingFunctions.web';
import { joinWaitlist } from 'backend/waitlistFunctions.web';
import { getActivityTypeById } from 'backend/syncFunctions.web';
import { Permissions, webMethod } from "wix-web-module";

const DEBUG = true;

function log(...args) {
    if (DEBUG) console.log('[AdminFunctions]', ...args);
}

// ── Staff Member IDs — must match calendarPage.js list ──
const ADMIN_MEMBER_IDS = [
    // 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'  // Add staff member IDs here
];

/**
 * Verify the caller is a staff member. Throws if not.
 * @param {string} callerId - The memberId of the caller
 */
function assertAdmin(callerId) {
    if (!ADMIN_MEMBER_IDS.includes(callerId)) {
        throw new Error('Unauthorized: staff access required');
    }
}

// ── User Search ─────────────────────────────────────────

/**
 * Search users by name or phone (partial match).
 * @param {string} query - Search term
 * @returns {Promise<Object>}
 */
export const searchUsers = webMethod(Permissions.Anyone, async (query, callerId = null) => {
    try {
        if (callerId) assertAdmin(callerId);

        if (!query || query.trim().length < 2) {
            return { success: false, error: 'Search query must be at least 2 characters' };
        }

        const term = query.trim();

        // Search by first name, last name, or phone
        // Note: Wix startsWith/contains are case-sensitive.
        // We search with both original case and lowercase as a workaround.
        const queries = [
            wixData.query('UserProfiles').startsWith('firstName', term).find(),
            wixData.query('UserProfiles').startsWith('lastName', term).find(),
            wixData.query('UserProfiles').contains('phone', term).find()
        ];
        // Also try with capitalized first letter (covers "raj" → "Raj")
        const capitalizedTerm = term.charAt(0).toUpperCase() + term.slice(1).toLowerCase();
        if (capitalizedTerm !== term) {
            queries.push(
                wixData.query('UserProfiles').startsWith('firstName', capitalizedTerm).find(),
                wixData.query('UserProfiles').startsWith('lastName', capitalizedTerm).find()
            );
        }

        const results = await Promise.all(queries);

        // Merge and deduplicate
        const seen = new Set();
        const users = [];

        for (const res of results) {
            for (const user of res.items) {
                if (!seen.has(user._id)) {
                    seen.add(user._id);
                    users.push({
                        _id: user._id,
                        memberId: user.memberId,
                        firstName: user.firstName,
                        lastName: user.lastName,
                        phone: user.phone,
                        email: user.email,
                        isProfileComplete: user.isProfileComplete,
                        noShowCount: user.noShowCount || 0,
                        blacklistedUntil: user.blacklistedUntil
                    });
                }
            }
        }

        log(`Search "${query}" found ${users.length} users`);
        return { success: true, users };
    } catch (error) {
        log('Error searching users:', error);
        return { success: false, error: error.message, users: [] };
    }
});

// ── Create User Profile (for walk-ins) ──────────────────

/**
 * Create a new user profile for someone who walks in or calls.
 * No Wix member account is created — just a profile record.
 * @param {Object} profileData - { firstName, lastName, phone, email, dateOfBirth, profession, areaOfResidence, howDidYouHear }
 * @returns {Promise<Object>}
 */
export const createWalkInProfile = webMethod(Permissions.Anyone, async (profileData, callerId = null) => {
    try {
        if (callerId) assertAdmin(callerId);
        log('Creating walk-in profile:', profileData.firstName, profileData.lastName);

        // Check for duplicate by phone
        const existing = await wixData.query('UserProfiles')
            .eq('phone', profileData.phone)
            .find();

        if (existing.items.length > 0) {
            return {
                success: false,
                error: 'A user with this phone number already exists',
                existingUser: existing.items[0]
            };
        }

        const requiredFields = ['firstName', 'lastName', 'phone', 'email', 'dateOfBirth'];
        const isComplete = requiredFields.every(f => profileData[f] && String(profileData[f]).trim() !== '');

        const profile = await wixData.insert('UserProfiles', {
            memberId: `walkin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,  // collision-safe placeholder ID
            firstName: profileData.firstName || '',
            lastName: profileData.lastName || '',
            phone: profileData.phone || '',
            email: profileData.email || '',
            dateOfBirth: profileData.dateOfBirth ? new Date(profileData.dateOfBirth).toISOString() : null,
            profession: profileData.profession || '',
            areaOfResidence: profileData.areaOfResidence || '',
            howDidYouHear: profileData.howDidYouHear || '',
            isProfileComplete: isComplete,
            noShowCount: 0,
            blacklistedUntil: null,
            createdAt: new Date().toISOString()
        });

        log('Walk-in profile created:', profile._id);

        return { success: true, profile };
    } catch (error) {
        log('Error creating walk-in profile:', error);
        return { success: false, error: error.message };
    }
});

/**
 * Cancel a booking on behalf of a user (staff action).
 * Triggers waitlist promotion if applicable.
 * @param {string} bookingId - Bookings._id
 * @param {string} callerId - Staff memberId for auth check
 * @returns {Promise<Object>}
 */
export const staffCancelBooking = webMethod(Permissions.Anyone, async (bookingId, callerId = null) => {
    try {
        if (callerId) assertAdmin(callerId);
        log(`Staff cancelling booking ${bookingId}`);

        const booking = await wixData.get('Bookings', bookingId);
        if (!booking) throw new Error('Booking not found');

        if (booking.status === 'cancelled' || booking.status === 'no-show') {
            return { success: false, error: 'Booking is already cancelled or marked no-show' };
        }

        const wasConfirmed = booking.status === 'confirmed';
        const wasWaitlisted = booking.status === 'waitlisted';

        // Cancel the booking
        await wixData.update('Bookings', {
            ...booking,
            status: 'cancelled',
            cancelledAt: new Date().toISOString(),
            notes: (booking.notes || '') + ' [Cancelled by staff]'
        });

        // If was confirmed → try waitlist promotion then update seat count
        if (wasConfirmed) {
            const promoted = await promoteFromWaitlistInternal(booking.sessionId);

            const session = await wixData.get('ScheduledSessions', booking.sessionId);
            if (session) {
                const freshCount = await getLiveBookedCount(booking.sessionId);
                await wixData.update('ScheduledSessions', {
                    ...session,
                    bookedSeats: freshCount
                });
            }

            return {
                success: true,
                message: promoted
                    ? 'Booking cancelled. Waitlist person promoted.'
                    : 'Booking cancelled. Seat freed.',
                promoted
            };
        }

        // If was waitlisted → shift positions
        if (wasWaitlisted && booking.waitlistPosition != null) {
            await shiftWaitlistPositions(booking.sessionId, booking.waitlistPosition);
        }

        return { success: true, message: 'Booking cancelled.' };
    } catch (error) {
        log('Error in staffCancelBooking:', error);
        return { success: false, error: error.message };
    }
});


// ── Staff-Side Booking ──────────────────────────────────

/**
 * Book on behalf of a user (staff action).
 * Bypasses profile-complete check, but still checks seats and blacklist.
 * @param {string} userId - User's memberId or walkin_xxxxx
 * @param {string} sessionId - ScheduledSessions._id
 * @returns {Promise<Object>}
 */
export const staffCreateBooking = webMethod(Permissions.Anyone, async (userId, sessionId, callerId = null) => {
    try {
        if (callerId) assertAdmin(callerId);
        log(`Staff booking: user ${userId} for session ${sessionId}`);

        // Check seat availability first
        const session = await wixData.get('ScheduledSessions', sessionId);
        if (!session) throw new Error('Session not found');

        const overrides = JSON.parse(session.overrides || '{}');
        let capacity = overrides.capacity != null ? overrides.capacity : null;
        if (capacity == null) {
            const activityType = await getActivityTypeById(session.activityTypeId);
            capacity = activityType?.defaultCapacity || 20;
        }

        const confirmedCount = await wixData.query('Bookings')
            .eq('sessionId', sessionId)
            .eq('status', 'confirmed')
            .count();

        if (confirmedCount >= capacity) {
            // Full — offer waitlist
            return await joinWaitlist(userId, sessionId, 'staff');
        }

        // Has seats — create booking
        return await createBooking(userId, sessionId, 'staff');
    } catch (error) {
        log('Error in staff booking:', error);
        return { success: false, error: error.message };
    }
});

// ── Attendance Management ───────────────────────────────

/**
 * Get all confirmed bookings for a session with user details (for attendance).
 * @param {string} sessionId
 * @returns {Promise<Object>}
 */
export const getSessionParticipants = webMethod(Permissions.Anyone, async (sessionId, callerId = null) => {
    try {
        if (callerId) assertAdmin(callerId);

        const bookings = await wixData.query('Bookings')
            .eq('sessionId', sessionId)
            .eq('status', 'confirmed')
            .limit(1000)
            .find();

        // Pre-fetch all user profiles in one query instead of N+1
        const userIds = [...new Set(bookings.items.map(b => b.userId).filter(Boolean))];
        const profilesMap = {};
        if (userIds.length > 0) {
            const profilesResult = await wixData.query('UserProfiles')
                .hasSome('memberId', userIds)
                .limit(1000)
                .find();
            for (const p of profilesResult.items) {
                profilesMap[p.memberId] = p;
            }
        }

        const participants = bookings.items.map(booking => {
            const profile = profilesMap[booking.userId] || {};
            return {
                bookingId: booking._id,
                userId: booking.userId,
                attended: booking.attended,
                source: booking.source,
                firstName: profile.firstName || 'Unknown',
                lastName: profile.lastName || '',
                phone: profile.phone || '',
                email: profile.email || ''
            };
        });

        return { success: true, participants };
    } catch (error) {
        log('Error getting participants:', error);
        return { success: false, error: error.message, participants: [] };
    }
});

/**
 * Batch mark attendance for multiple bookings.
 * @param {Array<{bookingId: string, attended: boolean}>} attendanceData
 * @returns {Promise<Object>}
 */
export const batchMarkAttendance = webMethod(Permissions.Anyone, async (attendanceData, callerId = null) => {
    try {
        if (callerId) assertAdmin(callerId);
        let marked = 0;
        let errors = 0;

        for (const { bookingId, attended } of attendanceData) {
            const result = await markAttendance(bookingId, attended);
            if (result.success) {
                marked++;
            } else {
                errors++;
                log(`Error marking ${bookingId}:`, result.error);
            }
        }

        return {
            success: true,
            marked,
            errors,
            message: `Marked ${marked} bookings, ${errors} errors`
        };
    } catch (error) {
        log('Error in batch attendance:', error);
        return { success: false, error: error.message };
    }
});

// ── Blacklist Management ────────────────────────────────

/**
 * Manually lift a user's blacklist.
 * @param {string} userId - User's memberId
 * @returns {Promise<Object>}
 */
export const liftBlacklist = webMethod(Permissions.Anyone, async (userId, callerId = null) => {
    try {
        if (callerId) assertAdmin(callerId);
        log(`Lifting blacklist for user ${userId}`);

        const result = await wixData.query('UserProfiles')
            .eq('memberId', userId)
            .find();

        if (result.items.length === 0) {
            return { success: false, error: 'User not found' };
        }

        const profile = result.items[0];
        await wixData.update('UserProfiles', {
            ...profile,
            blacklistedUntil: null,
            noShowCount: 0   // reset count too
        });

        log('Blacklist lifted');
        return { success: true, message: 'Blacklist removed' };
    } catch (error) {
        log('Error lifting blacklist:', error);
        return { success: false, error: error.message };
    }
});

/**
 * Get no-show history for a user.
 * @param {string} userId
 * @returns {Promise<Object>}
 */
export const getNoShowHistory = webMethod(Permissions.Anyone, async (userId) => {
    try {
        const bookings = await wixData.query('Bookings')
            .eq('userId', userId)
            .eq('status', 'no-show')
            .descending('bookingDate')
            .find();

        // Batch-fetch all needed sessions
        const sessionIds = [...new Set(bookings.items.map(b => b.sessionId).filter(Boolean))];
        const sessionsMap = {};
        if (sessionIds.length > 0) {
            const sessionsResult = await wixData.query('ScheduledSessions')
                .hasSome('_id', sessionIds)
                .limit(1000)
                .find();
            for (const s of sessionsResult.items) sessionsMap[s._id] = s;
        }

        // Batch-fetch all needed activity types
        const typeIds = [...new Set(Object.values(sessionsMap).map(s => s.activityTypeId).filter(Boolean))];
        const typesMap = {};
        if (typeIds.length > 0) {
            const typesResult = await wixData.query('Activities')
                .hasSome('_id', typeIds)
                .limit(1000)
                .find();
            for (const t of typesResult.items) typesMap[t._id] = t;
        }

        const history = bookings.items.map(booking => {
            const session = sessionsMap[booking.sessionId];
            const activityType = session ? typesMap[session.activityTypeId] : null;
            return {
                bookingId: booking._id,
                sessionName: activityType?.name || 'Unknown Session',
                date: booking.bookingDate
            };
        });

        // Get profile for blacklist info
        const profileResult = await wixData.query('UserProfiles')
            .eq('memberId', userId)
            .find();
        const profile = profileResult.items.length > 0 ? profileResult.items[0] : null;

        return {
            success: true,
            noShowCount: profile?.noShowCount || 0,
            blacklistedUntil: profile?.blacklistedUntil || null,
            history
        };
    } catch (error) {
        log('Error getting no-show history:', error);
        return { success: false, error: error.message, history: [] };
    }
});
