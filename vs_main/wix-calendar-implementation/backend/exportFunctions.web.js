/**
 * Export Functions - CSV generation for participant data
 * File: backend/exportFunctions.web.js
 * 
 * Uses sessionId (not activityId). Queries ScheduledSessions + Activities.
 * CSV no longer includes emergency contact fields.
 */

import wixData from 'wix-data';
import { getActivityTypeById } from 'backend/syncFunctions.web';
import { Permissions, webMethod } from "wix-web-module";

const DEBUG = true;

function log(...args) {
    if (DEBUG) console.log('[ExportFunctions]', ...args);
}

/**
 * Escape a CSV field (wrap in quotes if it contains commas, quotes, or newlines).
 */
function escapeCsvField(value) {
    if (value == null) return '';
    const str = String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

/**
 * Export confirmed participants for a single session as CSV string.
 * @param {string} sessionId - ScheduledSessions._id
 * @returns {Promise<Object>} { success, csv, filename, count }
 */
export const exportParticipantsCsv = webMethod(Permissions.Anyone, async (sessionId) => {
    try {
        log(`Exporting participants for session ${sessionId}`);

        // Get session info
        const session = await wixData.get('ScheduledSessions', sessionId);
        if (!session) throw new Error('Session not found');

        // Get activity type for display name
        let activityType = null;
        try {
            activityType = await getActivityTypeById(session.activityTypeId);
        } catch (e) { /* type may be deleted */ }

        const overrides = JSON.parse(session.overrides || '{}');
        const sessionName = activityType?.name || 'Unknown Activity';
        const facilitator = overrides.facilitator || activityType?.defaultFacilitator || '';

        const bookings = await wixData.query('Bookings')
            .eq('sessionId', sessionId)
            .hasSome('status', ['confirmed', 'waitlisted'])
            .ascending('bookingDate')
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

        // Build CSV rows
        const headers = [
            'First Name',
            'Last Name',
            'Phone',
            'Email',
            'Profession',
            'Area of Residence',
            'Booking Status',
            'Waitlist Position',
            'Booking Source',
            'Booking Date'
        ];

        const rows = [headers.map(escapeCsvField).join(',')];

        for (const booking of bookings.items) {
            const profile = profilesMap[booking.userId] || {};

            const row = [
                profile.firstName || '',
                profile.lastName || '',
                profile.phone || '',
                profile.email || '',
                profile.profession || '',
                profile.areaOfResidence || '',
                booking.status || '',
                booking.waitlistPosition != null ? String(booking.waitlistPosition) : '',
                booking.source || '',
                booking.bookingDate ? new Date(booking.bookingDate).toLocaleString() : ''
            ];

            rows.push(row.map(escapeCsvField).join(','));
        }

        const csv = rows.join('\n');

        // Generate filename
        const dateStr = session.startDateTime
            ? new Date(session.startDateTime).toISOString().split('T')[0]
            : 'unknown';
        const safeName = (sessionName).replace(/[^a-zA-Z0-9]/g, '_');
        const filename = `${safeName}_${dateStr}_participants.csv`;

        log(`Generated CSV: ${bookings.items.length} participants, ${csv.length} chars`);

        return {
            success: true,
            csv,
            filename,
            count: bookings.items.length,
            sessionName,
            facilitator
        };
    } catch (error) {
        log('Error exporting participants:', error);
        return { success: false, error: error.message };
    }
});

/**
 * Export bookings across multiple sessions with filters.
 * @param {Object} filters - { startDate, endDate, category, source, status }
 * @returns {Promise<Object>} { success, csv, filename, count }
 */
export const exportAllBookingsCsv = webMethod(Permissions.Anyone, async (filters = {}) => {
    try {
        log('Exporting all bookings with filters:', filters);

        // Build sessions query
        let sessionsQuery = wixData.query('ScheduledSessions');

        if (filters.startDate) {
            sessionsQuery = sessionsQuery.ge('startDateTime', new Date(filters.startDate).toISOString());
        }
        if (filters.endDate) {
            sessionsQuery = sessionsQuery.le('startDateTime', new Date(filters.endDate).toISOString());
        }

        const sessions = await sessionsQuery.ascending('startDateTime').limit(1000).find();

        // Pre-fetch all activity types AND user profiles for efficient lookups
        const activityTypesResult = await wixData.query('Activities').limit(1000).find();
        const activityTypesMap = {};
        for (const at of activityTypesResult.items) {
            activityTypesMap[at._id] = at;
        }



        const headers = [
            'Activity',
            'Category',
            'Session Date',
            'Session Time',
            'Facilitator',
            'First Name',
            'Last Name',
            'Phone',
            'Email',
            'Profession',
            'Area of Residence',
            'Booking Status',
            'Booking Source',
            'Booking Date'
        ];

        const rows = [headers.map(escapeCsvField).join(',')];
        let totalBookings = 0;
        const allBookingItems = [];

        // First pass: collect all bookings across sessions
        for (const session of sessions.items) {
            const activityType = activityTypesMap[session.activityTypeId] || {};

            // Apply category filter if specified
            if (filters.category && activityType.category !== filters.category) {
                continue;
            }

            // Get bookings for this session
            let bookingsQuery = wixData.query('Bookings')
                .eq('sessionId', session._id);

            if (filters.status) {
                bookingsQuery = bookingsQuery.eq('status', filters.status);
            } else {
                bookingsQuery = bookingsQuery.hasSome('status', ['confirmed', 'waitlisted', 'no-show']);
            }

            if (filters.source) {
                bookingsQuery = bookingsQuery.eq('source', filters.source);
            }

            const bookings = await bookingsQuery.find();
            for (const b of bookings.items) {
                allBookingItems.push({ booking: b, session, activityType });
            }
        }

        // Batch-fetch only the profiles actually needed
        const neededUserIds = [...new Set(allBookingItems.map(x => x.booking.userId).filter(Boolean))];
        const allProfilesMap = {};
        if (neededUserIds.length > 0) {
            // Wix hasSome handles up to ~100 values; paginate if needed
            const CHUNK_SIZE = 100;
            for (let i = 0; i < neededUserIds.length; i += CHUNK_SIZE) {
                const chunk = neededUserIds.slice(i, i + CHUNK_SIZE);
                const profilesResult = await wixData.query('UserProfiles')
                    .hasSome('memberId', chunk)
                    .limit(CHUNK_SIZE)
                    .find();
                for (const p of profilesResult.items) {
                    allProfilesMap[p.memberId] = p;
                }
            }
        }

        // Second pass: build rows
        for (const { booking, session, activityType } of allBookingItems) {
            const overrides = JSON.parse(session.overrides || '{}');
            const sessionName = activityType.name || 'Unknown';
            const category = activityType.category || '';
            const facilitator = overrides.facilitator || activityType.defaultFacilitator || '';
            const profile = allProfilesMap[booking.userId] || {};

            const sessionDate = session.startDateTime
                ? new Date(session.startDateTime).toLocaleDateString()
                : '';
            const sessionTime = session.startDateTime
                ? new Date(session.startDateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '';

            const row = [
                sessionName,
                category,
                sessionDate,
                sessionTime,
                facilitator,
                profile.firstName || '',
                profile.lastName || '',
                profile.phone || '',
                profile.email || '',
                profile.profession || '',
                profile.areaOfResidence || '',
                booking.status || '',
                booking.source || '',
                booking.bookingDate ? new Date(booking.bookingDate).toLocaleString() : ''
            ];

            rows.push(row.map(escapeCsvField).join(','));
            totalBookings++;
        }

        const csv = rows.join('\n');
        const filename = `bookings_export_${new Date().toISOString().split('T')[0]}.csv`;

        log(`Exported ${totalBookings} bookings across ${sessions.items.length} sessions`);

        return {
            success: true,
            csv,
            filename,
            count: totalBookings
        };
    } catch (error) {
        log('Error exporting bookings:', error);
        return { success: false, error: error.message };
    }
});
