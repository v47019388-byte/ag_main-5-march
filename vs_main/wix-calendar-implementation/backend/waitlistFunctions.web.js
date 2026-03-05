/**
 * Waitlist Functions - Join, promote, position management
 * File: backend/waitlistFunctions.web.js
 * 
 * All references use sessionId (not activityId).
 * Queries ScheduledSessions collection.
 */

import wixData from 'wix-data';
import { shiftWaitlistPositions } from 'backend/bookingFunctions.web';
import { Permissions, webMethod } from "wix-web-module";

const DEBUG = true;

function log(...args) {
    if (DEBUG) console.log('[WaitlistFunctions]', ...args);
}

/**
 * Join the waitlist for a full session.
 * @param {string} userId - User/Member ID
 * @param {string} sessionId - ScheduledSessions._id
 * @param {string} source - "website" | "staff"
 * @returns {Promise<Object>}
 */
export const joinWaitlist = webMethod(Permissions.Anyone, async (userId, sessionId, source = 'website') => {
    try {
        log(`User ${userId} joining waitlist for session ${sessionId}`);

        // Check session exists and is active
        const session = await wixData.get('ScheduledSessions', sessionId);
        if (!session) throw new Error('Session not found');
        if (!session.isActive) throw new Error('Session is no longer available');

        // Check not already booked or waitlisted
        const existing = await wixData.query('Bookings')
            .eq('userId', userId)
            .eq('sessionId', sessionId)
            .hasSome('status', ['confirmed', 'waitlisted'])
            .find();

        if (existing.items.length > 0) {
            const item = existing.items[0];
            if (item.status === 'confirmed') {
                return { success: false, error: 'You already have a confirmed booking' };
            }
            return { success: false, error: 'You are already on the waitlist' };
        }

        // Get next position
        const lastInLine = await wixData.query('Bookings')
            .eq('sessionId', sessionId)
            .eq('status', 'waitlisted')
            .descending('waitlistPosition')
            .limit(1)
            .find();

        const nextPosition = lastInLine.items.length > 0
            ? (lastInLine.items[0].waitlistPosition || 0) + 1
            : 1;

        // Create waitlist entry
        const booking = await wixData.insert('Bookings', {
            userId,
            sessionId,
            bookingDate: new Date().toISOString(),
            status: 'waitlisted',
            source,
            waitlistPosition: nextPosition,
            attended: null,
            cancelledAt: null,
            notes: '',
            formResponses: null
        });

        log(`Joined waitlist at position ${nextPosition}`);

        return {
            success: true,
            booking,
            position: nextPosition,
            message: `You are #${nextPosition} on the waitlist`
        };
    } catch (error) {
        log('Error joining waitlist:', error);
        return { success: false, error: error.message };
    }
});

/**
 * Get a user's waitlist position for a session.
 * @param {string} userId
 * @param {string} sessionId
 * @returns {{ position: number|null, isWaitlisted: boolean }}
 */
export const getWaitlistPosition = webMethod(Permissions.Anyone, async (userId, sessionId) => {
    try {
        const result = await wixData.query('Bookings')
            .eq('userId', userId)
            .eq('sessionId', sessionId)
            .eq('status', 'waitlisted')
            .find();

        if (result.items.length === 0) {
            return { isWaitlisted: false, position: null };
        }

        return {
            isWaitlisted: true,
            position: result.items[0].waitlistPosition
        };
    } catch (error) {
        log('Error getting waitlist position:', error);
        return { isWaitlisted: false, position: null };
    }
});

/**
 * Get total waitlist count for a session.
 * @param {string} sessionId
 */
export const getWaitlistCount = webMethod(Permissions.Anyone, async (sessionId) => {
    try {
        return await wixData.query('Bookings')
            .eq('sessionId', sessionId)
            .eq('status', 'waitlisted')
            .count();
    } catch (error) {
        log('Error getting waitlist count:', error);
        return 0;
    }
});

/**
 * Cancel a waitlist entry and shift positions.
 * @param {string} userId
 * @param {string} sessionId
 */
export const cancelWaitlist = webMethod(Permissions.Anyone, async (userId, sessionId) => {
    try {
        const result = await wixData.query('Bookings')
            .eq('userId', userId)
            .eq('sessionId', sessionId)
            .eq('status', 'waitlisted')
            .find();

        if (result.items.length === 0) {
            return { success: false, error: 'No waitlist entry found' };
        }

        const booking = result.items[0];
        const removedPosition = booking.waitlistPosition;

        // Cancel the entry
        await wixData.update('Bookings', {
            ...booking,
            status: 'cancelled',
            cancelledAt: new Date().toISOString()
        });

        // Shift positions down (using shared utility)
        await shiftWaitlistPositions(sessionId, removedPosition);

        log(`Cancelled waitlist entry for user ${userId}`);

        return {
            success: true,
            message: 'Removed from waitlist'
        };
    } catch (error) {
        log('Error cancelling waitlist:', error);
        return { success: false, error: error.message };
    }
});
