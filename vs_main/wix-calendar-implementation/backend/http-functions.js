/**
 * HTTP Functions — REST API layer for external integrations
 * File: backend/http-functions.js
 * 
 * Exposes core booking functions as HTTP endpoints.
 * Used by: WhatsApp Business bot, Instagram bot, or any external service.
 * 
 * Endpoints:
 *   POST /api/bookings/create     — Create a booking
 *   POST /api/bookings/cancel     — Cancel a booking
 *   GET  /api/sessions/upcoming   — List upcoming sessions
 *   GET  /api/sessions/:id        — Get session details
 *   POST /api/profiles/create     — Create or get a user profile
 *   POST /api/profiles/check      — Check profile completeness
 * 
 * Authentication:
 *   All requests require an `x-api-key` header matching the secret
 *   stored in Wix Secrets Manager as `external_api_key`.
 * 
 * Usage from WhatsApp bot:
 *   fetch('https://YOUR-SITE.wixsite.com/_functions/api/sessions/upcoming', {
 *     headers: { 'x-api-key': 'your-secret-key' }
 *   })
 */

import { ok, badRequest, forbidden, notFound, serverError } from 'wix-http-functions';
import { getSecret } from 'wix-secrets-backend';
import wixData from 'wix-data';

import { getUpcomingSessions, getSessionById, getActivities, getActivityTypeById } from 'backend/syncFunctions.web';
import { createBooking, cancelBooking, getUserBookings, getBookingStats, checkUserBooking } from 'backend/bookingFunctions.web';
import { joinWaitlist } from 'backend/waitlistFunctions.web';
import { checkProfileComplete, getUserProfile, updateUserProfile } from 'backend/userFunctions.web';

const DEBUG = true;

function log(...args) {
    if (DEBUG) console.log('[HTTP-API]', ...args);
}

// ── Auth Middleware ──

async function validateApiKey(request) {
    const apiKey = request.headers['x-api-key'];
    if (!apiKey) return false;

    try {
        const secret = await getSecret('external_api_key');
        return apiKey === secret;
    } catch (e) {
        log('Error validating API key:', e);
        return false;
    }
}

function jsonResponse(data, status = 200) {
    return ok({
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    });
}

function errorResponse(message, statusCode = 400) {
    const responseFn = statusCode === 403 ? forbidden
        : statusCode === 404 ? notFound
            : statusCode >= 500 ? serverError
                : badRequest;

    return responseFn({
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ success: false, error: message })
    });
}

// ── GET /api/sessions/upcoming ──

export async function get_api_sessions_upcoming(request) {
    try {
        if (!await validateApiKey(request)) return errorResponse('Invalid API key', 403);

        const sessions = await getUpcomingSessions();
        const types = await getActivities();
        const typesMap = {};
        for (const t of types) typesMap[t._id] = t;

        // Return merged session data
        const result = sessions.map(s => {
            const activityType = typesMap[s.activityTypeId] || {};
            const overrides = JSON.parse(s.overrides || '{}');
            return {
                sessionId: s._id,
                name: activityType.name || 'Unknown',
                category: activityType.category || '',
                startDateTime: s.startDateTime,
                endDateTime: s.endDateTime,
                capacity: overrides.capacity != null ? overrides.capacity : (activityType.defaultCapacity || 20),
                bookedSeats: s.bookedSeats || 0,
                facilitator: overrides.facilitator || activityType.defaultFacilitator || '',
                room: overrides.room || activityType.defaultRoom || '',
                isActive: s.isActive
            };
        });

        return jsonResponse({ success: true, sessions: result });
    } catch (error) {
        log('Error in GET /api/sessions/upcoming:', error);
        return errorResponse(error.message, 500);
    }
}

// ── GET /api/sessions/:id ──

export async function get_api_sessions(request) {
    try {
        if (!await validateApiKey(request)) return errorResponse('Invalid API key', 403);

        const sessionId = request.path[request.path.length - 1];
        if (!sessionId) return errorResponse('Session ID required');

        const session = await getSessionById(sessionId);
        if (!session) return errorResponse('Session not found', 404);

        const activityType = await getActivityTypeById(session.activityTypeId);
        const overrides = JSON.parse(session.overrides || '{}');
        const stats = await getBookingStats(sessionId);

        return jsonResponse({
            success: true,
            session: {
                sessionId: session._id,
                name: activityType?.name || 'Unknown',
                description: activityType?.description || '',
                category: activityType?.category || '',
                startDateTime: session.startDateTime,
                endDateTime: session.endDateTime,
                capacity: overrides.capacity != null ? overrides.capacity : (activityType?.defaultCapacity || 20),
                facilitator: overrides.facilitator || activityType?.defaultFacilitator || '',
                room: overrides.room || activityType?.defaultRoom || '',
                link: overrides.link || activityType?.defaultLink || '',
                bookedSeats: stats.bookedSeats || 0,
                availableSeats: stats.availableSeats || 0,
                waitlistCount: stats.waitlistCount || 0,
                isFullyBooked: stats.isFullyBooked || false
            }
        });
    } catch (error) {
        log('Error in GET /api/sessions/:id:', error);
        return errorResponse(error.message, 500);
    }
}

// ── POST /api/bookings/create ──

export async function post_api_bookings_create(request) {
    try {
        if (!await validateApiKey(request)) return errorResponse('Invalid API key', 403);

        const body = await request.body.json();
        const { userId, sessionId, source, notes } = body;

        if (!userId || !sessionId) return errorResponse('userId and sessionId are required');

        // Normalize formResponses: ensure it's an object/array, not a double-stringified string
        let formResponses = body.formResponses || null;
        if (typeof formResponses === 'string') {
            try { formResponses = JSON.parse(formResponses); } catch (e) { /* leave as-is */ }
        }

        const result = await createBooking(
            userId,
            sessionId,
            source || 'whatsapp',
            notes || '',
            formResponses
        );

        if (result.isFull) {
            // Auto-join waitlist if full
            const waitlistResult = await joinWaitlist(userId, sessionId, source || 'whatsapp');
            return jsonResponse({
                success: waitlistResult.success,
                status: 'waitlisted',
                position: waitlistResult.position,
                message: waitlistResult.success
                    ? `Session full. Added to waitlist at position ${waitlistResult.position}.`
                    : waitlistResult.error
            });
        }

        return jsonResponse(result);
    } catch (error) {
        log('Error in POST /api/bookings/create:', error);
        return errorResponse(error.message, 500);
    }
}

// ── POST /api/bookings/cancel ──

export async function post_api_bookings_cancel(request) {
    try {
        if (!await validateApiKey(request)) return errorResponse('Invalid API key', 403);

        const body = await request.body.json();
        const { bookingId, userId } = body;

        if (!bookingId || !userId) return errorResponse('bookingId and userId are required');

        const result = await cancelBooking(bookingId, userId);
        return jsonResponse(result);
    } catch (error) {
        log('Error in POST /api/bookings/cancel:', error);
        return errorResponse(error.message, 500);
    }
}

// ── POST /api/profiles/create ──

export async function post_api_profiles_create(request) {
    try {
        if (!await validateApiKey(request)) return errorResponse('Invalid API key', 403);

        const body = await request.body.json();
        const { firstName, lastName, phone, email, dateOfBirth, profession, areaOfResidence, howDidYouHear } = body;

        if (!firstName || !lastName || !phone) {
            return errorResponse('firstName, lastName, and phone are required');
        }

        // Check if profile already exists by phone
        const existing = await wixData.query('UserProfiles')
            .eq('phone', phone)
            .find();

        if (existing.items.length > 0) {
            return jsonResponse({
                success: true,
                profile: existing.items[0],
                isExisting: true,
                message: 'Profile already exists for this phone number'
            });
        }

        // Create new walk-in profile
        const memberId = `walkin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const requiredFields = ['firstName', 'lastName', 'phone', 'email', 'dateOfBirth'];
        const profileData = { firstName, lastName, phone, email, dateOfBirth, profession, areaOfResidence, howDidYouHear };
        const isComplete = requiredFields.every(f => profileData[f] && String(profileData[f]).trim() !== '');

        const profile = await wixData.insert('UserProfiles', {
            memberId,
            firstName: firstName || '',
            lastName: lastName || '',
            phone: phone || '',
            email: email || '',
            dateOfBirth: dateOfBirth ? new Date(dateOfBirth).toISOString() : null,
            profession: profession || '',
            areaOfResidence: areaOfResidence || '',
            howDidYouHear: howDidYouHear || '',
            isProfileComplete: isComplete,
            noShowCount: 0,
            blacklistedUntil: null,
            createdAt: new Date().toISOString()
        });

        return jsonResponse({ success: true, profile, isExisting: false });
    } catch (error) {
        log('Error in POST /api/profiles/create:', error);
        return errorResponse(error.message, 500);
    }
}

// ── POST /api/profiles/check ──

export async function post_api_profiles_check(request) {
    try {
        if (!await validateApiKey(request)) return errorResponse('Invalid API key', 403);

        const body = await request.body.json();
        const { userId } = body;

        if (!userId) return errorResponse('userId is required');

        const result = await checkProfileComplete(userId);
        return jsonResponse(result);
    } catch (error) {
        log('Error in POST /api/profiles/check:', error);
        return errorResponse(error.message, 500);
    }
}
