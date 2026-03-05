/**
 * Profile Page - Frontend Code
 * File: frontend/profilePage.js
 * 
 * Profile fields:
 *   firstName, lastName, phone, email, dateOfBirth,
 *   profession, areaOfResidence, howDidYouHear
 * 
 * Required elements on page:
 * - #firstNameInput, #lastNameInput, #phoneInput, #emailInput
 * - #dateOfBirthInput: Date picker for DOB
 * - #professionInput: Text input for profession
 * - #areaOfResidenceInput: Text input for area
 * - #howDidYouHearInput: Dropdown or text input
 * - #saveButton, #loadingIndicator, #profileForm
 * - #completionMessage, #messageText, #errorText
 */

import { authentication, currentMember } from 'wix-members-frontend';
import wixLocation from 'wix-location';
import { checkProfileComplete, getUserProfile, updateUserProfile } from 'backend/userFunctions.web';

const DEBUG = true;

function log(...args) {
  if (DEBUG) console.log('[ProfilePage]', ...args);
}

let currentProfile = null;
let returnUrl = '/calendar';

$w.onReady(async function () {
  log('Profile page ready');

  const isLoggedIn = authentication.loggedIn();

  if (!isLoggedIn) {
    log('User not logged in, redirecting to login');
    await authentication.promptLogin();
    return;
  }

  // Get return URL from query params
  const query = wixLocation.query;
  if (query.returnUrl) {
    returnUrl = decodeURIComponent(query.returnUrl);
    log('Return URL:', returnUrl);
  }

  await loadUserProfile();
  setupEventHandlers();
});

async function loadUserProfile() {
  try {
    $w('#loadingIndicator').show();

    const user = await currentMember.getMember();
    if (!user) return;
    log('Loading profile for user:', user._id);

    const result = await getUserProfile(user._id);

    if (result.success && result.profile) {
      currentProfile = result.profile;
      populateForm(currentProfile);
      updateCompletionStatus(currentProfile.isProfileComplete);
    } else {
      // Profile creation failed or no profile returned
      clearForm();
      updateCompletionStatus(false);
    }

  } catch (error) {
    log('Error loading profile:', error);
    showErrorMessage('Failed to load profile');
  } finally {
    $w('#loadingIndicator').hide();
  }
}

function populateForm(profile) {
  log('Populating form with profile data');

  if ($w('#firstNameInput') && profile.firstName)
    $w('#firstNameInput').value = profile.firstName;

  if ($w('#lastNameInput') && profile.lastName)
    $w('#lastNameInput').value = profile.lastName;

  if ($w('#phoneInput') && profile.phone)
    $w('#phoneInput').value = profile.phone;

  if ($w('#emailInput') && profile.email)
    $w('#emailInput').value = profile.email;

  if ($w('#dateOfBirthInput') && profile.dateOfBirth)
    $w('#dateOfBirthInput').value = new Date(profile.dateOfBirth);

  if ($w('#professionInput') && profile.profession)
    $w('#professionInput').value = profile.profession;

  if ($w('#areaOfResidenceInput') && profile.areaOfResidence)
    $w('#areaOfResidenceInput').value = profile.areaOfResidence;

  if ($w('#howDidYouHearInput') && profile.howDidYouHear)
    $w('#howDidYouHearInput').value = profile.howDidYouHear;
}

function clearForm() {
  if ($w('#firstNameInput')) $w('#firstNameInput').value = '';
  if ($w('#lastNameInput')) $w('#lastNameInput').value = '';
  if ($w('#phoneInput')) $w('#phoneInput').value = '';
  if ($w('#emailInput')) $w('#emailInput').value = '';
  if ($w('#dateOfBirthInput')) $w('#dateOfBirthInput').value = null;
  if ($w('#professionInput')) $w('#professionInput').value = '';
  if ($w('#areaOfResidenceInput')) $w('#areaOfResidenceInput').value = '';
  if ($w('#howDidYouHearInput')) $w('#howDidYouHearInput').value = '';
}

function updateCompletionStatus(isComplete) {
  if ($w('#completionMessage')) {
    if (isComplete) {
      $w('#completionMessage').text = '✓ Your profile is complete!';
      $w('#completionMessage').html = '<span style="color: #4CAF50;">✓ Your profile is complete!</span>';
    } else {
      $w('#completionMessage').text = 'Please complete all required fields to enable booking.';
      $w('#completionMessage').html = '<span style="color: #FF9800;">Please complete all required fields to enable booking.</span>';
    }
  }
}

function setupEventHandlers() {
  if ($w('#saveButton')) {
    $w('#saveButton').onClick(async () => {
      await handleSaveClick();
    });
  }

  // Input validation on change
  const inputs = [
    '#firstNameInput', '#lastNameInput', '#phoneInput', '#emailInput',
    '#dateOfBirthInput', '#professionInput', '#areaOfResidenceInput', '#howDidYouHearInput'
  ];

  inputs.forEach(selector => {
    if ($w(selector)) {
      $w(selector).onChange(() => {
        validateForm();
      });
    }
  });
}

function validateForm() {
  let isValid = true;
  const missingFields = [];

  // Required fields: firstName, lastName, phone, email, dateOfBirth
  const requiredChecks = [
    { id: '#firstNameInput', label: 'First Name' },
    { id: '#lastNameInput', label: 'Last Name' },
    { id: '#phoneInput', label: 'Phone' },
    { id: '#emailInput', label: 'Email' },
    { id: '#dateOfBirthInput', label: 'Date of Birth' }
  ];

  for (const check of requiredChecks) {
    if ($w(check.id)) {
      const value = $w(check.id).value;
      const isEmpty = value === null || value === undefined || String(value).trim() === '';
      if (isEmpty) {
        isValid = false;
        missingFields.push(check.label);
      }
    }
  }

  return { isValid, missingFields };
}

async function handleSaveClick() {
  try {
    log('Save clicked');

    const validation = validateForm();

    if (!validation.isValid) {
      showErrorMessage(`Please fill in: ${validation.missingFields.join(', ')}`);
      return;
    }

    $w('#saveButton').disable();
    $w('#loadingIndicator').show();

    const profileData = {
      firstName: $w('#firstNameInput')?.value?.trim() || '',
      lastName: $w('#lastNameInput')?.value?.trim() || '',
      phone: $w('#phoneInput')?.value?.trim() || '',
      email: $w('#emailInput')?.value?.trim() || '',
      dateOfBirth: $w('#dateOfBirthInput')?.value ? $w('#dateOfBirthInput').value.toISOString() : null,
      profession: $w('#professionInput')?.value?.trim() || '',
      areaOfResidence: $w('#areaOfResidenceInput')?.value?.trim() || '',
      howDidYouHear: $w('#howDidYouHearInput')?.value?.trim() || ''
    };

    log('Saving profile data:', profileData);

    const user = await currentMember.getMember();
    const result = await updateUserProfile(user._id, profileData);

    if (result.success) {
      currentProfile = result.profile;
      updateCompletionStatus(result.profile.isProfileComplete);

      showSuccessMessage('Profile saved successfully!');

      // If profile is now complete, redirect after delay
      if (result.profile.isProfileComplete) {
        setTimeout(() => {
          wixLocation.to(returnUrl);
        }, 1500);
      }
    } else {
      showErrorMessage(result.error || 'Failed to save profile');
    }

  } catch (error) {
    log('Error saving profile:', error);
    showErrorMessage('An error occurred. Please try again.');
  } finally {
    $w('#saveButton').enable();
    $w('#loadingIndicator').hide();
  }
}

function showSuccessMessage(message) {
  if ($w('#messageText')) {
    $w('#messageText').text = message;
    $w('#messageText').show();
    setTimeout(() => $w('#messageText').hide(), 3000);
  }
  log('Success:', message);
}

function showErrorMessage(message) {
  if ($w('#errorText')) {
    $w('#errorText').text = message;
    $w('#errorText').show();
    setTimeout(() => $w('#errorText').hide(), 5000);
  }
  log('Error:', message);
}
