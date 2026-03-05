/**
 * Sync Functions - Google Calendar to Wix Data
 * File: backend/syncFunctions.web.js
 * 
 * Architecture: 3-table model
 *   Activities     – master catalog (staff-managed in CMS)
 *   ScheduledSessions – synced from Google Calendar (lean: 7 fields + overrides JSON)
 *   Bookings          – user reservations
 * 
 * This file handles:
 *   - Fetch events from Google Calendar (with pagination)
 *   - Parse bracket-tag descriptions → build overrides JSON
 *   - Look up ActivityType by name
 *   - Upsert into ScheduledSessions
 *   - Detect deleted/changed events
 *   - Query helpers for sessions and activity types
 */

import { fetch } from 'wix-fetch';
import { getSecret } from 'wix-secrets-backend';
import wixData from 'wix-data';
import { triggeredEmails } from 'wix-crm-backend';
import { Permissions, webMethod } from "wix-web-module";

const DEBUG = true;

function log(...args) {
  if (DEBUG) console.log('[SyncFunctions]', ...args);
}

// ── Google Calendar Fetch (with pagination) ─────────────

/**
 * Fetch ALL events from Google Calendar API, handling pagination.
 * @param {Date} timeMin - Start date
 * @param {Date} timeMax - End date
 * @returns {Promise<Array>} All events
 */
export const fetchGoogleCalendarEvents = webMethod(Permissions.Admin, async (timeMin = null, timeMax = null) => {
  try {
    const apiKey = await getSecret('google_calendar_api_key');
    const calendarId = await getSecret('google_calendar_id');

    if (!apiKey || !calendarId) {
      throw new Error('Google Calendar API key or Calendar ID not found in Secrets Manager');
    }

    const today = new Date();
    const weekStart = new Date(today);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());
    weekStart.setHours(0, 0, 0, 0);
    const startDate = timeMin || weekStart;
    const endDate = timeMax || new Date(startDate.getTime() + 90 * 24 * 60 * 60 * 1000); // 90 days

    const baseUrl = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;

    let allEvents = [];
    let pageToken = null;

    do {
      const url = new URL(baseUrl);
      url.searchParams.append('key', apiKey);
      url.searchParams.append('timeMin', startDate.toISOString());
      url.searchParams.append('timeMax', endDate.toISOString());
      url.searchParams.append('singleEvents', 'true');
      url.searchParams.append('orderBy', 'startTime');
      url.searchParams.append('maxResults', '250');
      if (pageToken) url.searchParams.append('pageToken', pageToken);

      log('Fetching page:', pageToken ? `token=${pageToken}` : 'first page');

      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Google API error: ${response.status} - ${errorText}`);
      }

      const data = await response.json();
      allEvents = allEvents.concat(data.items || []);
      pageToken = data.nextPageToken || null;

    } while (pageToken);

    log(`Fetched ${allEvents.length} total events`);
    return allEvents;
  } catch (error) {
    log('Error fetching Google Calendar:', error);
    throw error;
  }
});

// ── Description Parser ──────────────────────────────────

/**
 * Parse bracket-formatted metadata from event description.
 * Expected format: [TYPE:Yoga][CAPACITY:15][FACILITATOR:Raj][ROOM:B][LINK:https://...][QUESTIONS:Q1|Q2|Q3][DESC:Some text]
 * 
 * Returns the activity type name separately (used for Activities lookup)
 * and all override fields as a flat object.
 * 
 * @param {string} description - Google Calendar event description
 * @returns {{ typeName: string|null, overrides: Object }}
 */
function parseEventDescription(description) {
  const overrides = {};

  if (!description) return { typeName: null, overrides };

  // Extract TYPE (used for Activities lookup, not stored in overrides)
  const typeMatch = description.match(/\[TYPE:([^\]]+)\]/i);
  const parsedTypeName = typeMatch ? typeMatch[1].trim() : null;

  // Extract override fields
  const capacityMatch = description.match(/\[CAPACITY:(\d+)\]/i);
  if (capacityMatch) overrides.capacity = parseInt(capacityMatch[1], 10);

  const facilitatorMatch = description.match(/\[FACILITATOR:([^\]]+)\]/i);
  if (facilitatorMatch) overrides.facilitator = facilitatorMatch[1].trim();

  const roomMatch = description.match(/\[ROOM:([^\]]+)\]/i);
  if (roomMatch) overrides.room = roomMatch[1].trim();

  const linkMatch = description.match(/\[LINK:([^\]]+)\]/i);
  if (linkMatch) overrides.link = linkMatch[1].trim();

  const locationMatch = description.match(/\[LOCATION:([^\]]+)\]/i);
  if (locationMatch) overrides.location = locationMatch[1].trim();

  // Parse questions: pipe-separated → JSON array
  const questionsMatch = description.match(/\[QUESTIONS:([^\]]+)\]/i);
  if (questionsMatch) {
    const questions = questionsMatch[1].split('|').map(q => ({ q: q.trim() }));
    overrides.intakeQuestions = questions;
  }

  // Parse per-session description override
  // Parse per-session description override
  const descMatch = description.match(/\[DESC:([^\]]+)\]/i);
  if (descMatch) overrides.description = descMatch[1].trim();

  return { typeName: parsedTypeName, overrides };
}

// ── ActivityType Lookup ─────────────────────────────────

/**
 * Look up an ActivityType by name in the Activities collection.
 * @param {string} name - Activity type name (e.g., "Yoga")
 * @returns {Promise<Object|null>} The ActivityType record or null
 */
async function lookupActivityType(name) {
  if (!name) return null;

  try {
    const result = await wixData.query('Activities')
      .eq('title_fld', name)
      .eq('isActive', true)
      .find();

    if (result.items.length > 0) {
      return result.items[0];
    }

    log(`ActivityType not found: "${name}"`);
    return null;
  } catch (error) {
    log('Error looking up activity type:', error);
    return null;
  }
}

// ── Main Sync Function ─────────────────────────────────

/**
 * Sync Google Calendar events to Wix Data (ScheduledSessions).
 * 
 * For each event:
 *   1. Parse bracket tags from description → get typeName + overrides
 *   2. Look up typeName in Activities → get activityTypeId
 *   3. Build overrides JSON (only non-default values)
 *   4. Upsert into ScheduledSessions (using googleEventId for matching)
 * 
 * Also detects deleted/changed events.
 * 
 * @returns {Promise<Object>} Sync results
 */
export const syncGoogleCalendar = webMethod(Permissions.Admin, async () => {
  try {
    log('Starting Google Calendar sync...');

    // Fetch events — capture the date range for deletion detection
    const today = new Date();
    const syncStart = new Date(today);
    syncStart.setDate(syncStart.getDate() - syncStart.getDay());
    syncStart.setHours(0, 0, 0, 0);
    const syncEnd = new Date(syncStart.getTime() + 90 * 24 * 60 * 60 * 1000);
    const events = await fetchGoogleCalendarEvents(syncStart, syncEnd);

    let created = 0;
    let updated = 0;
    let errors = 0;
    const changedSessions = [];   // sessions whose time changed
    const deletedSessions = [];   // sessions removed from Google

    // ── Track which Google event IDs are still active ──
    const activeGoogleEventIds = [];

    // ── Process each Google event ──
    for (const event of events) {
      try {
        activeGoogleEventIds.push(event.id);

        // 1. Parse description
        const { typeName, overrides } = parseEventDescription(event.description);

        // 2. Look up ActivityType
        const activityType = await lookupActivityType(typeName);
        if (!activityType) {
          log(`Skipping event "${event.summary}" — no matching ActivityType for "${typeName}"`);
          errors++;
          continue;
        }

        // 3. Check if session already exists
        const existing = await wixData.query('ScheduledSessions')
          .eq('googleEventId', event.id)
          .find();

        // 4. Build session data
        const sessionData = {
          googleEventId: event.id,
          activityTypeId: activityType._id,
          startDateTime: event.start?.dateTime ? new Date(event.start.dateTime).toISOString() : null,
          endDateTime: event.end?.dateTime ? new Date(event.end.dateTime).toISOString() : null,
          overrides: JSON.stringify(overrides),
          isActive: event.status !== 'cancelled'
        };

        // Also store Google Calendar location in overrides if present and not already set
        if (event.location && !overrides.location) {
          overrides.location = event.location;
          sessionData.overrides = JSON.stringify(overrides);
        }

        if (existing.items.length > 0) {
          // ── UPDATE existing session ──
          const existingItem = existing.items[0];

          // Detect time changes
          const oldStart = existingItem.startDateTime ? new Date(existingItem.startDateTime).getTime() : null;
          const newStart = sessionData.startDateTime ? new Date(sessionData.startDateTime).getTime() : null;
          const oldEnd = existingItem.endDateTime ? new Date(existingItem.endDateTime).getTime() : null;
          const newEnd = sessionData.endDateTime ? new Date(sessionData.endDateTime).getTime() : null;

          if (oldStart !== newStart || oldEnd !== newEnd) {
            changedSessions.push({
              sessionId: existingItem._id,
              title: event.summary,
              oldStart: existingItem.startDateTime,
              newStart: sessionData.startDateTime,
              oldEnd: existingItem.endDateTime,
              newEnd: sessionData.endDateTime
            });
            log(`Time changed for: ${event.summary}`);
          }

          // Preserve booking count — never overwrite bookedSeats from sync
          sessionData.bookedSeats = existingItem.bookedSeats || 0;
          sessionData._id = existingItem._id;

          await wixData.update('ScheduledSessions', sessionData);
          updated++;
          log(`Updated: ${event.summary}`);
        } else {
          // ── CREATE new session ──
          sessionData.bookedSeats = 0;
          await wixData.insert('ScheduledSessions', sessionData);
          created++;
          log(`Created: ${event.summary}`);
        }
      } catch (itemError) {
        errors++;
        log(`Error processing event ${event.id}:`, itemError);
      }
    }

    // ── Detect DELETED events ──
    const deleted = await detectDeletedEvents(activeGoogleEventIds, syncStart, syncEnd);
    deletedSessions.push(...deleted);

    const result = {
      success: true,
      total: events.length,
      created,
      updated,
      deleted: deletedSessions.length,
      changed: changedSessions,
      deletedSessions,
      errors,
      timestamp: new Date().toISOString()
    };

    log('Sync complete:', JSON.stringify({ created, updated, deleted: deletedSessions.length, errors }));
    return result;
  } catch (error) {
    log('Sync failed:', error);
    return {
      success: false,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
});

// ── Deletion Detection ──────────────────────────────────

/**
 * Find sessions that no longer exist in Google Calendar and deactivate them.
 * @param {string[]} activeGoogleEventIds - IDs still present in Google
 * @returns {Array} List of deactivated sessions
 */
async function detectDeletedEvents(activeGoogleEventIds, syncStart, syncEnd) {
  try {
    const deactivated = [];

    // Query active sessions within the SAME window that was fetched from Google
    let allSessions = [];
    let skip = 0;
    let hasMore = true;

    while (hasMore) {
      const batch = await wixData.query('ScheduledSessions')
        .isNotEmpty('googleEventId')
        .eq('isActive', true)
        .ge('startDateTime', syncStart.toISOString())
        .lt('startDateTime', syncEnd.toISOString())
        .skip(skip)
        .limit(50)
        .find();

      allSessions = allSessions.concat(batch.items);
      skip += 50;
      hasMore = batch.items.length === 50;
    }

    for (const session of allSessions) {
      if (!activeGoogleEventIds.includes(session.googleEventId)) {
        // This session was deleted/cancelled in Google Calendar
        log(`Detected deleted event: session ${session._id} (${session.googleEventId})`);

        // AUTO-EXPORT: get participant list BEFORE deactivating
        const participantSummary = await buildParticipantSummary(session);

        // Deactivate
        await wixData.update('ScheduledSessions', {
          ...session,
          isActive: false
        });

        // Notify staff via email
        if (participantSummary.count > 0) {
          await notifyStaffOfDeletion(session, participantSummary);
        }

        deactivated.push({
          sessionId: session._id,
          activityTypeId: session.activityTypeId,
          startDateTime: session.startDateTime,
          bookedSeats: session.bookedSeats,
          affectedParticipants: participantSummary.count
        });
      }
    }

    if (deactivated.length > 0) {
      log(`Deactivated ${deactivated.length} sessions`);
    }

    return deactivated;
  } catch (error) {
    log('Error detecting deleted events:', error);
    return [];
  }
}

/**
 * Build a human-readable participant summary for a session about to be deleted.
 * @param {Object} session - ScheduledSessions item
 * @returns {Object} { count, lines, activityName, dateStr }
 */
async function buildParticipantSummary(session) {
  try {
    // Get activity type name
    let activityName = 'Unknown Activity';
    if (session.activityTypeId) {
      const actType = await wixData.get('Activities', session.activityTypeId);
      if (actType) activityName = actType.title_fld;
    }

    const dateStr = session.startDateTime
      ? new Date(session.startDateTime).toLocaleDateString('en-IN', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
        hour: '2-digit', minute: '2-digit'
      })
      : 'Unknown date';

    // Get all confirmed + waitlisted bookings
    const bookings = await wixData.query('Bookings')
      .eq('sessionId', session._id)
      .hasSome('status', ['confirmed', 'waitlisted'])
      .limit(1000)
      .find();

    if (bookings.items.length === 0) {
      return { count: 0, lines: [], activityName, dateStr };
    }

    // Pre-fetch profiles
    const userIds = [...new Set(bookings.items.map(b => b.userId).filter(Boolean))];
    const profilesMap = {};
    if (userIds.length > 0) {
      const profiles = await wixData.query('UserProfiles')
        .hasSome('memberId', userIds)
        .limit(1000)
        .find();
      for (const p of profiles.items) {
        profilesMap[p.memberId] = p;
      }
    }

    // Build lines
    const lines = bookings.items.map(b => {
      const p = profilesMap[b.userId] || {};
      const name = `${p.firstName || 'Unknown'} ${p.lastName || ''}`;
      const phone = p.phone || 'no phone';
      const status = b.status === 'waitlisted' ? ' (waitlisted)' : '';
      return `${name} — ${phone}${status}`;
    });

    return { count: bookings.items.length, lines, activityName, dateStr };
  } catch (error) {
    log('Error building participant summary:', error);
    return { count: 0, lines: [], activityName: 'Unknown', dateStr: 'Unknown' };
  }
}

/**
 * Notify staff that a session was deleted, with participant list.
 * Uses Wix Triggered Emails (template: "session_deleted").
 * Falls back to storing in SyncAlerts collection if email fails.
 * 
 * SETUP REQUIRED:
 *   1. Create a Triggered Email template in Wix Dashboard → Marketing → Triggered Emails
 *      - Template ID: "session_deleted"
 *      - Variables: {{activityName}}, {{sessionDate}}, {{participantCount}}, {{participantList}}
 *   2. Set STAFF_EMAIL_MEMBER_ID in the constant below (staff Wix member ID)
 *      OR add a 'staff_email_member_id' secret in Wix Secrets Manager
 */
const STAFF_EMAIL_MEMBER_ID = '';  // TODO: populate with staff member's Wix Member ID

async function notifyStaffOfDeletion(session, summary) {
  try {
    const participantList = summary.lines.join('\n');

    // Always store in SyncAlerts as backup
    try {
      await wixData.insert('SyncAlerts', {
        type: 'session_deleted',
        sessionId: session._id,
        activityName: summary.activityName,
        sessionDate: session.startDateTime,
        participantCount: summary.count,
        participantList: participantList,
        createdAt: new Date().toISOString(),
        emailSent: false
      });
    } catch (e) {
      log('SyncAlerts collection may not exist yet, skipping storage:', e.message);
    }

    // Try to send email
    let recipientId = STAFF_EMAIL_MEMBER_ID;
    if (!recipientId) {
      try {
        recipientId = await getSecret('staff_email_member_id');
      } catch (e) {
        log('No staff email member ID configured, skipping email notification');
        return;
      }
    }

    if (recipientId) {
      await triggeredEmails.emailMember(
        'session_deleted',
        recipientId,
        {
          variables: {
            activityName: summary.activityName,
            sessionDate: summary.dateStr,
            participantCount: String(summary.count),
            participantList: participantList
          }
        }
      );

      // Mark email as sent
      try {
        const alerts = await wixData.query('SyncAlerts')
          .eq('sessionId', session._id)
          .eq('type', 'session_deleted')
          .descending('createdAt')
          .limit(1)
          .find();
        if (alerts.items.length > 0) {
          await wixData.update('SyncAlerts', { ...alerts.items[0], emailSent: true });
        }
      } catch (e) { /* non-critical */ }

      log(`Email sent to staff for deleted session: ${summary.activityName} (${summary.count} participants)`);
    }
  } catch (error) {
    log('Error notifying staff of deletion:', error);
    // Non-fatal — sync continues even if email fails
  }
}

// ── Query Helpers: Sessions ─────────────────────────────

/**
 * Get sessions for a specific date range.
 * @param {Date} startDate
 * @param {Date} endDate
 * @returns {Promise<Array>}
 */
export const getSessions = webMethod(Permissions.Anyone, async (startDate, endDate) => {
  try {
    const result = await wixData.query('ScheduledSessions')
      .ge('startDateTime', startDate.toISOString())
      .lt('startDateTime', endDate.toISOString())
      .eq('isActive', true)
      .ascending('startDateTime')
      .limit(1000)
      .find();

    return result.items;
  } catch (error) {
    log('Error getting sessions:', error);
    throw error;
  }
});

/**
 * Get a single session by its _id.
 * @param {string} sessionId
 * @returns {Promise<Object>}
 */
export const getSessionById = webMethod(Permissions.Anyone, async (sessionId) => {
  try {
    return await wixData.get('ScheduledSessions', sessionId);
  } catch (error) {
    log('Error getting session:', error);
    throw error;
  }
});

/**
 * Get all upcoming active sessions (for staff dropdowns, etc.).
 * @returns {Promise<Array>}
 */
export const getUpcomingSessions = webMethod(Permissions.Anyone, async () => {
  try {
    const now = new Date();
    const result = await wixData.query('ScheduledSessions')
      .ge('startDateTime', now.toISOString())
      .eq('isActive', true)
      .ascending('startDateTime')
      .limit(1000)
      .find();

    return result.items;
  } catch (error) {
    log('Error getting upcoming sessions:', error);
    return [];
  }
});

// ── Query Helpers: Activities ─────────────────────────

/**
 * Get all active activity types (for merging with sessions in UI).
 * @returns {Promise<Array>}
 */
export const getActivities = webMethod(Permissions.Anyone, async () => {
  try {
    const result = await wixData.query('Activities')
      .eq('isActive', true)
      .ascending('title_fld')
      .limit(1000)
      .find();
    return result.items;
  } catch (error) {
    log('Error getting activity types:', error);
    return [];
  }
});

/**
 * Get a single activity type by its _id.
 * @param {string} activityTypeId
 * @returns {Promise<Object>}
 */
export const getActivityTypeById = webMethod(Permissions.Anyone, async (activityTypeId) => {
  try {
    return await wixData.get('Activities', activityTypeId);
  } catch (error) {
    log('Error getting activity type:', error);
    throw error;
  }
});
