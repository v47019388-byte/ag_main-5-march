/**
 * My Bookings Page - Frontend Code
 * File: frontend/myBookingsPage.js
 * 
 * Shows logged-in user's bookings with cancel option.
 * Now references session data (not activity data).
 * 
 * Required elements on page:
 * - #bookingsRepeater: Repeater for booking cards
 * - #loadingIndicator: Loading spinner
 * - #emptyMessage: "No bookings" text (hidden by default)
 * - #blacklistNotice: Warning text for blacklisted users (hidden by default)
 * - #messageText: Success message
 * - #errorText: Error message
 */

import { authentication, currentMember } from 'wix-members-frontend';
import wixLocation from 'wix-location';
import { getUserBookings, cancelBooking } from 'backend/bookingFunctions.web';
import { cancelWaitlist } from 'backend/waitlistFunctions.web';
import { checkProfileComplete } from 'backend/userFunctions.web';

const DEBUG = true;

function log(...args) {
    if (DEBUG) console.log('[MyBookingsPage]', ...args);
}

let currentUserId = null;

$w.onReady(async function () {
    log('My Bookings page ready');

    // Must be logged in
    if (!authentication.loggedIn()) {
        await authentication.promptLogin();
        return;
    }

    const user = await currentMember.getMember();
    if (user) {
        currentUserId = user._id;
    } else {
        return;
    }

    // Setup repeater renderer once (avoids event listener stacking)
    if ($w('#bookingsRepeater')) {
        $w('#bookingsRepeater').onItemReady(($item, itemData) => {
            renderBookingCard($item, itemData);
        });
    }

    // Check blacklist status
    await checkBlacklistStatus();

    // Load bookings
    await loadBookings();
});

async function checkBlacklistStatus() {
    try {
        const result = await checkProfileComplete(currentUserId);
        if (result.success && result.profile?.blacklistedUntil) {
            const until = new Date(result.profile.blacklistedUntil);
            if (until > new Date()) {
                if ($w('#blacklistNotice')) {
                    const dateStr = until.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
                    $w('#blacklistNotice').text = `⚠️ You are temporarily blocked from booking due to repeated no-shows. You can book again after ${dateStr}.`;
                    $w('#blacklistNotice').show();
                }
            }
        }
    } catch (error) {
        log('Error checking blacklist:', error);
    }
}

async function loadBookings() {
    try {
        if ($w('#loadingIndicator')) $w('#loadingIndicator').show();

        const result = await getUserBookings(currentUserId);

        if (!result.success) {
            showError('Failed to load bookings');
            return;
        }

        const bookings = result.bookings;
        log(`Loaded ${bookings.length} bookings`);

        if (bookings.length === 0) {
            if ($w('#emptyMessage')) $w('#emptyMessage').show();
            if ($w('#bookingsRepeater')) $w('#bookingsRepeater').hide();
            return;
        }

        if ($w('#emptyMessage')) $w('#emptyMessage').hide();
        if ($w('#bookingsRepeater')) {
            $w('#bookingsRepeater').show();

            // Prepare data with unique _id for repeater
            const repeaterData = bookings.map((b, i) => ({
                ...b,
                _id: b._id || `booking-${i}`
            }));

            $w('#bookingsRepeater').data = repeaterData;
        }
    } catch (error) {
        log('Error loading bookings:', error);
        showError('Failed to load bookings');
    } finally {
        if ($w('#loadingIndicator')) $w('#loadingIndicator').hide();
    }
}

function renderBookingCard($item, booking) {
    // Session name (from merged data returned by getUserBookings)
    if ($item('#bookingTitle')) {
        $item('#bookingTitle').text = booking.session?.name || 'Unknown Session';
    }

    // Date and time
    if ($item('#bookingDateTime')) {
        if (booking.session?.startDateTime) {
            const start = new Date(booking.session.startDateTime);
            const dateStr = start.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
            const timeStr = start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
            let text = `${dateStr} at ${timeStr}`;

            if (booking.session.endDateTime) {
                const end = new Date(booking.session.endDateTime);
                text += ` – ${end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
            }

            $item('#bookingDateTime').text = text;
        } else {
            $item('#bookingDateTime').text = 'Date TBD';
        }
    }

    // Facilitator and room
    if ($item('#bookingDetails')) {
        const parts = [];
        if (booking.session?.facilitator) parts.push(`👤 ${booking.session.facilitator}`);
        if (booking.session?.room) parts.push(`🏠 ${booking.session.room}`);
        if (booking.session?.category) parts.push(`📂 ${booking.session.category}`);
        $item('#bookingDetails').text = parts.join(' · ') || '';
    }

    // Status badge
    if ($item('#bookingStatus')) {
        const statusMap = {
            'confirmed': '✅ Confirmed',
            'waitlisted': `⏳ Waitlisted (#${booking.waitlistPosition || '?'})`,
            'cancelled': '❌ Cancelled',
            'no-show': '⚠️ No-Show'
        };
        $item('#bookingStatus').text = statusMap[booking.status] || booking.status;
    }

    // Source label
    if ($item('#bookingSource')) {
        $item('#bookingSource').text = `Booked via ${booking.source || 'website'}`;
    }

    // Cancel button
    if ($item('#cancelBtn')) {
        if (booking.status === 'confirmed' || booking.status === 'waitlisted') {
            $item('#cancelBtn').show();
            $item('#cancelBtn').label = booking.status === 'waitlisted' ? 'Leave Waitlist' : 'Cancel Booking';

            $item('#cancelBtn').onClick(async () => {
                await handleCancel(booking);
            });
        } else {
            $item('#cancelBtn').hide();
        }
    }

    // View session button
    if ($item('#viewSessionBtn')) {
        if (booking.session) {
            $item('#viewSessionBtn').show();
            $item('#viewSessionBtn').onClick(() => {
                wixLocation.to(`/session-detail/${booking.session._id}`);
            });
        } else {
            $item('#viewSessionBtn').hide();
        }
    }
}

async function handleCancel(booking) {
    try {
        if ($w('#loadingIndicator')) $w('#loadingIndicator').show();

        let result;
        if (booking.status === 'waitlisted') {
            result = await cancelWaitlist(currentUserId, booking.session._id);
        } else {
            result = await cancelBooking(booking._id, currentUserId);
        }

        if (result.success) {
            showSuccess(booking.status === 'waitlisted' ? 'Removed from waitlist' : 'Booking cancelled');
            await loadBookings(); // Refresh
        } else {
            showError(result.error || 'Failed to cancel');
        }
    } catch (error) {
        log('Error cancelling:', error);
        showError('An error occurred. Please try again.');
    } finally {
        if ($w('#loadingIndicator')) $w('#loadingIndicator').hide();
    }
}

function showSuccess(message) {
    if ($w('#messageText')) {
        $w('#messageText').text = message;
        $w('#messageText').show();
        setTimeout(() => $w('#messageText').hide(), 3000);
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
