/**
 * User Functions - Profile management
 * File: backend/userFunctions.web.js
 * 
 * Handles: profile CRUD, completeness check, blacklist status
 * 
 * Profile fields:
 *   firstName, lastName, email, phone, dateOfBirth,
 *   profession, areaOfResidence, howDidYouHear
 */

import wixData from 'wix-data';
import { members } from 'wix-members-backend';
import { Permissions, webMethod } from "wix-web-module";

const DEBUG = true;

function log(...args) {
  if (DEBUG) console.log('[UserFunctions]', ...args);
}

// Fields that must be filled for profile to be "complete"
const REQUIRED_FIELDS = ['firstName', 'lastName', 'phone', 'email', 'dateOfBirth'];

// Fields that users are allowed to update (whitelist)
const SAFE_FIELDS = [
  'firstName', 'lastName', 'phone', 'email',
  'dateOfBirth', 'profession', 'areaOfResidence', 'howDidYouHear'
];

/**
 * Check if a user's profile is complete.
 * @param {string} memberId
 * @returns {Promise<{success, isComplete, profile}>}
 */
export const checkProfileComplete = webMethod(Permissions.Anyone, async (memberId) => {
  try {
    const result = await wixData.query('UserProfiles')
      .eq('memberId', memberId)
      .find();

    if (result.items.length === 0) {
      return {
        success: true,
        isComplete: false,
        profile: null,
        reason: 'Profile not found'
      };
    }

    const profile = result.items[0];
    const isComplete = REQUIRED_FIELDS.every(field =>
      profile[field] && String(profile[field]).trim() !== ''
    );

    return {
      success: true,
      isComplete,
      profile
    };
  } catch (error) {
    log('Error checking profile:', error);
    return { success: false, isComplete: false, error: error.message };
  }
});

/**
 * Get user profile, creating one if it doesn't exist.
 * @param {string} memberId
 * @returns {Promise<Object>}
 */
export const getUserProfile = webMethod(Permissions.Anyone, async (memberId) => {
  try {
    const result = await wixData.query('UserProfiles')
      .eq('memberId', memberId)
      .find();

    if (result.items.length > 0) {
      return { success: true, profile: result.items[0] };
    }

    // Profile doesn't exist — create a skeleton
    log('Creating new profile for member:', memberId);

    let memberInfo = {};
    try {
      const member = await members.getMember(memberId);
      if (member) {
        memberInfo = {
          firstName: member.contactDetails?.firstName || '',
          lastName: member.contactDetails?.lastName || '',
          email: member.loginEmail || '',
          phone: member.contactDetails?.phones?.[0] || ''
        };
      }
    } catch (e) {
      log('Could not fetch member info:', e);
    }

    const profile = await wixData.insert('UserProfiles', {
      memberId,
      firstName: memberInfo.firstName || '',
      lastName: memberInfo.lastName || '',
      email: memberInfo.email || '',
      phone: memberInfo.phone || '',
      dateOfBirth: null,
      profession: '',
      areaOfResidence: '',
      howDidYouHear: '',
      isProfileComplete: false,
      noShowCount: 0,
      blacklistedUntil: null,
      createdAt: new Date().toISOString()
    });

    return { success: true, profile, isNew: true };
  } catch (error) {
    log('Error getting profile:', error);
    return { success: false, error: error.message };
  }
});

/**
 * Update user profile.
 * @param {string} memberId
 * @param {Object} updates - Fields to update
 * @returns {Promise<Object>}
 */
export const updateUserProfile = webMethod(Permissions.Anyone, async (memberId, updates) => {
  try {
    const result = await wixData.query('UserProfiles')
      .eq('memberId', memberId)
      .find();

    if (result.items.length === 0) {
      return { success: false, error: 'Profile not found' };
    }

    const profile = result.items[0];

    // Merge updates (only allow safe fields)
    const merged = { ...profile };

    for (const field of SAFE_FIELDS) {
      if (updates[field] !== undefined) {
        merged[field] = updates[field];
      }
    }

    // Recalculate completeness
    merged.isProfileComplete = REQUIRED_FIELDS.every(f =>
      merged[f] && String(merged[f]).trim() !== ''
    );

    await wixData.update('UserProfiles', merged);
    log('Profile updated, complete:', merged.isProfileComplete);

    return { success: true, profile: merged };
  } catch (error) {
    log('Error updating profile:', error);
    return { success: false, error: error.message };
  }
});
