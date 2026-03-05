/**
 * Staff Admin Page - Frontend Code
 * File: frontend/staffAdminPage.js
 * 
 * Staff dashboard for managing bookings, users, and sync.
 * Uses sessionId (not activityId). Queries ScheduledSessions.
 * Walk-in profiles use new fields (dateOfBirth, profession, etc.).
 * 
 * Required Wix page elements:
 * 
 * -- Tab 1: Register --
 * #userSearchInput, #searchBtn, #searchResultsRepeater
 * #newUserSection: Box/container for new user form
 * #newFirstName, #newLastName, #newPhone, #newEmail
 * #newDateOfBirth, #newProfession, #newAreaOfResidence, #newHowDidYouHear
 * #createUserBtn, #sessionDropdown, #registerBtn
 * 
 * -- Tab 2: Attendance --
 * #attendanceSessionDropdown, #loadParticipantsBtn
 * #attendanceRepeater, #saveAttendanceBtn
 * 
 * -- Tab 3: Sync & Export --
 * #syncBtn, #syncResults
 * #exportSessionDropdown, #exportBtn
 * 
 * -- Tab 4: User Management --
 * #userMgmtSearchInput, #userMgmtSearchBtn, #userMgmtRepeater
 * 
 * -- General --
 * #loadingIndicator, #messageText, #errorText
 */

import { authentication, currentMember } from 'wix-members-frontend';
import wixLocation from 'wix-location';
import { syncGoogleCalendar, getUpcomingSessions, getActivities } from 'backend/syncFunctions.web';
import { searchUsers, createWalkInProfile, staffCreateBooking, staffCancelBooking, getSessionParticipants, batchMarkAttendance, liftBlacklist, getNoShowHistory } from 'backend/adminFunctions.web';
import { exportParticipantsCsv } from 'backend/exportFunctions.web';

const DEBUG = true;

function log(...args) {
    if (DEBUG) console.log('[StaffAdmin]', ...args);
}

// ── Staff Member IDs — must match adminFunctions.web.js list ──
const ADMIN_MEMBER_IDS = [
    // 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'  // Add staff member IDs here
];

let selectedUserId = null;
let selectedUserName = '';
let attendanceData = [];
let activityTypesMap = {};  // cached { _id: ActivityType }
let currentCallerId = null; // set on page load

$w.onReady(async function () {
    log('Staff Admin page ready');

    if (!authentication.loggedIn()) {
        await authentication.promptLogin();
        return;
    }

    const user = await currentMember.getMember();
    if (user) {
        currentCallerId = user._id;
    } else {
        showError('Could not get current member ID');
        return;
    }

    // ── Frontend admin check — prevents non-staff from loading data ──
    if (!ADMIN_MEMBER_IDS.includes(currentCallerId)) {
        log('Unauthorized: not a staff member');
        showError('Unauthorized: staff access required. Contact an admin if you need access.');
        return;
    }

    // Pre-fetch activity types for display
    await loadActivitiesCache();

    // Setup repeater item renderers once (avoids event listener stacking)
    setupRepeaters();

    // Load upcoming sessions for dropdowns
    await populateSessionDropdowns();

    // Setup handlers
    setupTabHandlers();
});

function setupRepeaters() {
    if ($w('#searchResultsRepeater')) {
        $w('#searchResultsRepeater').onItemReady(($item, user) => {
            if ($item('#userName')) {
                $item('#userName').text = `${user.firstName} ${user.lastName}`;
            }
            if ($item('#userPhone')) {
                $item('#userPhone').text = user.phone || '';
            }
            if ($item('#userBlacklist')) {
                if (user.blacklistedUntil && new Date(user.blacklistedUntil) > new Date()) {
                    $item('#userBlacklist').text = '⚠️ Blacklisted';
                    $item('#userBlacklist').show();
                } else {
                    $item('#userBlacklist').hide();
                }
            }
            if ($item('#selectUserBtn')) {
                $item('#selectUserBtn').onClick(() => {
                    selectedUserId = user.memberId;
                    selectedUserName = `${user.firstName} ${user.lastName}`;
                    showSuccess(`Selected: ${selectedUserName}`);
                });
            }
        });
    }

    if ($w('#attendanceRepeater')) {
        $w('#attendanceRepeater').onItemReady(($item, participant) => {
            if ($item('#participantName')) {
                $item('#participantName').text = `${participant.firstName} ${participant.lastName}`;
            }
            if ($item('#participantPhone')) {
                $item('#participantPhone').text = participant.phone || '';
            }
            if ($item('#participantSource')) {
                $item('#participantSource').text = `via ${participant.source || 'website'}`;
            }
            if ($item('#attendanceDropdown')) {
                $item('#attendanceDropdown').options = [
                    { label: 'Pending', value: 'pending' },
                    { label: '✅ Attended', value: 'attended' },
                    { label: '❌ No-Show', value: 'no-show' }
                ];
                $item('#attendanceDropdown').value = participant.attendedChoice;
                $item('#attendanceDropdown').onChange((event) => {
                    const idx = attendanceData.findIndex(a => a.bookingId === participant.bookingId);
                    if (idx >= 0) {
                        attendanceData[idx].attendedChoice = event.target.value;
                    }
                });
            }
        });
    }

    if ($w('#userMgmtRepeater')) {
        $w('#userMgmtRepeater').onItemReady(($item, user) => {
            if ($item('#mgmtUserName')) {
                $item('#mgmtUserName').text = `${user.firstName} ${user.lastName}`;
            }
            if ($item('#mgmtUserPhone')) {
                $item('#mgmtUserPhone').text = user.phone || '';
            }
            if ($item('#mgmtNoShowCount')) {
                $item('#mgmtNoShowCount').text = `No-shows: ${user.noShowCount}`;
            }
            if ($item('#mgmtBlacklistStatus')) {
                if (user.blacklistedUntil && new Date(user.blacklistedUntil) > new Date()) {
                    const dateStr = new Date(user.blacklistedUntil).toLocaleDateString();
                    $item('#mgmtBlacklistStatus').text = `🚫 Blacklisted until ${dateStr}`;
                    $item('#mgmtBlacklistStatus').show();
                } else {
                    $item('#mgmtBlacklistStatus').text = '✅ Active';
                }
            }
            if ($item('#liftBlacklistBtn')) {
                if (user.blacklistedUntil && new Date(user.blacklistedUntil) > new Date()) {
                    $item('#liftBlacklistBtn').show();
                    $item('#liftBlacklistBtn').onClick(async () => {
                        const res = await liftBlacklist(user.memberId, currentCallerId);
                        if (res.success) {
                            showSuccess(`Blacklist lifted for ${user.firstName} ${user.lastName}`);
                            await handleUserMgmtSearch();
                        } else {
                            showError(res.error);
                        }
                    });
                } else {
                    $item('#liftBlacklistBtn').hide();
                }
            }
            if ($item('#viewHistoryBtn')) {
                $item('#viewHistoryBtn').onClick(async () => {
                    const history = await getNoShowHistory(user.memberId);
                    if (history.success) {
                        let text = `No-show history for ${user.firstName} ${user.lastName}:\n`;
                        text += `Total no-shows: ${history.noShowCount}\n`;
                        if (history.blacklistedUntil) {
                            text += `Blacklisted until: ${new Date(history.blacklistedUntil).toLocaleDateString()}\n`;
                        }
                        for (const h of history.history) {
                            text += `- ${h.sessionName} (${new Date(h.date).toLocaleDateString()})\n`;
                        }
                        if ($w('#syncResults')) {
                            $w('#syncResults').text = text;
                            $w('#syncResults').show();
                        }
                    }
                });
            }
        });
    }
}

// ── Activity Types Cache ──

async function loadActivitiesCache() {
    try {
        const types = await getActivities();
        activityTypesMap = {};
        for (const t of types) {
            activityTypesMap[t._id] = t;
        }
    } catch (error) {
        log('Error loading activity types:', error);
    }
}

// ── Session Dropdowns ──

async function populateSessionDropdowns() {
    try {
        const sessions = await getUpcomingSessions();

        const options = sessions.map(s => {
            const activityType = activityTypesMap[s.activityTypeId] || {};
            const overrides = JSON.parse(s.overrides || '{}');
            const name = activityType.title_fld || 'Unknown';
            const capacity = overrides.capacity != null ? overrides.capacity : (activityType.defaultCapacity || 20);

            const dateStr = s.startDateTime
                ? new Date(s.startDateTime).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                : '';
            const timeStr = s.startDateTime
                ? new Date(s.startDateTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
                : '';
            return {
                label: `${name} — ${dateStr} ${timeStr} (${s.bookedSeats || 0}/${capacity} booked)`,
                value: s._id
            };
        });

        const dropdowns = ['#sessionDropdown', '#attendanceSessionDropdown', '#exportSessionDropdown'];
        for (const sel of dropdowns) {
            if ($w(sel)) {
                $w(sel).options = options;
                if (options.length > 0) $w(sel).value = options[0].value;
            }
        }
    } catch (error) {
        log('Error loading sessions:', error);
    }
}

// ── Event Handlers ──

function setupTabHandlers() {
    // Tab 1: Register
    if ($w('#searchBtn')) $w('#searchBtn').onClick(handleUserSearch);
    if ($w('#createUserBtn')) $w('#createUserBtn').onClick(handleCreateUser);
    if ($w('#registerBtn')) $w('#registerBtn').onClick(handleRegister);

    // Tab 2: Attendance
    if ($w('#loadParticipantsBtn')) $w('#loadParticipantsBtn').onClick(handleLoadParticipants);
    if ($w('#saveAttendanceBtn')) $w('#saveAttendanceBtn').onClick(handleSaveAttendance);

    // Tab 3: Sync & Export
    if ($w('#syncBtn')) $w('#syncBtn').onClick(handleSync);
    if ($w('#exportBtn')) $w('#exportBtn').onClick(handleExport);

    // Tab 4: User management
    if ($w('#userMgmtSearchBtn')) $w('#userMgmtSearchBtn').onClick(handleUserMgmtSearch);
}

// ──────────────────────────────────────────────────
// TAB 1: REGISTER USERS
// ──────────────────────────────────────────────────

async function handleUserSearch() {
    try {
        const query = $w('#userSearchInput')?.value?.trim();
        if (!query) return;

        showLoading(true);
        const result = await searchUsers(query, currentCallerId);

        if (result.success && result.users.length > 0) {
            if ($w('#searchResultsRepeater')) {
                $w('#searchResultsRepeater').data = result.users.map(u => ({
                    ...u,
                    _id: u._id
                }));
                $w('#searchResultsRepeater').show();
            }
        } else {
            showError(result.users?.length === 0 ? 'No users found' : result.error);
        }
    } catch (error) {
        log('Error searching users:', error);
        showError('Search failed');
    } finally {
        showLoading(false);
    }
}

async function handleCreateUser() {
    try {
        const profileData = {
            firstName: $w('#newFirstName')?.value?.trim() || '',
            lastName: $w('#newLastName')?.value?.trim() || '',
            phone: $w('#newPhone')?.value?.trim() || '',
            email: $w('#newEmail')?.value?.trim() || '',
            dateOfBirth: $w('#newDateOfBirth')?.value ? $w('#newDateOfBirth').value.toISOString() : null,
            profession: $w('#newProfession')?.value?.trim() || '',
            areaOfResidence: $w('#newAreaOfResidence')?.value?.trim() || '',
            howDidYouHear: $w('#newHowDidYouHear')?.value?.trim() || ''
        };

        if (!profileData.firstName || !profileData.lastName || !profileData.phone) {
            showError('First name, last name, and phone are required');
            return;
        }

        showLoading(true);
        const result = await createWalkInProfile(profileData, currentCallerId);

        if (result.success) {
            selectedUserId = result.profile.memberId;
            selectedUserName = `${profileData.firstName} ${profileData.lastName}`;
            showSuccess(`Profile created for ${selectedUserName}. Now select a session and click Register.`);

            // Clear form
            const fields = ['#newFirstName', '#newLastName', '#newPhone', '#newEmail',
                '#newDateOfBirth', '#newProfession', '#newAreaOfResidence', '#newHowDidYouHear'];
            fields.forEach(id => {
                if ($w(id)) $w(id).value = '';
            });
        } else {
            showError(result.error || 'Failed to create profile');
        }
    } catch (error) {
        log('Error creating user:', error);
        showError('Failed to create profile');
    } finally {
        showLoading(false);
    }
}

async function handleRegister() {
    try {
        if (!selectedUserId) {
            showError('Please search and select a user first');
            return;
        }

        const sessionId = $w('#sessionDropdown')?.value;
        if (!sessionId) {
            showError('Please select a session');
            return;
        }

        showLoading(true);
        const result = await staffCreateBooking(selectedUserId, sessionId, currentCallerId);

        if (result.success) {
            const status = result.booking?.status === 'waitlisted'
                ? `added to waitlist (#${result.position})`
                : 'booking confirmed';
            showSuccess(`${selectedUserName}: ${status}!`);
            await populateSessionDropdowns();  // Refresh seat counts
        } else {
            showError(result.error || 'Registration failed');
        }
    } catch (error) {
        log('Error registering:', error);
        showError('Registration failed');
    } finally {
        showLoading(false);
    }
}

// ──────────────────────────────────────────────────
// TAB 2: ATTENDANCE
// ──────────────────────────────────────────────────

async function handleLoadParticipants() {
    try {
        const sessionId = $w('#attendanceSessionDropdown')?.value;
        if (!sessionId) return;

        showLoading(true);
        const result = await getSessionParticipants(sessionId, currentCallerId);

        if (result.success) {
            attendanceData = result.participants.map(p => ({
                ...p,
                _id: p.bookingId,
                attendedChoice: p.attended === true ? 'attended' : p.attended === false ? 'no-show' : 'pending'
            }));

            if ($w('#attendanceRepeater')) {
                $w('#attendanceRepeater').data = attendanceData;
                $w('#attendanceRepeater').show();
            }

            showSuccess(`Loaded ${attendanceData.length} participants`);
        } else {
            showError(result.error || 'Failed to load participants');
        }
    } catch (error) {
        log('Error loading participants:', error);
        showError('Failed to load participants');
    } finally {
        showLoading(false);
    }
}

async function handleSaveAttendance() {
    try {
        const toMark = attendanceData
            .filter(p => p.attendedChoice !== 'pending')
            .map(p => ({
                bookingId: p.bookingId,
                attended: p.attendedChoice === 'attended'
            }));

        if (toMark.length === 0) {
            showError('No attendance to mark');
            return;
        }

        showLoading(true);
        const result = await batchMarkAttendance(toMark, currentCallerId);

        if (result.success) {
            showSuccess(result.message);
        } else {
            showError(result.error || 'Failed to save attendance');
        }
    } catch (error) {
        log('Error saving attendance:', error);
        showError('Failed to save attendance');
    } finally {
        showLoading(false);
    }
}

// ──────────────────────────────────────────────────
// TAB 3: SYNC & EXPORT
// ──────────────────────────────────────────────────

async function handleSync() {
    try {
        showLoading(true);
        if ($w('#syncBtn')) $w('#syncBtn').disable();

        const result = await syncGoogleCalendar();

        if (result.success) {
            let msg = `✅ Sync complete!\n`;
            msg += `Created: ${result.created} | Updated: ${result.updated}`;
            if (result.deleted > 0) msg += ` | Removed: ${result.deleted}`;
            if (result.errors > 0) msg += ` | Errors: ${result.errors}`;

            if ($w('#syncResults')) {
                $w('#syncResults').text = msg;
                $w('#syncResults').show();
            }

            showSuccess('Sync completed successfully');
            await loadActivitiesCache();  // refresh types
            await populateSessionDropdowns();
        } else {
            showError(result.error || 'Sync failed');
        }
    } catch (error) {
        log('Sync error:', error);
        showError('Sync failed');
    } finally {
        if ($w('#syncBtn')) $w('#syncBtn').enable();
        showLoading(false);
    }
}

async function handleExport() {
    try {
        const sessionId = $w('#exportSessionDropdown')?.value;
        if (!sessionId) {
            showError('Please select a session');
            return;
        }

        showLoading(true);
        const result = await exportParticipantsCsv(sessionId);

        if (result.success) {
            // Display CSV in the syncResults text area for copy-paste
            // (Wix Velo does not support triggering file downloads directly from page code)
            if ($w('#syncResults')) {
                $w('#syncResults').text = `=== ${result.sessionName} — ${result.count} participants ===\n\n${result.csv}`;
                $w('#syncResults').show();
            }
            showSuccess(`Exported ${result.count} participants. Copy the text above.`);
        } else {
            showError(result.error || 'Export failed');
        }
    } catch (error) {
        log('Export error:', error);
        showError('Export failed');
    } finally {
        showLoading(false);
    }
}

// ──────────────────────────────────────────────────
// TAB 4: USER MANAGEMENT
// ──────────────────────────────────────────────────

async function handleUserMgmtSearch() {
    try {
        const query = $w('#userMgmtSearchInput')?.value?.trim();
        if (!query) return;

        showLoading(true);
        const result = await searchUsers(query, currentCallerId);

        if (result.success && $w('#userMgmtRepeater')) {
            $w('#userMgmtRepeater').data = result.users.map(u => ({
                ...u,
                _id: u._id
            }));
            $w('#userMgmtRepeater').show();
        }
    } catch (error) {
        log('Error searching users:', error);
        showError('Search failed');
    } finally {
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
